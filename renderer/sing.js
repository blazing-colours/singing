/* 跟唱模唱：出一个音名，你唱准了才算过 */

import { midiLabel, midiToFreq, analyzeFreq } from "./theory.js";
import { $, clamp, pick, piano, toast, record, ensureMic } from "./shared.js";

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

/** 进度条走时靠外层的 rAF 每帧推一下，不用自己的定时器 */
export { updateSingProgress };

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

/** 麦克风开着的时候，音高帧从这里进来 */
export function singOnPitch(freq) {
  if (singState.phase !== "listening") return;
  collectSingSample(freq);
}

$("#btnSingNew").addEventListener("click", newSingQuestion);
$("#btnSingStart").addEventListener("click", startSinging);
$("#btnSingPlay").addEventListener("click", () => playTarget(true));
$("#singTol").addEventListener("change", () => { singState.tol = Number($("#singTol").value); });
$("#singHint").addEventListener("change", () => updateSingHint());
$("#singRange").addEventListener("change", () => { if (singState.target === null) newSingQuestion(); });
