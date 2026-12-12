/* 跨模块共享：DOM 小工具、音频单例、麦克风状态、今日统计
 *
 * 这些是「全局只有一份」的东西。放在这里是为了让各练习模块不用互相 import ——
 * app.js 会把所有模块拼起来，模块之间只认这个文件。
 */

import { Tuner, Piano } from "./audio-engine.js";

export const $ = (s) => document.querySelector(s);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const isDesktop = !!(window.desktop && window.desktop.isDesktop);

export const tuner = new Tuner();
export const piano = new Piano(tuner);

/* ---------------- 提示条 ---------------- */

let toastTimer = null;

export function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

/* ---------------- 当前音高 ----------------
 *
 * 音准表读它来画指针，麦克风关掉时清它。用模块级对象而不是 let 变量，
 * 是因为外部模块只能读 import 绑定、不能重新赋值，原地改字段才走得通。
 */

export const live = { freq: 0, cents: 0, label: "", clarity: 0, active: false, at: 0 };

/* ---------------- 麦克风 ---------------- */

export const mic = { on: false };

// 麦克风开关会影响别的模块（唱谱要据此决定按钮能不能点），
// 但那些模块在 mic 之后才初始化，所以用回调注册倒过来通知，避免循环 import。
let onMicChange = () => {};
export function setMicListener(fn) {
  onMicChange = fn;
}

export function updateMicBadge() {
  const b = $("#micBadge");
  if (mic.on) {
    b.textContent = "麦克风已开启";
    b.classList.add("live");
  } else {
    b.textContent = "麦克风未开启";
    b.classList.remove("live");
  }
  onMicChange(mic.on);
}

export async function ensureMic() {
  if (mic.on) return true;
  try {
    await tuner.start();
    mic.on = true;
    updateMicBadge();
    $("#btnMic").textContent = "关闭麦克风";
    $("#btnMic").classList.remove("primary");
    return true;
  } catch (e) {
    console.error(e);
    toast("麦克风打不开：" + (e.message || e.name));
    return false;
  }
}

export function stopMic() {
  tuner.stop();
  mic.on = false;
  updateMicBadge();
  $("#btnMic").textContent = "开启麦克风";
  $("#btnMic").classList.add("primary");
  Object.assign(live, { freq: 0, active: false });
}

/* ---------------- 输入 / 确认对话框 ----------------
 *
 * 不用 window.prompt：Electron 根本实现它，调用直接抛
 * 「prompt() is not supported.」，点一下就把整个操作打断。
 * window.confirm 能用，但会弹系统框、冻住渲染进程，样式也不跟应用一致。
 * 所以统一在页面里自己画一个，返回 Promise。
 */

let modalOpen = false;

/**
 * @param {object} o
 * @param {boolean} o.withInput 是否带输入框
 * @returns {Promise<string|boolean|null>} 输入值 / true / 取消为 null
 */
function openModal(o) {
  return new Promise((resolve) => {
    // 一次只允许一个，免得连点叠出两层
    if (modalOpen) {
      resolve(null);
      return;
    }
    modalOpen = true;

    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.tabIndex = -1;

    const box = document.createElement("div");
    box.className = "modal";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");

    if (o.title) {
      const h = document.createElement("div");
      h.className = "modal-title";
      h.textContent = o.title;      // textContent：消息里会带用户起的名字
      box.appendChild(h);
    }
    if (o.message) {
      const m = document.createElement("div");
      m.className = "modal-msg";
      m.textContent = o.message;
      box.appendChild(m);
    }

    let input = null;
    if (o.withInput) {
      input = document.createElement("input");
      input.className = "modal-input";
      input.type = "text";
      input.spellcheck = false;
      input.value = o.value || "";
      if (o.placeholder) input.placeholder = o.placeholder;
      input.maxLength = o.maxLength || 80;
      box.appendChild(input);
    }

    const acts = document.createElement("div");
    acts.className = "modal-acts";

    const cancel = document.createElement("button");
    cancel.className = "btn ghost modal-cancel";
    cancel.textContent = o.cancelText || "取消";

    const ok = document.createElement("button");
    ok.className = "btn primary modal-ok" + (o.danger ? " danger" : "");
    ok.textContent = o.okText || "确定";

    acts.append(cancel, ok);
    box.appendChild(acts);
    mask.appendChild(box);
    document.body.appendChild(mask);

    let done = false;
    function finish(val) {
      if (done) return;
      done = true;
      modalOpen = false;
      document.removeEventListener("keydown", onKey, true);
      mask.remove();
      resolve(val);
    }

    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        finish(input ? input.value : true);
      }
    }

    // 捕获阶段：比节奏页那个空格键监听更早拿到事件
    document.addEventListener("keydown", onKey, true);

    cancel.addEventListener("click", () => finish(null));
    ok.addEventListener("click", () => finish(input ? input.value : true));
    // 点空白处算取消，点卡片内部不算
    mask.addEventListener("click", (e) => {
      if (e.target === mask) finish(null);
    });

    if (input) {
      input.focus();
      input.select();     // 预填了默认名，直接打字就能覆盖
    } else {
      mask.focus();
    }
  });
}

/**
 * 问一行文字。
 * @returns {Promise<string|null>} 取消为 null；确定但没填是 ""
 */
export async function askText(o = {}) {
  const r = await openModal({ ...o, withInput: true });
  return typeof r === "string" ? r : null;
}

/**
 * 要一句是/否。
 * @returns {Promise<boolean>}
 */
export async function askConfirm(o = {}) {
  return (await openModal({ ...o, withInput: false })) === true;
}

/* ---------------- 复制文本 ---------------- */

/**
 * 把文本放进剪贴板。三条路，按可靠性依次退：
 *   1. 桌面端走主进程 clipboard —— 窗口没焦点时也能用（浏览器 API 会抛 NotAllowedError）
 *   2. navigator.clipboard —— 手机 / 浏览器，需要安全上下文（手机走 http://IP 就没有）
 *   3. execCommand("copy") —— 老浏览器的兜底，新版 Chromium 里不一定成功
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
  const s = String(text ?? "");

  if (isDesktop && window.desktop?.copyText) {
    try {
      await window.desktop.copyText(s);
      return true;
    } catch {
      /* 主进程那条也不通，继续退 */
    }
  }

  try {
    await navigator.clipboard.writeText(s);
    return true;
  } catch {
    /* 没有权限或不是安全上下文 */
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = s;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ---------------- 今日统计 ---------------- */

const STAT_KEY = "st-stats-v1";

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function blankStats() {
  return { date: todayStr(), total: 0, correct: 0 };
}

function loadStats() {
  try {
    const s = JSON.parse(localStorage.getItem(STAT_KEY) || "{}");
    return s.date === todayStr() ? s : blankStats();
  } catch {
    return blankStats();
  }
}

let stats = loadStats();

export function renderStats() {
  $("#statToday").textContent = `${stats.total} 题`;
  $("#statAcc").textContent = stats.total ? `${Math.round((stats.correct / stats.total) * 100)}%` : "—";
}

export function record(ok) {
  stats.total++;
  if (ok) stats.correct++;
  localStorage.setItem(STAT_KEY, JSON.stringify(stats));
  renderStats();
}

export function resetStats() {
  stats = blankStats();
  localStorage.setItem(STAT_KEY, JSON.stringify(stats));
  renderStats();
}
