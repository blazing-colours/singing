/* 唱谱评测 · 逻辑层自测
 * 跑法：node test/melody-core.test.mjs
 */

import {
  parseJianpu, toAbsolute, scoreRange, suggestShift,
  analyzeTake, keyLabelAfterShift, midiToLabel, median,
  buildDemoEvents,
} from "../renderer/melody-core.js";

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

/* ---------- 解析 ---------- */

console.log("解析：基础音级");
{
  const s = parseJianpu("1 2 3 5 6 5 3");
  ok("解析成功", s.ok);
  eq("音数", s.notes.length, 7);
  eq("MIDI 序列", s.notes.map((n) => n.midi), [60, 62, 64, 67, 69, 67, 64]);
  eq("主音", s.keyName, "C");
}

console.log("解析：调号");
{
  const s = parseJianpu("1=G\n1 2 3");
  eq("1=G 的 MIDI", s.notes.map((n) => n.midi), [67, 69, 71]);
  eq("调名", s.keyName, "G");

  const s2 = parseJianpu("1=bB\n1 3 5");
  // 主音固定在第 4 八度，所以 1=bB 是 Bb4 = 70
  eq("1=bB 的 MIDI", s2.notes.map((n) => n.midi), [70, 74, 77]);
  eq("调名 bb", s2.keyName, "A#");

  const s3 = parseJianpu("1=#F\n1 2");
  eq("1=#F", s3.notes.map((n) => n.midi), [66, 68]);
}

console.log("解析：八度点");
{
  const s = parseJianpu("1 1' 1'' 1, 1,,");
  eq("八度", s.notes.map((n) => n.midi), [60, 72, 84, 48, 36]);
  eq("oct 值", s.notes.map((n) => n.oct), [0, 1, 2, -1, -2]);
}

console.log("解析：升降号");
{
  const s = parseJianpu("#4 b7 #1");
  eq("升降", s.notes.map((n) => n.midi), [66, 70, 61]);
  eq("acc 值", s.notes.map((n) => n.acc), [1, -1, 1]);
}

console.log("解析：时值");
{
  const s = parseJianpu("1_ 2__ 3. 4");
  eq("beats", s.notes.map((n) => n.beats), [0.5, 0.25, 1.5, 1]);
  eq("start 累加", s.notes.map((n) => n.start), [0, 0.5, 0.75, 2.25]);
  eq("总拍数", s.totalBeats, 3.25);
}

console.log("解析：延长线");
{
  const s = parseJianpu("1 - - -");
  eq("延长后 beats", s.notes.map((n) => n.beats), [4]);
  eq("只有 1 个音", s.notes.length, 1);

  const s2 = parseJianpu("1 - 2 -");
  eq("混合", s2.notes.map((n) => [n.midi, n.beats, n.start]), [[60, 2, 0], [62, 2, 2]]);
}

console.log("解析：休止与小节线");
{
  const s = parseJianpu("1 2 | 0 3 | 5");
  eq("休止 midi 为 null", s.notes.map((n) => n.midi), [60, 62, null, 64, 67]);
  eq("休止标记", s.notes.map((n) => n.rest), [false, false, true, false, false]);
  eq("小节线不影响拍数", s.notes.map((n) => n.start), [0, 1, 2, 3, 4]);
}

console.log("解析：容错");
{
  const s = parseJianpu("1 2 @ 3");
  ok("跳过怪符号但仍成功", s.ok);
  eq("音符数", s.notes.length, 3);
  ok("有警告", s.warnings.length === 1, JSON.stringify(s.warnings));

  const e1 = parseJianpu("");
  eq("空输入", e1.ok, false);

  const e2 = parseJianpu("0 0 0");
  eq("全休止", e2.ok, false);

  const e3 = parseJianpu("- 1");
  ok("开头延长线不崩", e3.ok);
  eq("开头延长仍 1 音", e3.notes.length, 1);
}

/* ---------- 音域与移调 ---------- */

console.log("音域 / 建议移调");
{
  const s = parseJianpu("1 2 3 5 6 5 3");
  const r = scoreRange(s);
  eq("音域", [r.min, r.max], [60, 69]);

  const sh = suggestShift(s, 48, 60);            // 用户 C3–C4
  eq("放到 C3–C4 要降 9", sh, -9);
  eq("降 9 后音域", (() => { const q = scoreRange(s, sh); return [q.min, q.max]; })(), [51, 60]);

  const sh2 = suggestShift(s, 48, 72);           // 音域很宽，不用动
  eq("音域够就不移", sh2, 0);

  const sh3 = suggestShift(s, 55, 64);           // 跨 10 个半音，刚好装下
  eq("刚好装下", sh3, -5);
}

console.log("键位与移调标签");
{
  const s = parseJianpu("1 2 3");
  eq("降 5 后 1 在哪", keyLabelAfterShift(s, -5), "G3");
  eq("降 12 后 1 在哪", keyLabelAfterShift(s, -12), "C3");
  eq("midiToLabel 60", midiToLabel(60), "C4");
  eq("midiToLabel 55", midiToLabel(55), "G3");
  eq("midiToLabel 71", midiToLabel(71), "B4");
}

/* ---------- 分析 ---------- */

console.log("分析：完全唱准");
{
  const s = parseJianpu("1 2 3 5", { baseOct: 4 });   // C4 D4 E4 G4
  const spb = 0.5;
  const track = [];
  const targets = [60, 62, 64, 67];
  targets.forEach((m, i) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.02) {
      track.push({ t, freq });
    }
  });

  const r = analyzeTake(track, s, { shift: 0, spb });
  ok("分析成功", r.ok);
  eq("判定调偏移", r.shiftKey, 0);
  eq("每音偏差", r.segs.map((x) => x.cents), [0, 0, 0, 0]);
  eq("全绿", r.segs.every((x) => x.status === "good"), true);
  eq("音程全对", r.summary.intervalOk, r.summary.intervalTotal);
}

console.log("分析：整体降 5 个半音");
{
  const s = parseJianpu("1 2 3 5", { baseOct: 4 });
  const spb = 0.5;
  const track = [];
  [55, 57, 59, 62].forEach((m, i) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.02) track.push({ t, freq });
  });

  const r = analyzeTake(track, s, { shift: 0, spb });
  eq("识别出降 5 个半音", r.shiftKey, -5);
  eq("移调后 1 落在 G3", r.keyLabel, "G3");
  eq("这个调下每音都准", r.segs.map((x) => x.cents), [0, 0, 0, 0]);
  eq("音程仍全对", r.summary.intervalOk, 4 - 1);
}

console.log("分析：中间一个音跑了");
{
  const s = parseJianpu("1 2 3", { baseOct: 4 });
  const spb = 0.5;
  const track = [];
  // 第三个音故意唱高 60 音分
  const ms = [60, 62, 64 + 0.6];
  ms.forEach((m, i) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.02) track.push({ t, freq });
  });

  const r = analyzeTake(track, s, { shift: 0, spb });
  ok("第三音标红", r.segs[2].status === "bad", `cents=${r.segs[2].cents}`);
  eq("第三音偏差约 60", Math.abs(r.segs[2].cents - 60) <= 2, true);
  eq("第二→第三音程错", r.intervalChecks[1].ok, false);
}

console.log("分析：低八度演唱要能认出来");
{
  const s = parseJianpu("1 2 3", { baseOct: 4 });     // 60 62 64
  const spb = 0.5;
  const track = [];
  [48, 50, 52].forEach((m, i) => {                     // 全部低一个八度
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.02) track.push({ t, freq });
  });

  const r = analyzeTake(track, s, { shift: 0, spb });
  eq("整体偏移识别为 -12", r.shiftKey, -12);
  eq("折回后不算跑调", r.segs.every((x) => Math.abs(x.cents) <= 25), true);
}

console.log("分析：气声段（无声帧）要跳过");
{
  const s = parseJianpu("1 2 3", { baseOct: 4 });
  const spb = 0.5;
  const track = [];
  [60, 62, 64].forEach((m, i) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.01) {
      // 第二个音后半段没声音
      track.push({ t, freq: i === 1 && t > 0.75 ? 0 : freq });
    }
  });

  const r = analyzeTake(track, s, { shift: 0, spb });
  ok("有帧被跳过但仍出结果", r.ok);
  eq("第二个音仍判定", r.segs[1].status !== "empty", true);
  eq("第二个音仍然准", r.segs[1].status, "good");
}

console.log("分析：大音程不能被八度折叠吃掉（回归）");
{
  // 1 → 6 是 9 个半音，如果对音程做折叠会变成 -3，判定反掉
  const s = parseJianpu("1 6", { baseOct: 4 });        // C4 = 60, A4 = 69
  const spb = 0.5;
  const track = [];
  [60, 69].forEach((m, i) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.01) track.push({ t, freq });
  });
  const r = analyzeTake(track, s, { shift: 0, spb });
  eq("六度音程期望 9 半音", r.intervalChecks[0].expectSemis, 9);
  eq("唱出来的也是 9", r.intervalChecks[0].actualSemis, 9);
  eq("判对", r.intervalChecks[0].ok, true);

  // 真唱错：该跳 9 个半音只跳了 3 个
  const track2 = [];
  [60, 63].forEach((m, i) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    for (let t = i * spb; t < (i + 1) * spb; t += 0.01) track2.push({ t, freq });
  });
  const r2 = analyzeTake(track2, s, { shift: 0, spb });
  eq("跳少了要判错", r2.intervalChecks[0].ok, false);
  eq("差 6 个半音", r2.intervalChecks[0].diffSemis, -6);
}

console.log("解析：调号不在第一行也能认（回归）");
{
  const s = parseJianpu("\n1=G\n1 2 3");
  eq("跳过空行仍认出 1=G", s.keyName, "G");
  eq("MIDI", s.notes.map((n) => n.midi), [67, 69, 71]);

  const s2 = parseJianpu("1 2\n1=G\n3");
  eq("音符后面再写调号不算数", s2.keyName, "C");
}

console.log("索引：音符位置要能从分析结果对回界面（回归）");
{
  const s = parseJianpu("1 0 2 3");
  eq("下标连续", s.notes.map((n) => n.i), [0, 1, 2, 3]);
  eq("toAbsolute 用同一套下标", toAbsolute(s).map((n) => n.i), [0, 1, 2, 3]);

  const spb = 0.5;
  const track = [];
  // 只有三个可唱音（0/2/3 号），全部唱准
  [60, 62, 64].forEach((m, k) => {
    const freq = 440 * Math.pow(2, (m - 69) / 12);
    const start = [0, 2, 3][k];
    for (let t = start * spb; t < (start + 1) * spb; t += 0.01) track.push({ t, freq });
  });
  const r = analyzeTake(track, s, { shift: 0, spb });
  eq("分析结果带着界面下标", r.segs.map((x) => x.note.i), [0, 2, 3]);
  eq("音程带着两端下标", [r.intervalChecks[0].fromIndex, r.intervalChecks[0].toIndex], [0, 2]);
}

console.log("分析：录音太短要报错");
{
  const s = parseJianpu("1 2");
  const r = analyzeTake([{ t: 0, freq: 260 }], s, { spb: 0.5 });
  eq("太短返回失败", r.ok, false);
}

console.log("工具函数");
{
  eq("median 奇数", median([3, 1, 2]), 2);
  eq("median 偶数", median([4, 1, 3, 2]), 2.5);
  eq("median 空", median([]), 0);
}

/* ---------- 示范播放时间轴（先听一遍 / 暂停续播） ---------- */

console.log("试听：时间轴要跟拍数和速度对上");
{
  const s = parseJianpu("1 2 3 4");
  const { events, total } = buildDemoEvents(s, { bpm: 60, shift: 0 });
  eq("事件数", events.length, 4);
  // 60 BPM = 每拍 1 秒；每音留 8% 的缝，所以单个音 0.92 秒
  eq("第 1 个音起点", events[0].t0, 0);
  eq("第 2 个音起点", events[1].t0, 1);
  eq("第 4 个音起点", events[3].t0, 3);
  ok("单音时长留了缝", Math.abs(events[0].dur - 0.92) < 1e-9, `实际 ${events[0].dur}`);
  ok("总长覆盖到最后一个音", Math.abs(total - 3.92) < 1e-9, `实际 ${total}`);
  eq("midi 序列", events.map((e) => e.midi), [60, 62, 64, 65]);
}

console.log("试听：速度翻倍，时间轴减半");
{
  const s = parseJianpu("1 2 3 4");
  const slow = buildDemoEvents(s, { bpm: 60 });
  const fast = buildDemoEvents(s, { bpm: 120 });
  ok("总长减半", Math.abs(fast.total * 2 - slow.total) < 1e-9);
  eq("第 3 个音起点", fast.events[2].t0, 1);
}

console.log("试听：减时线、延长线、休止符");
{
  const s = parseJianpu("1_ 2 - 0 3");
  const { events } = buildDemoEvents(s, { bpm: 60 });
  // 1_ 半拍、2 - 两拍、0 一拍、3 一拍
  eq("休止不出声，只剩三个音", events.length, 3);
  eq("半拍音起点", events[1].t0, 0.5);
  eq("延长音起点", events[1].t0, 0.5);
  ok("两拍音时长翻倍", Math.abs(events[1].dur - 1.84) < 1e-9, `实际 ${events[1].dur}`);
  eq("休止符之后的音不挤到前面", events[2].t0, 3.5);
}

console.log("试听：移调要落到实际音高");
{
  const s = parseJianpu("1 2 3");
  eq("降 5 个半音", buildDemoEvents(s, { shift: -5 }).events.map((e) => e.midi), [55, 57, 59]);
  eq("谱子本身不动", buildDemoEvents(s, { shift: 0 }).events.map((e) => e.midi), [60, 62, 64]);
}

console.log("试听：连着的同音要留缝，不能粘成一片");
{
  const s = parseJianpu("1 1 1");
  const { events } = buildDemoEvents(s, { bpm: 60 });
  ok("每个音的时长短于它的间隔",
    events.every((e) => e.dur < 1), events.map((e) => e.dur).join(","));
}

/* ---------- 汇总 ---------- */

console.log("");
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
