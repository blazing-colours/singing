/* 音程：比大小 + 听辨名称 */
/* 比较是快速反应训练，答完自动翻下一题；听辨留时间把音程听熟，交给「下一题」 */

import { INTERVAL_NAMES, midiLabel } from "./theory.js";
import { $, randInt, piano, record } from "./shared.js";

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

export function newIntervalQuestion() {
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

function playIntervalPair({ r1, s1, r2, s2 }) {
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

  // seq 用来作废跨题目的旧定时器：切模式 / 手动下一题之后它不该再翻页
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

/** tab 切过来时看有没有题目，没有就自动出一题 */
export function intervalHasQuestion() {
  return Boolean(intQuiz.data);
}
