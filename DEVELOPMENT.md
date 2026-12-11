# 开发说明

面向要改这份代码的人。使用说明见 [README.md](README.md)。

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
  app.js                 全部交互逻辑
  audio-engine.js        Tuner 采集 + Piano 合成
  pitch-worklet.js       AudioWorklet，YIN 音高检测
  theory.js              音名 / 频率 / 音分换算
  rhythm.js              节奏谱渲染 + 音频调度 + 敲击判定
  melody-core.js         唱谱评测的纯逻辑：简谱解析 / 移调 / 对齐判定
  melody.js              唱谱评测的界面与录制
  float.html/js/css      桌面悬浮窗
test/pitch-accuracy.mjs  音高检测精度自测
test/melody-core.test.mjs 简谱解析与判定自测
assets/icon.png          托盘 / 窗口图标
assets/icon.ico          快捷方式 / 安装包图标
scores/                  曲谱数据（gitignore，运行时自动创建）
dist/                    打包产物（gitignore）
启动视唱练耳.cmd          启动脚本
```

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
```

## 时钟与调度

节奏模块最容易出的 bug 是用 `setTimeout` 排程、用 `performance.now()` 判定，两边不同源，误差会叠加到判定结果上。

这里统一用 WebAudio 时钟：

- 排程：150ms lookahead 循环，在 `ctx.currentTime + 0.15` 之前把待发音符挂到音频图上
- 判定：敲击时刻同样取 `ctx.currentTime`
- 补偿：视觉与判定的参考点减 `ctx.outputLatency || ctx.baseLatency`，避免声卡缓冲造成系统性拖拍

命中窗口在 `rhythm.js` 里是 `s.beat * 0.24`。

## 唱谱评测的判定逻辑

这个模块要回答的问题不是「唱得准不准」，而是「降调之后相对关系还在不在」。所以它比音准表多两步。

### 1. 对齐：按时间窗切，不做事后匹配

录音存的是 `{ t, freq }` 序列。每个音符按 `start × spb` 到 `(start + beats) × spb` 切一个窗口，取窗口内音高的中位数。

为什么用中位数而不是平均：一个音里总有起音的滑、换气的抖、收尾的下掉，平均值会被这些边角拖走。每个窗口首尾再各收 20%，窗口窄于 120ms 时不收边，否则一帧都取不到。

不做 DTW。前提是录制前先放参考旋律让人听熟、再给四拍预备、正式段只跟高亮唱。时间轴由 BPM 决定，音符位置已知，不需要事后搜索对齐。代价是不能自由速度清唱。

### 2. 定调：全局中位数，不是看第一个音

拿第一个音当基准不可靠：可能是弱起、可能前面有休止、起音最容易带滑音。改成对全部有效音的 `实际 − 目标` 取中位数，再四舍五入到整半音：

```
shiftReal = median(实际音高 − 谱子音高)
shiftKey  = round(shiftReal)
```

`shiftKey` 就是你实际唱的调相对谱子的偏移，报告里「你唱的是降 N 个半音的调」就是它。`shiftReal − shiftKey` 的残余部分不计入偏差——那是整体唱高了或唱低了，不是每个音各自跑调。

### 3. 八度折叠：只在单音上做，绝不在音程上做

YIN 在人声上会把音判低一个八度，换声区、气声尤其明显。不处理的话报告上会出现「差 1200 音分」这种数字。

处理方式：每个音先对齐到「离目标最近的那个八度」，存成 `aligned`，逐音偏差由它算。

**音程检查用的是两个 `aligned` 之差，中间不再折叠。** 这一条是踩过的坑：旋律里 `1 → 6` 是 9 个半音，如果对音程结果再做一次折叠，9 会被折成 −3，判成「少走了三个半音」，结论完全反掉。折叠只能作用于单音相对目标的偏差，不能作用于音与音之间的距离。

### 4. 两个指标分开报

- **音准**：每个音相对 `shiftKey` 对齐后的偏差，25 / 50 音分两档
- **音程**：相邻两个有效音之间走了几个半音，和谱子对比，允许 0.5 半音误差

分开的原因：整首歌统一高了 30 音分但音程全对，说明唱的是同一个调，只是没咬住音准线；音程错了才是真的跑调。混成一个分数会分不清这两种情况。

### 5. 录制三段式，以及为什么不能边听边唱

`Piano.tone()` 每次发声都会调 `Tuner.gate()` 屏蔽拾音，防止外放的琴声被当成你唱的音。所以参考旋律和录制不能同时进行——边听边唱时麦克风正好被屏蔽，录到的全是空的。

流程改成：试听（麦克风被 gate，正常）→ 四拍节拍器 → 正式录制（节拍器静音，只跟界面高亮）。

正式段的节拍器必须静音。节拍器走的是裸 oscillator，不经过 `gate()`，响了就会被麦克风收进去，YIN 会把它当成人声。

### 6. `n.i` 是界面和分析之间的唯一纽带

`parseJianpu` 给每个音写上它在数组里的下标 `n.i`（包含休止符）。界面用它做 `data-i`，分析结果用它指回格子。

这个字段一开始漏了，表现是「判定算对了，但音符格子一个都不变色」——因为 `s.note.i` 是 `undefined`，查不到元素。

## 数据存储

| 数据 | 开发环境 | 打包后 |
|---|---|---|
| 曲谱图片 + `index.json` | `__dirname/scores/` | `app.getPath("userData")/scores/` |
| 窗口状态 | `userData/window-state.json` | 同左 |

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

**打包产物不要提交**

`dist/` 和 `*.exe` 已在 `.gitignore` 里。分发走 GitHub Releases。

## 已知限制

- 只支持单音。YIN 做单音基频估计，和弦、复音、多人同时说话时结果无效
- 唱谱评测要求先听一遍再跟拍唱，不支持自由速度清唱（没做 DTW）
- 唱谱评测的音符要手工输入，图片谱不能自动识别
- 手机端没有麦克风模块，也不能导入曲谱
- 只打过 Windows x64 包，Mac / Linux 未验证
- 没有代码签名
