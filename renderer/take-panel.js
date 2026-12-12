/* 录音面板：回放、保存、删除
 *
 * 由 melody.js 在录音结束后 set(audio) 交进来一段音频，之后这整块归它管：
 *   - 整段回放 / 暂停 / 继续
 *   - 存到缓存（IndexedDB，重启后还在）/ 保存为文件（走主进程对话框）
 *   - 删除
 *   - 已存录音列表
 *
 * 它不认识谱子，也不做判定。要存的时候通过 meta() 向调用方问一句
 * 「这段录音对应哪张谱、移调多少、判得怎么样」。
 */

import { createTakePlayer } from "./take-player.js";
import { listTakes, addTake, getTakeBlob, removeTake } from "./take-store.js";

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
    cache: $("btnMlTakeCache"),
    file: $("btnMlTakeFile"),
    del: $("btnMlTakeDel"),
    storeBlock: $("mlStoreBlock"),
    list: $("mlTakeList"),
  };

  const player = createTakePlayer();
  let take = null;              // { blob, at, duration, mime, savedId, savedPath }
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
    if (take.savedPath) {
      const file = take.savedPath.split(/[\\/]/).pop();
      el.info.textContent = `${sec} · 已保存为文件：${file}`;
    } else if (take.savedId) {
      el.info.textContent = `${sec} · 已存到缓存`;
    } else {
      el.info.textContent = `${sec} · 还没保存`;
    }
    el.info.className = "ml-take-meta" + (take.savedId || take.savedPath ? " saved" : "");

    el.cache.disabled = !!take.savedId;
    el.cache.textContent = take.savedId ? "已存缓存" : "存到缓存";
  }

  /** 丢掉当前录音（换谱、重新录、删除） */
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

  async function saveCache() {
    if (!take || take.savedId) return;
    const ctx = meta();
    const saved = await addTake({
      blob: take.blob,
      duration: take.duration,
      scoreText: ctx.scoreText,
      shift: ctx.shift,
      summary: ctx.summary,
    });
    if (!saved) {
      toast("存不进缓存，可以改成保存为文件");
      return;
    }
    take.savedId = saved.id;
    updateBar();
    await renderList();
    toast("已存到缓存");
  }

  function deleteCurrent() {
    if (!take) return;
    if (!window.confirm("删除这段录音？")) return;
    if (take.savedId) removeTake(take.savedId).then(renderList);
    drop();
    toast("已删除这段录音");
  }

  /* ---------------- 已存列表 ---------------- */

  function fmtWhen(at) {    const d = new Date(at);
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

  function rowButton(text, cls, onClick) {
    const b = document.createElement("button");
    b.className = "btn sm ghost " + cls;
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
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
      dur.textContent = `${it.duration.toFixed(1)} 秒`;

      const sum = document.createElement("span");
      sum.className = "ml-take-grow";
      const s = it.summary;
      sum.textContent = s
        ? `音准 ${s.inTune}/${s.sungNotes} · ${s.totalNotes} 个音`
        : (it.scoreText || "").replace(/\s+/g, " ").slice(0, 30);

      row.append(
        when,
        dur,
        sum,
        rowButton("▶", "ml-take-play", () => playCached(it)),
        rowButton("存为文件", "ml-take-file", () => exportCached(it)),
        rowButton("删除", "ml-take-del", () => deleteCached(it)),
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

  async function exportCached(item) {
    const blob = await getTakeBlob(item.id);
    if (!blob) {
      toast("这条录音读不出来了");
      return;
    }
    try {
      const path = await saveBlobToFile(blob, fileName(item.at, item.mime));
      if (path) toast(isDesktop ? "已保存： " + path : "已下载：" + path);
    } catch {
      toast("保存失败，换个位置再试");
    }
  }

  async function deleteCached(item) {
    if (!window.confirm("删除这条录音？")) return;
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
  el.cache.addEventListener("click", saveCache);
  el.file.addEventListener("click", saveFile);
  el.del.addEventListener("click", deleteCurrent);
  el.list.addEventListener("click", (e) => e.stopPropagation());

  /* ---------------- 对外 ---------------- */

  return {
    /** 录音就位：上一段在开录时已经 drop 过 */
    set(audio) {
      if (!audio) return;
      take = {
        blob: audio.blob,
        at: Date.now(),
        duration: audio.duration,
        mime: audio.mime,
        savedId: null,
        savedPath: "",
      };
      updateBar();
      paintProgress(0, take.duration);
    },

    /** 丢掉当前录音（换谱、重新录、删除） */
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
