const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  isDesktop: true,

  // 音高数据：主窗口发出 -> 悬浮窗接收
  sendPitch: (data) => ipcRenderer.send("pitch:data", data),
  onPitch: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on("pitch:data", h);
    return () => ipcRenderer.removeListener("pitch:data", h);
  },

  toggleFloat: () => ipcRenderer.send("float:toggle"),
  showApp: () => ipcRenderer.send("app:show"),
  minimizeMain: () => ipcRenderer.send("app:minimize-main"),
  toggleMaximize: () => ipcRenderer.send("win:toggle-maximize"),
  closeMain: () => ipcRenderer.send("win:close-main"),
  setOnTop: (on) => ipcRenderer.invoke("win:set-on-top", on),
  quit: () => ipcRenderer.send("app:quit"),
  getInfo: () => ipcRenderer.invoke("app:info"),

  // 曲谱
  addScores: (cat) => ipcRenderer.invoke("scores:add", cat),
  deleteScore: (cat, id) => ipcRenderer.invoke("scores:delete", { cat, id }),
  openScoresFolder: (cat) => ipcRenderer.invoke("scores:open-folder", cat),

  // 录音文件：bytes 是 Uint8Array，返回保存路径或 null（取消）
  saveRecording: (name, bytes) => ipcRenderer.invoke("rec:save", { name, bytes }),

  // 剪贴板：走主进程，不依赖窗口焦点
  copyText: (text) => ipcRenderer.invoke("clip:copy", text),
});
