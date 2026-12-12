/* 应用外壳
 *
 * 只放「全局只有一份」的东西：环境判断、tab 切换、麦克风按钮、音准表、键盘。
 * 各练习模块（跟唱 / 听写 / 音程 / 曲谱 / 节奏 / 唱谱）各自一个文件，
 * 通过 shared.js 拿共享单例，互相之间不 import。
 */

import { analyzeFreq, midiLabel, isBlackKey, SOLFEGE, describeCents } from "./theory.js";
import {
  $, clamp, isDesktop, mic, live, tuner, piano, toast,
  ensureMic, stopMic, setMicListener,
  record, renderStats, resetStats,
} from "./shared.js";
import { singOnPitch, updateSingProgress } from "./sing.js";
import { newIntervalQuestion, intervalHasQuestion } from "./interval.js";
import { loadScores } from "./scores.js";
import "./pitch.js";        // 只注册自己的按钮监听，不需要对外导出
import { initRhythm } from "./rhythm.js";
import { initMelody } from "./melody.js";
import { initScoreLib } from "./score-lib-panel.js";

if (!isDesktop) {
  document.body.classList.add("mobile");
  document.querySelector('.nav-item[data-tab="tuner"]').style.display = "none";
  document.querySelector('.nav-item[data-tab="sing"]').style.display = "none";
  document.querySelector('.nav-item[data-tab="melody"]').style.display = "none";
  // 「我的谱」是给唱谱评测配套的，手机上没有唱谱页，这个入口也一并收起
  document.querySelector('.nav-item[data-tab="lib"]').style.display = "none";
  document.getElementById("btnFloat").style.display = "none";
  document.getElementById("btnScoreAdd").style.display = "none";
  document.getElementById("btnScoreFolder").style.display = "none";
  document.getElementById("vOnTop").style.display = "none";
}

/* ---------------- 需要交互状态的模块 ---------------- */

const rhythm = initRhythm({ getCtx: () => tuner.ensureContext(), record });
const melody = initMelody({ piano, tuner, toast, getMicOn: () => mic.on });
const lib = initScoreLib({ piano, goTab: switchTab });

setMicListener((on) => melody.onMicChange(on));

/* 浏览器 / 手机需要一次用户手势才能解锁音频 */
document.addEventListener("pointerdown", () => { tuner.ensureContext().catch(() => {}); }, { once: true });

/* ================= Tab 切换 ================= */

/**
 * 切到某个 tab。抽成函数是为了让别的模块也能跳（「我的谱」载入谱子后
 * 要跳去唱谱页），否则就只能靠模拟点击导航按钮那种绕法。
 */
function switchTab(tab) {
  const btn = document.querySelector(`.nav-item[data-tab="${tab}"]`);
  if (!btn) return;
  const prev = document.querySelector(".nav-item.active")?.dataset.tab;

  document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  btn.classList.add("active");
  $(`#tab-${tab}`).classList.add("active");

  // 离开节奏页 / 唱谱页 / 我的谱页就停掉声音，别在后台一直响
  if (prev === "rhythm" && tab !== "rhythm") rhythm.onLeave();
  if (prev === "melody" && tab !== "melody") melody.onLeave();
  if (prev === "lib" && tab !== "lib") lib.onLeave();

  // 切过去还没有题目，自动出一题，省一次点击
  if (tab === "interval" && !intervalHasQuestion()) newIntervalQuestion();
  if (tab === "tuner" || tab === "sing") fitCanvas();
  if (tab === "rhythm") rhythm.onEnter();
  if (tab === "melody") melody.onEnter();
  if (tab === "lib") lib.onEnter();
  if (tab === "scores") loadScores();
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

/* ================= 麦克风按钮 ================= */

$("#btnMic").addEventListener("click", async () => {
  if (mic.on) stopMic();
  else await ensureMic();
});

/* ================= 窗口控制 ================= */

if (isDesktop) {
  $("#btnMin").addEventListener("click", () => window.desktop.minimizeMain());
  $("#btnMax").addEventListener("click", () => window.desktop.toggleMaximize());
  $("#btnWinClose").addEventListener("click", () => window.desktop.closeMain());

  $("#btnFloat").addEventListener("click", () => {
    window.desktop.toggleFloat();
    $("#btnFloat").classList.toggle("on");
  });
}

/* ================= 音准表 ================= */

const pointerEl = $("#pointer");
const noteBigEl = $("#noteBig");
const solfegeEl = $("#solfege");
const freqTextEl = $("#freqText");
const verdictEl = $("#verdict");
const canvas = $("#trail");
const ctx2d = canvas.getContext("2d");

let CW = 0, CH = 0;

function fitCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  CW = r.width;
  CH = r.height;
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", fitCanvas);
setTimeout(fitCanvas, 60);
// 波形区高度由 flex 决定，窗口尺寸不变时也会变，需要单独观察
new ResizeObserver(() => fitCanvas()).observe(canvas);

let best = { cents: 999, label: "", freq: 0, at: 0 };
const trail = [];
const TRAIL_LEN = 210;

let lastFloatPush = 0;

tuner.onPitch(({ freq, clarity, rms, gated }) => {
  const now = performance.now();

  if (gated) {
    Object.assign(live, { active: false, at: now });
    return;
  }

  if (!freq) {
    Object.assign(live, { active: false, at: now, clarity, level: rms });
  } else {
    const a = analyzeFreq(freq);
    Object.assign(live, {
      freq, cents: a.cents, label: a.label, midi: a.midi,
      clarity, active: true, at: now, freqExact: a.exact,
    });
  }

  // 转发给桌面悬浮窗（限流 ~22Hz）
  if (isDesktop && now - lastFloatPush > 45) {
    lastFloatPush = now;
    const a = freq ? analyzeFreq(freq) : null;
    window.desktop.sendPitch(
      a
        ? { ok: true, label: a.label, cents: a.cents, freq, clarity }
        : { ok: false, level: rms || 0 }
    );
  }

  // 跟唱模块自己判断在不在采样窗口内
  if (freq) singOnPitch(freq);
});

function updateTunerUI(now) {
  const hold = $("#holdPeak").checked;
  const silent = now - live.at > 260 || !live.active;

  if (silent) {
    if (noteBigEl.textContent !== "--") {
      noteBigEl.textContent = "--";
      noteBigEl.style.color = "";
      solfegeEl.textContent = mic.on ? "等你发声…" : "点下方「开启麦克风」";
      freqTextEl.textContent = "--";
      pointerEl.style.left = "50%";
      pointerEl.style.opacity = "0.35";
    }
    verdictEl.textContent = mic.on ? "--" : "麦克风未开启";
    verdictEl.style.color = "";
    best = { cents: 999, label: "", freq: 0, at: now };
    return;
  }

  pointerEl.style.opacity = "1";

  let cents = live.cents;
  let label = live.label;
  let freq = live.freq;

  if (hold) {
    const since = now - best.at;
    if (Math.abs(cents) <= Math.abs(best.cents) || since > 2200) {
      best = { cents, label, freq, at: now };
    } else {
      cents = best.cents;
      label = best.label;
      freq = best.freq;
      best.at = now;
    }
  }

  const a = Math.abs(cents);
  let color = "#e9ebf2";
  if (a <= 10) color = "#35d08a";
  else if (a <= 25) color = "#9ad84a";
  else if (a <= 45) color = "#f5b544";
  else color = "#ff5d5d";

  noteBigEl.textContent = label;
  noteBigEl.style.color = color;
  solfegeEl.textContent = SOLFEGE[label.replace(/\d/g, "")] || "";
  freqTextEl.textContent = freq.toFixed(1);

  const pos = 50 + clamp(cents, -50, 50);
  pointerEl.style.left = `${pos}%`;
  pointerEl.style.background = color;
  pointerEl.style.boxShadow = `0 0 12px ${color}`;

  const dir = cents > 0 ? "偏高" : "偏低";
  verdictEl.style.color = a <= 10 ? "#35d08a" : a <= 25 ? "#9ad84a" : color;

  if (a <= 5) verdictEl.textContent = `${hold ? "最准 " : ""}很准 · 几乎在中心`;
  else verdictEl.textContent = `${hold ? "最准 " : ""}${describeCents(cents)} · ${dir} ${a.toFixed(0)} 音分`;
}

function drawTrail() {
  if (!CW || !CH) return;
  ctx2d.clearRect(0, 0, CW, CH);

  const mid = CH / 2;
  const amp = CH / 2 - 8;

  // 参考线
  ctx2d.strokeStyle = "rgba(255,255,255,.07)";
  ctx2d.lineWidth = 1;
  for (const c of [-50, -25, 0, 25, 50]) {
    const y = mid - (c / 50) * amp;
    ctx2d.setLineDash(c === 0 ? [] : [3, 5]);
    ctx2d.beginPath();
    ctx2d.moveTo(0, y);
    ctx2d.lineTo(CW, y);
    ctx2d.stroke();
  }
  ctx2d.setLineDash([]);

  // 曲线：逐段着色，越新越亮
  const stepX = CW / (TRAIL_LEN - 1);
  const x0 = CW - trail.length * stepX;

  for (let i = 1; i < trail.length; i++) {
    const p = trail[i - 1];
    const q = trail[i];
    if (p === null || q === null) continue;

    const xa = x0 + (i - 1) * stepX;
    const xb = x0 + i * stepX;
    const ya = mid - (clamp(p, -50, 50) / 50) * amp;
    const yb = mid - (clamp(q, -50, 50) / 50) * amp;

    const a = Math.abs(q);
    const col = a <= 10 ? "#35d08a" : a <= 25 ? "#9ad84a" : a <= 45 ? "#f5b544" : "#ff5d5d";

    ctx2d.strokeStyle = col;
    ctx2d.globalAlpha = 0.25 + 0.75 * (i / trail.length);
    ctx2d.lineWidth = 2;
    ctx2d.lineCap = "round";
    ctx2d.beginPath();
    ctx2d.moveTo(xa, ya);
    ctx2d.lineTo(xb, yb);
    ctx2d.stroke();
  }
  ctx2d.globalAlpha = 1;
}

let lastTrailPush = 0;

function rafLoop(t) {
  const now = performance.now();

  if (!document.hidden) {
    updateTunerUI(now);

    if (now - lastTrailPush > 55) {
      lastTrailPush = now;
      if (live.active && now - live.at < 300) {
        trail.push(live.cents);
      } else {
        trail.push(null);
      }
      if (trail.length > TRAIL_LEN) trail.shift();
    }

    if ($("#tab-tuner").classList.contains("active")) drawTrail();

    updateSingProgress();
  }

  requestAnimationFrame(rafLoop);
}
requestAnimationFrame(rafLoop);

/* ================= 键盘 / 参考音 ================= */

const pianoEl = $("#piano");
const targetInfoEl = $("#targetInfo");
let targetMidi = null;

function buildPiano(from, to) {
  pianoEl.innerHTML = "";
  const list = [];
  let whiteCount = 0;
  for (let m = from; m <= to; m++) {
    const pc = ((m % 12) + 12) % 12;
    if (isBlackKey(pc)) list.push({ m, black: true, after: whiteCount });
    else { list.push({ m, black: false, index: whiteCount }); whiteCount++; }
  }

  const whiteW = 100 / whiteCount;

  for (const n of list) {
    const el = document.createElement("div");
    if (n.black) {
      el.className = "black-key";
      el.style.left = `${n.after * whiteW - whiteW * 0.31}%`;
      el.style.width = `${whiteW * 0.62}%`;
    } else {
      el.className = "white-key";
      el.style.left = `${n.index * whiteW}%`;
      el.style.width = `${whiteW}%`;
    }
    el.dataset.midi = n.m;
    el.addEventListener("pointerdown", () => hitKey(n.m, el));
    pianoEl.appendChild(el);
  }
}

async function hitKey(midi, el) {
  el.classList.add("active");
  setTimeout(() => el.classList.remove("active"), 180);
  targetMidi = midi;
  targetInfoEl.textContent = `参考音 ${midiLabel(midi)}`;
  await piano.tone(midi, 2.0);
}

buildPiano(48, 72); // C3 – C5

$("#btnReplay").addEventListener("click", () => {
  if (targetMidi === null) return toast("先在键盘上点一个音");
  piano.tone(targetMidi, 2.0);
});

/* ================= 初始化 ================= */

$("#btnReset").addEventListener("click", () => {
  resetStats();
  toast("今日成绩已清零");
});
renderStats();

if (isDesktop) {
  window.desktop.getInfo().then((info) => {
    if (info && info.lanUrls && info.lanUrls.length) {
      console.log("手机访问地址：", info.lanUrls.join("  "));
    }
  });
}
