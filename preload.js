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

  onAppState: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on("app:state", h);
    return () => ipcRenderer.removeListener("app:state", h);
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
});
