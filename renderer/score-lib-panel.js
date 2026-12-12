/* 我的谱 · 界面层
 *
 * 只做一件事：把 score-lib.js 里的条目画成一张能听、能拿走的列表。
 * 不认唱谱页，也不 import 它 —— 两边靠两个 document 事件通信：
 *   发出 scorelib:load  { text, bpm, id, name }   → 唱谱页收到后载入并解析
 *   监听 scorelib:changed                          → 有人存/改/删了，重画列表
 * 这样任意一边都能单独存在，谁也不会因为对方改动而挂。
 */

import { toast, askText, askConfirm, copyText } from "./shared.js";
import { createScoreLib, defaultScoreName } from "./score-lib.js";
import { parseJianpu, suggestShift, isKeyLine } from "./jianpu-parse.js";
import { buildDemoEvents } from "./score-play.js";

// 按 id 取元素。注意别和 shared.js 的 $ 搞混：那个收的是选择器（"#xx"），
// 各模块里这个是收 id（"xx"），跟 melody.js / take-panel.js 保持一致。
const $ = (id) => document.getElementById(id);

// 试听用的音域，和唱谱页默认一致（C3–C5），免得太低或太高的谱子听起来闷
const PLAY_LOW = 48;
const PLAY_HIGH = 72;

export function initScoreLib({ piano, goTab }) {
  const lib = createScoreLib(localStorage);
  const el = {
    list: $("libList"),
    empty: $("libEmpty"),
    count: $("libCount"),
    saveDraft: $("btnLibSaveDraft"),
  };

  // 正在试听的那一条：{ id, nodes, raf, ctx, endAt }
  let play = null;

  /* ================= 试听 ================= */

  function killPlay() {
    if (!play) return;
    for (const h of play.nodes) {
      for (const { osc } of h.oscs) {
        try { osc.stop(); } catch { /* 本来就停了 */ }
      }
      try { h.master.disconnect(); } catch { /* 已断开 */ }
    }
    cancelAnimationFrame(play.raf);
    play = null;
  }

  function stopPlay() {
    const had = !!play;
    killPlay();
    if (had) render();      // 把 ▶ 复位
  }

  async function togglePlay(item) {
    if (play && play.id === item.id) {
      stopPlay();
      return;
    }
    stopPlay();

    const parsed = parseJianpu(item.text);
    if (!parsed.ok) {
      toast(parsed.error);
      return;
    }

    const shift = suggestShift(parsed, PLAY_LOW, PLAY_HIGH);
    const { events, total } = buildDemoEvents(parsed, { bpm: item.bpm || 80, shift });
    if (!events.length) {
      toast("这张谱里没有可播放的音");
      return;
    }

    let ctx;
    try {
      ctx = await piano.ready();
    } catch {
      toast("发声失败，先点一下页面再试");
      return;
    }

    // 60ms 余量：排程贴着当前时刻，第一拍容易被丢成爆音
    const at = ctx.currentTime + 0.06;
    const nodes = [];
    for (const ev of events) {
      const h = piano.voiceAt(ev.midi, at + ev.t0, ev.dur, { vel: ev.vel });
      if (h) nodes.push(h);
    }

    play = { id: item.id, nodes, raf: 0, ctx, endAt: at + total };
    render();

    const tick = () => {
      if (!play || play.id !== item.id) return;
      if (play.ctx.currentTime >= play.endAt + 0.2) {
        stopPlay();
        return;
      }
      play.raf = requestAnimationFrame(tick);
    };
    play.raf = requestAnimationFrame(tick);
  }

  /* ================= 渲染 ================= */

  function fmtAt(at) {
    if (!at) return "";
    const d = new Date(at);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /** 谱子开头一行，压成一行方便预览。跳过开头的调号行（1=C），那行认不出是哪首 */
  function previewOf(text) {
    const lines = text.split("\n").map((s) => s.trim()).filter(Boolean);
    // 判定用解析器导出的那个，别在这里另写一份正则——两份写反过一次
    const body = lines.filter((s) => !isKeyLine(s));
    const line = (body.length ? body : lines)[0] || "";
    return line.length > 46 ? line.slice(0, 46) + "…" : line;
  }

  function noteCount(text) {
    const p = parseJianpu(text);
    if (!p.ok) return null;
    return p.notes.filter((n) => !n.rest).length;
  }

  function render() {
    const items = lib.list();

    el.count.textContent = items.length ? `${items.length} / ${lib.MAX} 张` : "";
    el.empty.classList.toggle("hidden", items.length > 0);
    el.list.innerHTML = "";

    for (const item of items) {
      const row = document.createElement("div");
      row.className = "lib-row" + (play?.id === item.id ? " playing" : "");
      row.dataset.id = item.id;

      const main = document.createElement("div");
      main.className = "lib-main";

      const name = document.createElement("div");
      name.className = "lib-name";
      name.textContent = item.name;
      name.title = "点一下可以改名";

      const prev = document.createElement("div");
      prev.className = "lib-prev";
      prev.textContent = previewOf(item.text);

      main.append(name, prev);

      const meta = document.createElement("div");
      meta.className = "lib-meta";
      const n = noteCount(item.text);
      meta.textContent = [
        `${item.bpm} BPM`,
        n === null ? "格式有问题" : `${n} 个音`,
        fmtAt(item.at),
      ].join(" · ");
      if (n === null) meta.classList.add("bad");

      const acts = document.createElement("div");
      acts.className = "lib-acts";

      const mkBtn = (cls, label, title) => {
        const b = document.createElement("button");
        b.className = "btn sm ghost lib-btn " + cls;
        b.textContent = label;
        if (title) b.title = title;
        return b;
      };

      const btnPlay = mkBtn("lib-play", play?.id === item.id ? "■" : "▶", "听一遍");
      btnPlay.addEventListener("click", () => togglePlay(item));

      const btnLoad = mkBtn("lib-load", "载入唱谱", "把这张谱放进「唱谱评测」的输入框");
      btnLoad.addEventListener("click", () => {
        killPlay();
        // 先让唱谱页接住内容（同步事件），再切过去。切过去时那边已经有谱了。
        document.dispatchEvent(
          new CustomEvent("scorelib:load", {
            detail: { text: item.text, bpm: item.bpm, id: item.id, name: item.name },
          })
        );
        if (typeof goTab === "function") goTab("melody");
      });

      const btnCopy = mkBtn("lib-copy", "复制", "把谱子文本复制到剪贴板");
      btnCopy.addEventListener("click", async () => {
        const ok = await copyText(item.text);
        toast(ok ? `已复制《${item.name}》` : "复制失败，手动选中文本吧");
      });

      const btnRename = mkBtn("lib-rename", "改名");
      btnRename.addEventListener("click", async () => {
        const to = await askText({ title: "改成什么名字？", value: item.name, maxLength: 60 });
        if (to === null || !to.trim()) return;
        if (lib.update(item.id, { name: to })) {
          render();
          document.dispatchEvent(new CustomEvent("scorelib:changed"));
          toast("名字已改");
        } else {
          toast("改名失败");
        }
      });

      const btnDel = mkBtn("lib-del", "删除");
      btnDel.addEventListener("click", async () => {
        const yes = await askConfirm({
          title: `删掉《${item.name}》？`,
          message: "删掉之后不能恢复。要是还想留着，先点「复制」把谱子存到别处。",
          okText: "删除",
          danger: true,
        });
        if (!yes) return;
        if (play?.id === item.id) killPlay();
        if (lib.remove(item.id)) {
          render();
          document.dispatchEvent(new CustomEvent("scorelib:changed"));
          toast("已删除");
        } else {
          toast("删除失败");
        }
      });

      acts.append(btnPlay, btnLoad, btnCopy, btnRename, btnDel);
      row.append(main, meta, acts);
      el.list.appendChild(row);

      // 名字点一下也能改名，不用去够那个小按钮
      name.addEventListener("click", () => btnRename.click());
    }
  }

  /* ================= 把当前草稿存进来 ================= */

  el.saveDraft.addEventListener("click", async () => {
    let text = "";
    let bpm = 80;
    try {
      text = localStorage.getItem("eartrainer.melody.text") || "";
      const b = Number(localStorage.getItem("eartrainer.melody.bpm"));
      if (Number.isFinite(b) && b > 0) bpm = b;
    } catch {
      /* 读不到就当空的 */
    }

    if (!text.trim()) {
      toast("还没有写好的谱子。先去「唱谱评测」写一张");
      return;
    }

    const dup = lib.findByText(text);
    if (dup) {
      toast(`这张谱已经存过了：《${dup.name}》`);
      return;
    }

    const name = await askText({
      title: "给这张谱起个名字",
      message: "存的是「唱谱评测」里当前那张谱。",
      value: defaultScoreName(),
      maxLength: 60,
    });
    if (name === null) return;

    const r = lib.add({ name, text, bpm });
    if (!r.ok) {
      toast(r.error);
      return;
    }
    render();
    document.dispatchEvent(new CustomEvent("scorelib:changed"));
    toast(`已存为《${r.item.name}》`);
  });

  /* ================= 入口 ================= */

  document.addEventListener("scorelib:changed", () => render());

  function onEnter() {
    stopPlay();
    render();
  }

  function onLeave() {
    stopPlay();
  }

  render();     // 先画一次，进页面不用等

  return { onEnter, onLeave, refresh: render };
}
