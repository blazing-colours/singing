/* 节奏练习：看谱跟打 + 节拍器
 *
 * 时间全部走 AudioContext 的时钟，不用 setTimeout 排期 —— setTimeout 抖动几十毫秒，
 * 节奏判断会被自己的误差污染。敲击时刻也用 ctx.currentTime，两边同一个时钟才可比。
 *
 * 输出延迟补偿：声音排期在 ctx 时刻 T，实际到耳朵是 T + L（L = 输出延迟）。
 * 用户听到的瞬间按下去，读到的 ctx 时钟约等于 T + L，所以比较前要先减掉 L。
 *
 * 一轮流程分三段：
 *   示范（bars 小节）→ 预备（1 小节纯拍点）→ 跟打（bars 小节）
 * 谱面从一开始就画出来，示范时播放头扫过去，让人先把"谱"和"声"对上，再动手。
 */

const $ = (s) => document.querySelector(s);

/* 节奏型数据与解析都在 rhythm-core.js：那边不碰 DOM，能用 node 直接测 */
import { PATTERNS, parseRhythm, onsetsToNotes, BEATS_PER_BAR } from "./rhythm-core.js";

const COL_GOOD = "#35d08a";
const COL_OK = "#f5b544";
const COL_BAD = "#ff5d5d";
const COL_TICK = "#4a5064";
const COL_NOTE = "#ccd0dc";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 附点时长：0.75 / 1.5 / 3 拍 */
const isDotted = (d) =>
  Math.abs(d - 0.75) < 1e-6 || Math.abs(d - 1.5) < 1e-6 || Math.abs(d - 3) < 1e-6;

export function initRhythm({ getCtx, record }) {
  const el = {
    mode: $("#rhythmMode"),
    bpm: $("#rhythmBpm"),
    level: $("#rhythmLevel"),
    bars: $("#rhythmBars"),
    guide: $("#rhythmGuide"),
    custom: $("#rhythmCustom"),
    text: $("#rhythmText"),
    textMsg: $("#rhythmTextMsg"),
    beatRow: $("#beatRow"),
    strip: $("#patternStrip"),
    pattern: $("#rhythmPattern"),
    phase: $("#patternPhase"),
    canvas: $("#rhythmCanvas"),
    metroFace: $("#metroFace"),
    metroBpm: $("#metroBpm"),
    pad: $("#tapPad"),
    result: $("#rhythmResult"),
    stats: $("#rhythmStats"),
    hit: $("#rsHit"),
    avg: $("#rsAvg"),
    bias: $("#rsBias"),
    std: $("#rsStd"),
    grade: $("#rsGrade"),
    start: $("#btnRhythmStart"),
    stop: $("#btnRhythmStop"),
  };

  const g2 = el.canvas.getContext("2d");
  const p2 = el.pattern.getContext("2d");

  let ctx = null;
  let latency = 0;
  let mode = "tap";
  let session = null;
  let preview = null;  // 自己写的节奏型：还没开始也要能看见谱
  let running = false;
  let raf = 0;
  let metroTimer = 0;
  let scheduled = [];
  let activeBeat = -1;

  let cw = 0, ch = 0; // 误差时间轴尺寸
  let pw = 0, ph = 0; // 节奏谱尺寸

  /* ---------------- 发声 ---------------- */

  function click(t, accent, soft) {
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    const f0 = accent ? 1380 : 960;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.7, t + 0.035);

    const peak = soft ? 0.14 : accent ? 0.42 : 0.26;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);

    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.12);
    scheduled.push({ osc, g });
  }

  function killScheduled() {
    for (const s of scheduled) {
      try {
        s.g.disconnect();
        s.osc.stop();
      } catch {
        /* 已经播完的节点，忽略 */
      }
    }
    scheduled = [];
  }

  /* ---------------- 画布尺寸 ---------------- */

  function sizeOf(canvas, g) {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) {
      canvas.width = 0;
      canvas.height = 0;
      return [0, 0];
    }
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return [r.width, r.height];
  }

  function fit() {
    [cw, ch] = sizeOf(el.canvas, g2);
    [pw, ph] = sizeOf(el.pattern, p2);
    redraw();
  }

  function redraw() {
    const vis = ctx ? ctx.currentTime - latency : 0;
    drawPattern(vis);
    draw(vis);
  }

  window.addEventListener("resize", fit);
  new ResizeObserver(() => fit()).observe(el.canvas);
  new ResizeObserver(() => fit()).observe(el.pattern);

  /* ---------------- 节奏谱 ---------------- */

  /** 从一小节的音符表画起：符头、符干、符杠/符尾、附点、小节线、拍号
   *  notes = [{at, dur, rest}]，at / dur 单位是拍
   */
  function drawBarNotes(notes, bx, u, baseY, stemH) {
    if (!notes || !notes.length) return;
    const topY = baseY - stemH;
    const xAt = (o) => bx + 6 + o * u;

    const heads = notes.map((n) => {
      const x = xAt(n.at);
      if (n.rest) return { x, sx: x, dur: n.dur, rest: true };

      const hollow = n.dur >= 2 - 1e-6;
      const whole = n.dur >= BEATS_PER_BAR - 1e-6;  // 全音符没有符干

      p2.beginPath();
      p2.ellipse(x, baseY - 1, 5.6, 4.1, -0.36, 0, Math.PI * 2);
      if (hollow) {
        p2.fillStyle = "#0f1117";
        p2.fill();
        p2.strokeStyle = COL_NOTE;
        p2.lineWidth = 1.8;
        p2.stroke();
      } else {
        p2.fillStyle = COL_NOTE;
        p2.fill();
      }

      // 符干（一律朝上）
      if (!whole) {
        p2.strokeStyle = COL_NOTE;
        p2.lineWidth = 1.5;
        p2.beginPath();
        p2.moveTo(x + 4.4, baseY - 2.4);
        p2.lineTo(x + 4.4, topY);
        p2.stroke();
      }

      // 附点
      if (isDotted(n.dur)) {
        p2.fillStyle = COL_NOTE;
        p2.beginPath();
        p2.arc(x + 10.5, baseY - 3.6, 1.9, 0, Math.PI * 2);
        p2.fill();
      }

      return { x, sx: x + 4.4, dur: n.dur, rest: false };
    });

    // 符杠：同一拍内、相邻、中间没有休止才连（跨拍连起来反而难读）
    const beamed = new Set();
    for (let i = 1; i < notes.length; i++) {
      if (notes[i - 1].rest || notes[i].rest) continue;
      if (Math.floor(notes[i - 1].at + 1e-9) !== Math.floor(notes[i].at + 1e-9)) continue;

      const gap = notes[i].at - notes[i - 1].at;
      const levels = gap <= 0.3 ? 2 : gap <= 0.55 ? 1 : 0;
      if (!levels) continue;

      const x0 = heads[i - 1].sx;
      const x1 = heads[i].sx;
      p2.fillStyle = COL_NOTE;
      for (let l = 0; l < levels; l++) {
        p2.fillRect(x0, topY - 1.7 + l * 7.4, x1 - x0, 3.4);
      }
      beamed.add(i - 1);
      beamed.add(i);
    }

    // 三连音标个 3：不标的话，三根 1/3 拍的符干看着像写错了
    const isThird = (d) => Math.abs(d - 1 / 3) < 1e-6;
    for (let i = 2; i < notes.length; i++) {
      const [a, b, c] = [notes[i - 2], notes[i - 1], notes[i]];
      if (a.rest || b.rest || c.rest) continue;
      if (!isThird(a.dur) || !isThird(b.dur) || !isThird(c.dur)) continue;
      if (Math.floor(a.at + 1e-9) !== Math.floor(c.at + 1e-9)) continue;

      const x = (heads[i - 2].x + heads[i].x) / 2;
      p2.fillStyle = COL_NOTE;
      p2.font = "italic 10px system-ui, sans-serif";
      p2.textAlign = "center";
      p2.fillText("3", x + 4, topY - 6);
    }

    // 没连上符杠的短音符单独画符尾
    heads.forEach((h, i) => {
      if (h.rest || beamed.has(i)) return;
      const dur = h.dur;
      if (dur >= 0.85) return; // 四分及以上不需要符尾
      const flags = dur <= 0.3 ? 2 : 1;
      p2.strokeStyle = COL_NOTE;
      p2.lineWidth = 1.8;
      for (let k = 0; k < flags; k++) {
        const y = topY + k * 7;
        p2.beginPath();
        p2.moveTo(h.sx, y);
        p2.quadraticCurveTo(h.sx + 9.5, y + 4.5, h.sx + 6.5, y + 11.5);
        p2.stroke();
      }
    });
  }

  function drawPattern(visT) {
    if (!pw || !ph) return;
    p2.clearRect(0, 0, pw, ph);

    // 没在跑的时候，如果自己写了节奏型，就把谱先画出来 —— 边写边看
    const s = session && session.kind === "tap" ? session : preview;
    if (!s || !s.notes) {
      p2.fillStyle = "#3b4054";
      p2.font = "12px system-ui, sans-serif";
      p2.textAlign = "center";
      p2.fillText("点「开始」生成节奏谱", pw / 2, ph / 2);
      return;
    }

    const nBar = s.pattern.length;
    const padL = 22, padR = 18;
    const barW = (pw - padL - padR) / nBar;
    const baseY = ph * 0.6;
    const stemH = Math.min(34, ph * 0.3);
    const topY = baseY - stemH;

    // 当前处于哪一段、播放头在小节内的位置
    let curBar = -1;
    let headFrac = null;
    if (running && visT >= s.tDemo && visT < s.tPlay + s.bars * s.barDur) {
      const rel = (visT - s.tDemo) / s.barDur;
      if (rel < s.bars) {
        const i = Math.floor(rel);
        curBar = i;
        headFrac = rel - i;
      } else if (rel < s.bars + 1) {
        curBar = 0; // 预备拍：高亮第 1 小节，但不出播放头
      } else {
        const r = rel - s.bars - 1;
        curBar = clamp(Math.floor(r), 0, s.bars - 1);
        headFrac = r - Math.floor(r);
      }
    }

    for (let bi = 0; bi < nBar; bi++) {
      const bx = padL + bi * barW;
      const inner = barW - 12;
      const u = inner / 4;

      if (bi === curBar) {
        p2.fillStyle = "rgba(91,140,255,.09)";
        p2.fillRect(bx + 2, topY - 16, barW - 4, stemH + 52);
      }

      // 拍格
      p2.strokeStyle = "rgba(255,255,255,.055)";
      p2.lineWidth = 1;
      for (let b = 1; b < 4; b++) {
        const x = bx + 6 + b * u;
        p2.beginPath();
        p2.moveTo(x, topY - 12);
        p2.lineTo(x, baseY + 14);
        p2.stroke();
      }

      // 谱线
      p2.strokeStyle = "rgba(255,255,255,.18)";
      p2.lineWidth = 1.6;
      p2.beginPath();
      p2.moveTo(bx, baseY);
      p2.lineTo(bx + barW, baseY);
      p2.stroke();

      // 小节线
      p2.strokeStyle = "rgba(255,255,255,.26)";
      p2.beginPath();
      p2.moveTo(bx, topY - 12);
      p2.lineTo(bx, baseY + 14);
      p2.stroke();
      if (bi === nBar - 1) {
        p2.beginPath();
        p2.moveTo(bx + barW, topY - 12);
        p2.lineTo(bx + barW, baseY + 14);
        p2.stroke();
      }

      drawBarNotes(s.notes[bi], bx, u, baseY, stemH);

      // 拍号
      p2.fillStyle = bi === curBar ? "rgba(160,185,255,.9)" : "#5a6076";
      p2.font = "10px system-ui, sans-serif";
      p2.textAlign = "center";
      for (let b = 0; b < 4; b++) {
        p2.fillText(String(b + 1), bx + 6 + (b + 0.5) * u, baseY + 28);
      }

      if (headFrac !== null && bi === curBar) {
        const x = bx + 6 + headFrac * inner;
        p2.strokeStyle = "rgba(91,140,255,.9)";
        p2.lineWidth = 2;
        p2.beginPath();
        p2.moveTo(x, topY - 14);
        p2.lineTo(x, baseY + 16);
        p2.stroke();

        p2.fillStyle = "rgba(91,140,255,.9)";
        p2.beginPath();
        p2.moveTo(x - 4.5, topY - 19);
        p2.lineTo(x + 4.5, topY - 19);
        p2.lineTo(x, topY - 12.5);
        p2.closePath();
        p2.fill();
      }
    }
  }

  /* ---------------- 误差时间轴 ---------------- */

  function draw(visT) {
    if (!cw || !ch) return;
    g2.clearRect(0, 0, cw, ch);

    const s = session;
    if (!s || s.kind !== "tap" || !s.onsets.length) {
      g2.fillStyle = "#3b4054";
      g2.font = "12px system-ui, sans-serif";
      g2.textAlign = "center";
      g2.fillText("跟打结果会画在这里", cw / 2, ch / 2 + 4);
      return;
    }

    const pad = 26;
    const first = s.onsets[0];
    const last = s.onsets[s.onsets.length - 1];
    const tMin = first - s.beat * 0.7;
    const tMax = last + s.beat * 0.7;
    const xOf = (t) => pad + ((t - tMin) / (tMax - tMin)) * (cw - pad * 2);
    const midY = ch * 0.56;

    // 拍网格
    g2.strokeStyle = "rgba(255,255,255,.05)";
    g2.lineWidth = 1;
    for (let i = 0; i < s.bars * 4; i++) {
      const t = s.tPlay + i * s.beat;
      if (t < tMin || t > tMax) continue;
      const x = xOf(t);
      g2.beginPath();
      g2.moveTo(x, 8);
      g2.lineTo(x, ch - 8);
      g2.stroke();
    }

    // 中线
    g2.strokeStyle = "rgba(255,255,255,.10)";
    g2.beginPath();
    g2.moveTo(pad, midY);
    g2.lineTo(cw - pad, midY);
    g2.stroke();

    // 应该敲的位置
    for (const m of s.marks || []) {
      const x = xOf(m.t);
      let col = COL_TICK;
      if (m.hit) col = Math.abs(m.err * 1000) <= 40 ? COL_GOOD : COL_OK;
      else if (s.done) col = COL_BAD;

      g2.strokeStyle = col;
      g2.lineWidth = 2;
      g2.beginPath();
      g2.moveTo(x, midY - 20);
      g2.lineTo(x, midY + 20);
      g2.stroke();

      g2.fillStyle = col;
      g2.beginPath();
      g2.arc(x, midY - 20, 2.4, 0, Math.PI * 2);
      g2.fill();
    }

    // 用户敲的点：高于中线 = 抢拍，低于中线 = 拖拍；空心 = 多敲的
    for (const tap of s.taps) {
      const x = xOf(tap.t);
      let y = midY;
      let col = "#8fb0ff";
      let hollow = false;

      if (s.done) {
        if (tap.err === null) {
          col = COL_BAD;
          hollow = true;
          y = midY + ch * 0.28;
        } else {
          const a = Math.abs(tap.err * 1000);
          col = a <= 40 ? COL_GOOD : a <= 90 ? COL_OK : COL_BAD;
          y = midY - clamp(tap.err / 0.16, -1, 1) * (ch * 0.28);
        }
      }

      g2.beginPath();
      g2.arc(x, y, hollow ? 4.5 : 4, 0, Math.PI * 2);
      if (hollow) {
        g2.strokeStyle = col;
        g2.lineWidth = 1.6;
        g2.stroke();
      } else {
        g2.fillStyle = col;
        g2.fill();
      }
    }

    // 播放头
    if (!s.done && visT > tMin && visT < tMax) {
      const x = xOf(visT);
      g2.strokeStyle = "rgba(91,140,255,.75)";
      g2.lineWidth = 1.5;
      g2.beginPath();
      g2.moveTo(x, 6);
      g2.lineTo(x, ch - 6);
      g2.stroke();
    }
  }

  /* ---------------- 拍格 ---------------- */

  function renderBeatRow() {
    el.beatRow.innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const d = document.createElement("div");
      d.className = "beat-dot" + (i === 0 ? " accent" : "");
      d.textContent = String(i + 1);
      el.beatRow.appendChild(d);
    }
  }

  function setActiveBeat(idx) {
    if (idx === activeBeat) return;
    activeBeat = idx;
    const dots = el.beatRow.children;
    for (let i = 0; i < dots.length; i++) dots[i].classList.toggle("on", i === idx);
  }

  function syncMetroBpm() {
    if (el.metroBpm) el.metroBpm.textContent = el.bpm.value;
  }

  function setPhase(text) {
    if (el.phase && el.phase.textContent !== text) el.phase.textContent = text;
  }

  /* ---------------- 主循环 ---------------- */

  function phaseInfo(s, vis) {
    const rel = (vis - s.tDemo) / s.barDur;
    if (rel < 0) return { stage: "ready", bar: -1 };
    if (rel < s.bars) return { stage: "demo", bar: Math.floor(rel) };
    if (rel < s.bars + 1) return { stage: "count", bar: -1 };
    if (rel < s.bars * 2 + 1) return { stage: "play", bar: clamp(Math.floor(rel - s.bars - 1), 0, s.bars - 1) };
    return { stage: "after", bar: -1 };
  }

  function loop() {
    if (!running || !session) return;

    const now = ctx.currentTime;
    const vis = now - latency;

    if (session.kind === "tap") {
      const s = session;
      const info = phaseInfo(s, vis);

      const p = Math.floor((vis - s.tDemo) / s.beat);
      setActiveBeat(vis >= s.tDemo && vis < s.tPlay + s.bars * s.barDur ? ((p % 4) + 4) % 4 : -1);

      if (!s.done) {
        let text = "准备…";
        if (info.stage === "demo") {
          text = `示范 · 第 ${info.bar + 1} / ${s.bars} 小节 —— 先看谱、听着`;
          setPhase("示范中");
        } else if (info.stage === "count") {
          text = "预备 · 1 2 3 4";
          setPhase("预备");
        } else if (info.stage === "play") {
          text = `跟打 · 第 ${info.bar + 1} / ${s.bars} 小节`;
          setPhase("跟打中");
        }
        if (el.result.textContent !== text) el.result.textContent = text;
      }

      drawPattern(vis);
      draw(vis);

      if (now >= s.endT) return finish();
    } else {
      const idx = Math.floor((vis - session.t0) / session.beat);
      setActiveBeat(idx >= 0 ? ((idx % 4) + 4) % 4 : -1);
      draw(vis);
    }

    raf = requestAnimationFrame(loop);
  }

  /* ---------------- 跟打 ---------------- */

  /** 这一轮打哪条节奏型：自己写的用解析结果，否则从难度库里抽 */
  function pickPattern() {
    if (Number(el.level.value) === 0) {
      const r = parseRhythm(el.text.value);
      return r.ok ? r.onsets : null;
    }

    const lib = PATTERNS[Number(el.level.value)];
    const bars = Number(el.bars.value);
    const out = [];
    for (let i = 0; i < bars; i++) {
      out.push(lib[Math.floor(Math.random() * lib.length)].slice());
    }
    return out;
  }

  function startTap() {
    const pattern = pickPattern();
    if (!pattern) return false;

    const bpm = Number(el.bpm.value);
    const beat = 60 / bpm;
    const barDur = beat * 4;
    const bars = pattern.length;
    const notes = pattern.map(onsetsToNotes);

    const tDemo = ctx.currentTime + 0.45;
    const tCount = tDemo + bars * barDur;
    const tPlay = tCount + barDur;

    // 示范：把节奏型完整放一遍
    for (let bar = 0; bar < bars; bar++) {
      for (const b of pattern[bar]) click(tDemo + bar * barDur + b * beat, false, false);
    }

    // 预备：一小节拍点，第一拍重音
    for (let i = 0; i < 4; i++) click(tCount + i * beat, i === 0, false);

    // 跟打段：只给轻拍点，节奏型要你自己打出来
    for (let i = 0; i < bars * 4; i++) click(tPlay + i * beat, false, true);

    // 要打的目标位置
    const onsets = [];
    for (let bar = 0; bar < bars; bar++) {
      for (const b of pattern[bar]) onsets.push(tPlay + bar * barDur + b * beat);
    }
    onsets.sort((a, b) => a - b);

    session = {
      kind: "tap",
      beat,
      barDur,
      bars,
      pattern,
      notes,
      tDemo,
      tCount,
      tPlay,
      onsets,
      taps: [],
      marks: [],
      endT: tPlay + bars * barDur + beat * 0.5,
      done: false,
    };

    setPhase("准备");
  }

  function evaluate() {
    const s = session;
    const win = s.beat * 0.24; // 命中窗口：约四分之一拍
    const used = new Array(s.taps.length).fill(false);

    s.marks = s.onsets.map((t) => {
      let bi = -1;
      let bd = Infinity;
      s.taps.forEach((tap, i) => {
        if (used[i]) return;
        const d = Math.abs(tap.t - t);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      if (bi >= 0 && bd <= win) {
        used[bi] = true;
        s.taps[bi].err = s.taps[bi].t - t;
        return { t, hit: true, err: s.taps[bi].err };
      }
      return { t, hit: false, err: null };
    });

    // 多余的敲击（多敲了）单独标出来
    s.taps.forEach((tap, i) => {
      if (!used[i]) tap.err = null;
    });

    const hits = s.marks.filter((m) => m.hit);
    const errs = hits.map((m) => m.err * 1000);
    const n = s.onsets.length;
    const hitRate = hits.length / n;

    const avgAbs = errs.length ? errs.reduce((a, b) => a + Math.abs(b), 0) / errs.length : 999;
    const mean = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0;
    const std = errs.length > 1
      ? Math.sqrt(errs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / errs.length)
      : 0;

    el.hit.textContent = `${hits.length} / ${n}`;
    el.avg.textContent = errs.length ? `${avgAbs.toFixed(0)} ms` : "--";
    el.bias.textContent = errs.length
      ? Math.abs(mean) < 12
        ? "很稳"
        : mean > 0
          ? `拖 ${mean.toFixed(0)} ms`
          : `抢 ${Math.abs(mean).toFixed(0)} ms`
      : "--";
    el.std.textContent = errs.length > 1 ? `±${std.toFixed(0)} ms` : "--";

    let grade = "再练";
    let cls = "no";
    if (hitRate >= 0.9 && avgAbs <= 35) {
      grade = "优秀";
      cls = "ok";
    } else if (hitRate >= 0.75 && avgAbs <= 65) {
      grade = "良好";
      cls = "ok";
    } else if (hitRate >= 0.6 && avgAbs <= 110) {
      grade = "及格";
      cls = "";
    }
    el.grade.textContent = grade;
    el.stats.classList.remove("hidden");
    el.canvas.parentElement.classList.add("done");

    const extra = s.taps.filter((t) => t.err === null).length;
    let msg = `命中 ${hits.length}/${n} · 平均偏差 ${avgAbs.toFixed(0)} ms`;
    if (extra) msg += ` · 多敲 ${extra} 下`;
    if (!errs.length) msg = "一下都没对上，先跟着预备拍数拍子，别急着敲";
    else if (mean > 25) msg += " · 整体偏拖，注意别等声音响了再动";
    else if (mean < -25) msg += " · 整体偏抢，慢一点，等拍子落下去";

    el.result.textContent = msg;
    el.result.className = `rhythm-result ${cls}`;
    setPhase("已完成");

    record(hitRate >= 0.8 && avgAbs <= 70);
  }

  function finish() {
    cancelAnimationFrame(raf);
    raf = 0;
    running = false;
    setActiveBeat(-1);
    session.done = true;
    evaluate();
    const vis = ctx.currentTime - latency;
    drawPattern(vis);
    draw(vis);
    el.start.disabled = false;
    el.stop.disabled = true;
    el.start.textContent = "再来一次";
  }

  /* ---------------- 节拍器 ---------------- */

  function startMetro() {
    const beat = 60 / Number(el.bpm.value);
    const t0 = ctx.currentTime + 0.3;
    session = { kind: "metro", beat, t0, onsets: [], taps: [], marks: [] };

    let next = t0;
    let n = 0;
    const schedule = () => {
      while (next < ctx.currentTime + 0.15) {
        click(next, n % 4 === 0, false);
        next += beat;
        n++;
      }
    };
    schedule();
    metroTimer = setInterval(schedule, 40);
    running = true;
    el.start.textContent = "重新开始";
    raf = requestAnimationFrame(loop);
  }

  /* ---------------- 启停 ---------------- */

  const TEXT_KEY = "eartrainer.rhythm.text";
  const LEVEL_KEY = "eartrainer.rhythm.level";

  const isCustom = () => Number(el.level.value) === 0;

  /** 自己写的节奏型：解析一次，顺手更新提示文字和画谱用的 preview */
  function syncCustom() {
    if (!isCustom() || mode !== "tap") {
      preview = null;
      return null;
    }

    const r = parseRhythm(el.text.value);
    if (!r.ok) {
      el.textMsg.textContent = r.error;
      el.textMsg.className = "rhythm-custom-msg bad";
      preview = null;
      return null;
    }

    const points = r.onsets.reduce((s, a) => s + a.length, 0);
    el.textMsg.textContent = `${r.totalBars} 小节 · ${points} 个拍点`;
    el.textMsg.className = "rhythm-custom-msg";

    // 还没开始也要能看见谱：给 drawPattern 一个没有播放头的假会话
    preview = {
      kind: "tap",
      bars: r.totalBars,
      pattern: r.onsets,
      notes: r.bars,
      beat: 0.5,
      barDur: 2,
      tDemo: 0,
      tPlay: 0,
    };
    return r;
  }

  /** 只有「我自己写」才显示输入框；小节数由写的内容决定，长度选择就藏起来 */
  function syncControls() {
    const tap = mode === "tap";
    const custom = tap && isCustom();

    el.level.disabled = !tap;
    el.bars.disabled = !tap;
    el.bars.closest("label").hidden = custom;
    el.guide.disabled = !tap;
    el.custom.classList.toggle("hidden", !custom);
    syncCustom();
  }

  function resetUi() {
    el.stats.classList.add("hidden");
    el.canvas.parentElement.classList.remove("done");
    el.result.className = "rhythm-result";
    el.result.textContent = mode !== "tap"
      ? "节拍器在跑，跟着点头就行"
      : isCustom()
        ? "点「开始」，先听一遍你写的节奏型，再跟着打"
        : "点「开始」，先看谱听一小节示范，再跟着打";
    setPhase("等出题");
  }

  async function start() {
    ctx = await getCtx();
    if (ctx.state === "suspended") await ctx.resume();
    latency = ctx.outputLatency || ctx.baseLatency || 0;

    stopAll(true);
    resetUi();

    // 自己写的节奏型没写好就明说哪一小节差几拍，不要拿上一轮的谱凑合
    if (mode === "tap" && isCustom()) {
      const r = parseRhythm(el.text.value);
      if (!r.ok) {
        el.result.textContent = r.error;
        el.result.className = "rhythm-result no";
        el.start.disabled = false;
        el.stop.disabled = true;
        return;
      }
    }

    fit();

    el.start.disabled = true;
    el.stop.disabled = false;

    if (mode === "tap") startTap();
    else startMetro();

    running = true;
    if (mode === "tap") session.done = false;
    raf = requestAnimationFrame(loop);
  }

  function stopAll(keepSession) {
    cancelAnimationFrame(raf);
    raf = 0;
    if (metroTimer) {
      clearInterval(metroTimer);
      metroTimer = 0;
    }
    killScheduled();
    running = false;
    setActiveBeat(-1);
    el.start.disabled = false;
    el.stop.disabled = true;
    el.start.textContent = "开始";
    if (!keepSession) {
      session = null;
      redraw();
    }
  }

  function tap() {
    if (!running || !session) return;
    if (session.kind !== "tap" || session.done) return;
    const now = ctx.currentTime - latency;
    // 示范和预备阶段先不让敲，免得把示范音当成自己的
    if (now < session.tPlay - session.beat * 0.3 || now > session.endT) return;
    session.taps.push({ t: now, err: null });
    el.pad.classList.add("hit");
    setTimeout(() => el.pad.classList.remove("hit"), 90);
  }

  /* ---------------- 事件 ---------------- */

  el.pad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    tap();
  });

  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" && e.key !== " ") return;
    if (!$("#tab-rhythm").classList.contains("active")) return;
    e.preventDefault();
    if (!running) return start();
    tap();
  });

  el.start.addEventListener("click", start);
  el.stop.addEventListener("click", () => stopAll());

  el.guide.addEventListener("change", () => {
    el.strip.classList.toggle("hidden", !el.guide.checked);
    setTimeout(fit, 0);
  });

  el.mode.querySelectorAll(".seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      el.mode.querySelectorAll(".seg-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      mode = b.dataset.mode;
      stopAll(true);
      session = null;

      const isTap = mode === "tap";
      el.pad.classList.toggle("hidden", !isTap);
      el.metroFace.classList.toggle("hidden", isTap);
      el.canvas.parentElement.classList.toggle("metro-mode", !isTap);
      syncControls();

      syncMetroBpm();
      resetUi();
      redraw();
    });
  });

  el.level.addEventListener("change", () => {
    localStorage.setItem(LEVEL_KEY, el.level.value);
    if (!running) session = null;   // 换难度后别再画上一轮的谱
    syncControls();
    resetUi();
    redraw();
  });

  el.text.addEventListener("input", () => {
    localStorage.setItem(TEXT_KEY, el.text.value);
    if (!running) session = null;
    syncCustom();
    resetUi();
    redraw();
  });

  el.bpm.addEventListener("change", () => {
    syncMetroBpm();
    if (running && mode === "metro") start();
  });

  // 上次写的节奏型留着，不用每次重敲
  const savedLevel = localStorage.getItem(LEVEL_KEY);
  const savedText = localStorage.getItem(TEXT_KEY);
  if (savedText) el.text.value = savedText;
  if (savedLevel && el.level.querySelector(`option[value="${savedLevel}"]`)) {
    el.level.value = savedLevel;
  }

  syncMetroBpm();
  renderBeatRow();
  syncControls();
  fit();

  return {
    /** 切到这一页时调用：重新量画布尺寸 */
    onEnter: () => {
      fit();
      if (!session) redraw();
    },
    /** 离开页面时停掉声音，别在后台一直响 */
    onLeave: () => {
      if (running) stopAll();
    },
  };
}
