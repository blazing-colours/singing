const { app, BrowserWindow, ipcMain, screen, session, shell, protocol, Menu, Tray, nativeImage, dialog, clipboard } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");

// 纯 2D 界面 + 音频，硬件加速没有收益；关掉可以避免各种显卡驱动导致的
// 透明窗口黑屏 / 闪烁 / GPU 进程崩溃，稳定性优先。
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-compositing");
app.disableHardwareAcceleration();

// 自定义协议：file:// 下 ES module / AudioWorklet 会被 CORS 拦，换成 app:// 就没有这个问题，
// 同时它是 secure context，getUserMedia 才可用。
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

const RENDERER = path.join(__dirname, "renderer");
const STATE_FILE = () => path.join(app.getPath("userData"), "window-state.json");

/* ---------------- 曲谱库 ---------------- */

// 开发时曲谱放在程序目录下，跟文件夹一起走（版本控制 / 整个目录拷走都不会丢）。
// 打包后 __dirname 指向 app.asar 内部，是只读的，mkdirSync 会直接抛 EROFS，
// 所以必须换到用户数据目录（%APPDATA%\<productName>\scores），那里可写、卸载也不清空。
const SCORES = app.isPackaged
  ? path.join(app.getPath("userData"), "scores")
  : path.join(__dirname, "scores");
const SCORE_CATS = ["guitar", "jianpu"];
const SCORE_INDEX = path.join(SCORES, "index.json");
const IMG_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

function ensureScoreDirs() {
  for (const c of SCORE_CATS) {
    fs.mkdirSync(path.join(SCORES, c), { recursive: true });
  }
}

function readScoreIndex() {
  const out = { guitar: [], jianpu: [] };
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(SCORE_INDEX, "utf8"));
  } catch {
    saved = {};
  }

  for (const cat of SCORE_CATS) {
    const items = Array.isArray(saved[cat]) ? saved[cat].slice() : [];
    const seen = new Set(items.map((x) => x.file));

    // 用户直接往 scores/guitar、scores/jianpu 里丢图片时，也要能显示出来
    let files = [];
    try {
      files = fs.readdirSync(path.join(SCORES, cat));
    } catch {
      files = [];
    }
    for (const f of files) {
      if (!IMG_EXT.has(path.extname(f).toLowerCase()) || seen.has(f)) continue;
      items.push({
        id: `f:${f}`,
        name: path.basename(f, path.extname(f)),
        file: f,
        addedAt: 0,
      });
    }
    out[cat] = items;
  }
  return out;
}

function writeScoreIndex(d) {
  ensureScoreDirs();
  fs.writeFileSync(SCORE_INDEX, JSON.stringify(d, null, 2), "utf8");
}

let mainWin = null;
let floatWin = null;
let tray = null;
let lanServer = null;
let quitting = false;

function showMain() {
  if (!mainWin) return createMainWindow();
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function showFloat() {
  if (!floatWin) return createFloatWindow();
  floatWin.showInactive();
}

/* ---------------- 窗口状态持久化 ---------------- */

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE(), "utf8"));
  } catch {
    return {};
  }
}

function saveState(patch) {
  let s = loadState();
  s = { ...s, ...patch };
  try {
    fs.writeFileSync(STATE_FILE(), JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

function registerAppProtocol() {
  protocol.handle("app", async (request) => {
    let { pathname } = new URL(request.url);
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const clean = decodeURIComponent(pathname);

    // 曲谱索引
    if (clean === "/api/scores") {
      return new Response(JSON.stringify(readScoreIndex()), {
        headers: { "Content-Type": MIME[".json"] },
      });
    }

    // 曲谱图片
    if (clean.startsWith("/scores/")) {
      const p = resolveIn(SCORES, clean.slice("/scores/".length));
      if (!p) return new Response("forbidden", { status: 403 });
      try {
        const data = await fs.promises.readFile(p);
        return new Response(data, {
          headers: { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" },
        });
      } catch {
        return new Response("not found", { status: 404 });
      }
    }

    const filePath = resolveIn(RENDERER, clean);
    if (!filePath) {
      return new Response("forbidden", { status: 403 });
    }
    try {
      const data = await fs.promises.readFile(filePath);
      return new Response(data, {
        headers: { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" },
      });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });
}

/* ---------------- 局域网静态服务（手机端练习） ---------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

/** 把 URL 路径解析成磁盘文件；越界返回 null */
function resolveIn(root, relPath) {
  const p = path.normalize(path.join(root, relPath));
  if (p !== root && !p.startsWith(root + path.sep)) return null;
  return p;
}

function startLanServer(port = 7788) {
  if (lanServer) return;
  lanServer = http.createServer((req, res) => {
    let urlPath = decodeURIComponent(req.url.split("?")[0]);

    if (urlPath === "/api/scores") {
      res.writeHead(200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
      return res.end(JSON.stringify(readScoreIndex()));
    }

    if (urlPath.startsWith("/scores/")) {
      const p = resolveIn(SCORES, urlPath.slice("/scores/".length));
      if (!p) {
        res.writeHead(403);
        return res.end("forbidden");
      }
      fs.readFile(p, (err, data) => {
        if (err) {
          res.writeHead(404);
          return res.end("not found");
        }
        res.writeHead(200, { "Content-Type": MIME[path.extname(p)] || "application/octet-stream" });
        res.end(data);
      });
      return;
    }

    if (urlPath === "/") urlPath = "/index.html";
    const filePath = resolveIn(RENDERER, urlPath);
    if (!filePath) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end("not found");
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
      res.end(data);
    });
  });
  lanServer.on("error", () => {});
  lanServer.listen(port, "0.0.0.0");
}

function lanUrls() {
  const os = require("os");
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) out.push(`http://${net.address}:7788`);
    }
  }
  return out;
}

/* ---------------- 悬浮窗 ---------------- */

function createFloatWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 232;
  const H = 116;
  const s = loadState();
  let x = s.floatX;
  let y = s.floatY;
  if (typeof x !== "number" || typeof y !== "number") {
    x = workArea.x + workArea.width - W - 24;
    y = workArea.y + 24;
  }

  floatWin = new BrowserWindow({
    width: W,
    height: H,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  // screen-saver 层级：能压在大部分全屏/置顶窗口之上
  floatWin.setAlwaysOnTop(true, "screen-saver");
  floatWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  floatWin.loadURL("app://local/float.html");

  floatWin.webContents.on("context-menu", () => {
    Menu.buildFromTemplate([
      { label: "打开主界面", click: showMain },
      { label: "隐藏悬浮窗", click: () => floatWin && floatWin.hide() },
      { type: "separator" },
      { label: "退出视唱练耳", click: () => { quitting = true; app.quit(); } },
    ]).popup({ window: floatWin });
  });

  floatWin.on("moved", () => {
    if (!floatWin) return;
    const [fx, fy] = floatWin.getPosition();
    saveState({ floatX: fx, floatY: fy });
  });

  floatWin.on("closed", () => {
    floatWin = null;
  });
}

/* ---------------- 主窗口 ---------------- */

function createMainWindow() {
  const s = loadState();

  mainWin = new BrowserWindow({
    width: s.width || 1180,
    height: s.height || 800,
    x: s.x,
    y: s.y,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: "#0e0f14",
    show: false,
    icon: path.join(__dirname, "assets", "icon.png"),
    // 自绘窗口按钮：titleBarOverlay 在部分版本/显卡组合下不渲染系统按钮，
    // 会出现"窗口关不掉"的严重问题，这里不依赖它。
    frame: false,
    thickFrame: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWin.loadURL("app://local/index.html");

  mainWin.once("ready-to-show", () => mainWin.show());

  const persist = () => {
    if (!mainWin) return;
    const b = mainWin.getBounds();
    saveState(b);
  };
  mainWin.on("resized", persist);
  mainWin.on("moved", persist);

  // 关闭 = 隐藏到悬浮窗，不退出程序
  mainWin.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWin.hide();
    }
  });

  mainWin.on("closed", () => {
    mainWin = null;
  });
}

/* ---------------- 生命周期 ---------------- */

app.whenReady().then(() => {
  registerAppProtocol();
  ensureScoreDirs();

  // 麦克风权限：只允许 media
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    if (permission === "media" || permission === "audioCapture") return callback(true);
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => {
    return permission === "media" || permission === "audioCapture";
  });

  createTray();
  createMainWindow();
  createFloatWindow();
  startLanServer(7788);

  app.on("activate", () => {
    if (mainWin) {
      mainWin.show();
      mainWin.focus();
    }
  });
});

app.on("window-all-closed", () => {
  // 让程序常驻（悬浮窗可能还活着）
  if (process.platform !== "darwin" && quitting) app.quit();
});

function createTray() {
  const iconPath = path.join(__dirname, "assets", "icon.png");
  try {
    const img = nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 });
    tray = new Tray(img);
    tray.setToolTip("视唱练耳 · 音准训练");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开主界面", click: showMain },
        { label: "显示 / 隐藏悬浮窗", click: () => {
            if (!floatWin) return createFloatWindow();
            if (floatWin.isVisible()) floatWin.hide();
            else floatWin.showInactive();
          } },
        { type: "separator" },
        { label: "退出", click: () => { quitting = true; app.quit(); } },
      ])
    );
    tray.on("click", showMain);
  } catch (e) {
    // 托盘不是必需的，失败就算了
  }
}

/* ---------------- IPC ---------------- */

// 主窗口 -> 悬浮窗：音高数据转发
ipcMain.on("pitch:data", (e, data) => {
  if (floatWin && !floatWin.isDestroyed()) {
    floatWin.webContents.send("pitch:data", data);
  }
});

ipcMain.handle("app:info", () => ({
  lanUrls: lanUrls(),
  version: app.getVersion(),
}));

ipcMain.on("float:toggle", () => {
  if (!floatWin) return createFloatWindow();
  if (floatWin.isVisible()) floatWin.hide();
  else floatWin.showInactive();
});

ipcMain.on("app:show", showMain);

ipcMain.on("app:minimize-main", () => {
  if (mainWin) mainWin.minimize();
});

ipcMain.on("win:toggle-maximize", () => {
  if (!mainWin) return;
  if (mainWin.isMaximized()) mainWin.unmaximize();
  else mainWin.maximize();
});

ipcMain.on("win:close-main", () => {
  if (mainWin) mainWin.close();
});

// 看谱时压在最上面：一边看谱一边用别的软件弹琴时用得上
ipcMain.handle("win:set-on-top", (e, on) => {
  if (!mainWin) return false;
  mainWin.setAlwaysOnTop(!!on, "floating");
  return mainWin.isAlwaysOnTop();
});

ipcMain.on("app:quit", () => {
  quitting = true;
  app.quit();
});

ipcMain.on("float:open-site", (e, url) => {
  shell.openExternal(url);
});

/* ---------------- 曲谱 IPC ---------------- */

ipcMain.handle("scores:add", async (e, cat) => {
  if (!SCORE_CATS.includes(cat)) return null;
  const win = BrowserWindow.fromWebContents(e.sender) || mainWin;

  const res = await dialog.showOpenDialog(win, {
    title: cat === "guitar" ? "选择吉他谱图片" : "选择简谱图片",
    buttonLabel: "添加",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
  });
  if (res.canceled || !res.filePaths.length) return null;

  ensureScoreDirs();
  const index = readScoreIndex();
  const stamp = Date.now();

  res.filePaths.forEach((src, i) => {
    const ext = path.extname(src).toLowerCase();
    if (!IMG_EXT.has(ext)) return;
    const file = `${stamp}-${i}${ext}`;
    try {
      fs.copyFileSync(src, path.join(SCORES, cat, file));
    } catch (err) {
      return;
    }
    index[cat].unshift({
      id: `${stamp}-${i}`,
      name: path.basename(src, path.extname(src)),
      file,
      addedAt: stamp,
    });
  });

  writeScoreIndex(index);
  return index;
});

ipcMain.handle("scores:delete", (e, { cat, id }) => {
  if (!SCORE_CATS.includes(cat)) return null;
  const index = readScoreIndex();
  const item = index[cat].find((x) => x.id === id);
  if (!item) return index;

  try {
    fs.unlinkSync(path.join(SCORES, cat, item.file));
  } catch {
    /* 文件可能已被手动删除，索引照样清掉 */
  }
  index[cat] = index[cat].filter((x) => x.id !== id);
  writeScoreIndex(index);
  return index;
});

ipcMain.handle("scores:open-folder", (e, cat) => {
  const dir = path.join(SCORES, SCORE_CATS.includes(cat) ? cat : "");
  ensureScoreDirs();
  shell.openPath(dir);
});

/* ---------------- 剪贴板 ---------------- */

// 渲染进程的 navigator.clipboard 在窗口没焦点时会被拒（NotAllowedError），
// execCommand("copy") 在新版 Chromium 里也不可靠。主进程的 clipboard 不挑焦点。
ipcMain.handle("clip:copy", (e, text) => {
  clipboard.writeText(String(text ?? ""));
  return true;
});

/* ---------------- 录音文件 ---------------- */

// 渲染层把整段录音作为字节数组送过来，这里只负责选路径 + 落盘。
// 返回保存后的绝对路径，用户取消返回 null。
ipcMain.handle("rec:save", async (e, payload) => {
  const win = BrowserWindow.fromWebContents(e.sender) || mainWin;
  const suggested = path.basename(String(payload?.name || "唱谱录音.webm"));
  const ext = path.extname(suggested).replace(".", "") || "webm";

  const res = await dialog.showSaveDialog(win, {
    title: "保存录音",
    defaultPath: path.join(app.getPath("music"), suggested),
    filters: [{ name: "音频", extensions: [ext] }],
  });
  if (res.canceled || !res.filePath) return null;

  try {
    await fs.promises.writeFile(res.filePath, Buffer.from(payload.bytes));
    return res.filePath;
  } catch {
    return null;
  }
});
