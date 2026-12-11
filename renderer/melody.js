/* 唱谱评测 · 界面层
 *
 * 判定逻辑全在 melody-core.js，这里只管 DOM 状态机和与音频引擎的交互。
 */

import {
  parseJianpu, toAbsolute, scoreRange, suggestShift,
  keyLabelAfterShift, midiToLabel, analyzeFree, segmentTrack,
} from "./melody-core.js";

const RANGE_LOW = 36;    // C2
const RANGE_HIGH = 84;   // C6

const DEMO_SCORE = "1 2 3 5 | 6 5 3 - | 2 3 5 3 | 2 - - -";

const MIN_BPM = 40;
const MAX_BPM = 160;

const MAX_REC_SEC = 120;   // 自由唱没有固定长度，防止忘记停止

const $ = (id) => document.getElementById(id);

/** 录制状态机 */
const REC_IDLE = 0;
const REC_LIVE = 2;    // 正在采集

export function initMelody({ piano, tuner, toast, getMicOn }) {
  const el = {
    text: $("mlText"),
    textBlock: $("mlTextBlock"),
    help: $("mlHelp"),
    msg: $("mlMsg"),
    tuneBlock: $("mlTuneBlock"),
    origRange: $("mlOrigRange"),
    keyNow: $("mlKeyNow"),
    shift: $("mlShift"),
    shiftVal: $("mlShiftVal"),
    low: $("mlLow"),
    high: $("mlHigh"),
    rangeMsg: $("mlRangeMsg"),
    previewBlock: $("mlPreviewBlock"),
    notes: $("mlNotes"),
    recBlock: $("mlRecBlock"),
    rec: $("btnMlRec"),
    listen: $("btnMlListen"),
    bpm: $("mlBpm"),
    recHint: $("mlRecHint"),
    progressBar: $("mlProgressBar"),
    reportBlock: $("mlReportBlock"),
    report: $("mlReport"),
  };

  let score = null;
  let shift = 0;

  // 录制状态提前声明：doParse 会检查 recState，避免 TDZ
  let recState = REC_IDLE;
  let recToken = 0;            // 每次开始/中断自增，用来打断旧的 await
  let recTrack = [];           // { t, freq, clarity }
  let recStartAt = 0;          // performance.now()
  let recTimer = 0;            // 录制中刷新状态的 interval
  let recUnsub = null;
  let recRaf = 0;
  let clickNodes = [];
  let recorder = null;
  let recChunks = [];
  let lastAudio = null;        // { url, offset }
  let lastResult = null;       // 上一次 analyzeFree 的结果，回放要用里面的 at
  let lastHighlight = -1;
  let audioEl = null;
  let audioStopTimer = 0;

  /* ================= 音域下拉 ================= */

  for (let m = RANGE_LOW; m <= RANGE_HIGH; m++) {
    const text = midiToLabel(m);
    el.low.add(new Option(text, String(m)));
    el.high.add(new Option(text, String(m)));
  }
  el.low.value = "48";    // C3
  el.high.value = "65";   // F4

  /* ================= 小工具 ================= */

  function setMsg(target, text, kind = "") {
    target.textContent = text;
    target.className = "ml-msg" + (kind ? " " + kind : "");
  }

  function fmtBeats(b) {
    return Number.isInteger(b) ? String(b) : b.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  }

  function readBpm() {
    const v = Number(el.bpm.value);
    if (!Number.isFinite(v)) return 80;
    return Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(v)));
  }

  function cellOf(index) {
    return el.notes.querySelector(`.ml-note[data-i="${index}"]`);
  }

  /* ================= 解析 ================= */

  function doParse() {
    if (recState !== REC_IDLE) abortRecording();

    const parsed = parseJianpu(el.text.value);

    // 谱子变了，上一次录的音就对不上了
    dropLastAudio();
    clearPaint();

    if (!parsed.ok) {
      score = null;
      setMsg(el.msg, parsed.error, "bad");
      el.tuneBlock.hidden = true;
      el.previewBlock.hidden = true;
      el.recBlock.hidden = true;
      el.reportBlock.hidden = true;
      refreshRecButton();
      return;
    }

    score = parsed;
    shift = suggestShift(score, Number(el.low.value), Number(el.high.value));
    el.shift.value = String(shift);

    const sung = score.notes.filter((n) => !n.rest).length;
    const warn = score.warnings.length ? `（${score.warnings[0]}）` : "";
    setMsg(el.msg, `${sung} 个音 / ${fmtBeats(score.totalBeats)} 拍${warn}`, "good");

    el.tuneBlock.hidden = false;
    el.previewBlock.hidden = false;
    el.recBlock.hidden = false;
    el.reportBlock.hidden = true;

    renderTune();
    renderPreview();
    refreshRecButton();
  }

  /* ================= 定调 ================= */

  function renderTune() {
    if (!score) return;

    const orig = scoreRange(score, 0);
    el.origRange.textContent = `${midiToLabel(orig.min)} – ${midiToLabel(orig.max)}（跨度 ${orig.max - orig.min} 个半音）`;
    el.keyNow.textContent = keyLabelAfterShift(score, shift);
    el.shiftVal.textContent = shift > 0 ? `+${shift}` : String(shift);

    const low = Number(el.low.value);
    const high = Number(el.high.value);
    const now = scoreRange(score, shift);

    if (low >= high) {
      setMsg(el.rangeMsg, "上限要高于下限", "bad");
    } else if (now.min < low || now.max > high) {
      setMsg(el.rangeMsg, `移调后 ${midiToLabel(now.min)}–${midiToLabel(now.max)}，超出音域`, "bad");
    } else {
      setMsg(el.rangeMsg, `移调后 ${midiToLabel(now.min)}–${midiToLabel(now.max)}`, "good");
    }
  }

  /* ================= 预览 ================= */

  function degLabel(n) {
    if (n.rest) return "0";
    let s = String(n.deg);
    if (n.acc > 0) s = "#" + s;
    else if (n.acc < 0) s = "b" + s;
    if (n.oct > 0) s += "'".repeat(n.oct);
    else if (n.oct < 0) s += ",".repeat(-n.oct);
    return s;
  }

  function renderPreview() {
    if (!score) return;
    const abs = toAbsolute(score, shift);
    const frag = document.createDocumentFragment();

    for (const n of abs) {
      const cell = document.createElement("div");
      cell.className = "ml-note" + (n.rest ? " rest" : "");
      cell.dataset.i = String(n.i);
      if (n.midi !== null) cell.dataset.midi = String(n.midi);

      const deg = document.createElement("div");
      deg.className = "ml-note-deg";
      deg.textContent = degLabel(n);

      const name = document.createElement("div");
      name.className = "ml-note-name";
      name.textContent = n.rest ? "休止" : n.label;

      cell.append(deg, name);
      frag.appendChild(cell);
    }

    el.notes.replaceChildren(frag);
  }

  function paintNote(index, status, cents) {
    const cell = cellOf(index);
    if (!cell) return;
    cell.classList.remove("good", "warn", "bad", "empty");
    cell.classList.add(status);
    if (cents !== null && cents !== undefined) {
      let tag = cell.querySelector(".ml-note-cents");
      if (!tag) {
        tag = document.createElement("div");
        tag.className = "ml-note-cents";
        cell.appendChild(tag);
      }
      tag.textContent = `${cents > 0 ? "+" : ""}${cents}`;
    }
  }

  function clearPaint() {
    for (const cell of el.notes.querySelectorAll(".ml-note")) {
      cell.classList.remove("good", "warn", "bad", "empty", "active");
      cell.querySelector(".ml-note-cents")?.remove();
    }
  }

  /* ================= 录制 ================= */

  function refreshRecButton() {
    const micOn = getMicOn();

    if (recState === REC_LIVE) {
      el.rec.disabled = false;
      el.rec.textContent = "停止";
      el.rec.classList.add("recording");
      el.listen.disabled = true;
      return;
    }

    el.rec.textContent = "开始唱";
    el.rec.classList.remove("recording");
    el.rec.disabled = !(micOn && score);
    el.listen.disabled = !score;

    if (!micOn) el.recHint.textContent = "先开启麦克风（标题栏那个按钮）";
    else if (!score) el.recHint.textContent = "先解析谱子";
    else el.recHint.textContent = "点「开始唱」，照谱唱，唱完点「停止」";
    el.recHint.className = "ml-rec-hint";
  }

  function killClicks() {
    for (const c of clickNodes) {
      try {
        c.g.disconnect();
        c.osc.stop();
      } catch {
        /* 已播完 */
      }
    }
    clickNodes = [];
  }

  /** 可被 recToken 打断的等待 */
  async function wait(ms) {
    const token = recToken;
    const step = 40;
    let left = ms;
    while (left > 0 && token === recToken) {
      const d = Math.min(step, left);
      await new Promise((r) => setTimeout(r, d));
      left -= d;
    }
    return token === recToken;
  }

  function onRecPitch({ freq, clarity, gated }) {
    if (recState !== REC_LIVE) return;
    if (gated) return;
    const t = (performance.now() - recStartAt) / 1000;
    recTrack.push({ t, freq: freq && freq > 0 ? freq : 0, clarity });
  }

  function animateProgress(durMs) {
    const token = recToken;
    const t0 = performance.now();
    el.progressBar.style.width = "0%";
    const step = () => {
      if (token !== recToken) return;
      const p = Math.min(1, (performance.now() - t0) / durMs);
      el.progressBar.style.width = (p * 100).toFixed(1) + "%";
      if (p < 1) recRaf = requestAnimationFrame(step);
    };
    step();
  }

  function startMediaRecorder() {
    recChunks = [];
    recorder = null;
    const stream = tuner.stream;
    if (!stream || typeof MediaRecorder === "undefined") return;
    try {
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) recChunks.push(e.data);
      };
      recorder.start();
    } catch {
      recorder = null;   // 回放不可用，但判定照常
    }
  }

  function stopMediaRecorder(offsetSec = 0) {
    if (!recorder || recorder.state === "inactive") {
      recorder = null;
      return;
    }
    const r = recorder;
    recorder = null;
    r.onstop = () => {
      try {
        const blob = new Blob(recChunks, { type: r.mimeType || "audio/webm" });
        recChunks = [];
        if (lastAudio?.url) URL.revokeObjectURL(lastAudio.url);
        lastAudio = { url: URL.createObjectURL(blob), offset: offsetSec };
      } catch {
        lastAudio = null;
      }
    };
    r.stop();
  }

  /** 中断时丢掉录音，什么都不留 */
  function discardMediaRecorder() {
    if (recorder && recorder.state !== "inactive") {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try {
        recorder.stop();
      } catch {
        /* 已经停了 */
      }
    }
    recorder = null;
    recChunks = [];
  }

  /** 换谱子就把旧录音作废，否则点音符回放会听到上一次、位置还对不上 */
  function dropLastAudio() {
    if (lastAudio?.url) URL.revokeObjectURL(lastAudio.url);
    lastAudio = null;
    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.removeAttribute("src");
      } catch {
        /* 忽略 */
      }
    }
  }

  function startRecording() {
    if (!score || recState !== REC_IDLE) return;
    if (!getMicOn()) {
      toast("先开启麦克风");
      return;
    }

    clearPaint();
    el.reportBlock.hidden = true;
    recTrack = [];
    lastResult = null;
    dropLastAudio();
    lastHighlight = -1;
    killClicks();

    // 放不下就先把输入区和定调区收起来，录制时一屏能看见谱子 + 按钮
    el.textBlock.hidden = true;
    el.tuneBlock.hidden = true;

    // 不放预备拍、不定总时长：你唱多慢、中间停多久都行。
    // 音符是录完之后从音高曲线里切出来的，不靠时间轴推。
    recStartAt = performance.now();
    recToken++;
    recState = REC_LIVE;
    recUnsub = tuner.onPitch(onRecPitch);
    refreshRecButton();
    startMediaRecorder();

    el.recHint.textContent = "正在录，照谱唱，唱完点「停止」";
    el.recHint.className = "ml-rec-hint rec";
    el.progressBar.style.width = "0%";
    startLiveStatus();
  }

  /** 录制中每 300ms 刷新一次进度：已录秒数 + 当前能切出几个音 */
  function startLiveStatus() {
    clearInterval(recTimer);
    recTimer = setInterval(() => {
      if (recState !== REC_LIVE) {
        clearInterval(recTimer);
        recTimer = 0;
        return;
      }
      const sec = (performance.now() - recStartAt) / 1000;
      const got = segmentTrack(recTrack).length;
      el.progressBar.style.width = Math.min(100, (sec / MAX_REC_SEC) * 100).toFixed(1) + "%";
      el.recHint.textContent = `已录 ${sec.toFixed(1)} 秒 · 识别到 ${got} 个音`;
      if (sec >= MAX_REC_SEC) finishRecording();
    }, 300);
  }

  function stopRecording() {
    if (recState !== REC_LIVE) return;
    finishRecording();
  }

  function finishRecording() {
    const recSec = (performance.now() - recStartAt) / 1000;
    recState = REC_IDLE;
    recToken++;
    stopCapture();
    clearInterval(recTimer);
    recTimer = 0;
    el.progressBar.style.width = "100%";
    refreshRecButton();

    const frames = recTrack.filter((f) => f.freq > 0).length;
    if (frames < 8 || recSec < 0.5) {
      el.recHint.textContent = "录得太短，或者没采到声音。检查麦克风再试一次";
      el.recHint.className = "ml-rec-hint bad";
      return;
    }

    // 音频就是录制的原始时间轴，回放不用跳过任何偏移
    stopMediaRecorder(0);

    const result = analyzeFree(recTrack, score, { shift });
    lastResult = result;

    if (!result.ok) {
      el.recHint.textContent = result.error;
      el.recHint.className = "ml-rec-hint bad";
      el.reportBlock.hidden = true;
      return;
    }

    el.recHint.textContent = `录了 ${recSec.toFixed(1)} 秒，识别到 ${result.sungCount} 个音`;
    el.recHint.className = "ml-rec-hint live";
    renderReport(result);
  }

  function abortRecording() {
    recToken++;
    recState = REC_IDLE;
    stopCapture();
    clearInterval(recTimer);
    recTimer = 0;
    discardMediaRecorder();
    el.progressBar.style.width = "0%";
    el.recHint.textContent = "已中断";
    el.recHint.className = "ml-rec-hint";
    refreshRecButton();
  }

  function stopCapture() {
    if (recUnsub) {
      recUnsub();
      recUnsub = null;
    }
    cancelAnimationFrame(recRaf);
    killClicks();
    if (lastHighlight >= 0) cellOf(lastHighlight)?.classList.remove("active");
    lastHighlight = -1;

    // 录制结束，把收起的两块放回来
    el.textBlock.hidden = false;
    el.tuneBlock.hidden = !score;
  }

  /* ================= 参考旋律 ================= */

  async function listenOnce() {
    if (!score || recState !== REC_IDLE) return;

    const spb = 60 / readBpm();
    await piano.ready();

    el.listen.disabled = true;
    el.recHint.textContent = "播放参考旋律…";
    el.recHint.className = "ml-rec-hint";

    clearPaint();
    recToken++;
    const token = recToken;

    let end = 0;
    const LEAD = 0.12;
    for (const n of score.notes) {
      if (n.rest) continue;
      const dur = Math.max(0.3, n.beats * spb * 0.92);
      // delay 用固定值，不用 at - ctx.currentTime：循环里 currentTime 每次都在变，
      // 累加下来整条旋律会往后漂
      piano.tone(n.midi + shift, dur, LEAD + n.start * spb);
      end = Math.max(end, LEAD + n.start * spb + dur);
    }

    const totalMs = (end + 0.25) * 1000;
    animateProgress(totalMs);
    if (!(await wait(totalMs)) || token !== recToken) return;

    el.recHint.textContent = "听完了，点「开始唱」，照谱慢慢唱";
    el.recHint.className = "ml-rec-hint";
    refreshRecButton();
  }

  /* ================= 回放 ================= */

  function playNoteAudio(index) {
    if (!lastAudio || !lastResult) return false;

    // 自由唱没有固定时间轴，回放位置取这个音被切出来的实际起点
    const seg = lastResult.segs.find((s) => s.note.i === index);
    if (!seg || seg.at === null || seg.at === undefined) return false;

    if (!audioEl) audioEl = new Audio();
    if (audioEl.src !== lastAudio.url) {
      audioEl.src = lastAudio.url;
      audioEl.load();
    }
    clearTimeout(audioStopTimer);

    const startAt = Math.max(0, lastAudio.offset + seg.at - 0.1);
    const durMs = Math.max(450, (seg.dur || 0.6) * 1000 + 200);

    const play = () => {
      audioEl.currentTime = startAt;
      audioEl.play().catch(() => {});
      audioStopTimer = setTimeout(() => {
        try {
          audioEl.pause();
        } catch {
          /* 已经停了 */
        }
      }, durMs);
    };

    if (audioEl.readyState >= 1) play();
    else audioEl.addEventListener("loadedmetadata", play, { once: true });
    return true;
  }

  /* ================= 报告 ================= */

  function renderReport(result) {
    el.reportBlock.hidden = false;

    if (!result.ok) {
      const bad = document.createElement("div");
      bad.className = "ml-msg bad";
      bad.textContent = result.error;
      el.report.replaceChildren(bad);
      return;
    }

    clearPaint();
    for (const s of result.segs) {
      if (s.status === "empty") paintNote(s.note.i, "empty", null);
      else paintNote(s.note.i, s.status, s.cents);
    }

    const frag = document.createDocumentFragment();

    // 判定出你唱的是哪个调
    const dKey = result.shiftKey;
    const keyLine = document.createElement("div");
    keyLine.className = "ml-verdict";
    const big = document.createElement("div");
    big.className = "ml-verdict-key";
    if (dKey === 0) {
      big.textContent = `1 = ${result.keyLabel}`;
    } else {
      big.textContent = `你唱的是 ${dKey > 0 ? "升" : "降"} ${Math.abs(dKey)} 个半音的调`;
    }
    const sub = document.createElement("div");
    sub.className = "ml-verdict-sub";
    sub.textContent = dKey === 0
      ? `跟谱子选的调一致`
      : `谱子设的是 1 = ${keyLabelAfterShift(score, shift)}，实际落在 1 = ${result.keyLabel}`;
    keyLine.append(big, sub);

    // 统计
    const sm = result.summary;
    const missed = sm.totalNotes - sm.sungNotes;
    const stats = document.createElement("div");
    stats.className = "ml-stat-row";
    stats.append(
      spanWith("音准", `${sm.inTune} / ${sm.sungNotes} 个音在 ±25 音分内`),
      spanWith("平均偏差", sm.avgAbsCents === null ? "—" : `${sm.avgAbsCents} 音分`),
      spanWith("音程", `${sm.intervalOk} / ${sm.intervalTotal} 处正确`),
    );
    if (missed > 0) stats.append(spanWith("没唱", `${missed} 个音`));
    if (result.extraCount > 0) stats.append(spanWith("多唱", `${result.extraCount} 个音`));

    frag.append(keyLine, stats);

    // 问题清单
    frag.append(buildIssues(result, true));

    // 报告滚到底后录制按钮已经在屏幕外，给条回去的路
    const again = document.createElement("div");
    again.className = "ml-actions";
    const againBtn = document.createElement("button");
    againBtn.className = "btn sm";
    againBtn.textContent = "再录一次";
    againBtn.addEventListener("click", () => {
      el.recBlock.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    again.append(againBtn);
    frag.append(again);

    el.report.replaceChildren(frag);

    // 报告在面板最下面，录完直接把人带到这儿，不用自己滚
    el.reportBlock.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  function spanWith(label, value) {
    const s = document.createElement("span");
    s.textContent = label + " ";
    const b = document.createElement("b");
    b.textContent = value;
    s.appendChild(b);
    return s;
  }

  function buildIssues(result, includeHints) {
    const box = document.createElement("div");
    box.className = "ml-issues";

    const worst = result.segs
      .filter((s) => s.cents !== null && Math.abs(s.cents) > 25)
      .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))
      .slice(0, 3);

    for (const s of worst) {
      const line = document.createElement("div");
      line.className = "ml-issue" + (Math.abs(s.cents) > 50 ? " bad" : "");
      const seq = result.segs.indexOf(s) + 1;
      const dir = s.cents > 0 ? "偏高" : "偏低";
      line.innerHTML =
        `第 <b>${seq}</b> 个音 <b>${dir} ${Math.abs(s.cents)} 音分</b>` +
        `（唱成 ${midiToLabel(Math.round(s.aligned))}，应为 ${midiToLabel(s.target + result.shiftKey)}）`;
      box.appendChild(line);
    }

    const broken = result.intervalChecks.filter((c) => !c.ok).slice(0, 3);
    for (const c of broken) {
      const line = document.createElement("div");
      line.className = "ml-issue bad";
      const half = c.diffSemis > 0 ? "多走了" : "少走了";
      line.innerHTML =
        `第 <b>${c.from + 1}→${c.to + 1}</b> 个音之间 ${half} ` +
        `<b>${Math.abs(c.diffSemis).toFixed(2)} 个半音</b>` +
        `（谱子 ${c.expectSemis}，你唱 ${c.actualSemis.toFixed(2)}）`;
      box.appendChild(line);
    }

    // 没唱到的音：不说的话，用户看着一片灰不知道哪里断了
    const missedSegs = result.segs.filter((s) => s.status === "empty");
    if (missedSegs.length) {
      const line = document.createElement("div");
      line.className = "ml-issue";
      const where = missedSegs
        .slice(0, 6)
        .map((s) => result.segs.indexOf(s) + 1)
        .join("、");
      const more = missedSegs.length > 6 ? "…" : "";
      line.innerHTML = `有 <b>${missedSegs.length}</b> 个音没唱到（第 ${where} 个${more}）`;
      box.appendChild(line);
    }

    if (!box.children.length) {
      const line = document.createElement("div");
      line.className = "ml-issue";
      line.textContent = "没有明显问题。音程和音高都在范围内。";
      box.appendChild(line);
    }

    if (includeHints && lastAudio) {
      const tip = document.createElement("div");
      tip.className = "ml-issue";
      tip.style.color = "var(--dim-2)";
      tip.textContent = "点上面任意一个音，可以回放你当时唱的那一段。";
      box.appendChild(tip);
    }

    return box;
  }

  /* ================= 事件 ================= */

  $("btnMlHelp").addEventListener("click", () => {
    el.help.hidden = !el.help.hidden;
  });

  $("btnMlParse").addEventListener("click", doParse);

  $("btnMlDemo").addEventListener("click", () => {
    el.text.value = DEMO_SCORE;
    doParse();
  });

  el.text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      doParse();
    }
  });

  el.shift.addEventListener("input", () => {
    shift = Number(el.shift.value);
    renderTune();
    renderPreview();
    clearPaint();
    el.reportBlock.hidden = true;
  });

  for (const sel of [el.low, el.high]) {
    sel.addEventListener("change", renderTune);
  }

  $("btnMlSuggest").addEventListener("click", () => {
    if (!score) return;
    shift = suggestShift(score, Number(el.low.value), Number(el.high.value));
    el.shift.value = String(shift);
    renderTune();
    renderPreview();
    clearPaint();
    el.reportBlock.hidden = true;
  });

  el.rec.addEventListener("click", () => {
    if (recState === REC_LIVE) stopRecording();
    else startRecording();
  });
  el.listen.addEventListener("click", listenOnce);

  el.bpm.addEventListener("change", () => {
    el.bpm.value = String(readBpm());
  });

  // 点音符：有录音就回放你唱的那段，没有就放参考音
  el.notes.addEventListener("click", async (e) => {
    const cell = e.target.closest(".ml-note");
    if (!cell || cell.classList.contains("rest")) return;
    if (recState !== REC_IDLE) return;

    const idx = Number(cell.dataset.i);
    if (playNoteAudio(idx)) {
      cell.classList.add("active");
      setTimeout(() => cell.classList.remove("active"), 300);
      return;
    }

    const midi = Number(cell.dataset.midi);
    if (!Number.isFinite(midi)) return;
    cell.classList.add("active");
    setTimeout(() => cell.classList.remove("active"), 280);
    try {
      await piano.tone(midi, 0.9);
    } catch {
      toast("发声失败，先点一下页面再试");
    }
  });

  /* ================= 生命周期 ================= */

  function onEnter() {
    // 第一次进来直接给个示例并解析好，之后保留用户自己的状态
    if (!score) {
      if (!el.text.value.trim()) el.text.value = DEMO_SCORE;
      doParse();
    } else {
      refreshRecButton();
    }
  }

  function onLeave() {
    // 录制中：中断。只在试听：recToken 自增就能让那个 await 提前收手
    if (recState !== REC_IDLE) abortRecording();
    else recToken++;
  }

  function onMicChange() {
    refreshRecButton();
  }

  // 初始化时不要调 refreshRecButton：它会去读宿主模块的 micOn，
  // 而那个变量可能还没初始化。这里只给静态初值，等 onEnter / onMicChange 再刷新。
  el.rec.disabled = true;
  el.listen.disabled = true;

  return { onEnter, onLeave, onMicChange };
}
