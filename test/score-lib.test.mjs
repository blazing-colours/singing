/* 我的谱：收藏库读写自测
 * 跑法：node test/score-lib.test.mjs
 *
 * 这里测的都是「丢了会让人心疼」的事：存进去能读回来、覆盖不会多出一条、
 * 名字不重复、坏数据不炸整个列表、容量满了给明确提示。
 */

import { createScoreLib, MAX_SCORES } from "../renderer/score-lib.js";

let pass = 0;
let fail = 0;

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else {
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

/* 内存版 Storage，够 createScoreLib 用 */
function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

/* ---------------- 基本读写 ---------------- */

{
  const lib = createScoreLib(memStorage());
  eq("初始为空", lib.list(), []);

  const r = lib.add({ name: "小星星", text: "1 1 5 5 | 6 6 5 -", bpm: 72 });
  ok("存成功", r.ok);
  eq("条目字段", { name: r.item.name, text: r.item.text, bpm: r.item.bpm }, {
    name: "小星星",
    text: "1 1 5 5 | 6 6 5 -",
    bpm: 72,
  });

  const all = lib.list();
  eq("列表一条", all.length, 1);
  eq("读回来内容一致", all[0].text, "1 1 5 5 | 6 6 5 -");
  eq("按 id 能取到", lib.get(r.item.id).name, "小星星");
}

{
  const lib = createScoreLib(memStorage());
  eq("空谱不存", lib.add({ text: "   " }).ok, false);
  ok("空谱给了提示", lib.add({ text: "" }).error.includes("空"));
}

/* ---------------- 名字 ---------------- */

{
  const lib = createScoreLib(memStorage());
  eq("没名字自动补", lib.add({ text: "1 2 3" }).item.name, "未命名谱");
  eq("重名自动编号", lib.add({ text: "1 2 3 4" }).item.name, "未命名谱 (2)");
  eq("再重名继续编", lib.add({ text: "1 2 3 5" }).item.name, "未命名谱 (3)");

  eq("显式重名也编号", lib.add({ name: "小星星", text: "5 5 6" }).item.name, "小星星");
  eq("同名的下一个", lib.add({ name: "小星星", text: "5 5 6 6" }).item.name, "小星星 (2)");
}

/* ---------------- 覆盖：不多出一条 ---------------- */

{
  const lib = createScoreLib(memStorage());
  const r = lib.add({ name: "练习曲", text: "1 2 3", bpm: 80 });
  const id = r.item.id;

  ok("覆盖成功", lib.overwrite(id, { text: "1 2 3 4 5", bpm: 96 }));
  const all = lib.list();
  eq("仍是一条", all.length, 1);
  eq("内容已换", all[0].text, "1 2 3 4 5");
  eq("速度已换", all[0].bpm, 96);
  eq("名字保留", all[0].name, "练习曲");
  eq("id 不变", all[0].id, id);
}

{
  const lib = createScoreLib(memStorage());
  const r = lib.add({ text: "1 2 3" });
  lib.overwrite(r.item.id, { text: "   " });     // 空内容不该把这条清空
  eq("空文本不覆盖", lib.get(r.item.id).text, "1 2 3");
}

/* ---------------- 改名 ---------------- */

{
  const lib = createScoreLib(memStorage());
  const r = lib.add({ name: "旧名字", text: "1 2 3" });
  ok("改名成功", lib.update(r.item.id, { name: "新名字" }));
  eq("名字变了", lib.get(r.item.id).name, "新名字");
  eq("内容没动", lib.get(r.item.id).text, "1 2 3");

  lib.update(r.item.id, { name: "   " });
  eq("空名字不改", lib.get(r.item.id).name, "新名字");

  eq("改不存在的条目", lib.update("nope", { name: "x" }), false);
}

/* ---------------- 删除 ---------------- */

{
  const lib = createScoreLib(memStorage());
  const a = lib.add({ name: "A", text: "1" }).item;
  const b = lib.add({ name: "B", text: "2" }).item;
  const c = lib.add({ name: "C", text: "3" }).item;

  ok("删中间一条", lib.remove(b.id));
  eq("剩两条", lib.list().map((x) => x.name), ["C", "A"]);
  eq("删不存在的", lib.remove("nope"), false);
  lib.remove(a.id);
  lib.remove(c.id);
  eq("删空", lib.list(), []);
}

/* ---------------- 排序：最近碰过的在上 ---------------- */

{
  const lib = createScoreLib(memStorage());
  const a = lib.add({ name: "A", text: "1" }).item;
  const b = lib.add({ name: "B", text: "2" }).item;
  eq("新的在上", lib.list().map((x) => x.name), ["B", "A"]);
  void b;

  // 同一毫秒内连存两条也不能乱序
  const l2 = createScoreLib(memStorage());
  for (const n of ["一", "二", "三", "四"]) l2.add({ name: n, text: n + "1" });
  eq("毫秒撞车仍按先后", l2.list().map((x) => x.name), ["四", "三", "二", "一"]);

  // 改过的条目会浮到最上面
  lib.update(a.id, { name: "A2" });
  eq("改动会置顶", lib.list().map((x) => x.name), ["A2", "B"]);
}

/* ---------------- 查重 ---------------- */

{
  const lib = createScoreLib(memStorage());
  lib.add({ name: "小星星", text: "1 1 5 5\n6 6 5 -" });

  ok("原样能查到", lib.findByText("1 1 5 5\n6 6 5 -")?.name === "小星星");
  ok("行尾空格不算不同", lib.findByText("1 1 5 5  \n6 6 5 -  ")?.name === "小星星");
  ok("首尾空白不算不同", lib.findByText("\n  1 1 5 5\n6 6 5 -  \n")?.name === "小星星");
  eq("真不同查不到", lib.findByText("1 1 5 5\n6 6 6 -"), null);
  eq("空文本查不到", lib.findByText("   "), null);
}

/* ---------------- 坏数据不炸 ---------------- */

{
  const st = memStorage();
  st.setItem("eartrainer.scorelib", "{ 这不是 json");
  eq("坏 JSON 当空列表", createScoreLib(st).list(), []);

  const st2 = memStorage();
  st2.setItem(
    "eartrainer.scorelib",
    JSON.stringify([
      { id: "ok1", name: "好的", text: "1 2 3", bpm: 80, at: 100 },
      { name: "没 id", text: "4 5 6" },
      { id: "ok2", text: "7 8 9", bpm: "快", at: "昨天" },
      null,
    ])
  );
  const lib2 = createScoreLib(st2);
  eq("只留合法条目", lib2.list().map((x) => x.id), ["ok1", "ok2"]);
  eq("没名字补默认", lib2.get("ok2").name, "未命名谱");
  eq("坏速度用默认", lib2.get("ok2").bpm, 80);
  eq("坏时间当 0", lib2.get("ok2").at, 0);

  const st3 = memStorage();
  st3.setItem("eartrainer.scorelib", JSON.stringify({ not: "array" }));
  eq("非数组当空列表", createScoreLib(st3).list(), []);
}

/* ---------------- 容量 ---------------- */

{
  const lib = createScoreLib(memStorage());
  for (let i = 0; i < MAX_SCORES; i++) {
    // 用 add 直塞，测的是上限判断本身
    const r = lib.add({ name: `谱${i}`, text: `1 2 3 ${i}` });
    if (!r.ok) {
      ok(`第 ${i + 1} 条该成功`, false, r.error);
      break;
    }
  }
  eq("刚好存满", lib.count(), MAX_SCORES);

  const over = lib.add({ name: "多出来的", text: "1 2 3 4" });
  eq("满了拒绝", over.ok, false);
  ok("满了给提示", over.error.includes(String(MAX_SCORES)), over.error);
  eq("满了不加进去", lib.count(), MAX_SCORES);
}

/* ---------------- 存储写不进去 ---------------- */

{
  const st = memStorage();
  st.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  const lib = createScoreLib(st);
  const r = lib.add({ text: "1 2 3" });
  eq("写失败要报错", r.ok, false);
  ok("写失败给了提示", r.error.includes("存不进去"), r.error);
}

/* ---------------- 存储整个不可用 ---------------- */

{
  const st = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
  };
  const lib = createScoreLib(st);
  eq("读不了当空列表", lib.list(), []);
  eq("写入失败返回 false", lib.add({ text: "1 2 3" }).ok, false);
}

/* ---------------- 汇总 ---------------- */

console.log(`\n${fail === 0 ? "✓" : "✗"} 我的谱库：${pass} 通过，${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
