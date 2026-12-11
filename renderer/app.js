import {
  analyzeFreq, midiLabel, midiToFreq, isBlackKey, C4,
  DIATONIC_PC, CHROMATIC_PC, INTERVAL_NAMES, SOLFEGE, NOTE_NAMES, describeCents,
} from "./theory.js";
import { Tuner, Piano } from "./audio-engine.js";
import { initRhythm } from "./rhythm.js";
import { initMelody } from "./melody.js";

/* ================= 环境 / 基础 ================= */

const isDesktop = !!(window.desktop && window.desktop.isDesktop);
if (!isDesktop) {
  document.body.classList.add("mobile");
  document.querySelector('.nav-item[data-tab="tuner"]').style.display = "none";
  document.querySelector('.nav-item[data-tab="sing"]').style.display = "none";
  document.querySelector('.nav-item[data-tab="melody"]').style.display = "none";
  document.getElementById("btnFloat").style.display = "none";
  document.getElementById("btnScoreAdd").style.display = "none";
  document.getElementById("btnScoreFolder").style.display = "none";
  document.getElementById("vOnTop").style.display = "none";
}

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// 麦克风状态要在各模块初始化之前就位：melody 初始化时会读它
let micOn = false;

const tuner = new Tuner();
const piano = new Piano(tuner);
const rhythm = initRhythm({ getCtx: () => tuner.ensureContext(), record });
const melody = initMelody({ piano, tuner, toast, getMicOn: () => micOn, ensureMic: () => ensureMic() });

let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

/* 浏览器 / 手机需要一次用户手势才能解锁音频 */
document.addEventListener("pointerdown", () => { tuner.ensureContext().catch(() => {}); }, { once: true });

/* ================= 统计 ================= */

const STAT_KEY = "st-stats-v1";
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

function loadStats() {
  try {
    const s = JSON.parse(localStorage.getItem(STAT_KEY) || "{}");
    return s.date === todayStr() ? s : { date: todayStr(), total: 0, correct: 0 };
  } catch {
    return { date: todayStr(), total: 0, correct: 0 };
  }
}

let stats = loadStats();

function renderStats() {
  $("#statToday").textContent = `${stats.total} 题`;
  $("#statAcc").textContent = stats.total ? `${Math.round((stats.correct / stats.total) * 100)}%` : "—";
}

function record(ok) {
  stats.total++;
  if (ok) stats.correct++;
  localStorage.setItem(STAT_KEY, JSON.stringify(stats));
  renderStats();
}

$("#btnReset").addEventListener("click", () => {
  stats = { date: todayStr(), total: 0, correct: 0 };
  localStorage.setItem(STAT_KEY, JSON.stringify(stats));
  renderStats();
  toast("今日成绩已清零");
});

renderStats();

/* ================= Tab 切换 ================= */

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    const prev = document.querySelector(".nav-item.active")?.dataset.tab;

    document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    $(`#tab-${btn.dataset.tab}`).classList.add("active");

    // 离开节奏页就停掉声音，别在后台一直响
    if (prev === "rhythm" && btn.dataset.tab !== "rhythm") rhythm.onLeave();
    if (prev === "melody" && btn.dataset.tab !== "melody") melody.onLeave();

    // 切过去还没有题目，自动出一题，省一次点击
    if (btn.dataset.tab === "interval" && !intQuiz.data) newIntervalQuestion();
    if (btn.dataset.tab === "tuner" || btn.dataset.tab === "sing") fitCanvas();
    if (btn.dataset.tab === "rhythm") rhythm.onEnter();
    if (btn.dataset.tab === "melody") melody.onEnter();
    if (btn.dataset.tab === "scores") loadScores();
  });
});

/* ================= 麦克风 ================= */

function updateMicBadge() {
  const b = $("#micBadge");
  if (micOn) {
    b.textContent = "麦克风已开启";
    b.classList.add("live");
  } else {
    b.textContent = "麦克风未开启";
    b.classList.remove("live");
  }
  melody.onMicChange(micOn);
}

async function ensureMic() {
  if (micOn) return true;
  try {
    await tuner.start();
    micOn = true;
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

function stopMic() {
  tuner.stop();
  micOn = false;
  updateMicBadge();
  $("#btnMic").textContent = "开启麦克风";
  $("#btnMic").classList.add("primary");
  live = { ...live, freq: 0, active: false };
}

$("#btnMic").addEventListener("click", async () => {
  if (micOn) stopMic();
  else await ensureMic();
});

if (isDesktop) {
  $("#btnMin").addEventListener("click", () => window.desktop.minimizeMain());
  $("#btnMax").addEventListener("click", () => window.desktop.toggleMaximize());
  $("#btnWinClose").addEventListener("click", () => window.desktop.closeMain());
}

if (isDesktop) {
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

let live = { freq: 0, cents: 0, label: "", clarity: 0, active: false, at: 0 };
let best = { cents: 999, label: "", freq: 0, at: 0 };
const trail = [];
const TRAIL_LEN = 210;

let lastFloatPush = 0;

tuner.onPitch(({ freq, clarity, rms, gated }) => {
  const now = performance.now();

  if (gated) {
    live = { ...live, active: false, at: now };
    return;
  }

  if (!freq) {
    live = { ...live, active: false, at: now, clarity, level: rms };
  } else {
    const a = analyzeFreq(freq);
    live = { freq, cents: a.cents, label: a.label, midi: a.midi, clarity, active: true, at: now, freqExact: a.exact };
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

  // 跟唱采样
  if (singState.phase === "listening" && freq && !gated) collectSingSample(freq);
});

function updateTunerUI(now) {
  const hold = $("#holdPeak").checked;
  const silent = now - live.at > 260 || !live.active;

  if (silent) {
    if (noteBigEl.textContent !== "--") {
      noteBigEl.textContent = "--";
      noteBigEl.style.color = "";
      solfegeEl.textContent = micOn ? "等你发声…" : "点下方「开启麦克风」";
      freqTextEl.textContent = "--";
      pointerEl.style.left = "50%";
      pointerEl.style.opacity = "0.35";
    }
    verdictEl.textContent = micOn ? "--" : "麦克风未开启";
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

/* ================= 跟唱模唱 ================= */

const singState = { target: null, phase: "idle", samples: [], startAt: 0, tol: 35, duration: 2600, plays: 0 };

const RANGES = {
  easy: [60, 71],
  normal: [60, 67],
  wide: [48, 72],
};

function foldCents(c) {
  // 把相对音分折叠到 ±600，允许唱高/低八度，只判音准不判音区
  return ((((c + 600) % 1200) + 1200) % 1200) - 600;
}

function newSingQuestion() {
  const [lo, hi] = RANGES[$("#singRange").value];
  const cands = [];
  for (let m = lo; m <= hi; m++) cands.push(m);
  singState.target = pick(cands);
  singState.phase = "idle";
  singState.samples = [];
  singState.tol = Number($("#singTol").value);

  $("#singTarget").textContent = midiLabel(singState.target);
  $("#singTarget").style.color = "#e9ebf2";
  $("#singYou").textContent = "--";
  $("#singYou").style.color = "";
  $("#singCents").textContent = "--";
  const r = $("#singResult");
  r.textContent = "待唱";
  r.className = "verdict-badge";
  $("#singBar").style.width = "0%";
  $("#btnSingStart").disabled = false;

  singState.plays = 0;
  updateSingHint();
  playTarget(false);
}

/** 放参考音。manual = 用户主动点「重听」 */
function playTarget(manual) {
  if (singState.target === null) return;
  const mode = $("#singHint").value;

  if (mode === "none") {
    if (manual) toast("这一档不给参考音，凭音名唱");
    return;
  }
  if (mode === "once" && singState.plays >= 1) {
    if (manual) toast("只给听一遍 —— 剩下的靠你心里的音高记忆");
    return;
  }

  singState.plays++;
  updateSingHint();
  piano.tone(singState.target, 2.0);
}

function updateSingHint() {
  const mode = $("#singHint").value;
  const el = $("#singPlays");
  $("#btnSingPlay").disabled = mode === "none";

  if (singState.target === null) {
    el.textContent = "--";
    return;
  }
  if (mode === "none") {
    el.textContent = "不给参考音";
    return;
  }
  if (mode === "free") {
    el.textContent = `已听 ${singState.plays} 次`;
    return;
  }
  el.textContent = singState.plays >= 1 ? "已听 1 次（上限）" : "可听 1 次";
}

function collectSingSample(freq) {
  const f0 = midiToFreq(singState.target);
  const c = 1200 * Math.log2(freq / f0);
  if (Math.abs(c) > 1000) return; // 差太多，多半是噪声
  singState.samples.push(foldCents(c));
}

function updateSingProgress() {
  if (singState.phase !== "listening") return;
  const p = clamp((performance.now() - singState.startAt) / singState.duration, 0, 1);
  $("#singBar").style.width = `${p * 100}%`;
}

async function startSinging() {
  if (singState.target === null) return toast("先点「出题」");
  const ok = await ensureMic();
  if (!ok) return;

  singState.samples = [];
  singState.phase = "listening";
  singState.startAt = performance.now();
  $("#btnSingStart").disabled = true;
  $("#singResult").textContent = "唱…";
  $("#singResult").className = "verdict-badge";
  $("#singYou").textContent = "…";

  setTimeout(() => finishSinging(), singState.duration);
}

function finishSinging() {
  singState.phase = "done";
  $("#singBar").style.width = "100%";
  $("#btnSingStart").disabled = false;

  const s = singState.samples.slice().sort((a, b) => a - b);
  const r = $("#singResult");

  if (s.length < 10) {
    r.textContent = "没听清";
    r.className = "verdict-badge";
    $("#singYou").textContent = "--";
    $("#singYou").style.color = "";
    $("#singCents").textContent = "发声时间太短或音量太小";
    return;
  }

  const med = s[Math.floor(s.length / 2)];
  const f = midiToFreq(singState.target) * Math.pow(2, med / 1200);
  const a = analyzeFreq(f);

  const pass = Math.abs(med) <= singState.tol;
  $("#singYou").textContent = a.label;
  $("#singYou").style.color = pass ? "#35d08a" : "#ff5d5d";
  $("#singCents").textContent = `${med > 0 ? "+" : ""}${med.toFixed(0)} 音分`;
  r.textContent = pass ? "通过" : "不通过";
  r.className = `verdict-badge ${pass ? "pass" : "fail"}`;

  if (!pass) {
    const hint = Math.abs(med) > 300
      ? "差得比较远，先把参考音反复听熟再唱"
      : med > 0
        ? "整体偏高，注意不要往上够音"
        : "整体偏低，气要托住，别往下掉";
    toast(hint);
  }

  record(pass);
}

$("#btnSingNew").addEventListener("click", newSingQuestion);
$("#btnSingStart").addEventListener("click", startSinging);
$("#btnSingPlay").addEventListener("click", () => playTarget(true));
$("#singTol").addEventListener("change", () => { singState.tol = Number($("#singTol").value); });
$("#singHint").addEventListener("change", () => updateSingHint());
$("#singRange").addEventListener("change", () => { if (singState.target === null) newSingQuestion(); });

/* ================= 音高听写 ================= */

const PITCH_RANGES = { c3: [48, 59], c4: [60, 71], c5: [72, 83] };
const pitchQuiz = { target: null, answered: true };

function renderPitchAnswers(scale) {
  const host = $("#pitchAnswers");
  host.innerHTML = "";
  const pcs = scale === "diatonic" ? DIATONIC_PC : CHROMATIC_PC;
  host.style.setProperty("--cols", Math.min(pcs.length, 7));

  for (const pc of pcs) {
    const b = document.createElement("button");
    b.className = "ans-btn";
    b.dataset.pc = pc;
    b.innerHTML = `<div>${NOTE_NAMES[pc]}</div><div style="font-size:11px;color:#5e6377;margin-top:4px">${SOLFEGE[NOTE_NAMES[pc]] || ""}</div>`;
    b.addEventListener("click", () => answerPitch(pc, b));
    host.appendChild(b);
  }
}

function newPitchQuestion() {
  const [lo, hi] = PITCH_RANGES[$("#pitchRange").value];
  const scale = $("#pitchScale").value;
  const pcs = scale === "diatonic" ? DIATONIC_PC : CHROMATIC_PC;
  const cands = [];
  for (let m = lo; m <= hi; m++) if (pcs.includes(((m % 12) + 12) % 12)) cands.push(m);

  pitchQuiz.target = pick(cands);
  pitchQuiz.answered = false;

  renderPitchAnswers(scale);
  const fb = $("#pitchFeedback");
  fb.className = "quiz-feedback";

  if ($("#pitchUseC").checked) {
    // 先给中央 C 作锚点，再给目标音 —— 相对音准的标准练法
    fb.textContent = "先听 C4（do），再听目标音";
    piano.tone(C4, 1.0, 0);
    piano.tone(pitchQuiz.target, 1.6, 1.3);
  } else {
    fb.textContent = "点圆形按钮听音";
    piano.tone(pitchQuiz.target, 1.8);
  }
}

function answerPitch(pc, btn) {
  if (pitchQuiz.answered) return;
  pitchQuiz.answered = true;

  const targetPc = ((pitchQuiz.target % 12) + 12) % 12;
  const ok = pc === targetPc;
  const fb = $("#pitchFeedback");

  btn.classList.add(ok ? "correct" : "wrong");

  if (!ok) {
    const right = document.querySelector(`#pitchAnswers [data-pc="${targetPc}"]`);
    if (right) right.classList.add("reveal");
    fb.textContent = `不对，正确答案是 ${NOTE_NAMES[targetPc]}（${SOLFEGE[NOTE_NAMES[targetPc]] || ""}）`;
    fb.className = "quiz-feedback no";
  } else {
    fb.textContent = `正确 · ${NOTE_NAMES[targetPc]}（${SOLFEGE[NOTE_NAMES[targetPc]] || ""}）`;
    fb.className = "quiz-feedback ok";
  }

  record(ok);
  setTimeout(() => {
    if (pitchQuiz.answered) newPitchQuestion();
  }, ok ? 900 : 1800);
}

$("#btnPitchPlay").addEventListener("click", () => {
  if (pitchQuiz.target !== null) piano.tone(pitchQuiz.target, 1.8);
});
$("#btnPitchNext").addEventListener("click", newPitchQuestion);
$("#btnPitchRefC").addEventListener("click", () => {
  piano.tone(C4, 1.3);
  $("#pitchFeedback").textContent = "这是中央 C（C4 / do），记住它";
});
$("#pitchRange").addEventListener("change", newPitchQuestion);
$("#pitchScale").addEventListener("change", newPitchQuestion);

/* ================= 音程 ================= */

const intQuiz = { mode: "compare", data: null, answered: true, seq: 0 };

document.querySelectorAll("#intervalMode .seg-btn").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll("#intervalMode .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    intQuiz.mode = b.dataset.mode;
    const isCompare = intQuiz.mode === "compare";
    $("#compareAnswers").classList.toggle("hidden", !isCompare);
    $("#dictationAnswers").classList.toggle("hidden", isCompare);
    $("#compareLevelWrap").classList.toggle("hidden", !isCompare);
    $("#dictationRangeWrap").classList.toggle("hidden", isCompare);
    newIntervalQuestion();
  });
});

function renderDictationAnswers() {
  const host = $("#dictationAnswers");
  host.innerHTML = "";
  for (let i = 1; i <= 12; i++) {
    const b = document.createElement("button");
    b.className = "ans-btn";
    b.dataset.size = i;
    b.style.fontSize = "13px";
    b.textContent = INTERVAL_NAMES[i];
    b.addEventListener("click", () => answerInterval(String(i), b));
    host.appendChild(b);
  }
}

function newIntervalQuestion() {
  intQuiz.answered = false;
  intQuiz.seq++;
  const fb = $("#intFeedback");
  fb.className = "quiz-feedback";

  document.querySelectorAll("#compareAnswers .ans-btn, #dictationAnswers .ans-btn").forEach((b) => {
    b.disabled = false;
    b.classList.remove("correct", "wrong", "reveal");
  });

  if (intQuiz.mode === "compare") {
    const [lo, hi] = $("#compareLevel").value.split(",").map(Number);
    const r1 = randInt(53, 62);
    const r2 = randInt(53, 62);
    const s1 = randInt(lo, hi);

    // 25% 故意出「一样大」，其余保证真的不一样（被音域夹住就反方向再试）
    let s2 = s1;
    if (Math.random() < 0.75 && hi > lo) {
      const dir = Math.random() < 0.5 ? 1 : -1;
      const step = randInt(1, 2);
      let cand = s1 + dir * step;
      if (cand < lo || cand > hi) cand = s1 - dir * step;
      if (cand >= lo && cand <= hi) s2 = cand;
    }

    intQuiz.data = { s1, s2, r1, r2 };

    fb.textContent = "听两个音程：第二个更大、更小，还是一样大？";
    fb.className = "quiz-feedback";

    playIntervalPair(intQuiz.data);
  } else {
    const root = randInt(53, 62);
    const [lo, hi] = $("#dictationRange").value.split(",").map(Number);
    const size = randInt(Math.max(1, lo), hi);
    intQuiz.data = { size, root };
    renderDictationAnswers();

    fb.textContent = "听这个音程，它是什么音程？";
    fb.className = "quiz-feedback";

    piano.tone(root, 1.1, 0);
    piano.tone(root + size, 1.3, 0.75);
  }
}

async function playIntervalPair({ r1, s1, r2, s2 }) {
  piano.tone(r1, 0.85, 0);
  piano.tone(r1 + s1, 0.85, 0.55);
  piano.tone(r2, 0.85, 1.9);
  piano.tone(r2 + s2, 0.85, 2.45);
}

function answerInterval(ans, btn) {
  if (intQuiz.answered || !intQuiz.data) return;
  intQuiz.answered = true;
  const fb = $("#intFeedback");
  let ok = false;

  if (intQuiz.mode === "compare") {
    const { s1, s2 } = intQuiz.data;
    const truth = s2 > s1 ? "up" : s2 < s1 ? "down" : "same";
    ok = ans === truth;

    fb.textContent = truth === "up"
      ? `第二个更大 · ${INTERVAL_NAMES[s1]} → ${INTERVAL_NAMES[s2]}（${s1} → ${s2} 个半音）`
      : truth === "down"
        ? `第二个更小 · ${INTERVAL_NAMES[s1]} → ${INTERVAL_NAMES[s2]}（${s1} → ${s2} 个半音）`
        : `一样大 · 两个都是 ${INTERVAL_NAMES[s1]}（${s1} 个半音）`;

    const right = document.querySelector(`#compareAnswers [data-ans="${truth}"]`);
    if (right) right.classList.add("reveal");
  } else {
    const { size, root } = intQuiz.data;
    ok = Number(ans) === size;
    // 不管对错都把答案摊开：两个音名 + 音程名 + 半音数
    fb.textContent = `${ok ? "正确" : "不对"} · ${midiLabel(root)} → ${midiLabel(root + size)}`
      + ` · ${INTERVAL_NAMES[size]}（${size} 个半音）`;
    if (!ok) {
      const right = document.querySelector(`#dictationAnswers [data-size="${size}"]`);
      if (right) right.classList.add("reveal");
    }
  }

  if (btn) btn.classList.add(ok ? "correct" : "wrong");
  fb.className = `quiz-feedback ${ok ? "ok" : "no"}`;

  record(ok);

  // 比较是快速反应训练，自动翻下一题；听辨要留时间把音程听熟，交给「下一题」。
  // seq 用来作废跨题目的旧定时器：切模式 / 手动下一题之后它不该再翻页。
  if (intQuiz.mode === "compare") {
    const seq = intQuiz.seq;
    setTimeout(() => {
      if (intQuiz.answered && intQuiz.seq === seq) newIntervalQuestion();
    }, ok ? 1100 : 2000);
  }
}

document.querySelectorAll("#compareAnswers .ans-btn").forEach((b) => {
  b.addEventListener("click", () => answerInterval(b.dataset.ans, b));
});

$("#btnIntPlay").addEventListener("click", () => {
  if (!intQuiz.data) return newIntervalQuestion();
  if (intQuiz.mode === "compare") {
    playIntervalPair(intQuiz.data);
  } else {
    const { root, size } = intQuiz.data;
    piano.tone(root, 1.1, 0);
    piano.tone(root + size, 1.3, 0.75);
  }
});

$("#btnIntNext").addEventListener("click", newIntervalQuestion);
$("#compareLevel").addEventListener("change", newIntervalQuestion);
$("#dictationRange").addEventListener("change", newIntervalQuestion);

/* ================= 曲谱 ================= */

const scoreState = { cat: "guitar", data: { guitar: [], jianpu: [] }, loaded: false };
const view = { open: false, zoom: 1, base: 0 };

const CAT_NAME = { guitar: "吉他谱", jianpu: "简谱" };

function scoreSrc(item) {
  return `/scores/${scoreState.cat}/${encodeURIComponent(item.file)}`;
}

async function loadScores(force) {
  if (scoreState.loaded && !force) return;
  try {
    const r = await fetch("/api/scores", { cache: "no-store" });
    const d = await r.json();
    scoreState.data = { guitar: d.guitar || [], jianpu: d.jianpu || [] };
  } catch (e) {
    scoreState.data = { guitar: [], jianpu: [] };
  }
  scoreState.loaded = true;
  renderScores();
}

function renderScores() {
  const list = scoreState.data[scoreState.cat] || [];
  const grid = $("#scoreGrid");
  grid.innerHTML = "";

  $("#scoreCount").textContent = list.length ? `共 ${list.length} 张` : "";
  $("#scoreEmpty").classList.toggle("hidden", list.length > 0);
  $("#scoreEmptyHint").textContent = isDesktop
    ? `点「添加图片」，把${CAT_NAME[scoreState.cat]}的图片选进来。图片会被复制到程序文件夹的 scores 目录，不会动你原来的文件。`
    : `在电脑上打开程序，切到「曲谱」点「添加图片」导进来，手机上就能直接看。`;

  for (const item of list) {
    const card = document.createElement("div");
    card.className = "score-card";

    const img = document.createElement("img");
    img.className = "score-thumb";
    img.loading = "lazy";
    img.alt = item.name;
    img.src = scoreSrc(item);

    const meta = document.createElement("div");
    meta.className = "score-meta";
    const name = document.createElement("span");
    name.className = "score-name";
    name.textContent = item.name;
    meta.appendChild(name);

    card.append(img, meta);
    card.addEventListener("click", () => openViewer(item));

    if (isDesktop) {
      const del = document.createElement("button");
      del.className = "score-del";
      del.textContent = "×";
      del.title = "删除";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!window.confirm(`删除「${item.name}」？\nscores 目录里的图片文件也会一起删掉。`)) return;
        const idx = await window.desktop.deleteScore(scoreState.cat, item.id);
        if (idx) {
          scoreState.data = { guitar: idx.guitar || [], jianpu: idx.jianpu || [] };
          renderScores();
          toast("已删除");
        }
      });
      card.appendChild(del);
    }

    grid.appendChild(card);
  }
}

/* ---- 大图查看 ---- */

const viewerStage = $("#viewerStage");
const viewerImg = $("#viewerImg");

function setZoom(z) {
  view.zoom = clamp(z, 0.5, 6);
  viewerImg.style.maxWidth = "none";
  viewerImg.style.width = `${Math.round(view.base * view.zoom)}px`;
  $("#vZoom").textContent = `${Math.round(view.zoom * 100)}%`;
}

function fitViewer() {
  view.base = Math.max(240, viewerStage.clientWidth - 32);
}

function openViewer(item) {
  viewerImg.src = scoreSrc(item);
  $("#viewerName").textContent = item.name;
  setAuto(false);
  setOnTop(false);
  $("#viewer").classList.remove("hidden");
  view.open = true;
  requestAnimationFrame(() => {
    fitViewer();
    setZoom(1);
    viewerStage.scrollTop = 0;
    viewerStage.scrollLeft = 0;
  });
}

function closeViewer() {
  setAuto(false);
  setOnTop(false);
  $("#viewer").classList.add("hidden");
  view.open = false;
  viewerImg.removeAttribute("src");
}

$("#vZoomIn").addEventListener("click", () => setZoom(view.zoom * 1.2));
$("#vZoomOut").addEventListener("click", () => setZoom(view.zoom / 1.2));
$("#vFit").addEventListener("click", () => { fitViewer(); setZoom(1); });
$("#vClose").addEventListener("click", closeViewer);

let dragState = null;
viewerStage.addEventListener("pointerdown", (e) => {
  if (autoOn) setAuto(false);
  dragState = { x: e.clientX, y: e.clientY, l: viewerStage.scrollLeft, t: viewerStage.scrollTop };
  viewerStage.classList.add("dragging");
  try { viewerStage.setPointerCapture(e.pointerId); } catch {}
});
viewerStage.addEventListener("pointermove", (e) => {
  if (!dragState) return;
  viewerStage.scrollLeft = dragState.l - (e.clientX - dragState.x);
  viewerStage.scrollTop = dragState.t - (e.clientY - dragState.y);
});
["pointerup", "pointercancel"].forEach((ev) =>
  window.addEventListener(ev, () => {
    dragState = null;
    viewerStage.classList.remove("dragging");
  })
);

viewerStage.addEventListener("wheel", (e) => {
  if (!e.ctrlKey) {
    // 手动滚 = 用户接管，先停自动
    if (autoOn) setAuto(false);
    return;
  }
  e.preventDefault();
  setZoom(view.zoom * (e.deltaY < 0 ? 1.12 : 0.89));
}, { passive: false });

/* ---- 自动滚动：一边看谱一边弹琴 ---- */

let autoRaf = 0;
let autoLast = 0;
let autoAcc = 0;
let autoOn = false;

function setAuto(on) {
  autoOn = on;
  const btn = $("#vAutoScroll");
  btn.classList.toggle("on", on);
  btn.textContent = on ? "停滚" : "自动滚";

  if (autoRaf) cancelAnimationFrame(autoRaf);
  autoRaf = 0;
  if (!on) return;

  autoLast = performance.now();
  autoAcc = 0;
  autoRaf = requestAnimationFrame(autoStep);
}

function autoStep(t) {
  if (!autoOn) return;

  const dt = clamp((t - autoLast) / 1000, 0, 0.12);
  autoLast = t;

  const maxTop = viewerStage.scrollHeight - viewerStage.clientHeight;
  if (maxTop <= 2) {
    setAuto(false);
    toast("这张图一屏就放下了，先放大再看");
    return;
  }
  if (viewerStage.scrollTop >= maxTop - 1) {
    setAuto(false);
    toast("到底了");
    return;
  }

  autoAcc += Number($("#vSpeed").value) * dt;
  if (autoAcc >= 1) {
    const d = Math.floor(autoAcc);
    autoAcc -= d;
    viewerStage.scrollTop = Math.min(maxTop, viewerStage.scrollTop + d);
  }

  autoRaf = requestAnimationFrame(autoStep);
}

/* ---- 窗口置顶 ---- */

function setOnTop(on) {
  if (!isDesktop) return;
  const btn = $("#vOnTop");
  btn.classList.toggle("on", on);
  btn.textContent = on ? "已置顶" : "置顶";
  window.desktop.setOnTop(on).catch(() => {});
}

$("#vOnTop").addEventListener("click", () => {
  if (!isDesktop) return;
  setOnTop(!$("#vOnTop").classList.contains("on"));
});

$("#vAutoScroll").addEventListener("click", () => {
  if (!view.open) return;

  if (!autoOn) {
    // 已经滚到底了就从头来
    const maxTop = viewerStage.scrollHeight - viewerStage.clientHeight;
    if (maxTop > 2 && viewerStage.scrollTop >= maxTop - 2) viewerStage.scrollTop = 0;
  }
  setAuto(!autoOn);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && view.open) closeViewer();
});

window.addEventListener("resize", () => {
  if (!view.open) return;
  fitViewer();
  setZoom(view.zoom);
});

/* ---- 导入 / 分类 ---- */

document.querySelectorAll("#scoreCat .seg-btn").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll("#scoreCat .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    scoreState.cat = b.dataset.cat;
    if (scoreState.loaded) renderScores();
    else loadScores();
  });
});

$("#btnScoreAdd").addEventListener("click", async () => {
  if (!isDesktop) return;
  const idx = await window.desktop.addScores(scoreState.cat);
  if (!idx) return;
  scoreState.data = { guitar: idx.guitar || [], jianpu: idx.jianpu || [] };
  scoreState.loaded = true;
  renderScores();
  toast(`已加入${CAT_NAME[scoreState.cat]}`);
});

$("#btnScoreFolder").addEventListener("click", () => {
  if (!isDesktop) return;
  window.desktop.openScoresFolder(scoreState.cat);
});

/* ================= 初始化 ================= */

renderPitchAnswers("diatonic");
newPitchQuestion();

if (isDesktop) {
  window.desktop.getInfo().then((info) => {
    if (info && info.lanUrls && info.lanUrls.length) {
      console.log("手机访问地址：", info.lanUrls.join("  "));
    }
  });
}
