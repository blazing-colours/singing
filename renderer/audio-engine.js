/* 音频引擎：麦克风采集 + 音高检测 + 钢琴式发声 */

import { midiToFreq } from "./theory.js";

const SMOOTH_WINDOW = 5;

export class Tuner {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.analyserSource = null;
    this.running = false;
    this.listeners = new Set();
    this.freqBuf = [];
    this.gateUntil = 0;
    this.lastEmit = 0;
  }

  onPitch(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(data) {
    for (const cb of this.listeners) cb(data);
  }

  async ensureContext() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
    }
    if (this.ctx.state === "suspended") await this.ctx.resume();
    return this.ctx;
  }

  async start() {
    if (this.running) return true;
    const ctx = await this.ensureContext();

    await ctx.audioWorklet.addModule("./pitch-worklet.js");

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // 这三个必须关：降噪/AEC/AGC 会让持续音的波形变形，音高检测直接失灵
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 48000,
      },
      video: false,
    });

    this.source = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, "pitch-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });

    // 必须接到 destination，否则整个图不活跃、process() 不会被调用
    const mute = ctx.createGain();
    mute.gain.value = 0;

    this.source.connect(this.node);
    this.node.connect(mute);
    mute.connect(ctx.destination);

    this.node.port.onmessage = (e) => this.handlePitch(e.data);

    this.running = true;
    return true;
  }

  handlePitch({ freq, clarity, rms }) {
    const now = performance.now();

    if (now < this.gateUntil) {
      this.emit({ freq: 0, clarity: 0, rms, gated: true });
      return;
    }

    // 只在 60Hz~1400Hz 之间信任（覆盖人声与常见乐器）
    if (!freq || freq < 60 || freq > 1400 || clarity < 0.55) {
      this.freqBuf.length = 0;
      this.emit({ freq: 0, clarity, rms, level: rms });
      return;
    }

    this.freqBuf.push(freq);
    if (this.freqBuf.length > SMOOTH_WINDOW) this.freqBuf.shift();
    const sorted = [...this.freqBuf].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];

    this.emit({ freq: median, rawFreq: freq, clarity, rms, level: rms });
  }

  /** 播放期间屏蔽拾音，避免扬声器串音被当成"你唱的音" */
  gate(seconds) {
    const now = performance.now();
    this.gateUntil = Math.max(this.gateUntil, now + seconds * 1000);
  }

  stop() {
    if (this.node) this.node.disconnect();
    if (this.source) this.source.disconnect();
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.node = null;
    this.source = null;
    this.stream = null;
    this.running = false;
    this.freqBuf.length = 0;
  }
}

/** 钢琴式发声（加法合成 + 指数包络） */
export class Piano {
  constructor(tuner) {
    this.tuner = tuner;
  }

  get ctx() {
    return this.tuner.ctx;
  }

  async ready() {
    return this.tuner.ensureContext();
  }

  /**
   * 在 ctx 时间轴上的绝对时刻发声（同步，要求 ctx 已就绪）。
   *
   * 和 tone() 音色完全一致，区别是把节点句柄还给调用方 —— 试听要能暂停，
   * 就得在音还没播完时把这些 osc 停掉，而 tone() 是一次性排程、不回收句柄的。
   *
   * @param {number} midi
   * @param {number} at ctx 绝对时间
   * @param {number} dur 秒
   * @returns {{oscs:Array<{osc:OscillatorNode, gain:GainNode}>, master:GainNode, at:number, end:number}|null}
   */
  voiceAt(midi, at, dur = 1.4) {
    const ctx = this.ctx;
    if (!ctx) return null;

    const freq = midiToFreq(midi);

    const partials = [
      { mult: 1, gain: 1.0, decay: 1.0 },
      { mult: 2, gain: 0.42, decay: 0.72 },
      { mult: 3, gain: 0.20, decay: 0.55 },
      { mult: 4, gain: 0.10, decay: 0.42 },
      { mult: 5, gain: 0.05, decay: 0.32 },
    ];

    const master = ctx.createGain();
    master.gain.value = 0.34;
    master.connect(ctx.destination);

    const oscs = [];
    for (const p of partials) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq * p.mult;

      const g = ctx.createGain();
      const decay = dur * p.decay;

      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(p.gain, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, at + decay);

      osc.connect(g);
      g.connect(master);
      osc.start(at);
      osc.stop(at + decay + 0.05);
      oscs.push({ osc, gain: g });
    }

    // 播放期间 + 混响尾巴，屏蔽麦克风
    if (this.tuner) {
      const lead = Math.max(0, at - ctx.currentTime);
      this.tuner.gate(lead + dur + 0.35);
    }

    return { oscs, master, at, end: at + dur };
  }

  /**
   * @param {number} midi
   * @param {number} dur 秒
   * @param {number} delay 相对当前时间的延迟
   * @returns {number} 结束时间戳（ctx 时间）
   */
  async tone(midi, dur = 1.4, delay = 0) {
    const ctx = await this.ready();
    if (ctx.state === "suspended") await ctx.resume();

    const h = this.voiceAt(midi, ctx.currentTime + delay, dur);
    return h ? h.end : ctx.currentTime + delay + dur;
  }

  async sequence(midis, gap = 0.85, dur = 1.0) {
    let d = 0;
    for (const m of midis) {
      await this.tone(m, dur, d);
      d += gap;
    }
    return d;
  }

  async chord(midis, dur = 1.4) {
    for (const m of midis) await this.tone(m, dur, 0);
  }
}
