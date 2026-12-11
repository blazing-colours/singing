/* 唱谱评测 · 纯逻辑层
 *
 * 这里不碰 DOM、不碰 AudioContext，只做数据变换，方便用 node 直接跑测试。
 *
 * 简谱约定（首调记法）：
 *   1-7  音级，1 为主音，按大调音阶映射（1 2 3 4 5 6 7 = 全全半全全全半）
 *   #/b  前缀升降
 *   '    上标，高八度（可叠加）
 *   ,    下标，低八度（可叠加）
 *   _    后缀，时值减半（可叠加）
 *   .    后缀，附点，×1.5
 *   -    独占一个 token，表示前一个音延长一拍
 *   0    休止
 *   |    小节线，解析时忽略
 */

import { freqToMidi } from "./theory.js";

export const SCALE = [0, 2, 4, 5, 7, 9, 11];
export const PC_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const NOTE_RE = /^([#b]?)([0-7])(['’,，]*)([._]*)$/;

/** 调号：1=C / 1=bB / 1=#F */
const KEY_RE = /^\s*1\s*=\s*([#b]?)([a-gA-G])\s*$/;

export const DEFAULT_KEY = { rootPc: 0, name: "C" };

function pcFromName(acc, letter) {
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[letter.toUpperCase()];
  if (base === undefined) return null;
  const v = base + (acc === "#" ? 1 : acc === "b" ? -1 : 0);
  return ((v % 12) + 12) % 12;
}

/**
 * 解析简谱文本
 * @param {string} text
 * @param {{keyPc?: number, baseOct?: number}} opts baseOct 是主音所在的八度，默认 4
 * @returns {{ok:boolean, error?:string, keyName:string, rootPc:number, notes:Array, totalBeats:number, warnings:string[]}}
 */
export function parseJianpu(text, opts = {}) {
  const baseOct = opts.baseOct ?? 4;
  let rootPc = opts.keyPc ?? DEFAULT_KEY.rootPc;
  const warnings = [];

  if (!text || !text.trim()) {
    return { ok: false, error: "还没有输入简谱", notes: [], totalBeats: 0, warnings };
  }

  // 先扫调号：允许写在任意一行，只要前面还没出现音符
  const lines = text.split(/\r?\n/);
  const body = [];
  let keyFound = false;
  for (const line of lines) {
    const m = KEY_RE.exec(line);
    if (m && !keyFound && !body.some((l) => /\d/.test(l))) {
      const pc = pcFromName(m[1], m[2]);
      if (pc !== null) {
        rootPc = pc;
        keyFound = true;
      }
      continue;
    }
    body.push(line);
  }

  const tokens = body
    .join(" ")
    .replace(/\|/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (!tokens.length) {
    return { ok: false, error: "没读到任何音符", notes: [], totalBeats: 0, warnings };
  }

  const notes = [];
  let beat = 0;

  for (const tok of tokens) {
    if (tok === "-") {
      if (!notes.length) {
        warnings.push("开头出现了延长线，已忽略");
        continue;
      }
      const prev = notes[notes.length - 1];
      prev.beats += 1;
      beat += 1;
      continue;
    }

    const m = NOTE_RE.exec(tok);
    if (!m) {
      warnings.push(`看不懂的符号「${tok}」，已跳过`);
      continue;
    }

    const [, accStr, degStr, octStr, durStr] = m;
    const deg = Number(degStr);
    const acc = accStr === "#" ? 1 : accStr === "b" ? -1 : 0;
    const oct = countOctave(octStr);

    let beats = 1;
    for (const ch of durStr) {
      if (ch === "_") beats /= 2;
      else if (ch === ".") beats *= 1.5;
    }

    const isRest = deg === 0;
    const midi = isRest ? null : rootPc + (baseOct + 1) * 12 + SCALE[deg - 1] + acc + oct * 12;

    notes.push({
      deg,
      acc,
      oct,
      beats,
      start: beat,
      midi,
      rest: isRest,
      raw: tok,
    });
    beat += beats;
  }

  if (!notes.some((n) => !n.rest)) {
    return { ok: false, error: "全是休止符，没有可唱的音", notes: [], totalBeats: beat, warnings };
  }

  // 给每个音记下它在数组里的位置：界面按这个位置找格子，分析结果也靠它对回去
  notes.forEach((n, i) => {
    n.i = i;
  });

  return {
    ok: true,
    keyName: PC_NAMES[rootPc],
    rootPc,
    baseOct,
    notes,
    totalBeats: beat,
    warnings,
  };
}

function countOctave(str) {
  if (!str) return 0;
  let n = 0;
  for (const ch of str) {
    if (ch === "'" || ch === "’") n += 1;
    else if (ch === "," || ch === "，") n -= 1;
  }
  return n;
}

/** 每个音的音名，如 G3 */
export function midiToLabel(midi) {
  const pc = ((midi % 12) + 12) % 12;
  return `${PC_NAMES[pc]}${Math.floor(midi / 12) - 1}`;
}

/** 谱子音域（不含休止）；空谱返回 null */
export function scoreRange(score, shift = 0) {
  const ms = score.notes.filter((n) => !n.rest).map((n) => n.midi + shift);
  if (!ms.length) return null;
  return { min: Math.min(...ms), max: Math.max(...ms) };
}

/**
 * 建议移调量：让整条旋律落进 [lowMidi, highMidi]，同时尽量少动
 * 放不下时返回让"越界最少"的那个值
 */
export function suggestShift(score, lowMidi, highMidi) {
  const r = scoreRange(score);
  if (!r) return 0;

  let best = null;
  for (let s = -24; s <= 24; s++) {
    const mn = r.min + s;
    const mx = r.max + s;
    if (mn >= lowMidi && mx <= highMidi) {
      if (best === null || Math.abs(s) < Math.abs(best)) best = s;
    }
  }
  if (best !== null) return best;

  // 音域装不下整条旋律，退而求其次：越界总量最小的
  let bestOver = Infinity;
  let fallback = 0;
  for (let s = -24; s <= 24; s++) {
    const mn = r.min + s;
    const mx = r.max + s;
    const over = Math.max(0, lowMidi - mn) + Math.max(0, mx - highMidi);
    if (over < bestOver || (over === bestOver && Math.abs(s) < Math.abs(fallback))) {
      bestOver = over;
      fallback = s;
    }
  }
  return fallback;
}

/** 移调后的完整音符表（含实际 midi 和音名），给界面渲染用 */
export function toAbsolute(score, shift = 0) {
  return score.notes.map((n) => ({
    i: n.i,
    deg: n.deg,
    oct: n.oct,
    acc: n.acc,
    beats: n.beats,
    start: n.start,
    rest: n.rest,
    raw: n.raw,
    midi: n.rest ? null : n.midi + shift,
    label: n.rest ? "休止" : midiToLabel(n.midi + shift),
  }));
}

/** 移调后 `1` 落在哪个音上，用于显示「1 = G3」 */
export function keyLabelAfterShift(score, shift = 0) {
  const rootMidi = score.rootPc + (score.baseOct + 1) * 12 + shift;
  return midiToLabel(rootMidi);
}

/**
 * 把谱子摊成「先听一遍」用的时间轴，单位为秒，从 0 开始。
 *
 * 只产数据、不碰音频，因此暂停/续播完全由界面层按 seek 重新排程，
 * 不需要去猜 AudioContext 里已经排了多少个音。
 *
 * @param {object} score parseJianpu 的结果
 * @param {{bpm?:number, shift?:number}} opts
 * @returns {{events:Array<{i:number, midi:number, t0:number, dur:number}>, total:number}}
 */
export function buildDemoEvents(score, opts = {}) {
  const bpm = opts.bpm ?? 80;
  const shift = opts.shift ?? 0;
  const spb = 60 / Math.max(20, bpm);

  const events = [];
  let total = 0;

  for (const n of score.notes) {
    const t0 = n.start * spb;
    // 留 8% 的缝，不然连着的同音会粘成一片，听不出有几个音
    const dur = Math.max(0.3, n.beats * spb * 0.92);
    if (t0 + dur > total) total = t0 + dur;
    if (n.rest || n.midi === null || n.midi === undefined) continue;
    events.push({ i: n.i, midi: n.midi + shift, t0, dur });
  }

  return { events, total };
}

/* ================= 分析：把一次录音和谱子对上 ================= */

const OCTAVE_FOLD_LIMIT = 6;   // 半音。超过这个数就当八度错位处理
const EDGE_TRIM = 0.2;         // 每个音窗口首尾各去掉 20%，躲开起音和收音
const MIN_WINDOW = 0.06;       // 秒。窗口窄于这个的两倍就不收边，否则一帧都取不到

/**
 * @param {Array<{t:number, freq:number}>} track t 为相对录制起点的秒数
 * @param {object} score parseJianpu 的返回值
 * @param {{shift?:number, spb?:number, leadBeats?:number}} opts
 */
export function analyzeTake(track, score, opts = {}) {
  const shift = opts.shift ?? 0;
  const spb = opts.spb ?? 0.6;
  const leadBeats = opts.leadBeats ?? 0;

  const targets = score.notes.filter((n) => !n.rest);
  if (!targets.length) return { ok: false, error: "谱子里没有可唱的音" };
  if (!track || track.length < 5) return { ok: false, error: "录音太短，没采到有效音高" };

  // 1) 每个音取窗口内的中位数音高
  const segs = [];
  for (const n of targets) {
    const t0 = (leadBeats + n.start) * spb;
    const t1 = (leadBeats + n.start + n.beats) * spb;
    // 首尾各收 20%，躲开起音的上滑和收音的下掉；但窗口太窄时至少留中间一段
    const span = t1 - t0;
    const pad = span > MIN_WINDOW * 2 ? span * EDGE_TRIM : Math.max(0, (span - MIN_WINDOW) / 2);
    const a = t0 + pad;
    const b = t1 - pad;

    const mids = [];
    for (const f of track) {
      if (f.t < a || f.t >= b) continue;
      if (!f.freq || f.freq <= 0) continue;
      mids.push(freqToMidi(f.freq));
    }
    segs.push({
      note: n,
      target: n.midi + shift,
      actual: mids.length ? median(mids) : null,
      frames: mids.length,
    });
  }

  const valid = segs.filter((s) => s.actual !== null);
  // 短谱（只有两三个音）不该因为样本少就直接判失败，至少要求每个音都采到
  if (valid.length < Math.min(3, segs.length)) {
    return { ok: false, error: "有效音太少（气声或音量不够），换个安静环境重录" };
  }

  // 2) 全局偏移 = 各音 (实际 - 目标) 的中位数
  const deltas = valid.map((s) => s.actual - s.target);
  const shiftReal = median(deltas);
  const shiftKey = Math.round(shiftReal);

  // 3) 逐音对齐到"目标音最近的八度"。
  //    存下 aligned，后面算音程直接用它，绝不能再对音程做折叠 ——
  //    旋律里跨六度、七度很常见，对音程折叠会把 9 个半音折成 -3 个，判定直接反掉。
  for (const s of segs) {
    if (s.actual === null) {
      s.cents = null;
      s.status = "empty";
      s.aligned = null;
      continue;
    }
    const targetWithKey = s.target + shiftKey;
    const d = foldOctave(s.actual - targetWithKey);
    s.aligned = targetWithKey + d;
    s.cents = Math.round(d * 100);
    s.status = Math.abs(s.cents) <= 25 ? "good" : Math.abs(s.cents) <= 50 ? "warn" : "bad";
  }

  // 4) 音程检查：相邻两个有效音之间，唱的音程和谱子的音程差多少
  const intervalChecks = [];
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1];
    const cur = segs[i];
    if (prev.aligned === null || cur.aligned === null) continue;
    const expect = cur.target - prev.target;
    const actual = cur.aligned - prev.aligned;
    const diff = actual - expect;
    intervalChecks.push({
      from: i - 1,
      to: i,
      fromIndex: prev.note.i,
      toIndex: cur.note.i,
      expectSemis: expect,
      actualSemis: Math.round(actual * 100) / 100,
      diffSemis: Math.round(diff * 100) / 100,
      cents: Math.round(diff * 100),
      ok: Math.abs(diff) <= 0.5,
    });
  }

  const tuned = segs.filter((s) => s.status === "good").length;
  const sung = segs.filter((s) => s.status !== "empty").length;
  const absCents = segs.filter((s) => s.cents !== null).map((s) => Math.abs(s.cents));

  return {
    ok: true,
    segs,
    intervalChecks,
    shiftKey,
    shiftReal,
    keyLabel: keyLabelAfterShift(score, shift + shiftKey),
    summary: {
      sungNotes: sung,
      totalNotes: segs.length,
      inTune: tuned,
      avgAbsCents: absCents.length ? Math.round(absCents.reduce((a, b) => a + b, 0) / absCents.length) : null,
      maxAbsCents: absCents.length ? Math.max(...absCents) : null,
      intervalOk: intervalChecks.filter((c) => c.ok).length,
      intervalTotal: intervalChecks.length,
    },
  };
}

function foldOctave(semis) {
  if (Math.abs(semis) <= OCTAVE_FOLD_LIMIT) return semis;
  return semis - 12 * Math.round(semis / 12);
}

export function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/* ================= 自由唱：不跟节奏，先切音再对齐 =================
 *
 * 和 analyzeTake 的根本区别：这里不假设「第 n 个音出现在第 n 拍」。
 * 你爱唱多慢、中间停顿多久都行，程序自己从音高曲线里切出「你唱了几个音」，
 * 再和谱子做序列对齐。多唱的音、漏唱的音都不会连累后面。
 */

const SEG_MIN_DUR = 0.09;      // 秒。短于这个的碎片不算一个音
const SEG_MIN_FRAMES = 4;
const SEG_JOIN_GAP = 0.14;     // 秒。断音短于这个就并回前一个音（气口）
const SEG_PITCH_TOL = 0.8;     // 半音。同一音内部允许的音高抖动
const CLARITY_MIN = 0.55;

const PAIR_MAX = 1.5;          // 半音。差超过这个就认为对不上，宁可算漏唱
const SKIP_COST = 1.0;         // 半音。漏一个音 / 多一个音的代价

function newRun(m, t) {
  return { start: t, end: t, sum: m, n: 1, dev: 0, mids: [m] };
}

/**
 * 从音高曲线里切出音符：连续、音高接近、中间没有长气口的帧归为一个音。
 * @returns {Array<{t0:number, t1:number, dur:number, midi:number, frames:number}>}
 */
export function segmentTrack(track) {
  const raw = [];
  let cur = null;

  for (const f of track) {
    const voiced = f.freq > 0 && (f.clarity === undefined || f.clarity >= CLARITY_MIN);
    if (!voiced) continue;

    const m = freqToMidi(f.freq);
    if (!cur) {
      cur = newRun(m, f.t);
      continue;
    }

    const ref = cur.sum / cur.n;
    const gapOk = f.t - cur.end <= SEG_JOIN_GAP;
    const near = Math.abs(m - ref) <= SEG_PITCH_TOL;

    if (gapOk && near) {
      cur.sum += m;
      cur.n++;
      cur.mids.push(m);
      cur.end = f.t;
      cur.dev = 0;
      continue;
    }

    // 单帧抖一下（颤音、滑音经过）不算换音，连两帧都偏才切
    if (gapOk && cur.dev < 1) {
      cur.dev++;
      cur.sum += m;
      cur.n++;
      cur.mids.push(m);
      cur.end = f.t;
      continue;
    }

    raw.push(cur);
    cur = newRun(m, f.t);
  }
  if (cur) raw.push(cur);

  return raw
    .filter((r) => r.end - r.start >= SEG_MIN_DUR && r.n >= SEG_MIN_FRAMES)
    .map((r) => ({
      t0: r.start,
      t1: r.end,
      dur: r.end - r.start,
      midi: median(r.mids),
      frames: r.n,
    }));
}

/**
 * 粗定调：把唱音和谱音的两两差值做成直方图，取峰值。
 * 唱多唱少会稀释峰值，但动对得上的那些音仍然最多，所以峰值一般落在正确偏移上。
 */
export function estimateShiftByPairs(sungMidis, targetMidis) {
  if (!sungMidis.length || !targetMidis.length) return 0;

  const hist = new Map();
  for (const s of sungMidis) {
    for (const t of targetMidis) {
      const d = s - t;
      if (d < -18 || d > 18) continue;
      const bin = Math.round(d * 2) / 2;
      hist.set(bin, (hist.get(bin) || 0) + 1);
    }
  }

  let best = 0;
  let bestCount = -1;
  for (const [d] of hist) {
    // 相邻半格一起算，避免峰值正好落在两格中间被劈开
    const c = (hist.get(d) || 0) + (hist.get(d - 0.5) || 0) + (hist.get(d + 0.5) || 0);
    if (c > bestCount || (c === bestCount && Math.abs(d) < Math.abs(best))) {
      bestCount = c;
      best = d;
    }
  }
  return Math.round(best);
}

/**
 * 序列对齐（编辑距离）。返回 map：谱子第 j 个音对应唱的第几个音，-1 表示没唱。
 * 配对代价用八度折叠后的音高差，所以 YIN 判低八度不会导致整段对不上。
 */
export function alignByEdit(sung, target, shiftKey) {
  const n = sung.length;
  const m = target.length;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const bt = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));

  for (let i = 1; i <= n; i++) {
    dp[i][0] = i * SKIP_COST;
    bt[i][0] = 3;
  }
  for (let j = 1; j <= m; j++) {
    dp[0][j] = j * SKIP_COST;
    bt[0][j] = 2;
  }

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = Infinity;
      let dir = 2;

      const cost = Math.abs(foldOctave(sung[i - 1] - (target[j - 1] + shiftKey)));
      if (cost <= PAIR_MAX) {
        const v = dp[i - 1][j - 1] + cost;
        if (v < best) {
          best = v;
          dir = 1;
        }
      }
      const vUp = dp[i - 1][j] + SKIP_COST;
      if (vUp < best) {
        best = vUp;
        dir = 3;
      }
      const vLeft = dp[i][j - 1] + SKIP_COST;
      // 平手时优先"跳过这个谱音"，而不是"跨过它去配后面的音"。
      // 例：谱 1 2 3 5 6 5 3，只唱了 1 2 3，末尾的 3 和开头的 3 音高相同，
      // 用 < 会把你唱的第 3 个音配到句尾那个 3 上，中间全标成漏唱。
      if (vLeft <= best) {
        best = vLeft;
        dir = 2;
      }

      dp[i][j] = best;
      bt[i][j] = dir;
    }
  }

  const map = new Array(m).fill(-1);
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && bt[i][j] === 1) {
      map[j - 1] = i - 1;
      i--;
      j--;
    } else if (i > 0 && (j === 0 || bt[i][j] === 3)) {
      i--;
    } else {
      j--;
    }
  }
  return map;
}

/**
 * 自由唱分析。返回结构与 analyzeTake 一致，界面层不用区分。
 * @param {Array<{t:number, freq:number, clarity?:number}>} track
 * @param {object} score parseJianpu 的返回值
 * @param {{shift?:number}} opts
 */
export function analyzeFree(track, score, opts = {}) {
  const shift = opts.shift ?? 0;
  const targets = score.notes.filter((n) => !n.rest);
  if (!targets.length) return { ok: false, error: "谱子里没有可唱的音" };
  if (!track || track.length < 5) return { ok: false, error: "录音太短，没采到有效音高" };

  const notes = segmentTrack(track);
  if (notes.length < Math.min(2, targets.length)) {
    return { ok: false, error: "没切出可用的音：可能音量太小、环境太吵，或者唱得太短" };
  }

  const sungMidis = notes.map((s) => s.midi);
  const targetMidis = targets.map((n) => n.midi + shift);

  let shiftKey = estimateShiftByPairs(sungMidis, targetMidis);
  let map = alignByEdit(sungMidis, targetMidis, shiftKey);

  // 只统计真正配上对的音。没唱的音如果也算进来，会把偏移拖歪
  const collectDeltas = () => {
    const out = [];
    map.forEach((si, j) => {
      if (si >= 0) out.push(sungMidis[si] - targetMidis[j]);
    });
    return out;
  };

  let pairedDeltas = collectDeltas();
  // 直方图只精确到半格，用对齐结果再修一次到整半音
  if (pairedDeltas.length >= Math.max(2, Math.ceil(targets.length * 0.4))) {
    const refined = Math.round(median(pairedDeltas));
    if (refined !== shiftKey) {
      shiftKey = refined;
      map = alignByEdit(sungMidis, targetMidis, shiftKey);
      // 重新对齐后配对变了，差值必须重算，否则 shiftReal 是上一轮的
      pairedDeltas = collectDeltas();
    }
  }
  const shiftReal = pairedDeltas.length ? median(pairedDeltas) : shiftKey;

  const segs = targets.map((n, j) => {
    const target = n.midi + shift;
    const si = map[j];

    if (si < 0) {
      return {
        note: n,
        target,
        actual: null,
        aligned: null,
        cents: null,
        status: "empty",
        frames: 0,
        at: null,
        dur: 0,
      };
    }

    const actual = sungMidis[si];
    // 折叠只作用在单音相对目标的偏差上，绝不能作用在音程上
    const d = foldOctave(actual - (target + shiftKey));
    const cents = Math.round(d * 100);
    return {
      note: n,
      target,
      actual,
      aligned: target + shiftKey + d,
      cents,
      status: Math.abs(cents) <= 25 ? "good" : Math.abs(cents) <= 50 ? "warn" : "bad",
      frames: notes[si].frames,
      at: notes[si].t0,
      dur: notes[si].dur,
    };
  });

  const intervalChecks = [];
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1];
    const cur = segs[i];
    if (prev.aligned === null || cur.aligned === null) continue;
    const expect = cur.target - prev.target;
    const actual = cur.aligned - prev.aligned;
    const diff = actual - expect;
    intervalChecks.push({
      from: i - 1,
      to: i,
      fromIndex: prev.note.i,
      toIndex: cur.note.i,
      expectSemis: expect,
      actualSemis: Math.round(actual * 100) / 100,
      diffSemis: Math.round(diff * 100) / 100,
      cents: Math.round(diff * 100),
      ok: Math.abs(diff) <= 0.5,
    });
  }

  const tuned = segs.filter((s) => s.status === "good").length;
  const sungNotes = segs.filter((s) => s.status !== "empty").length;
  const matchedSung = map.filter((x) => x >= 0).length;
  const absCents = segs.filter((s) => s.cents !== null).map((s) => Math.abs(s.cents));

  return {
    ok: true,
    mode: "free",
    segs,
    intervalChecks,
    shiftKey,
    shiftReal,
    keyLabel: keyLabelAfterShift(score, shift + shiftKey),
    sungCount: notes.length,
    extraCount: notes.length - matchedSung,
    summary: {
      sungNotes,
      totalNotes: segs.length,
      inTune: tuned,
      avgAbsCents: absCents.length ? Math.round(absCents.reduce((a, b) => a + b, 0) / absCents.length) : null,
      maxAbsCents: absCents.length ? Math.max(...absCents) : null,
      intervalOk: intervalChecks.filter((c) => c.ok).length,
      intervalTotal: intervalChecks.length,
    },
  };
}
