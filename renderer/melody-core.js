/* 唱谱评测 · 判定层（录音 → 对比结果）
 *
 * 只做「把你唱的和谱子对上」这一件事：从音高曲线切音、找调、序列对齐、
 * 算音分偏差。不解析简谱（那是 jianpu-parse.js）、不产发声事件
 * （score-play.js）、不碰 DOM 和 AudioContext。
 *
 * 分层之后改一边不用怕碰坏另一边：改输入语法不影响判定阈值，
 * 改音色不影响切音规则。
 */

import { freqToMidi } from "./theory.js";
import { keyLabelAfterShift } from "./jianpu-parse.js";

/* ================= 分析：把一次录音和谱子对上 ================= */

const OCTAVE_FOLD_LIMIT = 6;   // 半音。超过这个数就当八度错位处理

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
 * 核心假设只有一条：你唱的音高序列和谱子的音高序列能对上。
 * 不假设「第 n 个音出现在第 n 拍」—— 你爱唱多慢、中间停顿多久都行，
 * 程序自己从音高曲线里切出「你唱了几个音」，再和谱子做序列对齐。
 * 多唱的音、漏唱的音都不会连累后面。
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
 * 自由唱分析：切音 → 估调 → 序列对齐 → 逐音判偏差 + 音程检查。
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
