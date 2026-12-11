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
