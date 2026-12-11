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
