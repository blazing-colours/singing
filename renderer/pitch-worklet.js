/**
 * 音高检测 AudioWorklet
 * 算法：YIN（差分函数 + 累积平均归一化 + 绝对阈值 + 抛物线插值）
 * 优化：48kHz 降采样到 16kHz，把 O(N*W) 的差分运算压到每帧二十万次量级
 *
 * 输出：{ freq, clarity, rms }  freq=0 表示本帧无可信音高（静音/噪声）
 */

const DOWN_FACTOR = 3;               // 降采样倍数 (48k -> 16k)
const DEC_FRAME = 1024;              // 降采样后分析窗长（64ms @16k）
const HOP = 128;                     // 每次检测的推进量（约 8ms @16k）
const MIN_TAU = 11;                  // 最短周期 -> 上限约 1450Hz
const MAX_TAU = 400;                 // 最长周期 -> 下限约 40Hz
const W = DEC_FRAME - MAX_TAU;       // 差分窗长
const THRESHOLD = 0.15;              // YIN 绝对阈值，越小越严格

// 二级精修：降采样后高频（>600Hz）一个周期只剩十几个点，插值余量不够。
// 用原始 48k 信号在粗估周期附近再算一遍，把误差压回 1 音分内。
const RAW_LEN = 4096;
const REFINE_SPAN = 8;               // 在 ±8 个原始采样点内搜索
const REFINE_W = 640;                // 精修差分窗长
const REFINE_MAX_TAU = 1300;
const SILENCE_RMS = 0.004;

class PitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.srDec = sampleRate / DOWN_FACTOR;

    this.dec = new Float32Array(DEC_FRAME);
    this.decLen = 0;

    this.hopBuf = new Float32Array(HOP);
    this.hopLen = 0;

    this.decAcc = 0;      // 降采样累加器
    this.decCnt = 0;      // 当前组已累积的原始样本数

    this.d = new Float32Array(MAX_TAU + 2);
    this.c = new Float32Array(MAX_TAU + 2);

    this.raw = new Float32Array(RAW_LEN);
    this.rawPos = 0;
    this.rawLin = new Float32Array(RAW_LEN);
    this.rd = new Float32Array(REFINE_SPAN * 2 + 1);
  }

  /** 用原始 48k 信号精修周期，返回更精确的频率 */
  refineFreq(decTau) {
    const N = RAW_LEN;
    const lin = this.rawLin;
    const p = this.rawPos;
    lin.set(this.raw.subarray(p, N), 0);
    lin.set(this.raw.subarray(0, p), N - p);

    const center = Math.round(decTau * DOWN_FACTOR);
    const base = center - REFINE_SPAN;
    const jStart = N - REFINE_W - REFINE_MAX_TAU;

    let bestTau = -1;
    let bestV = Infinity;

    for (let k = 0; k <= REFINE_SPAN * 2; k++) {
      const tau = base + k;
      if (tau < 20 || jStart + REFINE_W + tau > N) {
        this.rd[k] = Infinity;
        continue;
      }
      let sum = 0;
      for (let j = jStart; j < jStart + REFINE_W; j++) {
        const diff = lin[j] - lin[j + tau];
        sum += diff * diff;
      }
      this.rd[k] = sum;
      if (sum < bestV) { bestV = sum; bestTau = tau; }
    }

    if (bestTau < 0) return 0;

    const k = bestTau - base;
    const v0 = k > 0 ? this.rd[k - 1] : bestV;
    const v2 = k < REFINE_SPAN * 2 ? this.rd[k + 1] : bestV;
    const den = 2 * (2 * bestV - v0 - v2);
    let shift = den !== 0 ? (v0 - v2) / -den : 0;
    if (!isFinite(shift)) shift = 0;
    if (shift > 0.5) shift = 0.5;
    if (shift < -0.5) shift = -0.5;

    return sampleRate / (bestTau + shift);
  }

  runYin() {
    const buf = this.dec;
    const n = DEC_FRAME;

    // --- 能量门限 ---
    let energy = 0;
    for (let i = 0; i < n; i++) energy += buf[i] * buf[i];
    const rms = Math.sqrt(energy / n);
    if (rms < SILENCE_RMS) {
      this.port.postMessage({ freq: 0, clarity: 0, rms });
      return;
    }

    // --- 差分函数 d(tau) ---
    const d = this.d;
    for (let tau = MIN_TAU; tau <= MAX_TAU; tau++) {
      let sum = 0;
      const limit = n - tau;
      for (let j = 0; j < limit && j < W; j++) {
        const diff = buf[j] - buf[j + tau];
        sum += diff * diff;
      }
      d[tau] = sum;
    }

    // --- 累积平均归一化差分 c(tau) ---
    const c = this.c;
    let running = 0;
    c[MIN_TAU - 1] = 1;
    for (let tau = MIN_TAU; tau <= MAX_TAU; tau++) {
      running += d[tau];
      c[tau] = running > 0 ? (d[tau] * (tau - MIN_TAU + 1)) / running : 1;
    }

    // --- 绝对阈值：取第一个低于阈值的局部谷 ---
    let tauEst = -1;
    let minC = 1;
    let minTau = -1;

    for (let tau = MIN_TAU; tau <= MAX_TAU; tau++) {
      const v = c[tau];
      if (v < minC) { minC = v; minTau = tau; }
      if (v < THRESHOLD) {
        while (tau + 1 <= MAX_TAU && c[tau + 1] < c[tau]) tau++;
        tauEst = tau;
        break;
      }
    }

    // 兜底：标准阈值找不到时，若全局最小值足够低也接受（低置信度）
    if (tauEst < 0 && minC < 0.42) tauEst = minTau;

    if (tauEst < 0) {
      this.port.postMessage({ freq: 0, clarity: 0, rms });
      return;
    }

    // --- 抛物线插值提高精度 ---
    const t0 = tauEst > MIN_TAU ? c[tauEst - 1] : c[tauEst];
    const t1 = c[tauEst];
    const t2 = tauEst < MAX_TAU ? c[tauEst + 1] : c[tauEst];
    const denom = 2 * (2 * t1 - t0 - t2);
    let shift = denom !== 0 ? (t0 - t2) / -denom : 0;
    if (!isFinite(shift)) shift = 0;
    shift = Math.max(-0.5, Math.min(0.5, shift));

    const clarity = 1 - t1;
    let freq = this.srDec / (tauEst + shift);
    const refined = this.refineFreq(tauEst + shift);
    if (refined > 0) freq = refined;

    this.port.postMessage({ freq, clarity, rms });
  }

  pushDec(v) {
    if (this.decLen < DEC_FRAME) {
      this.dec[this.decLen++] = v;
      if (this.decLen === DEC_FRAME) {
        this.decLen = DEC_FRAME;
        this.segFilled = true;
        this.runYin();
      }
      return;
    }
    this.hopBuf[this.hopLen++] = v;
    if (this.hopLen >= HOP) {
      this.hopLen = 0;
      this.dec.copyWithin(0, HOP);
      this.dec.set(this.hopBuf, DEC_FRAME - HOP);
      this.runYin();
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];

    for (let i = 0; i < ch.length; i++) {
      this.raw[this.rawPos] = ch[i];
      this.rawPos = this.rawPos + 1 === RAW_LEN ? 0 : this.rawPos + 1;

      this.decAcc += ch[i];
      if (++this.decCnt >= DOWN_FACTOR) {
        this.pushDec(this.decAcc / DOWN_FACTOR);
        this.decAcc = 0;
        this.decCnt = 0;
      }
    }
    return true;
  }
}

registerProcessor("pitch-processor", PitchProcessor);
