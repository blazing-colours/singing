# 视唱练耳 · 开发文档

技术栈、进程模型、分层结构、模块接口和数据流。面向三类人：接手改代码的人、要评估这份代码的人、以及三个月后忘了自己怎么写的作者。

三份文档分工：

| 文档 | 内容 |
|---|---|
| [README.md](README.md) | 使用者视角：怎么装、怎么用、简谱怎么写 |
| **ARCHITECTURE.md**（本文） | 系统视角：技术选型、架构、模块边界、数据流 |
| [DEVELOPMENT.md](DEVELOPMENT.md) | 维护视角：改具体某处之前必须先知道的原因、踩过的坑、调试备忘 |

---

## 1. 项目概览

一个本地运行的视唱练耳工具。麦克风采集 → 实时音高检测 → 针对不同训练目标给出反馈。Windows 桌面程序，附带置顶悬浮窗；同一局域网下手机可通过浏览器访问。

| 项 | 值 |
|---|---|
| 形态 | Electron 桌面应用，portable 单文件 exe（约 106MB） |
| 运行方式 | 双击 exe，或从源码 `npm start` |
| 常驻行为 | 关闭主窗口不退出，收进托盘；悬浮窗置顶显示当前音名 |
| 局域网 | 主进程在 `:7788` 起 HTTP 服务，手机打开同一份 renderer |
| 源码规模 | 约 8600 行（JS / HTML / CSS / 测试，不含依赖） |
| 运行时依赖 | **0 个** |
| 开发依赖 | 2 个（electron、electron-builder） |

### 功能模块

| 模块 | 训练目标 | 判定依据 |
|---|---|---|
| 音准表 | 单音准不准 | 实时音分偏差，±10 / ±25 / ±45 四档着色 |
| 跟唱模唱 | 听到音名后唱准 | 持续 2.6s 内中位数与目标差 ≤ 35 音分 |
| 音高听写 | 听音辨音名 | 选项比对（自然音 / 半音阶） |
| 音程 | 比大小、听辨名称 | 音程半音数比对 |
| 节奏 | 跟节奏型打拍 | 敲击时刻与谱面拍点的偏差 |
| 曲谱 | 看谱 | 图片浏览、缩放、自动滚、置顶 |
| 唱谱评测 | 照简谱唱，看哪里跑调 | 切音 + 序列对齐，判音准与音程 |
| 我的谱 | 留住自己敲的谱 | 不判分，是本机曲谱库（命名 / 试听 / 载入 / 复制 / 删除） |

---

## 2. 技术栈

### 2.1 一览

| 层 | 技术 | 版本 | 用途 |
|---|---|---|---|
| 应用容器 | Electron | `^45.6.1` | 窗口、托盘、IPC、自定义协议、打包 |
| 主进程 | Node.js（Electron 内置） | 22.x | 文件、HTTP 服务、系统对话框 |
| 渲染层 | 原生 ES Module + HTML + CSS | ES2022 | 界面与交互，**无框架、无构建** |
| 音频 | Web Audio API | — | 采集、发声、时钟、录音 |
| 音高检测 | 自研 YIN，跑在 AudioWorklet | — | 基频估计，精度 < 1 音分 |
| 录音 | MediaRecorder（webm/opus） | — | 唱谱逐音回放 |
| 持久化 | localStorage + JSON 文件 | — | 草稿、我的谱、统计、曲谱索引、窗口状态 |
| 测试 | 自建断言脚本，node 直跑 | — | 纯逻辑层回归（299 项） |
| 打包 | electron-builder | `^26.18.0` | portable exe |

### 2.2 刻意没有用的东西

| 没用的 | 原因 |
|---|---|
| TypeScript | 引入编译步骤，7300 行全量迁移的收益抵不上成本。类型信息靠 JSDoc 和测试覆盖弥补 |
| React / Vue | 界面是八个独立面板加少量局部刷新，手写 DOM 更直接，也少一层状态同步 |
| Vite / webpack | `index.html` 用 `<script type="module">` 直接引源码，改完刷新即生效。没有构建 = 没有构建配置要维护 |
| npm 运行时包 | **这是硬约束**：没有 bundler，浏览器解析不了裸模块名（`import x from "lodash"`），要用包就得先上打包工具 |
| CSS 框架 | 一套 CSS 变量 + 手写 1600 行，主题改动集中在一处 |
| 测试框架 | 断言脚本 20 行就够，还能让测试文件被 node 直接执行，不依赖任何安装 |
| axios / 请求库 | 全应用只有三个 fetch：音高检测模块、曲谱索引、曲谱图片 |

> 后面要加依赖前先看 2.2 第一条。这不是风格偏好，是「无构建」这个前提带来的硬限制。

### 2.3 平台 API 使用清单

| API | 用在哪 | 备注 |
|---|---|---|
| `AudioContext` | 全局单例，麦克风与发声共用 | `latencyHint: "interactive"` |
| `AudioWorklet` | YIN 音高检测 | 独立线程，不阻塞 UI |
| `getUserMedia` | 麦克风采集 | 必须关掉 AEC / 降噪 / AGC |
| `MediaRecorder` | 唱谱录音 | 音频进 IndexedDB，可导出 webm |
| `protocol.handle` | 自定义 `app://` 协议 | 提供 secure context |
| `http.createServer` | 局域网静态服务 | 端口 7788，绑 0.0.0.0 |
| `contextBridge` | 主进程能力白名单 | contextIsolation 开启 |
| `requestAnimationFrame` | 界面刷新、播放进度 | 定时器在后台会被降频 |

---

## 3. 进程与窗口模型

```
main.js（主进程）
├── BrowserWindow #1  主窗口
│     app://local/index.html
│     七个练习模块 + 我的谱 · AudioContext 单例 · 麦克风采集
├── BrowserWindow #2  悬浮窗
│     app://local/float.html
│     只显示音名与偏差，不做音频
├── Tray   托盘菜单 / 关闭即隐藏 / 窗口状态持久化
├── app:// 协议    读 renderer/，并代理 /api/scores 与 /scores/*
└── HTTP :7788     手机浏览器访问同一份 renderer（能力降级）

两个渲染进程之间不共享状态，唯一通路：
主窗口 --pitch:data（约 22Hz）--> 主进程 --转发--> 悬浮窗
```

手机端走的是主进程的 HTTP 静态服务，不经过 `app://`：

```
手机浏览器 ──HTTP──► 主进程 :7788 ──读磁盘──► renderer/ + scores/
```

### 3.1 主进程职责

| 职责 | 实现位置 |
|---|---|
| 窗口创建与状态持久化 | `createMainWindow` / `createFloatWindow` + `window-state.json` |
| 自定义协议 | `protocol.handle("app", ...)`，同时提供 `/api/scores` 和 `/scores/*` |
| 局域网静态服务 | `startLanServer(7788)` |
| 曲谱增删查 | `scores:add` / `scores:delete` / `scores:open-folder` |
| 录音另存 | `rec:save`：弹保存对话框，把渲染层送来的字节写成 .webm |
| 系统集成 | 托盘菜单、窗口置顶、外链打开、麦克风权限 |
| 音高转发 | `pitch:data` 从主窗口转到悬浮窗 |

**业务判定一行都不在主进程**。主进程只做「操作系统要我做的事」，这样所有练习逻辑都能在浏览器里跑（手机端复用），也能被 node 单测覆盖。

### 3.2 渲染进程

两个窗口是**两个独立的 JS 运行时**，不共享任何变量。唯一的数据通路是 `pitch:data`：

```
主窗口 app.js  tuner.onPitch → analyzeFreq → window.desktop.sendPitch(...)
        ↓ IPC（>45ms 才发一次，约 22Hz）
主进程  ipcMain.on("pitch:data") → floatWin.webContents.send(...)
        ↓
悬浮窗 float.js  window.desktop.onPitch → 更新音名与颜色
```

悬浮窗刻意不做音频：再开一个 `AudioContext` 会多占一份音频资源，且两个上下文的时间轴无法对齐。

### 3.3 安全边界

```js
webPreferences: {
  contextIsolation: true,
  nodeIntegration: false,
  preload: path.join(__dirname, "preload.js"),
}
```

渲染层拿不到 `require`、`fs`、`process`。所有系统能力经 `preload.js` 白名单暴露到 `window.desktop`：

| 分组 | API |
|---|---|
| 窗口 | `minimizeMain` `toggleMaximize` `closeMain` `setOnTop` `toggleFloat` `showApp` `quit` `getInfo` |
| 音高 | `sendPitch` `onPitch` |
| 曲谱 | `addScores` `deleteScore` `openScoresFolder` |
| 录音 | `saveRecording(name, bytes)` |

### 3.4 桌面与手机的区分

判据是 **preload 是否存在**，不是 UA：

```js
const isDesktop = !!(window.desktop && window.desktop.isDesktop);
```

手机浏览器加载的是同一份 `index.html`，没有 `window.desktop`，于是 `app.js` 隐藏依赖麦克风的模块（音准表、跟唱、唱谱）和所有走 IPC 的功能（曲谱导入、窗口置顶）。

---

## 4. 分层架构

```
L5  平台层    Electron / Chromium / Web Audio / Node 标准库
L4  主进程    main.js           窗口 · 协议 · HTTP · IPC · 文件
L3  应用外壳  app.js            环境判断 · tab · 麦克风 · 音准表 · 键盘
L2  练习模块  sing / pitch / interval / scores / rhythm / melody / score-lib-panel
L1  领域逻辑  theory / jianpu-parse / score-play / melody-core / rhythm-core / score-lib
L0  引擎      audio-engine（Tuner / Piano）· pitch-worklet（YIN）

              shared.js  ← 横切 L2/L3：DOM 工具 · 音频单例 · 麦克风状态 · 统计

依赖方向：L4 → L5，L3 → L4，L2 → L1 / L0，L1 → L0。
反向依赖一条都没有：L0 不知道 L2 存在，L1 不知道 DOM 存在。
```

### 4.1 三条依赖规则

1. **模块之间不互相 import，只认 `shared.js`。**
   `app.js` 负责把所有模块拼起来。需要跨模块通知时（麦克风开关影响唱谱按钮），由 `shared.js` 的 `setMicListener()` 注册回调，避免 `app.js ↔ melody.js` 形成循环依赖。

2. **纯逻辑层不碰 DOM，也不碰 `AudioContext`。**
   `theory.js`、`melody-core.js`、`rhythm-core.js` 都能被 node 直接 import 并测试。判定规则最该被单测盯住，混进画布里就只能靠手点。

3. **主进程不做业务判定。**
   见 3.1。

### 4.2 这条分层的实际收益

- 唱谱的判定逻辑（切音、对齐、定调）在 `melody-core.js` 里，41 项测试直接 `node test/melody-free.test.mjs` 就能跑，不用起 Electron、不用麦克风。
- 节奏型的解析与拍数校验在 `rhythm-core.js`，106 项测试同理。
- 手机端复用同一套模块，只在外壳层降级。

---

## 5. 目录与文件职责

```
main.js                526  主进程：窗口 / 托盘 / IPC / app:// 协议 / 局域网服务
preload.js              27  唯一的主进程能力出口
renderer/
  index.html           574  八个 tab 的静态结构 + 简谱帮助表
  styles.css          1634  全部样式，CSS 变量集中在 :root
  app.js               367  外壳：环境判断 / tab 切换 / 麦克风 / 音准表 / 键盘
  shared.js            301  $ / 音频单例 / 麦克风 / toast / 对话框 / 剪贴板 / 统计
  audio-engine.js      215  Tuner（采集 + 平滑 + gate）/ Piano（加法合成）
  pitch-worklet.js     205  AudioWorklet，YIN 音高检测
  theory.js             57  MIDI ↔ 频率 ↔ 音名 ↔ 音分
  sing.js              166  跟唱模唱
  pitch.js              89  音高听写
  interval.js          159  音程比较 / 听辨
  scores.js            264  曲谱列表 / 大图查看 / 自动滚 / 置顶
  rhythm-core.js       201  节奏型写法解析 + 难度库（纯数据）
  rhythm.js            949  节奏谱渲染 / 音频调度 / 敲击判定
  melody-core.js       332  判定：切音 / 对齐 / 定调 / 音分偏差（纯函数）
  jianpu-parse.js      271  输入层：简谱文本 → 乐谱模型（纯函数）
  score-play.js         79  输入层：乐谱模型 → 发声事件（时值 / 连音 / 力度）
  melody.js           1006  唱谱评测的界面：谱子 / 定调 / 试听 / 报告 / 存入我的谱
  score-lib.js         181  我的谱的存读写（纯函数，可注入 storage）
  score-lib-panel.js   295  「我的谱」页：列表 / 试听 / 载入 / 复制 / 改名 / 删除
  take-recorder.js     113  录音采集（MediaRecorder），只交 Blob
  take-player.js       207  录音回放（单个 <audio>），支持整段与分段
  take-store.js        173  IndexedDB 录音库，元数据与音频分开存
  take-panel.js        427  录音面板：回放 / 自动入库 / 列表 / 改名 / 导出 / 删除
  float.html/js/css    220  悬浮窗（独立渲染进程）
test/
  pitch-accuracy.mjs       合成正弦波验证 YIN 精度
  melody-core.test.mjs     简谱解析 / 移调 / 试听时间轴，61 项
  melody-free.test.mjs     切音 / 序列对齐 / 定调 / 漏唱多唱，41 项
  score-play.test.mjs      连音符合并 / 力度分档 / 事件时间轴，40 项
  rhythm-core.test.mjs     节奏型解析 / 拍数校验 / 难度库，106 项
  score-lib.test.mjs       我的谱的增删改查 / 重名 / 坏数据 / 容量，51 项
assets/                    图标
scores/                    曲谱数据（gitignore，运行时创建）
```

大文件只有两个，且都是**单一职责的长**，不是混杂：

- `styles.css` 1430 行 —— 一个文件的样式表，按 tab 分节，不跨领域
- `rhythm.js` 949 行 —— 画谱 + 排声 + 判定，共享同一个 session，拆开反而要传一堆上下文

`melody.js` 曾经混合了四件事：判定（已移入 melody-core）、采集、试听、录音的回放与存储。
后两件事已经拆成 `take-*` 四个文件，它现在只剩谱面、定调、试听和报告。

`app.js` 曾经也是 1084 行，混了八个模块，已经拆开（见第 12 节）。

---

## 6. 模块接口

### 6.1 shared.js —— 全局单例

```js
$ (sel)                       // querySelector
clamp (v, a, b)
randInt (a, b) / pick (arr)

tuner                          // Tuner 实例，全局唯一
piano                          // Piano 实例，与 tuner 共用一个 AudioContext

live      { freq, cents, label, midi, clarity, active, at }
mic       { on }
ensureMic() / stopMic() / updateMicBadge()
setMicListener(fn)             // 麦克风状态变化回调

toast (msg)
askText ({ title, message, value, okText, cancelText })   → Promise<string|null>
askConfirm ({ title, message, okText, cancelText, danger }) → Promise<boolean>
copyText (text)                // 桌面走主进程剪贴板，手机走浏览器 API
record (ok) / renderStats () / resetStats ()
```

**对话框为什么自己画**：`window.prompt` 在 Electron 里根本没有实现，调用会直接抛
`prompt() is not supported.`。`window.confirm` 能用，但会弹系统框并冻住渲染进程。
`askText` / `askConfirm` 在页面内画，返回 Promise，语义和原生一致（取消为 `null` / `false`）。

`live` 和 `mic` 是**对象而不是 `let` 变量**：ESM 的 import 绑定在导入方是只读的，重新赋值会抛错，只能原地改字段。

### 6.2 audio-engine.js

**Tuner**：麦克风采集与音高事件分发。

| 方法 | 说明 |
|---|---|
| `onPitch(cb)` | 订阅音高帧，返回取消函数 |
| `ensureContext()` | 懒创建 `AudioContext`，返回 promise |
| `start()` | 加载 worklet、开麦、接线；已启动则直接返回 |
| `gate(seconds)` | 屏蔽拾音若干秒（发声期间用） |
| `stop()` | 断流、关麦 |

输出帧结构：

```js
{ freq, rawFreq, clarity, rms, level, gated }
```

三道过滤：

1. `gate` 期内直接输出 `freq = 0, gated = true`
2. 频率超出 60–1400Hz 或 `clarity < 0.55` 判为无音高
3. 通过后取最近 5 帧的**中位数**，压掉单帧跳变

**Piano**：五层正弦叠加 + 三段包络的钢琴音色。

| 方法 | 说明 |
|---|---|
| `voiceAt(midi, at, dur, {vel})` | 在 ctx 绝对时刻同步发声，返回 `{oscs, master, at, end}` 供中途掐断 |
| `tone(midi, dur, delay, {vel})` | `voiceAt` 的 async 包装，一次性排程 |
| `sequence(midis, gap, dur)` | 顺序播放 |
| `chord(midis, dur)` | 同时播放 |

音色参数**只存在于 `voiceAt` 一处**，`tone` 是包装。这是为了避免「试听」和「参考音」出现两套音色。

包络分三段，模拟击键而不是「响一下就没」：

| 段 | 时间 | 作用 |
|---|---|---|
| 起音 | 6–14ms 到峰值（`vel` 越大越快） | 音头要硬，不做渐入——慢起音听起来像电子琴 |
| 保持 | 峰值降到 sustaining（34–52%），其后缓慢下漂 | 长音不会先响后闷；旧版是整体指数衰减到底，四拍的音后半段几乎没有声音 |
| 渐出 | 末尾 `clamp(dur×0.28, 0.09, 0.45)` 秒指数收掉 | 松键的味道；不留尾巴会「咔」一声 |

三个音量维度，都乘在这里：`vel`（0–1，来自 `score-play.js` 的拍位分档）、音高（越高高次泛音越少）、以及每个分音自己的衰减系数。

每次发声都会调 `tuner.gate(lead + dur + 0.35)`，防止外放的琴声被当成用户唱的音。

### 6.2b 简谱的三层

改「输入」这件事以前散在 `melody-core.js` 里，现在按职责切开，改一层不用怕碰坏另外两层：

```
文本        "3__ ~ 3 5 | 1 - - -"
  │  jianpu-parse.js  parseJianpu()      语法层：token → 音符（音高、拍数、起点、连音标记）
  ▼
乐谱模型    {notes:[{midi, beats, start, tieToNext…}], totalBeats}
  │  score-play.js   buildDemoEvents()   排程层：模型 → 事件（秒、时长、力度、连音合并）
  ▼
发声事件    [{i, midi, t0, dur, vel, tieCount}]
  │  audio-engine.js Piano.voiceAt()     音色层：事件 → 声音
  ▼
声音
  │  melody-core.js  analyzeFree()       判定层：录音 → 和模型对比（不要事件，要音高序列）
  ▼
报告
```

**连音符为什么在解析层只打标记、到排程层才合并**：谱面是按 `notes` 一格一格画的，解析期合并会让第二个音从屏幕上消失。所以 `tieToNext` / `tieFromPrev` 只是标记，`buildDemoEvents` 才把 `beats` 相加、只产一个事件——看起来是两个音，听起来是一个长音只是击键一次。

**力度在排程层算，不在音色层算**：拍位信息只有排程层有。4/4 的强-弱-次强-弱，半拍与切分统一压到最低档，免得切分音比正拍还响。


### 6.3 theory.js

```js
midiToFreq (midi)       // 440 * 2^((m-69)/12)
freqToMidi (freq)
analyzeFreq (freq)      // → { midi, cents, label, exact }
midiLabel (midi)        // 60 → "C4"
isBlackKey (pc)
describeCents (cents)   // → "很准" / "略高" / ...
SOLFEGE / NOTE_NAMES / INTERVAL_NAMES
```

### 6.4 练习模块的入口

| 文件 | 对外暴露 | 内部状态 |
|---|---|---|
| `sing.js` | `singOnPitch(freq)`、`updateSingProgress()` | `{ target, phase, samples, startAt, tol, duration }` |
| `pitch.js` | 无（自注册按钮） | `{ target, answered }` |
| `interval.js` | `newIntervalQuestion()`、`intervalHasQuestion()` | `{ mode, data, answered, seq }` |
| `scores.js` | `loadScores(force)` | `{ cat, data, loaded }` + `view { open, zoom, base }` |
| `rhythm.js` | `initRhythm({ getCtx, record })` → `{ onEnter, onLeave }` | `session` 对象 + `mode` |
| `melody.js` | `initMelody({ piano, tuner, toast, getMicOn })` → `{ onEnter, onLeave, onMicChange }` | `isRecording` / `demo` 会话 / `lastResult` / `fromId` |
| `score-lib-panel.js` | `initScoreLib({ piano, goTab })` → `{ onEnter, onLeave, refresh }` | `play { id, nodes, raf, ctx, endAt }` |

需要跨 tab 存活的模块（节奏、唱谱）用工厂函数返回生命周期钩子，由 `app.js` 在切 tab 时调用，确保离开页面就停声音。

### 6.5 录音子模块

唱谱的录音不是「一个录音机」，是四件独立的事，各自一个文件。`melody.js` 只负责把它们接起来：

| 文件 | 职责 | 对外 |
|---|---|---|
| `take-recorder.js` | MediaRecorder 开关、收集分片、给出 Blob | `start(stream)` / `stop()` / `discard()` |
| `take-player.js` | 一个 `<audio>` 的加载、播放、暂停、分段 | `load(blob, key, fallback)` / `play({from,to})` / `pause` / `stop` / `unload` / `onTick` / `onEnd` |
| `take-store.js` | IndexedDB 读写，元数据与音频分两个 store | `listTakes` / `addTake` / `getTakeBlob` / `removeTake` / `renameTake` |
| `take-panel.js` | 录音面板：回放条、自动入库、录音列表 | `set(audio)` / `drop()` / `refresh()` / `stop()` / `playSegment(from,dur)` |

两个设计点：

- **播放器只有一个**。当前录音和已存列表里的条目共用同一个 `<audio>`，用 `key` 区分来源（`"current"` 或缓存 id），从根上避免两段声音同时响。
- **面板不认识谱子**。要存的时候通过构造时传入的 `meta()` 问调用方要谱面文本、移调量和判定摘要，所以缓存条目的元数据不会和判定逻辑耦合。

`MediaRecorder` 产出的 webm 经常没有时长元数据（`audio.duration === Infinity`），`take-player` 用「把 `currentTime` 顶到极大值逼 Chromium 重算」的办法拿时长，拿不到就用录音时的墙钟秒数兜底。

### 6.6 我的谱（score-lib）

两个文件，一层逻辑一层界面：

| 文件 | 职责 | 对外 |
|---|---|---|
| `score-lib.js` | localStorage 读写，纯函数，可注入 storage | `createScoreLib(storage)` → `{ list, get, add, update, overwrite, remove, findByText, uniqueName, count, MAX }` |
| `score-lib-panel.js` | 页面：列表渲染、试听、载入、复制、改名、删除 | `initScoreLib({ piano, goTab })` → `{ onEnter, onLeave, refresh }` |

它和「曲谱」（`scores.js`）不是一回事：曲谱是图片库，看别人给的谱；我的谱是文本库，
存你自己一个字符一个字符敲出来的谱。

**存储用 localStorage，不用 IndexedDB。** 一条谱是几百到几千字符的纯文本，200 条约
几百 KB，离 5MB 上限很远；IndexedDB 是异步的，读一次要点一次 await，对「进页面就要
立刻显出列表」这种小数据反而更麻烦。录音用 IndexedDB 是因为那是 MB 级二进制，两回事。

`score-lib.js` 接 storage 而不是直接用 `localStorage`，是为了能在 node 里注入内存实现跑测试。

**和唱谱页怎么通信**：两边不互相 import，靠两个 `document` 事件——

- `scorelib:load` `{ text, bpm, id, name }` —— 库页点了「载入唱谱」，唱谱页收到后写进输入框、立刻解析
- `scorelib:changed` —— 有人存/改/删了，库页重画列表

**排序靠严格递增的时间戳。** `Date.now()` 只到毫秒，连存两条会撞在同一毫秒，
「最近碰过的在最上面」就变成随机的。`stamp()` 检测到撞了就往后推 1ms。

---

## 7. 关键数据流

### 7.1 音高链路（全应用的主干）

```
麦克风 (48kHz, 单声道)
   │  getUserMedia：关闭 echoCancellation / noiseSuppression / autoGainControl
   ▼
AudioWorklet「pitch-processor」
   │  降采样 48k → 16k，YIN 差分 + 累积均值归一化 + 绝对阈值 + 抛物线插值
   │  高频段回原始 48k 做二级精修
   ▼  postMessage 约 125Hz
{ freq, clarity, rms }
   │
Tuner.handlePitch
   │  gate 检查 → 频段/置信度过滤 → 5 帧中位数
   ▼
Tuner.emit
   ├──► app.js        音准表 UI + 偏差曲线 + 转发悬浮窗（限流 22Hz）
   ├──► sing.js       在采样窗口内累计样本
   └──► melody.js     录制中写入 { t, freq, clarity }
```

细节与精度数据见 DEVELOPMENT.md「音高检测」一节。

### 7.2 发声链路

```
Piano.voiceAt(midi, at, dur)
   ├── 5 个 OscillatorNode（1× / 2× / 3× / 4× / 5× 频率）
   ├── 每个一层 GainNode：12ms 起音 + 指数衰减（各分音衰减速度不同）
   ├── 汇入 master gain 0.34 → destination
   └── tuner.gate(...)：这段时间内麦克风视为无效
```

需要中途停止时（试听暂停），调用方拿着返回的 `oscs` 逐个 `stop()`。

### 7.3 唱谱评测链路

```
简谱文本
   │ parseJianpu
   ▼
{ rootPc, baseOct, notes: [{ i, midi, beats, start, rest }], totalBeats }
   │ toAbsolute(score, shift)
   ▼
目标音高序列 targetMidis

录音帧 [{ t, freq, clarity }]
   │ segmentTrack        从曲线自己切「唱了几个音」
   ▼
唱音序列 sungMidis
   │ estimateShiftByPairs  两两差值直方图，粗定调整体偏移
   │ alignByEdit           带惩罚的编辑距离，允许漏唱 / 多唱
   │ estimateShiftByPairs  只用配对上的样本，精修到整半音
   ▼
analyzeFree → { segs, map, shiftKey, intervalChecks, summary, extraCount }

   ├── 逐音偏差 → 谱面格子着色（25 / 50 音分两档）
   ├── 音程检查 → 相邻两个有效音走了几个半音
   └── segs[i].at → 点某个音，回放那一段录音
```

**判定不看时间**。早期版本按「第 n 拍切第 n 个音」的时间窗做，用户跟不上时整段错位、误报跑调，已废弃。细节见 DEVELOPMENT.md「唱谱评测的判定逻辑」。

### 7.4 节奏链路

```
节奏型文本（或难度库随机）
   │ parseRhythm / PATTERNS
   ▼
{ bars: [{ at, dur, rest }], onsets: [[...], ...] }
   │
   ├── 绘制：drawBarNotes（符头 / 符干 / 符杠 / 附点 / 三连音标记）
   └── 排程：startTap → session { bars, onsets, tDemo, beat }

播放循环（150ms lookahead）
   在 ctx.currentTime + 0.15 之前，把待发音符挂到音频图

敲击判定
   取 ctx.currentTime，减掉 ctx.outputLatency || baseLatency
   与最近拍点比较，命中窗口 beat × 0.24
```

**纪律**：排程和判定都必须用 `ctx.currentTime`，不能用 `setTimeout` + `performance.now()` 混用——两个时钟不同源，误差会直接进判定结果。

### 7.5 曲谱链路

```
磁盘 scores/{guitar,jianpu}/*.png
   │ main.js 启动 ensureScoreDirs，读取 index.json 并扫描目录补漏
   ▼
GET /api/scores  （桌面走 app://local/api/scores，手机走 http://ip:7788/api/scores）
   ▼
scores.js renderScores → 缩略图网格
   │ 点开
   ▼
viewer：缩放 / 拖动 / 自动滚（rAF）/ 窗口置顶（IPC）
```

导入时主进程把文件复制进曲谱目录并更新 `index.json`，不改动用户原文件。

### 7.6 试听（可暂停）

```
jianpu-parse.parseJianpu(text)          → 乐谱模型（音高 / 拍数 / 起点 / 连音标记）
score-play.buildDemoEvents(model, {bpm, shift})
   → { events: [{ i, midi, t0, dur, vel, tieCount }], total }   纯数据，可单测

播放：按 seek 把剩余事件排进 ctx，句柄存 demo.nodes
暂停：seek += ctx.currentTime - startedAt，再 stop() 掉所有 osc
继续：从新 seek 重排，落在音中间只放后半截
进度：rAF 读真实 ctx.currentTime
高亮：`tieCount` 个被连进来的格子一起亮
```

没有用 `ctx.suspend()`：麦克风和发声共用一个 `AudioContext`，suspend 会把拾音一起冻住，恢复后音高帧时间戳与实际错位。

### 7.7 录音：采集 → 回放 → 缓存/文件

```
麦克风流（Tuner.stream，与音高检测同一路）
   │ take-recorder：MediaRecorder 开录
   ▼
Blob（webm/opus，约 30KB/s）
   │ melody.js 在判定之后交给 takePanel.set()（顺序不能反，见下）
   ├──► take-player：load(blob) → 整段回放 / 点某个音只放一段
   ├──► take-store.addTake()：元数据进 meta store，Blob 进 blobs store（上限 50 条）
   └──► IPC rec:save：主进程弹保存对话框，写 .webm

每录一段自动 addTake，不需要用户点保存；列表在进页面时拉一次（takePanel.refresh → listTakes）
删除：一条记录连 meta 带 blob 一起删；已导出到磁盘的文件不动（那是用户的文件）
```

**判定先于入库**：`takePanel.set()` 入库时会通过 `meta()` 回调读 `melody.js` 里的 `lastResult.summary`。所以 `analyzeFree` 必须在 `set()` 之前跑完，否则这条录音存进去的会是上一次的判定结果（第一条则是 null）。

**判定和录音互不依赖**：判定失败（例如只唱了半句、切不出音）时报告区隐藏，但录音面板仍然出现，用户照样能听、能存。这是把回放条从报告块里搬出来的原因。

### 7.8 我的谱：存 → 召回

```
【存】
唱谱页「存入我的谱」
  ├─ findByText(当前文本) 命中 → toast 提示已存过，不重复存
  ├─ fromId 有值（这张谱是从库里载入的）→ askConfirm「更新原来那张 / 另存一张」
  ├─ askText 问名字（预填「原名字 改」或「1212 手写谱」）
  └─ add() → localStorage 一个数组 → dispatch scorelib:changed

库页「＋ 把当前草稿存进来」
  └─ 读 localStorage 的 eartrainer.melody.text / .bpm，其余同上

【召回】
库页「载入唱谱」
  ├─ dispatch scorelib:load（同步，唱谱页当场接住）
  │    └─ melody.adoptDraft：写 textarea → 立刻落盘草稿 → doParse() → 记住 fromId
  └─ goTab("melody") 再切页面（顺序反了会让 onEnter 先跑、看到的还是旧谱）

【试听】
库页「▶」
  └─ parseJianpu → suggestShift → buildDemoEvents → piano.voiceAt 一次性排程
     播放中按钮变「■」，播完自动复位；不做暂停（回放/暂停是唱谱页的事）
```

**先 dispatch 再切页**：`goTab` 会触发 `melody.onEnter()`，而 `onEnter` 只在
`score` 为空时才解析。所以必须先让 `adoptDraft` 把谱子和 `score` 准备好，切过去
时 `onEnter` 只做收尾。

**覆盖时的名字不只是「改内容」**：`overwrite()` 保留 id 和名字，只换文本与速度，
所以库里那条的历史位置和日后引用都不断。

---

## 8. 状态与时间基准

### 8.1 状态放在哪

| 类型 | 例子 | 位置 | 理由 |
|---|---|---|---|
| 全局单例 | `tuner` `piano` `mic` `live` | `shared.js` | 全应用只能有一份 |
| 模块私有 | `singState` `intQuiz` `scoreState` `session` | 各模块内部 | 外部不需要知道 |
| 视图状态 | 当前 tab、播放高亮、进度条宽度 | DOM（class / style） | 状态少，直接读 DOM 比维护影子副本简单 |
| 持久化 | 今日统计、节奏型、窗口位置、曲谱索引 | localStorage / JSON | 见第 9 节 |

### 8.2 显式化的两处会话

**唱谱的试听会话**（`melody.js`）：

```js
demo = {
  key,          // 谱子 + BPM + 移调，变了就重建
  events,       // buildDemoEvents 的结果
  total,        // 总时长（秒）
  seek,         // 当前播放位置
  playing,      // 是否正在放
  startedAt,    // 本段开始时的 ctx.currentTime
  nodes,        // 已排程的 osc 句柄，暂停时全停
  raf,          // 进度刷新
  lastHi,       // 上一次高亮的下标，避免重复写 DOM
}
```

一个对象装完所有播放状态，不再散落成 `isPlaying` / `isPaused` / `elapsed` 三个变量——那会允许「既在放又暂停」这种非法组合。

**节奏的会话**（`rhythm.js`）：

```js
session = {
  kind,         // "tap" | "metro"
  notes,        // 每小节的 [{ at, dur, rest }]
  onsets,       // 每小节的拍点位置
  bars, beat,   // 小节数、单拍秒数
  tDemo,        // 示范起始的 ctx 时间
  hits,         // 命中记录
  done,
}
```

阶段由 `session` 字段与时间差推导（`phaseInfo`），不另设状态机变量。

### 8.3 时间基准

| 用途 | 用什么 | 为什么 |
|---|---|---|
| 采集、UI 刷新、限流 | `performance.now()` | 与音高帧到达时刻同源 |
| 音符排程、节奏判定 | `ctx.currentTime` | 音频硬件时钟，不受主线程卡顿影响 |
| 录音回放定位 | `HTMLAudioElement.currentTime` | 录的是独立 webm，与 ctx 时间轴无关 |
| 唱谱试听进度 | `ctx.currentTime` | 定时器在后台标签页会被降频 |

---

## 9. 存储

| 数据 | 位置 | 生命周期 |
|---|---|---|
| 曲谱图片 + `index.json` | 开发：`<项目>/scores/`；打包：`%APPDATA%\EarTrainer\scores\` | 用户删除前一直在 |
| 窗口位置与大小 | `%APPDATA%\EarTrainer\window-state.json` | 每次移动/缩放写入 |
| 今日统计 | `localStorage: st-stats-v1` | 按日期自动作废 |
| 自定义节奏型 | `localStorage: eartrainer.rhythm.text` | 长期 |
| 节奏难度 | `localStorage: eartrainer.rhythm.level` | 长期 |
| 唱谱草稿（只有一份） | `localStorage: eartrainer.melody.text` + `.bpm` | 停手 300ms 落盘；下次启动 `readDraft()` 读回 |
| 我的谱（多份） | `localStorage: eartrainer.scorelib`（一个 JSON 数组） | 手动「存入」才写；上限 200 条，满了拒绝新增而不是静默删 |
| 当前录音 | 内存（Blob） | 换谱 / 重新录制 / 删除即从面板上摘掉 |
| 录过的音 | IndexedDB `eartrainer-takes`（meta + blobs 两个 store） | 每录一段自动写入，上限 50 条，超出删最旧；可在列表里改名、导出、删 |

**打包后曲谱路径必须走到 userData**：`__dirname` 在 asar 内部是只读的，`mkdirSync` 会抛 `EROFS`。这个错误只在打包后出现，开发环境测不到。

---

## 10. 运行、构建与发布

| 命令 | 作用 |
|---|---|
| `npm install` | 装开发依赖（只有 electron 和 electron-builder） |
| `npm start` | 启动应用 |
| `npm run dist` | 打 Windows portable exe |
| `npm run test:pitch` | 音高检测精度 |
| `npm run test:melody` | 简谱解析 / 移调 / 试听时间轴，61 项 |
| `npm run test:free` | 切音 / 对齐 / 定调，41 项 |
| `npm run test:play` | 连音符合并 / 力度分档，40 项 |
| `npm run test:rhythm` | 节奏型解析，106 项 |

打包配置在 `package.json` 的 `build` 字段：

- `target: portable` —— 单文件、自解压、不写注册表
- `files` 白名单只含 `main.js`、`preload.js`、`renderer/**`、图标、`package.json`；测试、曲谱、启动脚本不进包
- `asar: true`
- 未配置签名证书，首次运行会有 SmartScreen 提示

产物结构：`dist/win-unpacked/`（解压后的目录，可删）+ `dist/EarTrainer-0.1.0-portable.exe`（约 106MB）。

---

## 11. 测试策略

| 文件 | 覆盖 | 项数 | 跑法 |
|---|---|---|---|
| `test/pitch-accuracy.mjs` | YIN 在合成正弦波上的频率误差（C2–A5） | 全音域扫描 | `npm run test:pitch` |
| `test/melody-core.test.mjs` | 简谱解析、八度/升降号、附点延长、移调、试听时间轴 | 61 | `npm run test:melody` |
| `test/melody-free.test.mjs` | 切音、对齐、定调、漏唱、多唱、只唱半句、低八度误判 | 41 | `npm run test:free` |
| `test/score-play.test.mjs` | 连音符合并与跨小节、错连警告、力度分档、切分不压正拍、事件时间轴与移调 | 40 | `npm run test:play` |
| `test/rhythm-core.test.mjs` | 时值换算、休止与延长、三连音、拍数校验、错误文案、难度库 | 106 | `npm run test:rhythm` |
| `test/score-lib.test.mjs` | 我的谱的存取、重名编号、覆盖不多出一条、查重、坏数据、容量上限 | 51 | `npm run test:lib` |

**测试的边界划在「纯逻辑」和「UI」之间**：

- 判定规则、解析、时间轴换算 → 全部进 L1 纯逻辑层，node 直跑，不依赖 Electron
- UI 交互（画布绘制、按钮状态、录制流程）→ 没有自动化测试，改动后起真窗口手工点八个 tab

第二条不是偷懒。给画布和麦克风写 UI 测试要引 Playwright + 伪造音频设备，维护成本高于收益；实际做法是改完用 CDP 驱动真窗口跑一遍关键路径（见 DEVELOPMENT.md 调试备忘）。

新增测试的方式：在 `test/` 加 `xxx.test.mjs`，从 `renderer/xxx-core.js` import 纯函数，自带 `eq/ok` 计数，末尾打印「通过 N 项，失败 M 项」并在失败时 `process.exitCode = 1`，然后加一条 npm script。

---

## 12. 怎么加一个新的练习模块

以「音阶模唱」为例：

1. **先定判定逻辑**。如果涉及数值比较、序列处理，写成 `renderer/scale-core.js` 纯函数，并配 `test/scale-core.test.mjs`。能 node 跑通再动界面。
2. **再写模块** `renderer/scale.js`，导出工厂函数：

   ```js
   export function initScale({ piano, tuner, toast, getMicOn }) {
     // 注册按钮
     return { onEnter, onLeave };
   }
   ```

   共享的东西从 `shared.js` 取，**不要 import 其他练习模块**。

3. **加界面**：`index.html` 里加一个 `section.tab#tab-scale`，导航加 `button.nav-item[data-tab="scale"]`。
4. **接进外壳**：`app.js` 里 `initScale(...)`，在 tab 切换处加 `onEnter` / `onLeave`。
5. **处理设备状态**：需要麦克风就在 `onEnter` 和麦克风开关回调里更新按钮可用性。
6. **手机端降级**：如果依赖麦克风或 IPC，在 `app.js` 的 `if (!isDesktop)` 块里隐藏入口。
7. **验证**：跑六组测试 + 起真窗口点一遍新 tab，切走再切回，看声音有没有停。

**要跳 tab 就用 `switchTab(name)`**，别去模拟点击导航按钮。`switchTab` 已经统一处理了
「离开上一页要停声音」和「进入这一页要初始化」，绕过它就会漏掉其中一半。

---

## 13. 设计约束与已知限制

| 约束 | 原因 | 能不能解 |
|---|---|---|
| 只检测单音 | YIN 估的是基频，和弦/复音下无意义 | 要复音得换算法（如多基频估计），工程量大 |
| 手机端没有麦克风模块 | http 页面不是 secure context，`getUserMedia` 不可用 | 上 HTTPS（自签证书或内网证书） |
| 唱谱不判节奏 | 判定只看音高序列，抢拍拖拍都不影响 | 有意为之，节奏归节奏模块 |
| 试听与录制不能同时 | 发声期间 `Tuner.gate()` 屏蔽拾音 | 加「戴耳机」开关，让扬声器静音只走耳机 |
| 节奏只支持 4/4 | 拍点行、绘制、预备拍、判定窗口都按 4 拍写死 | 需要改成按拍号参数化 |
| 唱谱音符要手工输入 | 没做图片谱 OCR | 需要接入谱面识别 |
| 我的谱只在本机 | 存在 `localStorage`，按 `userData` 隔离 | 要跨机器就导出文本；也能改成落盘到 `%APPDATA%` |
| 只打包过 Windows x64 | 未在 Mac / Linux 上验证 | electron-builder 支持，但音频与协议行为要重测 |
| 没有代码签名 | 证书成本 | 购买证书后配 `win.certificateFile` |

---

## 附录：术语

| 词 | 含义 |
|---|---|
| 音分（cent） | 半音的 1/100，用于表示音高偏差 |
| 移调（shift） | 整段旋律升降若干半音，单位是半音 |
| 切音（segment） | 从连续音高曲线里切出「一个音」的起止 |
| 对齐（align） | 把唱出来的音序列映射到谱面音序列，允许漏唱/多唱 |
| 定调（shiftKey） | 估计用户实际唱在哪个调上，用于计算逐音偏差 |
| gate | 发声期间屏蔽麦克风的一段时间窗，防止串音 |
| 八度折叠 | 把跨八度的偏差折回最近的同音，避免把「低八度」判成「差 1200 音分」 |
