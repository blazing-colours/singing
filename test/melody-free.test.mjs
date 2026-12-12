// 自由唱模式自测：不跟节奏、不按时间对齐
import { parseJianpu } from "../renderer/jianpu-parse.js";
import { segmentTrack, analyzeFree, alignByEdit } from "../renderer/melody-core.js";

let pass = 0;
let fail = 0;

function ok(name, cond, extra = "") {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

function eq(name, a, b) {
  ok(name, JSON.stringify(a) === JSON.stringify(b), `\n    实际 ${JSON.stringify(a)}\n    期望 ${JSON.stringify(b)}`);
}

const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

/**
 * 造一段音高曲线：每个音持续 dur 秒，帧间隔 20ms，音高带 ±随机抖动。
 * gap 是音符之间的停顿秒数。
 */
function sing(midis, { dur = 0.5, gap = 0.08, jitterCents = 12, seed = 1 } = {}) {
  const track = [];
  let t = 0;
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  for (const m of midis) {
    const end = t + dur;
    for (let x = t; x < end; x += 0.02) {
      // 起音前 60ms 是滑音，中间稳定
      const settle = x - t < 0.06 ? 0.6 : 1;
      const cents = (rnd() - 0.5) * 2 * jitterCents * settle;
      track.push({ t: x, freq: hz(m + cents / 100), clarity: 0.95 });
    }
    t = end;
    // 停顿：给一段无声音帧
    for (let x = t; x < t + gap; x += 0.02) track.push({ t: x, freq: 0, clarity: 0 });
    t += gap;
  }
  return track;
}

console.log("切音：连续同音高算一个音");
{
  const segs = segmentTrack(sing([60], { dur: 1.0 }));
  eq("1 个音切成 1 段", segs.length, 1);
  ok("音高接近 C4", Math.abs(segs[0].midi - 60) < 0.1, `实际 ${segs[0].midi}`);
  ok("时长约 1 秒", Math.abs(segs[0].dur - 1) < 0.15, `实际 ${segs[0].dur.toFixed(2)}`);
}

console.log("切音：不同音高切成多段");
{
  const segs = segmentTrack(sing([60, 62, 64], { dur: 0.4 }));
  eq("3 个音切成 3 段", segs.length, 3);
  eq("音高依次", segs.map((s) => Math.round(s.midi)), [60, 62, 64]);
}

console.log("切音：短气口不切断，长停顿才切断");
{
  const shortGap = segmentTrack(sing([60, 60], { dur: 0.35, gap: 0.06 }));
  ok("60ms 气口仍算一个音", shortGap.length === 1, `实际 ${shortGap.length} 段`);

  const longGap = segmentTrack(sing([60, 60], { dur: 0.35, gap: 0.5 }));
  eq("500ms 停顿切成两个音", longGap.length, 2);
}

console.log("对齐：序列对得上就一一配对");
{
  const map = alignByEdit([60, 62, 64], [60, 62, 64], 0);
  eq("三点全配对", map, [0, 1, 2]);
}

console.log("对齐：漏唱中间两个音，后面不能被带歪");
{
  // 谱 60 62 64 65 67，实际只唱了 60 67
  const map = alignByEdit([60, 67], [60, 62, 64, 65, 67], 0);
  eq("首尾有配对，中间为空", map, [0, -1, -1, -1, 1]);
}

console.log("对齐：多唱一个音，不影响其他");
{
  const map = alignByEdit([60, 62, 63, 64], [60, 62, 64], 0);
  eq("多唱的音被挤出去", map, [0, 1, 3]);
}

console.log("自由唱：完全跟着谱唱准");
{
  const score = parseJianpu("1 2 3 5 6 5 3");
  const target = score.notes.filter((n) => !n.rest).map((n) => n.midi);
  const r = analyzeFree(sing(target), score);
  ok("分析成功", r.ok, r.error || "");
  eq("全部对上", r.summary.sungNotes, 7);
  eq("全部音准", r.summary.inTune, 7);
  eq("没有多唱", r.extraCount, 0);
  eq("音程全对", r.summary.intervalOk, r.summary.intervalTotal);
}

console.log("自由唱：节奏完全乱（每音时长不同 + 长停顿）仍然判对");
{
  const score = parseJianpu("1 2 3 5 6 5 3");
  const target = score.notes.filter((n) => !n.rest).map((n) => n.midi);

  const track = [];
  let t = 0;
  // 时长从 0.25 到 1.6 秒乱跳，中间停顿也从 0.1 到 1.2 秒乱跳
  const durs = [0.3, 1.4, 0.25, 0.9, 1.6, 0.35, 0.7];
  const gaps = [0.1, 1.2, 0.2, 0.6, 0.15, 0.95, 0.3];
  target.forEach((m, i) => {
    const end = t + durs[i];
    for (let x = t; x < end; x += 0.02) track.push({ t: x, freq: hz(m), clarity: 0.95 });
    t = end + gaps[i];
  });

  const r = analyzeFree(track, score);
  ok("分析成功", r.ok, r.error || "");
  eq("7 个音全部切出", r.sungCount, 7);
  eq("全部判准", r.summary.inTune, 7);
  eq("没有判断出跑调", r.segs.filter((s) => s.status === "bad").length, 0);
}

console.log("自由唱：整体降 5 个半音，识别出调");
{
  const score = parseJianpu("1 2 3 5 6 5 3");
  const target = score.notes.filter((n) => !n.rest).map((n) => n.midi - 5);
  const r = analyzeFree(sing(target), score);
  eq("识别出降 5 个半音", r.shiftKey, -5);
  eq("在这个调下全准", r.summary.inTune, 7);
}

console.log("自由唱：只唱一句话的一半（前半句），后半句标为没唱");
{
  const score = parseJianpu("1 2 3 5 | 6 5 3 -");
  const all = score.notes.filter((n) => !n.rest).map((n) => n.midi);
  const half = all.slice(0, 3);
  const r = analyzeFree(sing(half, { dur: 0.4 }), score);
  ok("分析成功", r.ok, r.error || "");
  eq("前 3 个对上", r.segs.slice(0, 3).filter((s) => s.status !== "empty").length, 3);
  ok("后面基本为空", r.segs.slice(4).every((s) => s.status === "empty"));
}

console.log("自由唱：第 5 个音唱高 60 音分");
{
  const score = parseJianpu("1 2 3 5 6 5 3");
  const target = score.notes.filter((n) => !n.rest).map((n) => n.midi);
  target[4] += 0.6;
  const r = analyzeFree(sing(target), score);
  ok("第 5 个音判为 bad", r.segs[4].status === "bad", `实际 ${r.segs[4].status} ${r.segs[4].cents}`);
  ok("偏差接近 +60 音分", Math.abs(r.segs[4].cents - 60) < 15, `实际 ${r.segs[4].cents}`);
  ok("音程报错", r.summary.intervalOk < r.summary.intervalTotal);
  ok("其他音仍是准的", r.segs.filter((s) => s.status === "good").length >= 5);
}

console.log("自由唱：YIN 判低八度，不能当成没唱");
{
  const score = parseJianpu("1 2 3 5 6 5 3");
  const target = score.notes.filter((n) => !n.rest).map((n) => n.midi);
  const lowered = target.map((m, i) => (i === 2 ? m - 12 : m));
  const r = analyzeFree(sing(lowered), score);
  eq("八度错的音仍然配上", r.segs[2].status !== "empty", true);
  ok("折回来判为准", r.segs[2].status === "good", `实际 ${r.segs[2].status} ${r.segs[2].cents}`);
}

console.log("自由唱：一个音都没切出来");
{
  const score = parseJianpu("1 2 3");
  const r = analyzeFree([], score);
  ok("报错而不是崩溃", !r.ok);
}

/* ---------- 这两条原来挂在旧的时间窗路径上，改到自由唱后仍然要守 ---------- */

console.log("自由唱：六度这种大音程不能被八度折叠吃掉（回归）");
{
  // 1 → 6 是 9 个半音。若对音程做折叠会变成 -3，判定直接反掉
  const score = parseJianpu("1 6");
  const r = analyzeFree(sing([60, 69], { dur: 0.6, gap: 0.15 }), score);
  ok("分析成功", r.ok, r.error || "");
  eq("期望 9 个半音", r.intervalChecks[0].expectSemis, 9);
  ok("唱的也是 9", Math.abs(r.intervalChecks[0].actualSemis - 9) < 0.1,
    `实际 ${r.intervalChecks[0].actualSemis}`);
  eq("判对", r.intervalChecks[0].ok, true);

  // 差 6 个半音的「唱错」，在自由唱里不叫音程错：程序认为你没唱到 6，多唱了一个别的音。
  // 这是设计使然 —— 序列对齐宁可判「漏唱」，也不把差太远的音硬配成音程错误。
  const r2 = analyzeFree(sing([60, 63], { dur: 0.6, gap: 0.15 }), score);
  eq("配不上的音不产生音程检查", r2.intervalChecks.length, 0);
  ok("第 2 个音标为没唱", r2.segs[1].status === "empty", `实际 ${r2.segs[1].status}`);
  eq("多唱一个音", r2.extraCount, 1);
}

console.log("自由唱：分析结果要能带着界面下标对回格子（回归）");
{
  const score = parseJianpu("1 0 2 3");     // 3 个可唱音，下标 0 / 2 / 3
  const r = analyzeFree(sing([60, 62, 64]), score);
  ok("分析成功", r.ok, r.error || "");
  eq("每段带着界面下标", r.segs.map((x) => x.note.i), [0, 2, 3]);
  eq("音程带着两端下标", [r.intervalChecks[0].fromIndex, r.intervalChecks[0].toIndex], [0, 2]);
}

console.log(`\n${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);
