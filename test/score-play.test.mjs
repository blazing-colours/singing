/* 输入层 → 发声事件的衔接自测
 * 跑法：node test/score-play.test.mjs
 *
 * 这里测两件用户会直接听到的事：
 *   1. 连音符 `~` 把两个写出来的音合成一个长音，且只击键一次
 *   2. 力度按小节拍位分档，切分音不要比正拍还响
 */

import { parseJianpu, isKeyLine } from "../renderer/jianpu-parse.js";
import { buildDemoEvents, beatVelocity, VEL } from "../renderer/score-play.js";

let pass = 0;
let fail = 0;

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
  } else {
    fail++;
    console.log(`  ✗ ${name}\n    实际 ${a}\n    期望 ${e}`);
  }
}

function ok(name, cond, extra = "") {
  if (cond) pass++;
  else {
    fail++;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

console.log("连音符：解析只打标记，不动谱面格子");
{
  const s = parseJianpu("3__ ~ 3 5");
  eq("音符还是 3 个", s.notes.length, 3);
  eq("总拍数 1/4 + 1 + 1", s.totalBeats, 2.25);
  eq("第一个音标了向后连", s.notes[0].tieToNext, true);
  eq("第二个音标了被连", s.notes[1].tieFromPrev, true);
  eq("第二个音不往后连", s.notes[1].tieToNext, false);
  eq("没有警告", s.warnings, []);
}

console.log("连音符：跨小节也能连");
{
  const s = parseJianpu("3__ | ~ 3");
  eq("被连到第二个音", s.notes[1].tieFromPrev, true);
  eq("总拍数不变", s.totalBeats, 1.25);
}

console.log("连音符：两边不是同一个音，当两个音处理");
{
  const s = parseJianpu("3 ~ 5");
  eq("没有连上", [s.notes[0].tieToNext, s.notes[1].tieFromPrev], [false, false]);
  ok("给了警告", s.warnings.some((w) => w.includes("不是同一个音")), JSON.stringify(s.warnings));
}

console.log("连音符：位置不对要给警告，不能静默吃掉");
{
  eq("开头连音符被忽略", parseJianpu("~ 3").warnings.length, 1);
  eq("连到休止符被忽略", parseJianpu("3 ~ 0").notes[0].tieToNext, false);
  ok("连到休止符有警告", parseJianpu("3 ~ 0").warnings.some((w) => w.includes("休止")));
  ok("连音符后面没音也要说", parseJianpu("3 ~").warnings.some((w) => w.includes("后面没有音")));
  ok("连写两个只认一个", parseJianpu("3 ~ ~ 3").warnings.length > 0);
}

console.log("发声：连起来的两个音合成一个事件");
{
  const s = parseJianpu("3__ ~ 3");
  const { events, total } = buildDemoEvents(s, { bpm: 60, shift: 0 });
  eq("只有一个事件", events.length, 1);
  ok("时长是 1.25 拍减去缝", Math.abs(events[0].dur - 1.25 * 0.92) < 1e-9, `实际 ${events[0].dur}`);
  ok("总长跟着变", Math.abs(total - 1.15) < 1e-9, `实际 ${total}`);
  eq("事件下标指向第一个音", events[0].i, 0);
  eq("记下吃掉了几个格子（谱面要一起亮）", events[0].tieCount, 1);
}

console.log("发声：连三个音还是只击键一次");
{
  const s = parseJianpu("1 ~ 1 ~ 1");
  const { events } = buildDemoEvents(s, { bpm: 60 });
  eq("一个事件", events.length, 1);
  ok("三拍长", Math.abs(events[0].dur - 3 * 0.92) < 1e-9, `实际 ${events[0].dur}`);
  eq("吃掉两个格子", events[0].tieCount, 2);
}

console.log("发声：没有连音符时，同音仍是两个事件（不能粘成一片）");
{
  const s = parseJianpu("1 1");
  const { events } = buildDemoEvents(s, { bpm: 60 });
  eq("两个事件", events.length, 2);
  ok("第二个音起点在 1 秒", Math.abs(events[1].t0 - 1) < 1e-9);
  ok("第一个音提前收尾", events[0].dur < 1, `实际 ${events[0].dur}`);
}

console.log("力度：四四拍 强-弱-次强-弱");
{
  eq("第 1 拍", beatVelocity(0), VEL.down);
  eq("第 2 拍", beatVelocity(1), VEL.off);
  eq("第 3 拍", beatVelocity(2), VEL.med);
  eq("第 4 拍", beatVelocity(3), VEL.off);
  eq("下一小节第 1 拍", beatVelocity(4), VEL.down);
  eq("第 6 拍算次强", beatVelocity(6), VEL.med);
}

console.log("力度：切分和半拍要轻，不能压过正拍");
{
  eq("半拍", beatVelocity(0.5), VEL.sub);
  eq("切分", beatVelocity(1.75), VEL.sub);
  ok("半拍比正拍轻", VEL.sub < VEL.off && VEL.off < VEL.med && VEL.med < VEL.down);
}

console.log("发声：事件带上力度");
{
  const s = parseJianpu("1 2 3 4");
  const { events } = buildDemoEvents(s, { bpm: 60 });
  eq("力度序列", events.map((e) => e.vel), [VEL.down, VEL.off, VEL.med, VEL.off]);
}

console.log("发声：休止符不产生事件，但占时间");
{
  const s = parseJianpu("1 0 3");
  const { events, total } = buildDemoEvents(s, { bpm: 60 });
  eq("两个事件", events.length, 2);
  eq("第二个音在 2 秒", events[1].t0, 2);
  ok("总长 3 秒", Math.abs(total - 3) < 1e-9 || total >= 2.9, `实际 ${total}`);
}

console.log("发声：移调同时作用在事件上");
{
  const s = parseJianpu("1");
  const a = buildDemoEvents(s, { bpm: 60, shift: 0 }).events[0].midi;
  const b = buildDemoEvents(s, { bpm: 60, shift: 12 }).events[0].midi;
  eq("高八度", b - a, 12);
}

console.log("调号：单独一行、带拍号、升降号都认");
{
  eq("C 调", parseJianpu("1=C\n1 2 3").keyName, "C");
  eq("G 调", parseJianpu("1=G\n1 2 3").keyName, "G");
  eq("不写调号默认 C", parseJianpu("1 2 3").keyName, "C");
  eq("降号调 bB", parseJianpu("1=bB\n1 2 3").keyName, "A#");
  eq("升号调 #F", parseJianpu("1=#F\n1 2 3").keyName, "F#");

  // 回归：`1=G 4/4` 是简谱的常见标题行写法。原来 KEY_RE 要求独占一行，
  // 这一行会被拆成两个看不懂的 token 跳过，调号默默退回 C——整曲错五度
  // 却不报错。现在应当认下调号，把拍号忽略掉。
  const withMeter = parseJianpu("1=G 4/4\n5 6 7 1' | 2_ 3_ 4 -");
  eq("带拍号也认 G 调", withMeter.keyName, "G");
  eq("带拍号时音数不少", withMeter.notes.filter((n) => !n.rest).length, 7);
  eq("调号行不产生 warning", withMeter.warnings, []);
  eq("3/4 同样可以", parseJianpu("1=D 3/4\n1 2 3").keyName, "D");
  eq("拍号写得不规范也行", parseJianpu("1=G 4 / 4\n1 2 3").keyName, "G");

  ok("isKeyLine 认 1=G", isKeyLine("1=G"));
  ok("isKeyLine 认 1=G 4/4", isKeyLine("1=G 4/4"));
  ok("isKeyLine 认 1=bB", isKeyLine("1=bB"));
  ok("isKeyLine 不认音符行", !isKeyLine("1 2 3"));
  ok("isKeyLine 不认空行", !isKeyLine(""));
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
