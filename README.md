# st-eartrainer · 视唱练耳

一个本地运行的实时音高检测与听音训练工具。弹一个音、跟着唱，实时看到偏了多少音分。

技术栈：**Electron 45 + 原生 JS + AudioWorklet + Canvas**，渲染层无框架、无构建步骤。

## 功能

| 模块 | 做什么 |
|---|---|
| 音准表 | 实时音高 + 音分偏差 + 走势波形 |
| 跟唱模唱 | 给参考音 → 唱 → 判通过/不通过，三档提示难度 |
| 音高听写 | 听音选音名，可挂中央 C 作锚点 |
| 音程 | 比较大小（含"一样大"）/ 听辨音程 |
| 节奏 | 节奏谱渲染 + 跟打判定 + 节拍器 |
| 曲谱 | 吉他谱/简谱图片管理，支持自动滚动与窗口置顶 |

桌面端额外有一个置顶悬浮窗，手机可通过局域网访问同一份界面。

## 快速开始

```bash
git clone https://github.com/blazing-colours/singing.git
cd singing
npm install
npm start
```

仓库里的 `.npmrc` 已配好国内镜像（npmmirror），`electron` 二进制不会卡在下载上。在其他网络环境下可删掉该文件。

Windows 上也可以直接双击 `启动视唱练耳.cmd`。

## 打包

```bash
npm run dist        # → dist/EarTrainer-0.1.0-portable.exe
```

`electron-builder` 配的是 `portable` target：单文件、自解压、不写注册表。产物约 106MB（整个 Electron 运行时）。

**未做代码签名**，所以产物在别人的 Windows 上会触发 SmartScreen「已保护你的电脑」。这是预期行为，不是打包出错。分发时需要告知用户点「更多信息 → 仍要运行」。

## 架构

```
main.js ─┬─ BrowserWindow ×2（主界面 / 悬浮窗）
         ├─ Tray + 自定义标题栏按钮（frame:false + thickFrame:true）
         ├─ 自定义 app:// 协议（读 renderer/）
         ├─ HTTP 静态服务 :7788 + /api/scores（给手机用）
         └─ IPC（窗口控制、置顶、曲谱 CRUD）

renderer/ ── 同一份代码，桌面与手机共用
  ├─ audio-engine.js   Tuner（采集）/ Piano（合成发声）
  ├─ pitch-worklet.js  AudioWorklet，YIN 音高检测
  ├─ theory.js         音名 / 频率 / 音分换算
  ├─ rhythm.js         节奏谱渲染、精确调度、敲击判定
  ├─ app.js            全部交互逻辑
  └─ float.*           悬浮窗（独立窗口，独立页面）
```

渲染进程之间不共享状态：主界面通过 IPC 把音高数据推给主进程，主进程再转发给悬浮窗。

## 三个关键设计决策

这几处是非显然的选择，改之前先看理由。

### 1. 用自定义 `app://` 协议，不用 `file://`

渲染层是原生 ES module，还用了 AudioWorklet。`file://` 下这两个都受 CORS 限制，加载即失败。同时 `file://` **不是 secure context**，`getUserMedia` 直接被拒。

所以主进程注册了 `app` 协议：

```js
protocol.registerSchemesAsPrivileged([{
  scheme: "app",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);
```

页面地址因此是 `app://local/index.html`。改协议的 privileges 之前，先确认 ES module、Worklet、麦克风三件事都还活着。

### 2. 禁用硬件加速

```js
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
```

界面是纯 2D + 音频渲染，GPU 没有收益。而透明窗口 + 某些 Windows 显卡驱动组合会出黑屏、闪烁、GPU 进程崩溃。稳定性优先。

### 3. 渲染层无构建步骤

没有 webpack/vite，`index.html` 直接 `<script type="module">` 引源码。改完刷新即可，调试链路最短。代价是没有 tree-shaking、不能写 TS —— 对这个体量是划算的。

## 音高检测

`renderer/pitch-worklet.js`，跑在 AudioWorklet 线程，不占主线程。

算法是 **YIN**（差分函数 → 累积均值归一化 → 绝对阈值 → 抛物线插值）。

| 常量 | 值 | 含义 |
|---|---|---|
| `DOWN_FACTOR` | 3 | 48kHz → 16kHz 降采样 |
| `DEC_FRAME` | 1024 | 分析窗长（64ms @16k） |
| `HOP` | 128 | 推进量（约 8ms @16k） |
| `MIN_TAU` / `MAX_TAU` | 11 / 400 | 检测范围约 40–1450Hz |
| `THRESHOLD` | 0.15 | YIN 绝对阈值，越小越严格 |
| `SILENCE_RMS` | 0.004 | 低于此值判为静音 |

**为什么要降采样**：YIN 的差分是 O(N·W)，48kHz 下每帧运算量过大。降到 16kHz 后压到每帧二十万次量级，CPU 约 5%。

**为什么还要二级精修**：16kHz 下高频端（>600Hz）一个周期只剩十几个采样点，抛物线插值的余量不够，误差会到几个音分。所以粗估出周期后，用**原始 48kHz 信号**在 ±8 个采样点内再算一遍（`REFINE_W = 640`, `REFINE_MAX_TAU = 1300`），把误差压回 1 音分内。

每帧输出：

```js
{ freq, clarity, rms }   // freq === 0 表示本帧无可信音高
```

精度自测（合成正弦波，C2–A5 全音域误差 < 0.1 音分）：

```bash
npm run test:pitch
```

## 时钟与调度

节奏模块最容易出的 bug 是「用 `setTimeout` 排程、用 `performance.now()` 判定」，两边不同源，误差会叠加到自己身上。

这里统一用 **WebAudio 时钟**（`ctx.currentTime`）：

- 排程：150ms lookahead 循环，在 `ctx.currentTime + 0.15` 之前把所有待发音符挂到音频图上
- 判定：敲击时刻同样取 `ctx.currentTime`，与排程同一时钟
- 补偿：视觉与判定的参考点减 `ctx.outputLatency || ctx.baseLatency`，避免声卡缓冲导致系统性「拖拍」

命中窗口 ±0.24 拍（约 1/4 拍）。结算输出的「抢 / 拖」是相对偏差的均值符号，比平均偏差更能暴露习惯性毛病。

## 数据存储

| 数据 | 开发环境 | 打包后 |
|---|---|---|
| 曲谱图片 + `index.json` | `__dirname/scores/` | `app.getPath("userData")/scores/` |
| 窗口状态 | `userData/window-state.json` | 同左 |

**曲谱路径这条分支不能删。** 打包后 `__dirname` 指向 `app.asar` 内部，是只读的，`fs.mkdirSync` 会抛 `EROFS`，整个曲谱功能失效。而开发时 `__dirname` 就是项目根目录、可写，所以这个 bug 只在打包后暴露。

```js
const SCORES = app.isPackaged
  ? path.join(app.getPath("userData"), "scores")
  : path.join(__dirname, "scores");
```

`productName` 决定 userData 目录名（`%APPDATA%\EarTrainer`）。注意生效的是 `package.json` **顶层**的 `productName`，`build.productName` 不参与 —— 只写后者的话目录会变成 `st-eartrainer`。

其他 `__dirname` 引用（`renderer/`、`preload.js`、`assets/`）都是只读资源，asar 内部读取正常，不需要改。

## 局域网与移动端

主进程在 7788 端口起静态服务，同一 WiFi 下手机访问 `http://<电脑IP>:7788`，加载的是**同一份 renderer**。

能力降级不看 UA，看 preload 是否注入：

```js
const isDesktop = !!(window.desktop && window.desktop.isDesktop);
```

手机浏览器里没有 preload，`isDesktop` 为 false，于是隐藏依赖麦克风的模块（音准表、跟唱）和所有 IPC 相关功能（曲谱导入、窗口置顶）。

**这是硬约束，不是懒**：http 页面不是 secure context，`getUserMedia` 在手机浏览器里直接不可用。要开这两个模块，必须上 HTTPS。

手机端首次访问需要放行 Windows 防火墙的 7788 端口，且每次运行只弹一次提示 —— 用户手滑点了取消，后续会一直连不上。

## 目录

```
main.js                  主进程：窗口 / 托盘 / IPC / app:// 协议 / 局域网服务
preload.js               仅暴露 window.desktop
renderer/
  index.html  styles.css 主界面
  app.js                 全部交互逻辑（约 1000 行）
  audio-engine.js        Tuner 采集 + Piano 合成
  pitch-worklet.js       YIN 音高检测
  theory.js              乐理换算
  rhythm.js              节奏谱 + 调度 + 判定
  float.html/js/css      桌面悬浮窗
test/pitch-accuracy.mjs  算法精度自测
assets/icon.png          托盘 / 窗口图标
assets/icon.ico          快捷方式 / 安装包图标
scores/                  曲谱数据（gitignore，运行时自动创建）
dist/                    打包产物（gitignore）
启动视唱练耳.cmd          Windows 启动脚本（GBK 编码）
```

## 已知限制

- **只测单音**。YIN 是单音基频估计，对和弦、复音、多人同时说话无效。这是算法本身的边界，不是参数没调好。
- **只打了 Windows x64 包**。Mac/Linux 需在对应平台执行 `npx electron-builder --mac|--linux`，未验证。
- **无代码签名**，分发会被 SmartScreen 拦一次。
- **手机端不能导入曲谱**，只能看。导入走 IPC，手机没有 preload。
- **手机端无麦克风模块**，原因见上（非 secure context）。
- 放音期间会自动屏蔽拾音，但外放音量过大 + 房间混响长时仍可能串音到检测里。戴耳机可规避。

## License

MIT
