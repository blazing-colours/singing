/* 节奏型 · 纯逻辑层
 *
 * 不碰 DOM、不碰 AudioContext。界面层只从这里拿两样东西：
 *   onsets  每小节的拍点位置（排声、判定用）
 *   bars    每小节的音符表（含时值，画谱用）
 *
 * 写法沿用了唱谱页的简谱约定，只是把音级换成 x —— 不用记第二套符号：
 *   x        一拍
 *   x_       半拍          x__    四分之一拍
 *   x.       附点（×1.5）   x_.    附点八分（0.75 拍）
 *   0        休止，同样可以带 _ 和 .
 *   -        延长一拍，贴在前一个音的时值上
 *   |        小节线
 *   (x x x)  三连音：括号里几个音，就把一拍平分成几份
 *
 * 一小节固定 4 拍（4/4）。写少了写多了都直接报错，不做自动补齐 ——
 * 补齐以后你看不出自己写错了，等打的时候才发现拍子对不上。
 */

export const BEATS_PER_BAR = 4;
export const MAX_BARS = 8;

/** 难度库：每小节的拍点位置，单位是「拍」 */
export const PATTERNS = {
  1: [ // 四分音符 + 休止
    [0, 1, 2, 3],
    [0, 1, 2],
    [0, 1, 3],
    [0, 2, 3],
    [0, 2],
  ],
  2: [ // 八分音符
    [0, 0.5, 1, 2, 3],
    [0, 1, 1.5, 2, 3, 3.5],
    [0, 0.5, 1, 1.5, 2, 3],
    [0, 1, 2, 2.5, 3],
    [0, 0.5, 1, 2.5, 3],
  ],
  3: [ // 十六分 / 附点
    [0, 0.25, 0.5, 0.75, 1, 3],
    [0, 0.5, 1, 1.5, 2, 2.75, 3, 3.5],
    [0, 1, 1.25, 1.5, 2, 3, 3.5],
    [0, 0.75, 1.5, 2, 2.5, 3],
    [0, 0.25, 0.5, 1, 2, 2.5, 3.25],
  ],
  4: [ // 切分
    [0.5, 1, 1.5, 2.5, 3, 3.5],
    [0, 1, 1.5, 2, 2.5, 3.5],
    [0.5, 1, 2, 2.5, 3, 3.75],
    [0, 1.25, 1.5, 2, 3, 3.5],
  ],
};

/** 只给拍点时，时值由「到下一个拍点」推出来，最后一个补到小节末。
 *  第一个拍点不在小节头（切分、弱起）时，前面补一个休止 ——
 *  否则画出来的时值加起来不够 4 拍，符头会挤在中间、看着像写错了。
 */
export function onsetsToNotes(onsets) {
  const notes = onsets.map((at, i) => ({
    at,
    dur: (i + 1 < onsets.length ? onsets[i + 1] : BEATS_PER_BAR) - at,
    rest: false,
  }));
  if (onsets.length && onsets[0] > 1e-9) {
    notes.unshift({ at: 0, dur: onsets[0], rest: true });
  }
  return notes;
}

const fail = (error) => ({ ok: false, error, bars: [], onsets: [], totalBars: 0 });

/** 拍数显示成 0.5 / 1.5 而不是 0.5000000001 */
const fmtBeats = (v) => String(Number(v.toFixed(4)));

/**
 * 一小节文本 -> 音符表。
 * 返回 {notes} 或 {error}（错误信息不带「第 n 小节」前缀，交给上层加）。
 */
function parseBar(seg) {
  const raw = seg
    .replace(/\(/g, " ( ")
    .replace(/\)/g, " ) ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

  const items = [];
  let k = 0;

  while (k < raw.length) {
    const tok = raw[k];

    if (tok === "(") {
      const inner = [];
      k++;
      while (k < raw.length && raw[k] !== ")") {
        inner.push(raw[k]);
        k++;
      }
      if (k >= raw.length) return { error: "括号没闭合" };
      k++; // 跳过 )

      if (inner.length < 2) return { error: "括号里至少放两个音，比如 (x x x)" };
      const dur = 1 / inner.length;
      for (const it of inner) {
        if (it === "-") return { error: "括号里不能写延长线「-」" };
        if (it !== "x" && it !== "0") {
          return { error: `括号里只能放 x 或 0，「${it}」不行` };
        }
        items.push({ rest: it === "0", dur });
      }
      continue;
    }

    if (tok === ")") return { error: "多了一个右括号" };

    if (tok === "-") {
      items.push({ dash: true });
      k++;
      continue;
    }

    const m = /^([x0])([._]*)$/.exec(tok);
    if (!m) {
      return { error: `看不懂「${tok}」，音符写 x，休止写 0` };
    }
    let dur = 1;
    for (const ch of m[2]) dur = ch === "_" ? dur / 2 : dur * 1.5;
    items.push({ rest: m[1] === "0", dur });
    k++;
  }

  const notes = [];
  let at = 0;

  for (const it of items) {
    if (it.dash) {
      if (!notes.length) return { error: "开头不能写延长线「-」" };
      notes[notes.length - 1].dur += 1;
      at += 1;
      continue;
    }
    notes.push({ at, dur: it.dur, rest: it.rest });
    at += it.dur;
  }

  if (!notes.length) return { error: "是空的" };

  const diff = BEATS_PER_BAR - at;
  if (Math.abs(diff) > 1e-6) {
    return {
      error: diff > 0
        ? `只有 ${fmtBeats(at)} 拍，还差 ${fmtBeats(diff)} 拍（补 x、0 或 -）`
        : `有 ${fmtBeats(at)} 拍，多出 ${fmtBeats(-diff)} 拍`,
    };
  }

  return { notes };
}

/**
 * 解析整条节奏型。
 * @param {string} text 形如 "x x_ x_ x | x - - -"
 * @returns {{ok:boolean, error?:string, bars:Array, onsets:Array, totalBars:number}}
 *   bars[i]   第 i 小节的音符表 [{at, dur, rest}]
 *   onsets[i] 第 i 小节要敲的位置（不含休止）
 */
export function parseRhythm(text) {
  // 全角竖线、乘号都当半角处理：中文输入法下很容易打出来
  const src = String(text ?? "").replace(/｜/g, "|").replace(/[X×]/g, "x");

  if (!src.trim()) return fail("还没有写节奏型");

  const segs = src.split("|");
  const bars = [];
  const onsets = [];

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg.trim()) {
      // 只允许末尾多一个 |，中间的空小节一定是写漏了
      if (i === segs.length - 1) continue;
      return fail(`第 ${bars.length + 1} 小节是空的`);
    }
    if (bars.length >= MAX_BARS) return fail(`最多 ${MAX_BARS} 小节`);

    const r = parseBar(seg);
    if (r.error) return fail(`第 ${bars.length + 1} 小节${r.error}`);

    bars.push(r.notes);
    onsets.push(r.notes.filter((n) => !n.rest).map((n) => n.at));
  }

  if (!bars.length) return fail("还没有写节奏型");

  const points = onsets.reduce((s, a) => s + a.length, 0);
  if (!points) return fail("全是休止，没有可打的拍点");

  return { ok: true, bars, onsets, totalBars: bars.length };
}
