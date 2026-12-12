/* 曲谱：缩略图列表 + 大图查看（缩放 / 拖动 / 自动滚 / 置顶） */

import { $, clamp, isDesktop, toast, askConfirm } from "./shared.js";

const scoreState = { cat: "guitar", data: { guitar: [], jianpu: [] }, loaded: false };
const view = { open: false, zoom: 1, base: 0 };

const CAT_NAME = { guitar: "吉他谱", jianpu: "简谱" };

function scoreSrc(item) {
  return `/scores/${scoreState.cat}/${encodeURIComponent(item.file)}`;
}

export async function loadScores(force) {
  if (scoreState.loaded && !force) return;
  try {
    const r = await fetch("/api/scores", { cache: "no-store" });
    const d = await r.json();
    scoreState.data = { guitar: d.guitar || [], jianpu: d.jianpu || [] };
  } catch (e) {
    scoreState.data = { guitar: [], jianpu: [] };
  }
  scoreState.loaded = true;
  renderScores();
}

function renderScores() {
  const list = scoreState.data[scoreState.cat] || [];
  const grid = $("#scoreGrid");
  grid.innerHTML = "";

  $("#scoreCount").textContent = list.length ? `共 ${list.length} 张` : "";
  $("#scoreEmpty").classList.toggle("hidden", list.length > 0);
  $("#scoreEmptyHint").textContent = isDesktop
    ? `点「添加图片」，把${CAT_NAME[scoreState.cat]}的图片选进来。图片会被复制到程序文件夹的 scores 目录，不会动你原来的文件。`
    : `在电脑上打开程序，切到「曲谱」点「添加图片」导进来，手机上就能直接看。`;

  for (const item of list) {
    const card = document.createElement("div");
    card.className = "score-card";

    const img = document.createElement("img");
    img.className = "score-thumb";
    img.loading = "lazy";
    img.alt = item.name;
    img.src = scoreSrc(item);

    const meta = document.createElement("div");
    meta.className = "score-meta";
    const name = document.createElement("span");
    name.className = "score-name";
    name.textContent = item.name;
    meta.appendChild(name);

    card.append(img, meta);
    card.addEventListener("click", () => openViewer(item));

    if (isDesktop) {
      const del = document.createElement("button");
      del.className = "score-del";
      del.textContent = "×";
      del.title = "删除";
      del.addEventListener("click", async (e) => {
        e.stopPropagation();
        const yes = await askConfirm({
          title: `删除「${item.name}」？`,
          message: "scores 目录里的图片文件也会一起删掉。",
          okText: "删除",
          danger: true,
        });
        if (!yes) return;
        const idx = await window.desktop.deleteScore(scoreState.cat, item.id);
        if (idx) {
          scoreState.data = { guitar: idx.guitar || [], jianpu: idx.jianpu || [] };
          renderScores();
          toast("已删除");
        }
      });
      card.appendChild(del);
    }

    grid.appendChild(card);
  }
}

/* ---------------- 大图查看 ---------------- */

const viewerStage = $("#viewerStage");
const viewerImg = $("#viewerImg");

function setZoom(z) {
  view.zoom = clamp(z, 0.5, 6);
  viewerImg.style.maxWidth = "none";
  viewerImg.style.width = `${Math.round(view.base * view.zoom)}px`;
  $("#vZoom").textContent = `${Math.round(view.zoom * 100)}%`;
}

function fitViewer() {
  view.base = Math.max(240, viewerStage.clientWidth - 32);
}

function openViewer(item) {
  viewerImg.src = scoreSrc(item);
  $("#viewerName").textContent = item.name;
  setAuto(false);
  setOnTop(false);
  $("#viewer").classList.remove("hidden");
  view.open = true;
  requestAnimationFrame(() => {
    fitViewer();
    setZoom(1);
    viewerStage.scrollTop = 0;
    viewerStage.scrollLeft = 0;
  });
}

function closeViewer() {
  setAuto(false);
  setOnTop(false);
  $("#viewer").classList.add("hidden");
  view.open = false;
  viewerImg.removeAttribute("src");
}

$("#vZoomIn").addEventListener("click", () => setZoom(view.zoom * 1.2));
$("#vZoomOut").addEventListener("click", () => setZoom(view.zoom / 1.2));
$("#vFit").addEventListener("click", () => { fitViewer(); setZoom(1); });
$("#vClose").addEventListener("click", closeViewer);

let dragState = null;
viewerStage.addEventListener("pointerdown", (e) => {
  if (autoOn) setAuto(false);
  dragState = { x: e.clientX, y: e.clientY, l: viewerStage.scrollLeft, t: viewerStage.scrollTop };
  viewerStage.classList.add("dragging");
  try { viewerStage.setPointerCapture(e.pointerId); } catch {}
});
viewerStage.addEventListener("pointermove", (e) => {
  if (!dragState) return;
  viewerStage.scrollLeft = dragState.l - (e.clientX - dragState.x);
  viewerStage.scrollTop = dragState.t - (e.clientY - dragState.y);
});
["pointerup", "pointercancel"].forEach((ev) =>
  window.addEventListener(ev, () => {
    dragState = null;
    viewerStage.classList.remove("dragging");
  })
);

viewerStage.addEventListener("wheel", (e) => {
  if (!e.ctrlKey) {
    // 手动滚 = 用户接管，先停自动
    if (autoOn) setAuto(false);
    return;
  }
  e.preventDefault();
  setZoom(view.zoom * (e.deltaY < 0 ? 1.12 : 0.89));
}, { passive: false });

/* ---------------- 自动滚动：一边看谱一边弹琴 ---------------- */

let autoRaf = 0;
let autoLast = 0;
let autoAcc = 0;
let autoOn = false;

function setAuto(on) {
  autoOn = on;
  const btn = $("#vAutoScroll");
  btn.classList.toggle("on", on);
  btn.textContent = on ? "停滚" : "自动滚";

  if (autoRaf) cancelAnimationFrame(autoRaf);
  autoRaf = 0;
  if (!on) return;

  autoLast = performance.now();
  autoAcc = 0;
  autoRaf = requestAnimationFrame(autoStep);
}

function autoStep(t) {
  if (!autoOn) return;

  const dt = clamp((t - autoLast) / 1000, 0, 0.12);
  autoLast = t;

  const maxTop = viewerStage.scrollHeight - viewerStage.clientHeight;
  if (maxTop <= 2) {
    setAuto(false);
    toast("这张图一屏就放下了，先放大再看");
    return;
  }
  if (viewerStage.scrollTop >= maxTop - 1) {
    setAuto(false);
    toast("到底了");
    return;
  }

  autoAcc += Number($("#vSpeed").value) * dt;
  if (autoAcc >= 1) {
    const d = Math.floor(autoAcc);
    autoAcc -= d;
    viewerStage.scrollTop = Math.min(maxTop, viewerStage.scrollTop + d);
  }

  autoRaf = requestAnimationFrame(autoStep);
}

/* ---------------- 窗口置顶 ---------------- */

function setOnTop(on) {
  if (!isDesktop) return;
  const btn = $("#vOnTop");
  btn.classList.toggle("on", on);
  btn.textContent = on ? "已置顶" : "置顶";
  window.desktop.setOnTop(on).catch(() => {});
}

$("#vOnTop").addEventListener("click", () => {
  if (!isDesktop) return;
  setOnTop(!$("#vOnTop").classList.contains("on"));
});

$("#vAutoScroll").addEventListener("click", () => {
  if (!view.open) return;

  if (!autoOn) {
    // 已经滚到底了就从头来
    const maxTop = viewerStage.scrollHeight - viewerStage.clientHeight;
    if (maxTop > 2 && viewerStage.scrollTop >= maxTop - 2) viewerStage.scrollTop = 0;
  }
  setAuto(!autoOn);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && view.open) closeViewer();
});

window.addEventListener("resize", () => {
  if (!view.open) return;
  fitViewer();
  setZoom(view.zoom);
});

/* ---------------- 导入 / 分类 ---------------- */

document.querySelectorAll("#scoreCat .seg-btn").forEach((b) => {
  b.addEventListener("click", () => {
    document.querySelectorAll("#scoreCat .seg-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    scoreState.cat = b.dataset.cat;
    if (scoreState.loaded) renderScores();
    else loadScores();
  });
});

$("#btnScoreAdd").addEventListener("click", async () => {
  if (!isDesktop) return;
  const idx = await window.desktop.addScores(scoreState.cat);
  if (!idx) return;
  scoreState.data = { guitar: idx.guitar || [], jianpu: idx.jianpu || [] };
  scoreState.loaded = true;
  renderScores();
  toast(`已加入${CAT_NAME[scoreState.cat]}`);
});

$("#btnScoreFolder").addEventListener("click", () => {
  if (!isDesktop) return;
  window.desktop.openScoresFolder(scoreState.cat);
});
