// 把 pitch-worklet.js 真正加载进 Node（mock AudioWorklet 环境），
// 喂合成波形，检验 降采样 → YIN → 插值 整条链路的准确度
import fs from "node:fs";
import vm from "node:vm";

const SR = 48000;
let Out = [];

const sandbox = {
  sampleRate: SR,
  AudioWorkletProcessor: class {
    constructor() {
      this.port = { postMessage: (m) => Out.push(m) };
    }
  },
  registerProcessor: (name, cls) => { sandbox.__Proc = cls; },
  console,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL("../renderer/pitch-worklet.js", import.meta.url), "utf8"), sandbox);

const Proc = sandbox.__Proc;
if (!Proc) { console.log("!! worklet 没有注册 processor"); process.exit(1); }

function run(samples) {
  Out = [];
  const p = new Proc();
  let n = 0;
  while (n < samples.length) {
    const ch = new Float32Array(128);
    for (let i = 0; i < 128 && n < samples.length; i++, n++) ch[i] = samples[n];
    p.process([[ch]]);
  }
  const valid = Out.filter((o) => o.freq > 0);
  const tail = valid.slice(-6);
  if (!tail.length) return { freq: 0, clarity: 0, n: 0 };
  const freqs = tail.map((o) => o.freq).sort((a, b) => a - b);
  return {
    freq: freqs[Math.floor(freqs.length / 2)],
    clarity: tail[tail.length - 1].clarity,
    n: Out.length,
  };
}

// 纯正弦
function sine(f, len = SR * 0.6, amp = 0.4) {
  const a = new Float32Array(len);
  for (let i = 0; i < len; i++) a[i] = amp * Math.sin((2 * Math.PI * f * i) / SR);
  return a;
}

// 带谐波 + 轻微噪声，模拟人声 / 钢琴
function harmonic(f, len = SR * 0.6, amp = 0.4, noise = 0.002) {
  const a = new Float32Array(len);
  const parts = [[1, 1], [2, 0.5], [3, 0.28], [4, 0.12], [5, 0.06]];
  for (let i = 0; i < len; i++) {
    let v = 0;
    for (const [m, g] of parts) v += g * Math.sin((2 * Math.PI * f * m * i) / SR);
    a[i] = amp * v * 0.55 + (Math.random() - 0.5) * noise;
  }
  return a;
}

const cases = [
  ["男低音 E2", 82.41],
  ["大提琴 C3", 130.81],
  ["男声 G3", 196.0],
  ["女声 C4", 261.63],
  ["标准 A4", 440.0],
  ["高音 C5", 523.25],
  ["女高音 A5", 880.0],
  ["微偏高 A4+18c", 440 * Math.pow(2, 18 / 1200)],
  ["微偏低 A4-22c", 440 * Math.pow(2, -22 / 1200)],
];

console.log("=== 纯正弦 ===");
let worst = 0;
for (const [name, f] of cases) {
  const r = run(sine(f));
  const cents = r.freq ? 1200 * Math.log2(r.freq / f) : NaN;
  if (Number.isFinite(cents)) worst = Math.max(worst, Math.abs(cents));
  console.log(
    `${name.padEnd(16)} 期望 ${f.toFixed(2).padStart(8)} Hz → 实测 ${r.freq.toFixed(2).padStart(8)} Hz  误差 ${cents.toFixed(2).padStart(6)} 音分`
  );
}
console.log(`最大误差：${worst.toFixed(2)} 音分（< 3 音分即可用于音准训练）`);

console.log("\n=== 带谐波 + 噪声（更接近真实嗓音）===");
let worst2 = 0;
for (const [name, f] of cases) {
  const r = run(harmonic(f));
  const cents = r.freq ? 1200 * Math.log2(r.freq / f) : NaN;
  if (Number.isFinite(cents)) worst2 = Math.max(worst2, Math.abs(cents));
  console.log(
    `${name.padEnd(16)} 期望 ${f.toFixed(2).padStart(8)} Hz → 实测 ${r.freq.toFixed(2).padStart(8)} Hz  误差 ${cents.toFixed(2).padStart(6)} 音分  clarity=${r.clarity.toFixed(2)}`
  );
}
console.log(`最大误差：${worst2.toFixed(2)} 音分`);

console.log("\n=== 静音 / 噪声 应判为无音高 ===");
const silence = run(new Float32Array(SR * 0.3));
console.log("纯静音        →", silence.freq ? `误报 ${silence.freq.toFixed(1)} Hz` : "正确：无音高");
const rnd = new Float32Array(SR * 0.3).map(() => (Math.random() - 0.5) * 0.5);
const nr = run(rnd);
console.log("白噪声        →", nr.freq ? `误报 ${nr.freq.toFixed(1)} Hz` : "正确：无音高");

// 实时性：每帧（约 10.6ms）的运算量
const t0 = performance.now();
run(harmonic(220, SR * 2));
const dt = performance.now() - t0;
console.log(`\n处理 2 秒音频耗时 ${dt.toFixed(1)} ms（实时预算 2000ms，占用 ${(dt / 20).toFixed(1)}%）`);
