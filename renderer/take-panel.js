/* 录音面板：回放、自动入库、列表、改名、删除
 *
 * 由 melody.js 在录音结束后 set(audio) 交进来一段音频，之后这整块归它管：
 *   - 整段回放 / 暂停 / 继续（点谱面某个音只放那一段）
 *   - 录完立刻进列表（IndexedDB，重启后还在），不需要手动点保存
 *   - 列表里累积几十条，随时挑一条听、改名、导出成文件、删掉
 *
 * 它不认识谱子，也不做判定。要存的时候通过 meta() 向调用方问一句
 * 「这段录音对应哪张谱、移调多少、判得怎么样」。
 */

import { createTakePlayer } from "./take-player.js";
import { listTakes, addTake, getTakeBlob, removeTake, renameTake } from "./take-store.js";
import { askText, askConfirm } from "./shared.js";

const $ = (id) => document.getElementById(id);

/**
 * @param {{
 *   toast: (msg: string) => void,
 *   isDesktop: boolean,
 *   meta: () => { scoreText?: string, shift?: number, summary?: object|null },
 * }} deps
 */
export function createTakePanel({ toast, isDesktop, meta }) {
  const el = {
    block: $("mlTakeBlock"),
    play: $("btnMlTakePlay"),
    fill: $("mlTakeFill"),
    time: $("mlTakeTime"),
    info: $("mlTakeMeta"),
    file: $("btnMlTakeFile"),
    del: $("btnMlTakeDel"),
    storeBlock: $("mlStoreBlock"),
    list: $("mlTakeList"),
  };

  const player = createTakePlayer();
  let take = null;              // { blob, at, duration, mime, savedId, savedPath, saveFailed }
  let cacheItems = [];
  let rowState = { id: null, playing: false };

  /* ---------------- 小工具 ---------------- */

  function extOf(mime) {
    if (String(mime).includes("ogg")) return "ogg";
    if (String(mime).includes("mp4")) return "m4a";
    return "webm";
  }

  function fileName(at, mime) {
    const d = new Date(at);
    const p = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    return `唱谱-${stamp}.${extOf(mime)}`;
  }

  function mmss(sec) {
    const s = Math.max(0, Math.round(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  function paintProgress(cur, total) {
    const p = total > 0 ? Math.max(0, Math.min(1, cur / total)) : 0;
    el.fill.style.width = (p * 100).toFixed(1) + "%";
    el.time.textContent = `${mmss(cur)} / ${mmss(total)}`;
  }

  function updateBar() {
    if (!take) {
      el.block.hidden = true;
      return;
    }
    el.block.hidden = false;

    const sec = `录了 ${take.duration.toFixed(1)} 秒`;
    if (take.saveFailed) {
      el.info.textContent = `${sec} · 没能存进列表，请点「保存为文件」`;
      el.info.className = "ml-take-meta bad";
    } else if (take.savedPath) {
      const file = take.savedPath.split(/[\\/]/).pop();
      el.info.textContent = `${sec} · 已导出：${file}`;
      el.info.className = "ml-take-meta saved";
    } else if (take.savedId) {
      el.info.textContent = `${sec} · 已在下方列表里`;
      el.info.className = "ml-take-meta saved";
    } else {
      el.info.textContent = `${sec} · 正在存…`;
      el.info.className = "ml-take-meta";
    }
  }

  /** 丢掉当前录音（换谱、重新录、删除）。已经进列表的那条不受影响 */
  function drop() {
    player.unload();
    take = null;
    el.block.hidden = true;
    el.play.textContent = "▶ 听整段";
    paintProgress(0, 0);
  }

  /* ---------------- 播放 ---------------- */

  async function togglePlay() {
    if (!take) return;
    if (player.key === "current" && player.playing) {
      player.pause();
      return;
    }

    if (player.key !== "current") {
      rowState = { id: null, playing: false };
      paintRows();
      const dur = await player.load(take.blob, "current", take.duration);
      if (!dur && !take.duration) {
        toast("这段录音读不出来");
        return;
      }
    } else if (player.duration > 0 && player.current >= player.duration - 0.05) {
      player.stop();   // 放完了再点 = 从头
    }
    await player.play({});
  }

  /** 点谱面某个音：只放 [from, from+dur] 这一段 */
  async function playSegment(from, dur) {
    if (!take) return false;
    rowState = { id: null, playing: false };
    paintRows();
    if (player.key !== "current") {
      const ok = await player.load(take.blob, "current", take.duration);
      if (!ok && !take.duration) return false;
    }
    return player.play({ from: Math.max(0, from), to: Math.max(0.2, dur) });
  }

  /* ---------------- 保存 / 删除 ---------------- */

  async function saveBlobToFile(blob, name) {
    if (isDesktop && window.desktop?.saveRecording) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const saved = await window.desktop.saveRecording(name, bytes);
      return saved || "";
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return name;
  }

  async function saveFile() {
    if (!take) return;
    try {
      const path = await saveBlobToFile(take.blob, fileName(take.at, take.mime));
      if (!path) return;         // 用户取消
      take.savedPath = path;
      updateBar();
      toast(isDesktop ? "已保存： " + path : "已下载：" + path);
    } catch {
      toast("保存失败，换个位置再试");
    }
  }

  /**
   * 录完立刻入库。写库是异步的，期间可能又开了下一段录音，
   * 所以用传进来的 t 判断「这条还是不是当前那段」，别去改已经被换掉的 take。
   */
  async function autoSave(t) {
    const ctx = meta();
    const saved = await addTake({
      blob: t.blob,
      duration: t.duration,
      scoreText: ctx.scoreText,
      shift: ctx.shift,
      summary: ctx.summary,
    });

    if (!saved) {
      if (t === take) {
        t.saveFailed = true;
        updateBar();
      }
      toast("这段录音没能存进列表，可以用「保存为文件」");
      return;
    }

    if (t === take) {
      t.savedId = saved.id;
      updateBar();
    }
    await renderList();
  }

  async function deleteCurrent() {
    if (!take) return;
    if (!(await askConfirm({ title: "删掉这段录音？", message: "只是从列表里去掉，不会动别的。" }))) return;
    if (take.savedId) await removeTake(take.savedId);
    drop();
    await renderList();
    toast("已删除这段录音");
  }

  /* ---------------- 列表 ---------------- */

  function fmtWhen(at) {
    const d = new Date(at);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}-${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function paintRows() {
    for (const row of el.list.querySelectorAll(".ml-take-row")) {
      const on = row.dataset.id === rowState.id && rowState.playing;
      row.classList.toggle("playing", on);
      const btn = row.querySelector(".ml-take-play");
      if (btn) btn.textContent = on ? "❚❚" : "▶";
    }
  }

  function rowButton(text, cls, title, onClick) {
    const b = document.createElement("button");
    b.className = "btn sm ghost " + cls;
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener("click", onClick);
    return b;
  }

  function rowText(item) {
    const s = item.summary;
    const stats = s ? `音准 ${s.inTune}/${s.sungNotes} · ${s.totalNotes} 个音` : "";
    const score = (item.scoreText || "").replace(/\s+/g, " ").slice(0, 24);
    return [stats, score].filter(Boolean).join(" · ");
  }

  async function renderList() {
    cacheItems = await listTakes();
    el.storeBlock.hidden = !cacheItems.length;
    if (!cacheItems.length) {
      el.list.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const it of cacheItems) {
      const row = document.createElement("div");
      row.className = "ml-take-row";
      row.dataset.id = it.id;

      const when = document.createElement("span");
      when.className = "ml-take-when";
      when.textContent = fmtWhen(it.at);

      const dur = document.createElement("span");
      dur.className = "ml-take-dur";
      dur.textContent = `${Number(it.duration || 0).toFixed(1)} 秒`;

      const info = document.createElement("span");
      info.className = "ml-take-grow";
      const detail = rowText(it);
      if (it.label) {
        const name = document.createElement("b");
        name.className = "ml-take-label";
        name.textContent = it.label;
        info.append(name);
        if (detail) info.append(document.createTextNode(" · " + detail));
      } else {
        info.textContent = detail || "（没有备注）";
      }

      row.append(
        when,
        dur,
        info,
        rowButton("▶", "ml-take-play", "播放", () => playCached(it)),
        rowButton("改名", "ml-take-rename", "给这条录音起个名字", () => renameCached(it)),
        rowButton("文件", "ml-take-file", "导出成 .webm 文件", () => exportCached(it)),
        rowButton("删除", "ml-take-del", "删掉这条", () => deleteCached(it)),
      );
      frag.appendChild(row);
    }
    el.list.replaceChildren(frag);
    paintRows();
  }

  async function playCached(item) {
    if (rowState.id === item.id && player.playing) {
      player.pause();
      rowState.playing = false;
      paintRows();
      return;
    }

    const blob = await getTakeBlob(item.id);
    if (!blob) {
      toast("这条录音读不出来了");
      return;
    }

    rowState = { id: item.id, playing: false };
    paintRows();
    await player.load(blob, item.id, item.duration);
    if (await player.play({})) {
      rowState = { id: item.id, playing: true };
      paintRows();
    }
  }

  async function renameCached(item) {
    const next = await askText({
      title: "给这条录音起个名字",
      message: "留空就按时间显示。导出成文件时也用这个名字。",
      value: item.label || "",
      placeholder: "比如：0912 小星星 第三遍",
    });
    if (next === null) return;          // 取消
    const updated = await renameTake(item.id, next);
    if (!updated) {
      toast("改名没成功");
      return;
    }
    await renderList();
  }

  async function exportCached(item) {
    const blob = await getTakeBlob(item.id);
    if (!blob) {
      toast("这条录音读不出来了");
      return;
    }
    try {
      const name = item.label
        ? `${item.label.replace(/[\\/:*?"<>|]/g, "_")}.${extOf(item.mime)}`
        : fileName(item.at, item.mime);
      const path = await saveBlobToFile(blob, name);
      if (path) toast(isDesktop ? "已保存： " + path : "已下载：" + path);
    } catch {
      toast("保存失败，换个位置再试");
    }
  }

  async function deleteCached(item) {
    if (!(await askConfirm({ title: `删掉这段录音？`, message: "删掉之后不能恢复。", danger: true, okText: "删除" }))) return;
    if (player.key === item.id) player.unload();
    await removeTake(item.id);
    if (rowState.id === item.id) rowState = { id: null, playing: false };
    await renderList();
    toast("已删除");
  }

  /* ---------------- 播放器回调 ---------------- */

  player.onTick(({ key, playing, current, duration }) => {
    if (key === "current" && take) {
      const total = duration || take.duration || 0;
      paintProgress(current, total);
      el.play.textContent = playing
        ? "❚❚ 暂停"
        : current > 0.05 && total > 0 && current < total - 0.05
          ? "▶ 继续"
          : "▶ 听整段";
      return;
    }
    if (rowState.id && rowState.playing !== playing) {
      rowState.playing = playing;
      paintRows();
    }
  });

  player.onEnd((key) => {
    if (key && rowState.id === key) {
      rowState.playing = false;
      paintRows();
    }
  });

  /* ---------------- 事件 ---------------- */

  el.play.addEventListener("click", togglePlay);
  el.file.addEventListener("click", saveFile);
  el.del.addEventListener("click", deleteCurrent);
  el.list.addEventListener("click", (e) => e.stopPropagation());

  /* ---------------- 对外 ---------------- */

  return {
    /** 录音就位：立刻进列表，然后这条音频就归面板管了 */
    set(audio) {
      if (!audio) return;
      take = {
        blob: audio.blob,
        at: Date.now(),
        duration: audio.duration,
        mime: audio.mime,
        savedId: null,
        savedPath: "",
        saveFailed: false,
      };
      updateBar();
      paintProgress(0, take.duration);
      autoSave(take);
    },

    /** 丢掉当前录音（换谱、重新录、删除）。列表里那条不动 */
    drop,

    /** 进页面时拉一次列表 */
    refresh() {
      return renderList();
    },

    /** 离开页面 / 开录：停掉正在响的，但保留录音 */
    stop() {
      player.pause();
    },

    playSegment,

    get has() {
      return !!take;
    },
  };
}
