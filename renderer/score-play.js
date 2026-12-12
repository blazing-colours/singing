/* 乐谱 → 发声事件 · 纯逻辑层
 *
 * 输入是 jianpu-parse.js 给的乐谱模型，输出「在第几秒、发哪个音、多长、
 * 多大力道」。这里不碰 AudioContext：真要出声在 audio-engine.js 的
 * Piano.voiceAt()，包络（起音/衰减/渐出）也在那边。
 *
 * 放在单独一层的好处：想改重音规则、想在连音处换指法、想加延音踏板，
 * 都只动这个文件，解析和音色都不用碰；而且是纯函数，node 直接能测。
 */

/** 重音周期。唱谱按 4/4 排重音，3/4 的谱子会听起来第 4 拍偏轻，不影响判分 */
export const BAR_BEATS = 4;

/** 力度四档：强拍 / 次强拍 / 弱拍 / 半拍与切分 */
export const VEL = { down: 1.0, med: 0.9, off: 0.78, sub: 0.7 };

/** 末尾留一点缝：不前一个音收尾，连着弹同一个音就听不出是两下 */
const GAP_RATIO = 0.08;
const MIN_DUR = 0.3;

/**
 * 按音符落在小节的第几拍给力度。
 * 强-弱-次强-弱 是 4/4 的常规；不在整拍上的（半拍、切分）一律轻一点，
 * 免得切分音反而比正拍响。
 */
export function beatVelocity(startBeat, bar = BAR_BEATS) {
  const pos = ((startBeat % bar) + bar) % bar;
  if (pos - Math.floor(pos) > 0.01) return VEL.sub;
  const b = Math.round(pos) % bar;
  if (b === 0) return VEL.down;
  if (b === 2) return VEL.med;
  return VEL.off;
}

/**
 * 把谱子摊成「先听一遍」用的时间轴，单位为秒，从 0 开始。
 *
 * 只产数据、不碰音频，因此暂停/续播完全由界面层按 seek 重新排程，
 * 不需要去猜 AudioContext 里已经排了多少个音。
 *
 * 连音符（`~`）在这里被吃掉：两个写成两个格子的同音合成一个事件，
 * 时长相加、只击键一次，所以谱面看起来还是两个音，听起来是一个长音。
 *
 * @param {object} score parseJianpu 的结果
 * @param {{bpm?:number, shift?:number}} opts
 * @returns {{events:Array<{i:number, midi:number, t0:number, dur:number, vel:number}>, total:number}}
 */
export function buildDemoEvents(score, opts = {}) {
  const bpm = opts.bpm ?? 80;
  const shift = opts.shift ?? 0;
  const spb = 60 / Math.max(20, bpm);

  const events = [];
  let total = 0;
  const notes = score.notes;

  for (let k = 0; k < notes.length; k++) {
    const n = notes[k];
    if (n.rest || n.midi === null || n.midi === undefined) continue;

    // 连音：往后吃，直到没得连
    let last = k;
    let beats = n.beats;
    while (notes[last].tieToNext && notes[last + 1] && !notes[last + 1].rest && notes[last + 1].midi === n.midi) {
      last += 1;
      beats += notes[last].beats;
    }
    const tieCount = last - k;   // 这个事件吃掉了后面几个格子（谱面高亮要一起亮）
    k = last;

    const t0 = n.start * spb;
    // 留 8% 的缝，不然连着的同音会粘成一片，听不出有几个音
    const dur = Math.max(MIN_DUR, beats * spb * (1 - GAP_RATIO));
    if (t0 + dur > total) total = t0 + dur;
    events.push({ i: n.i, tieCount, midi: n.midi + shift, t0, dur, vel: beatVelocity(n.start) });
  }

  return { events, total };
}
