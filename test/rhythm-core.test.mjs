/* 节奏型 · 逻辑层自测
 * 跑法：node test/rhythm-core.test.mjs
 */

import {
  parseRhythm, onsetsToNotes, PATTERNS, BEATS_PER_BAR, MAX_BARS,
} from "../renderer/rhythm-core.js";

let pass = 0;
let fail = 0;

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
  } else {
    fail++;
    console.log(`  ✗ ${name}\n      期望 ${e}\n      实际 ${a}`);
  }
}

function ok(name, cond, extra = "") {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name}${extra ? "  " + extra : ""}`);
  }
}

/** 拍点带浮点，比到 6 位小数就够 */
const r6 = (a) => a.map((v) => Number(v.toFixed(6)));

function parse(text) {
  const r = parseRhythm(text);
  ok(`能解析「${text}」`, r.ok, r.error || "");
  return r;
}

function bad(text, keyword) {
  const r = parseRhythm(text);
  ok(`「${text}」应报错`, !r.ok, r.ok ? "却解析成功了" : "");
  ok(`错误信息含「${keyword}」`, !r.ok && r.error.includes(keyword), r.error || "");
  return r;
}

/* ---------- 基本时值 ---------- */

console.log("四分音符");
{
  const r = parse("x x x x");
  eq("拍点", r.onsets[0], [0, 1, 2, 3]);
  eq("时值", r.bars[0].map((n) => n.dur), [1, 1, 1, 1]);
  eq("小节数", r.totalBars, 1);
}

console.log("八分音符");
{
  const r = parse("x_ x_ x_ x_ x_ x_ x_ x_");
  eq("拍点", r6(r.onsets[0]), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
  eq("时值", r.bars[0].map((n) => n.dur), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
}

console.log("十六分音符");
{
  const r = parse("x__ x__ x__ x__ x x x");
  eq("拍点", r6(r.onsets[0]), [0, 0.25, 0.5, 0.75, 1, 2, 3]);
}

console.log("附点");
{
  const r = parse("x. x_ x x");
  eq("附点四分", r.bars[0][0].dur, 1.5);
  eq("拍点", r6(r.onsets[0]), [0, 1.5, 2, 3]);
}
{
  const r = parse("x_. x__ x x x");
  eq("附点八分", r.bars[0][0].dur, 0.75);
  eq("拍点", r6(r.onsets[0]), [0, 0.75, 1, 2, 3]);
}

/* ---------- 休止与延长 ---------- */

console.log("休止");
{
  const r = parse("x 0 0 0");
  eq("休止不产生拍点", r.onsets[0], [0]);
  eq("四个音都在", r.bars[0].map((n) => n.rest), [false, true, true, true]);
  eq("时值各一拍", r.bars[0].map((n) => n.dur), [1, 1, 1, 1]);
}

console.log("延长线");
{
  const r = parse("x - - -");
  eq("一个音撑满小节", r.bars[0].length, 1);
  eq("时值 4 拍", r.bars[0][0].dur, 4);
  eq("拍点只有开头", r.onsets[0], [0]);
}
{
  const r = parse("x 0 - -");
  eq("休止也能延长", r.bars[0][1].dur, 3);
  eq("拍点", r.onsets[0], [0]);
}

/* ---------- 三连音 ---------- */

console.log("三连音");
{
  const r = parse("(x x x) x x x");
  eq("一拍平分成三份", r6(r.onsets[0]), [0, 0.333333, 0.666667, 1, 2, 3]);
  eq("每个音 1/3 拍", r.bars[0].slice(0, 3).map((n) => Number(n.dur.toFixed(6))),
    [0.333333, 0.333333, 0.333333]);
}
{
  const r = parse("(x x 0) x x x");
  eq("组里有休止", r6(r.onsets[0]), [0, 0.333333, 1, 2, 3]);
}

/* ---------- 拍数校验 ---------- */

console.log("拍数必须正好 4 拍");
bad("x x x", "还差 1 拍");
bad("x x x x x", "多出 1 拍");
bad("x x x x | x x", "第 2 小节只有 2 拍");

console.log("写法错误要说人话");
bad("", "还没有写节奏型");
bad("x y x x", "看不懂「y」");
bad("(x x x", "括号没闭合");
bad("(x) x x x", "至少放两个音");
bad("(x y x) x x x", "只能放 x 或 0");
bad("x) x x x", "多了一个右括号");
bad("- x x x", "开头不能写延长线");
bad("0 0 0 0", "全是休止");
bad("x x x x | | x x x x", "第 2 小节是空的");

/* ---------- 多小节与容错 ---------- */

console.log("多小节");
{
  const r = parse("x x x x | x_ x_ x_ x_ x_ x_ x_ x_");
  eq("两小节", r.totalBars, 2);
  eq("第 2 小节八个八分", r6(r.onsets[1]), [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
}
{
  const r = parse("x x x x |");
  eq("末尾多个竖线不算错", r.totalBars, 1);
}
{
  const r = parse("x x x x ｜ X X X X");
  eq("全角竖线与大写 X 都认", r.totalBars, 2);
}

console.log("小节数上限");
{
  const many = Array.from({ length: MAX_BARS + 1 }, () => "x x x x").join(" | ");
  bad(many, `最多 ${MAX_BARS} 小节`);
}

/* ---------- 只给拍点时补时值 ---------- */

console.log("onsetsToNotes：时值由下一个拍点推出");
{
  eq("最后一个补到小节末", onsetsToNotes([0, 1, 2]).map((n) => n.dur), [1, 1, 2]);
  eq("从 0 开始时不加休止", onsetsToNotes([0, 1, 2]).length, 3);
  eq("弱起时前面补休止", onsetsToNotes([0.5, 1.5]).map((n) => n.at), [0, 0.5, 1.5]);
  eq("补的休止补足拍数", onsetsToNotes([0.5, 1.5]).map((n) => n.dur), [0.5, 1, 2.5]);
}

/* ---------- 难度库（回归） ---------- */

console.log("难度库的每一组都正好 4 拍");
{
  for (const [level, list] of Object.entries(PATTERNS)) {
    for (const onsets of list) {
      const notes = onsetsToNotes(onsets);
      const total = notes.reduce((s, n) => s + n.dur, 0);
      ok(`难度 ${level} 的 [${onsets.join(",")}] 撑满小节`, Math.abs(total - BEATS_PER_BAR) < 1e-9, `实际 ${total}`);
      ok(`难度 ${level} 的 [${onsets.join(",")}] 拍点递增`,
        onsets.every((v, i) => i === 0 || v > onsets[i - 1]));
    }
  }
}

/* ---------- 汇总 ---------- */

console.log("");
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
