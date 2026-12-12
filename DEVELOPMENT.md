# 开发说明

面向要改这份代码的人。使用说明见 [README.md](README.md)，技术栈与架构分层见 [ARCHITECTURE.md](ARCHITECTURE.md)；本文只写「改这里之前必须先知道的原因」和踩过的坑。

## 环境

- Node.js 22 / npm 10（实测版本）
- Electron 45.6.1，锁在 `^45.6.1`
- 无构建步骤，渲染层是原生 ES module，改完刷新或重启即可

首次拉下来：

```bash
npm install
npm start
```

## 目录

```
main.js                  主进程：窗口 / 托盘 / IPC / app:// 协议 / 局域网服务
preload.js               仅暴露 window.desktop
renderer/
  index.html  styles.css 主界面
  app.js                 外壳：环境判断 / tab 切换 / 麦克风按钮 / 音准表 / 键盘
  shared.js              跨模块共享：$ / 音频单例 / 麦克风状态 / 今日统计
  audio-engine.js        Tuner 采集 + Piano 合成
  pitch-worklet.js       AudioWorklet，YIN 音高检测
  theory.js              音名 / 频率 / 音分换算
  sing.js                跟唱模唱
  pitch.js               音高听写
  interval.js            音程比较 / 听辨
  scores.js              曲谱列表与大图查看
  rhythm-core.js         节奏型：写法解析 / 难度库（纯数据，node 可测）
  rhythm.js              节奏谱渲染 + 音频调度 + 敲击判定
  melody-core.js         唱谱判定：切音 / 对齐 / 定调（纯逻辑，node 可测）
  jianpu-parse.js        唱谱输入：简谱文本 → 乐谱模型（纯逻辑）
  score-play.js          唱谱输入：乐谱模型 → 发声事件（时值 / 连音 / 力度，纯逻辑）
  melody.js              唱谱评测的界面：谱子 / 定调 / 试听 / 报告 / 存入我的谱
  score-lib.js           我的谱：localStorage 读写（纯逻辑，可注入 storage）
  score-lib-panel.js     「我的谱」页：列表 / 试听 / 载入 / 复制 / 改名 / 删除
  take-recorder.js       录音采集（MediaRecorder），只交 Blob
  take-player.js         录音回放（单个 <audio>），整段与分段
  take-store.js          录音库：IndexedDB，元数据与音频分开存
  take-panel.js          录音面板：回放 / 自动入库 / 列表 / 改名 / 导出 / 删除
  float.html/js/css      桌面悬浮窗
test/pitch-accuracy.mjs  音高检测精度自测
test/melody-core.test.mjs 简谱解析、移调、试听时间轴自测
test/melody-free.test.mjs 自由唱：切音、序列对齐、定调自测
test/score-play.test.mjs 连音符合并、力度分档、事件时间轴自测
test/rhythm-core.test.mjs 节奏型写法解析、拍数校验、难度库自测
test/score-lib.test.mjs  我的谱：存取、重名、覆盖、查重、坏数据、容量自测
assets/icon.png          托盘 / 窗口图标
assets/icon.ico          快捷方式 / 安装包图标
scores/                  曲谱数据（gitignore，运行时自动创建）
dist/                    打包产物（gitignore）
启动视唱练耳.cmd          启动脚本
```

**模块之间不互相 import**，只认 `shared.js`。需要跨模块通知的（麦克风开关影响唱谱按钮）用
`setMicListener()` 注册回调，避免 app.js 和各模块形成循环依赖。

## 架构

主进程负责所有窗口和系统集成：

```
main.js ─┬─ BrowserWindow ×2（主界面 / 悬浮窗，frame:false + thickFrame:true）
         ├─ Tray + 自绘标题栏按钮
         ├─ 自定义 app:// 协议（读 renderer/）
         ├─ HTTP 静态服务 :7788 + /api/scores（给手机）
         └─ IPC（窗口控制、置顶、曲谱 CRUD）
```

两个渲染进程之间不共享状态。主界面把音高数据通过 IPC 推给主进程，主进程转发给悬浮窗。

## 三个设计决策

改这几处之前先看原因。

### 1. 用自定义 `app://` 协议，不用 `file://`

渲染层是原生 ES module，并且用了 AudioWorklet。`file://` 下两者都受 CORS 限制，加载即失败。同时 `file://` 不是 secure context，`getUserMedia` 直接被拒。

```js
protocol.registerSchemesAsPrivileged([{
  scheme: "app",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);
```

页面地址因此是 `app://local/index.html`。动 privileges 之前，确认 ES module、AudioWorklet、麦克风三件事仍然正常。

### 2. 禁用硬件加速

```js
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
```

界面是纯 2D 加音频，GPU 没有收益；而透明窗口与部分 Windows 显卡驱动组合会出现黑屏、闪烁、GPU 进程崩溃。

### 3. 渲染层无构建步骤

`index.html` 用 `<script type="module">` 直接引源码，没有 webpack/vite。代价是没有 tree-shaking、不能写 TypeScript，对这个体量是划算的。

## 音高检测

`renderer/pitch-worklet.js`，跑在 AudioWorklet 线程，不占主线程。

算法为 YIN：差分函数 → 累积均值归一化 → 绝对阈值 → 抛物线插值。

| 常量 | 值 | 含义 |
|---|---|---|
| `DOWN_FACTOR` | 3 | 48kHz → 16kHz 降采样 |
| `DEC_FRAME` | 1024 | 分析窗长（64ms @16k） |
| `HOP` | 128 | 推进量（约 8ms @16k） |
| `MIN_TAU` / `MAX_TAU` | 11 / 400 | 检测范围约 40–1450Hz |
| `THRESHOLD` | 0.15 | YIN 绝对阈值，越小越严格 |
| `SILENCE_RMS` | 0.004 | 低于此值判为静音 |
| `REFINE_W` / `REFINE_MAX_TAU` | 640 / 1300 | 二级精修窗长与周期上限 |

**降采样的原因**：YIN 的差分是 O(N·W)，48kHz 下每帧运算量过大。降到 16kHz 后压到每帧二十万次量级，CPU 约 5%。

**二级精修的原因**：16kHz 下高频端（>600Hz）一个周期只剩十几个采样点，抛物线插值余量不足，误差会到几个音分。所以在粗估周期后，回到原始 48kHz 信号，在 ±8 个采样点内（`REFINE_SPAN = 8`）再算一遍，把误差压回 1 音分内。

每帧输出：

```js
{ freq, clarity, rms }   // freq === 0 表示本帧无可信音高
```

精度自测（合成正弦波，C2–A5 全音域误差 < 0.1 音分）：

```bash
npm run test:pitch
npm run test:melody   # 简谱解析 + 试听时间轴，61 项
npm run test:free     # 自由唱切音 + 对齐，41 项
npm run test:rhythm   # 节奏型写法解析 + 难度库，106 项
npm run test:play     # 连音符合并 + 力度分档 + 事件时间轴，40 项
npm run test:lib      # 我的谱存取 / 重名 / 覆盖 / 查重 / 容量，51 项
```

## 节奏型的写法与解析

解析放在 `rhythm-core.js`，不碰 DOM 也不碰 `AudioContext` —— 拍数校验这种逻辑最该被单测盯住，混在画布里就只能靠手点了。`rhythm.js` 只拿两样东西：

```js
onsets[i]            // 第 i 小节的拍点位置（拍），排声和判定用
bars[i]              // [{ at, dur, rest }]，画谱用（要区分四分和四分+休止）
```

写法沿用了唱谱页的简谱约定，只把音级换成 `x`，不用记第二套符号：

| 写法 | 意思 |
| --- | --- |
| `x` | 一拍 |
| `x_` / `x__` | 半拍 / 四分之一拍（每多一个下划线再减半） |
| `x.` | 附点，×1.5；`x_.` = 0.75 拍 |
| `0` | 休止，同样能带 `_` 和 `.` |
| `-` | 延长一拍，贴在前一个音的时值上 |
| `\|` | 小节线 |
| `(x x x)` | 三连音：括号里几个音就把一拍平分成几份 |

**一小节必须正好 4 拍，不自动补齐。** 补齐看着友好，实际是把「你写错了」藏起来——等你跟着打、发现拍子对不上，已经很难倒推是哪一小节少了半拍。所以宁可当场报「第 2 小节只有 3 拍，还差 1 拍」。

只有拍点没有时值的来源（难度库里那 19 组）走 `onsetsToNotes`：时值取到下一个拍点，最后一个补到小节末；弱起（第一个拍点不在小节头）时前面补一个休止，否则画出来时值加起来不够四拍，符头会挤在中间。

记谱上两处和时值有关：四拍全音符不画符干；1/3 拍的连续三个音在符杠上方标 `3`——不标的话看着像写错了。

## 时钟与调度

节奏模块最容易出的 bug 是用 `setTimeout` 排程、用 `performance.now()` 判定，两边不同源，误差会叠加到判定结果上。

这里统一用 WebAudio 时钟：

- 排程：150ms lookahead 循环，在 `ctx.currentTime + 0.15` 之前把待发音符挂到音频图上
- 判定：敲击时刻同样取 `ctx.currentTime`
- 补偿：视觉与判定的参考点减 `ctx.outputLatency || ctx.baseLatency`，避免声卡缓冲造成系统性拖拍

命中窗口在 `rhythm.js` 里是 `s.beat * 0.24`。

## 唱谱评测的判定逻辑

这个模块要回答的问题不是「唱得准不准」，而是「降调之后相对关系还在不在」。所以它比音准表多两步。

### 1. 切音：从音高曲线里认出「你唱了几个音」

录音只存 `{ t, freq, clarity }` 帧。`segmentTrack` 把连续、音高接近、中间没有长气口的帧归成一个音：

| 参数 | 值 | 作用 |
|---|---|---|
| `SEG_PITCH_TOL` | 0.8 半音 | 同一音内部允许的抖动上限 |
| `SEG_JOIN_GAP` | 140ms | 断音短于这个算气口，不切断 |
| `SEG_MIN_DUR` | 90ms | 短于这个的碎片丢掉（滑音经过、咂嘴） |
| `SEG_MIN_FRAMES` | 4 | 同上，防单帧噪声成音 |

判断「是否换音」用的是当前帧与**这一段累计均值**的差，不是与上一帧的差——颤音和滑音会让相邻帧来回跳，跟均值比才稳。另外加了单帧容错：只偏一帧不算换音，连两帧都偏才切。

**早期版本不是这么做的。** 第一版是「按第 n 拍切第 n 个音的时间窗」，要求跟着播放的参考旋律唱。实际用起来有一个致命问题：用户跟不上时（唱到 mi 而播放头已经走到 sol），整段错位，报出来的「跑调」全是假的。改成序列对齐后，节奏完全不影响判定。

### 2. 对齐：编辑距离，不是 DTW，也不是时间窗

切出 N 个唱音、谱子 M 个音，用带惩罚的编辑距离对齐（`alignByEdit`）：

- 配对代价 = 八度折叠后的音高差（半音）
- 跳过一个音代价 = 1.0 半音
- 差异超过 1.5 半音的禁止配对，宁可算「没唱」

结果是一张 `map[j]`：谱子第 j 个音对应唱的第几个音，`-1` 表示没唱。

**为什么不用 DTW：** DTW 强制两个序列首尾对齐、路径单调，适合「同一段话不同语速」；这里的问题是「可能漏唱、可能多唱、可能只唱半句」，是典型的编辑距离场景。而且 DTW 的 O(N·M) 带路径回溯也不比这里简单。

**一个必须处理的平手：** 谱子 `1 2 3 5 6 5 3` 里有两个 `3`（第 3 个和第 7 个）。只唱了前三个音时，「配第 7 个 + 跳过中间四个」和「配第 3 个 + 跳过后四个」代价完全相同。如果平手时选前者，用户会看到「第 3 个音没唱，第 7 个音唱了」——完全反直觉。所以 DP 里跳谱音的分支用 `<=` 而不是 `<`，平手时优先跳过当前这个，让配对尽量靠前。

### 3. 定调：先直方图粗定，再用对齐结果精修

两步：

```
shiftKey = estimateShiftByPairs(唱音, 谱音)      // 两两差值直方图取峰值
map      = alignByEdit(唱音, 谱音, shiftKey)
shiftKey = round(median(配对上的 唱音 − 谱音))    // 只统计真正配上的那些
```

粗定用直方图而不是对齐，是因为第一次对齐时还不知道偏移量——降调唱时所有配对代价都是 5 个半音，DP 会大量判「对不上」。直方图对这种整体平移最鲁棒：唱音和谱音两两相减，正确偏移上会有最多命中。

精修只统计 `map[j] >= 0` 的配对，避免没唱的音污染中位数。`shiftReal − shiftKey` 的残余不计入逐音偏差——那是整体唱高了或唱低了，不是每个音各自跑调。

### 4. 八度折叠：只在单音上做，绝不在音程上做

YIN 在人声上会把音判低一个八度，换声区、气声尤其明显。不处理的话报告上会出现「差 1200 音分」这种数字。

处理方式：每个音先对齐到「离目标最近的那个八度」，存成 `aligned`，逐音偏差由它算。

**音程检查用的是两个 `aligned` 之差，中间不再折叠。** 这一条是踩过的坑：旋律里 `1 → 6` 是 9 个半音，如果对音程结果再做一次折叠，9 会被折成 −3，判成「少走了三个半音」，结论完全反掉。折叠只能作用于单音相对目标的偏差，不能作用于音与音之间的距离。

### 5. 两个指标分开报

- **音准**：每个音相对 `shiftKey` 对齐后的偏差，25 / 50 音分两档
- **音程**：相邻两个有效音之间走了几个半音，和谱子对比，允许 0.5 半音误差

分开的原因：整首歌统一高了 30 音分但音程全对，说明唱的是同一个调，只是没咬住音准线；音程错了才是真的跑调。混成一个分数会分不清这两种情况。

### 6. 为什么不能边听边唱

`Piano.tone()` 每次发声都会调 `Tuner.gate()` 屏蔽拾音，防止外放的琴声被当成你唱的音。所以参考旋律和录制不能同时进行——边听边唱时麦克风正好被屏蔽，录到的全是空的。

所以「先听一遍」是独立的前置动作，不参与录制。要真正做到边听边唱，得加「我戴了耳机」开关，让扬声器静音、只走耳机，那才能边放边录。

### 6.1 试听怎么暂停（而不是 `ctx.suspend()`）

麦克风和发声共用同一个 `AudioContext`。`suspend()` 会把拾音一起冻住，恢复后音高帧的时间戳跟实际就对不上了——一旦以后要做「边听边录」，这条路迟早出事。所以暂停是自己管的：

- `buildDemoEvents()` 把谱子摊成 `{i, midi, t0, dur}` + `total`，单位秒，纯数据（可单测）
- 播放时按 `seek` 一次性把剩下的事件排进 `ctx`，句柄存在 `demo.nodes`
- 暂停 = 记住 `seek += ctx.currentTime - startedAt`，再把 `demo.nodes` 里的 osc 全 `stop()`
- 继续 = 从 `seek` 重新排，落在音中间的就只放后半截

为此 `Piano` 多了一个 `voiceAt(midi, at, dur)`：和 `tone()` 音色一致，但同步执行、把节点句柄还给调用方。`tone()` 现在只是 `voiceAt()` 的 async 包装，音色参数仍然只有一份。

进度条和高亮走 `requestAnimationFrame` 读真实 `ctx.currentTime`，不用定时器估算——定时器在后台标签页会被降频。

### 7. `n.i` 是界面和分析之间的唯一纽带

`parseJianpu` 给每个音写上它在数组里的下标 `n.i`（包含休止符）。界面用它做 `data-i`，分析结果用它指回格子。

这个字段一开始漏了，表现是「判定算对了，但音符格子一个都不变色」——因为 `s.note.i` 是 `undefined`，查不到元素。

### 8. 逐音回放靠的是 `at`，不是音符的拍位置

自由唱没有固定时间轴，`n.start × spb` 算不出你当时唱到第几秒。所以 `analyzeFree` 在每个配对成功的音上带出 `at`（这个音被切出来的实际起点）和 `dur`，回放用它定位。

这也是「重新解析谱子要丢弃旧录音」的原因：谱子换了，`at` 全废，点音符会听到风马牛不相及的一段。

## 录音：回放、缓存与文件

录音不放在 `melody.js` 里，拆成四个文件（见目录）。改这块之前有几件事值得知道。

**一个播放器，不是两个。** 当前录音和「录过的音」列表里的条目共用 `take-player.js` 里的同一个 `<audio>`，靠 `key`（`"current"` 或缓存 id）区分来源。不这么做的话，从列表点一条再点另一条，前一条会继续响。

**录完就入库，不留悬念。** `takePanel.set(audio)` 里直接 `addTake`，不需要用户点「存到缓存」。这里曾经是手动存的：用户录第二遍时第一遍就没了（面板只认「一段录音」，`drop()` 一调就清空）。列表才是工作对象，当前录音只是它的一条。

**入库必须在判定之后。** `addTake` 的 `summary` 来自 `meta()` 回调，读的是 `melody.js` 的 `lastResult`。`finishRecording` 里先 `analyzeFree` 再 `takePanel.set(audio)`；顺序反了，存进去的就是上一次的判定。

**缓存用 IndexedDB，不用 localStorage，也不用 SQLite。** 一段 30 秒的录音约 1MB，localStorage 存 Blob 要先转 base64，体积再涨三分之一，而且同步写入会卡界面。SQLite 要主进程挂原生模块，打破「运行时零 npm 依赖 + portable 单文件」的设定，而且手机通过 HTTP 访问时用不了（库在电脑上）。IndexedDB 事务、索引、异步都够用。`take-store.js` 把元数据和音频分两个 store：列表页只 `getAll` 元数据，不去反序列化音频。

**上限 50 条**，超出按时间删最旧的（`prune` 连 meta 带 blob 一起删，不留孤儿）。列表超过约 340px 高就在块内滚，别把整页撑长。

**webm 没有时长。** MediaRecorder 产出的文件常常 `audio.duration === Infinity`，直接拿它算进度会得到 `NaN`。`take-player.js` 的处理是：把 `currentTime` 顶到 `1e101` 触发 Chromium 重算，读回真实时长后归零；拿不到就用录音时的墙钟秒数兜底。

**判定失败也要能听。** 报告区在 `analyzeFree` 不 ok 时是隐藏的，但录音面板是独立的一块（`#mlTakeBlock`，在结果上方），所以只唱了半句、切不出音的情况下，用户照样能回放和保存。别把回放条塞回报告块里。

**另存为文件走 IPC。** 渲染层拿不到 `fs`，`window.desktop.saveRecording(name, bytes)` 把 `Uint8Array` 送到主进程，主进程弹 `dialog.showSaveDialog` 再写盘。用户取消时 IPC 返回 `null`，界面上什么都不该发生。手机端没有这个 API，退化成 `<a download>`。

## 唱谱的输入：为什么拆三层

用户打的谱子要经过三次变形才变成声音。以前这三步挤在一个文件里，改语法会碰到判定，改音色会碰到排程，所以现在按职责切开：

| 文件 | 输入 → 输出 | 改什么就动它 |
|---|---|---|
| `jianpu-parse.js` | 文本 → 乐谱模型（`midi` / `beats` / `start` / 连音标记） | 加符号、支持拍号、支持反复记号 |
| `score-play.js` | 模型 → 发声事件（秒 / 时长 / 力度） | 重音规则、连音处理、跳音断奏 |
| `melody-core.js` | 录音 → 和模型对比的报告 | 判定阈值、切音参数、对齐代价 |

三层的契约只有那一个「乐谱模型」结构，谁都不用知道别人内部的实现。

**连音符在解析层只打标记，到排程层才合并。** 谱面是按 `notes` 一格一格画的，解析期一合并，第二个音就从屏幕上消失了。所以 `~` 只写 `tieToNext` / `tieFromPrev`，`buildDemoEvents` 才把拍数相加、只产一个事件——谱面是两个音，声音是一个长音、只击键一次。

**连错要说话，不能静默。** `3 ~ 5` 两边不是同一个音，只能是笔误，给警告并按两个音处理；`~` 在开头、连到休止符、连写两个，都给警告。静默吞掉的话，用户听到的和他写的对不上，却不知道哪里错了。

**力度在排程层算，因为只有它知道拍位。** 4/4 按 强-弱-次强-弱 分四档，半拍和切分统一压到最低档——否则切分音会比正拍还响，听起来像打嗝。

## 钢琴音色：三段包络

`Piano.voiceAt()` 里一个音由 5 个正弦分音叠成，每个分音走同一条三段包络：

| 段 | 参数 | 为什么 |
|---|---|---|
| 起音 | 6–14ms 到峰值，`vel` 越小起得越慢 | 慢起音听起来像电子琴/口琴，钢琴的音头必须是硬的 |
| 保持 | 降到峰值的 34–52%，之后缓慢下漂 | 旧版是「整体指数衰减到底」：四拍的音后两拍几乎没有声音，听起来是一个短音加一片空气 |
| 渐出 | 末尾 `clamp(dur×0.28, 0.09, 0.45)` 秒收到零 | 硬切会「咔」一声；松键的尾巴是钢琴最重要的特征之一 |

音量同时受三个维度影响：`vel`（拍位力度）、音高（越高高次泛音越少，真钢琴高音区接近纯正弦）、每个分音自己的衰减系数（高次分音衰减更快，所以音会「变暗」）。

改这些参数**不要靠猜**。用 `OfflineAudioContext` 渲染出来量包络：起音是否在 30ms 内到峰、1.5 秒时还剩多少、末尾有没有收干净。听感可以主观，曲线不行。

## 我的谱：为什么是 localStorage，不是 SQLite

用户问过能不能上 SQLite。不能，理由是硬的：

- 手机通过 `http://<电脑IP>:7788` 打开**同一份 renderer**。SQLite 库在电脑上，手机端根本够不着
- 要挂 `better-sqlite3` 就得打破「运行时零 npm 依赖 + portable 单文件 exe」，还要为每个 Electron 版本重编原生模块
- 一条谱是几百到几千字符的纯文本，200 条约几百 KB，离 localStorage 的 5MB 上限很远

SQLite 在这里解决不了任何真实问题。真正的问题是「录完/写完没自动存」，那是代码逻辑，不是数据库选型。

IndexedDB 也没有必要：它是异步的，读一次要 `await` 一次，对「进页面立刻显出列表」这种小数据反而麻烦。录音用 IndexedDB 是因为那是 MB 级二进制。

`score-lib.js` 接 `storage` 参数（默认 `localStorage`），测试时注入内存实现，所以这个文件在 node 里能直接跑。

## 数据存储

| 数据 | 开发环境 | 打包后 |
|---|---|---|
| 曲谱图片 + `index.json` | `__dirname/scores/` | `app.getPath("userData")/scores/` |
| 窗口状态 | `userData/window-state.json` | 同左 |
| 唱谱草稿（单份） | `localStorage: eartrainer.melody.text` / `.bpm` | 同左（渲染进程） |
| 我的谱（多份） | `localStorage: eartrainer.scorelib` | 同左 |

**手打的谱子必须自动存。** 用户花二十分钟敲完一张谱，关掉软件就没了，这不是小毛病。`melody.js` 里 `el.text` 的 `input` 事件 300ms 防抖后写 localStorage，`readDraft()` 在 `initMelody()` 末尾读回来，顺带恢复速度。

**别在进程被强杀时验证这条。** Chromium 的 localStorage 落盘是异步的：`taskkill /F` 会把刚写的几秒丢掉，看起来像「保存失效」。要走正常退出（`window.desktop.quit()` → `app.quit()`）才会 flush。这在实测里骗过我一次。

**曲谱路径必须保留 `isPackaged` 分支。** 打包后 `__dirname` 指向 `app.asar` 内部，只读，`fs.mkdirSync` 会抛 `EROFS`，曲谱功能整体失效。开发时 `__dirname` 就是项目根目录、可写，所以这个错误只在打包后暴露。

```js
const SCORES = app.isPackaged
  ? path.join(app.getPath("userData"), "scores")
  : path.join(__dirname, "scores");
```

`productName` 决定 userData 目录名（`%APPDATA%\EarTrainer`）。生效的是 `package.json` 顶层那个，`build.productName` 不参与；只写后者，目录会变成 `st-eartrainer`。

其余 `__dirname` 引用（`renderer/`、`preload.js`、`assets/`）都是只读资源，asar 内部读取正常，不需要改。

## 移动端

主进程在 7788 端口起静态服务，手机访问的是同一份 renderer。

能力降级依据是 preload 是否注入，不是 UA：

```js
const isDesktop = !!(window.desktop && window.desktop.isDesktop);
```

手机浏览器没有 preload，`isDesktop` 为 false，于是隐藏依赖麦克风的模块（音准表、跟唱）和所有走 IPC 的功能（曲谱导入、窗口置顶）。

这是硬约束：http 页面不是 secure context，`getUserMedia` 在手机浏览器里不可用。要开这两个模块只能上 HTTPS。

## 打包

```bash
npm run dist                                   # → dist/EarTrainer-0.1.0-portable.exe
npx electron-builder --mac                    # Mac 上执行
npx electron-builder --linux                  # 未验证
```

配置在 `package.json` 的 `build` 字段。几个要点：

- `target` 是 `portable`：单文件、自解压、不写注册表，产物约 106MB
- `files` 是白名单，只打包 `main.js`、`preload.js`、`renderer/`、`assets/icon.*`、`package.json`；`test/`、`scores/`、`.cmd` 不进包
- 未配置代码签名证书，构建日志会出现 `no code signing certificate configured, signing is skipped`，这是预期的

## 调试备忘

**Electron 启动即退出，报 `bad option: --no-sandbox`**

终端里存在 `ELECTRON_RUN_AS_NODE=1` 时会这样，Electron 退化成了纯 Node。部分开发工具和 IDE 会设置这个变量。启动前清掉：

```bash
set ELECTRON_RUN_AS_NODE=
```

`启动视唱练耳.cmd` 第 7 行已经在处理这件事。

**`--no-sandbox` 的用途**

部分电脑上 Chromium 的进程沙箱会被安全软件拦截，导致窗口起不来。本程序只加载本地文件、不加载网络内容，关掉沙箱没有暴露面。启动脚本里已带该参数。

**不要用 UTF-8 保存 `.cmd`**

`启动视唱练耳.cmd` 是 GBK 编码 + CRLF 换行。存成 UTF-8 后中文提示会乱码。编辑器里需要显式指定 GBK。

**`window.prompt` 在 Electron 里直接抛错**

不是「行为怪异」，是根本没法用：`TypeError: prompt() is not supported.`。任何用 `window.prompt`
问一句话的地方，在桌面上点一下就会中断整个操作（录音改名因此一直坏着，直到被改掉）。

`window.confirm` 能用，但它弹的是系统模态框、会冻住渲染进程，自动化测试也会被它卡住。

统一用 `shared.js` 的 `askText()` / `askConfirm()`：页面内自绘，返回 Promise，语义和原生一致。
以后别再写 `window.prompt`。

**`$` 有两套语义，别导错**

- `shared.js` 的 `$` 是 `document.querySelector`，收选择器：`$("#btnMic")`
- `melody.js` / `take-panel.js` / `score-lib-panel.js` 各自定义 `const $ = (id) => document.getElementById(id)`，收 id：`$("btnMic")`

在新模块里从 `shared.js` 导入 `$` 却按 id 用，会静默拿到 `null`。我第一次写「我的谱」就踩了这个，
症状是整页白屏 + `Cannot read properties of null`，而且**错误发生在模块顶层**，会连带
`app.js` 后面的 tab 监听都不注册——看起来像「所有导航按钮都失灵了」，实际根因在一个 `$` 上。

**打包产物不要提交**

`dist/` 和 `*.exe` 已在 `.gitignore` 里。分发走 GitHub Releases。

## 已知限制

- 只支持单音。YIN 做单音基频估计，和弦、复音、多人同时说话时结果无效
- 唱谱评测不判节奏：抢拍、拖长音都不影响判定，节奏归「节奏练习」模块。试听可以暂停，但试听和录音不能同时进行（见 6）
- 唱谱评测的音符要手工输入，图片谱不能自动识别
- 手机端没有麦克风模块，也不能导入曲谱
- 「我的谱」只在本机，换台电脑不同步
- 只打过 Windows x64 包，Mac / Linux 未验证
- 没有代码签名
