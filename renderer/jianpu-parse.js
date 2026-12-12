/* 简谱解析 · 纯逻辑层（文本 → 乐谱模型）
 *
 * 这一层只负责「把用户敲的字变成结构化数据」，不碰 DOM、不碰
 * AudioContext、不决定任何音色。要改输入语法（多认一个符号、支持
 * 拍号、支持反复记号），只改这个文件；发声在 score-play.js，判分在
 * melody-core.js，两边都不受影响。
 *
 * 简谱约定（首调记法）：
 *   1-7  音级，1 为主音，按大调音阶映射（1 2 3 4 5 6 7 = 全全半全全全半）
 *   #/b  前缀升降
 *   '    上标，高八度（可叠加）
 *   ,    下标，低八度（可叠加）
 *   _    后缀，时值减半（可叠加）
 *   .    后缀，附点，×1.5
 *   -    独占一个 token，表示前一个音延长一拍
 *   ~    独占一个 token，连音符：和前一个音合成一个长音，只击键一次
 *   0    休止
 *   |    小节线，解析时忽略
 */

export const SCALE = [0, 2, 4, 5, 7, 9, 11];
export const PC_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const NOTE_RE = /^([#b]?)([0-7])(['’,，]*)([._]*)$/;

/**
 * 调号：1=C / 1=bB / 1=#F。
 *
 * 行尾允许跟一个拍号（`1=G 4/4`）——简谱习惯把调号和拍号写在同一行，
 * 而拍号目前没有实现（节奏一律按 4/4 排）。不认这一行的话，两个 token
 * 都会被当成看不懂的符号跳过，调号就默默退回 C，整曲错五度还听不出来。
 * 与其逼用户改写法，不如认下来、把拍号忽略掉。
 */
const KEY_RE = /^\s*1\s*=\s*([#b]?)([a-gA-G])\s*(?:\d+\s*\/\s*\d+)?\s*$/;

/**
 * 这一行是不是调号行？给「列表预览跳过第一行」这类判断用，
 * 免得别处再抄一份正则、抄出方向不一致。
 * @param {string} line
 */
export function isKeyLine(line) {
  return KEY_RE.test(line);
}

/** 连音符：半角 ~ 和全角 ～ 都认 */
const TIE_TOKENS = new Set(["~", "～"]);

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
 *
 * notes 里的连音信息用两个标记表示，音本身仍各自占一个格子（谱面不变）：
 *   note.tieToNext   true = 这个音和后面那个音连成一个长音
 *   note.tieFromPrev true = 这个音是被前面连过来的，发声时不再击键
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
  let tieFrom = -1;      // 等待被连到下一个音的那个音的下标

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

    if (TIE_TOKENS.has(tok)) {
      if (!notes.length) {
        warnings.push("开头出现了连音符，已忽略");
        continue;
      }
      if (tieFrom >= 0) {
        warnings.push("连音符不能连着写，已忽略后一个");
        continue;
      }
      if (notes[notes.length - 1].rest) {
        warnings.push("连音符前面是休止符，已忽略");
        continue;
      }
      tieFrom = notes.length - 1;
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

    const note = {
      deg,
      acc,
      oct,
      beats,
      start: beat,
      midi,
      rest: isRest,
      raw: tok,
      tieToNext: false,
      tieFromPrev: false,
    };

    // 连音符必须连同一个音高，否则只能是笔误，当两个音处理并提示
    if (tieFrom >= 0) {
      const prev = notes[tieFrom];
      if (isRest || prev.midi !== midi) {
        const a = prev.rest ? "休止" : `「${prev.raw}」`;
        const b = isRest ? "休止" : `「${tok}」`;
        warnings.push(`连音符两边不是同一个音（${a} 和 ${b}），已当成两个音`);
      } else {
        prev.tieToNext = true;
        note.tieFromPrev = true;
      }
      tieFrom = -1;
    }

    notes.push(note);
    beat += beats;
  }

  if (tieFrom >= 0) warnings.push("连音符后面没有音，已忽略");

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
    tieToNext: n.tieToNext,
    tieFromPrev: n.tieFromPrev,
    midi: n.rest ? null : n.midi + shift,
    label: n.rest ? "休止" : midiToLabel(n.midi + shift),
  }));
}

/** 移调后 `1` 落在哪个音上，用于显示「1 = G3」 */
export function keyLabelAfterShift(score, shift = 0) {
  const rootMidi = score.rootPc + (score.baseOct + 1) * 12 + shift;
  return midiToLabel(rootMidi);
}
