/* 音高听写：放一个音，选出音名 */

import { DIATONIC_PC, CHROMATIC_PC, NOTE_NAMES, SOLFEGE, C4 } from "./theory.js";
import { $, pick, piano, record } from "./shared.js";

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

// 首次进来就要有选项和一道题，否则点「下一题」之前是一片空白
renderPitchAnswers("diatonic");
newPitchQuestion();
