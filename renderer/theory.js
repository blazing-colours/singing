/* 乐理工具：MIDI <-> 频率 <-> 音名，音程名称 */

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export const SOLFEGE = {
  C: "do", "C#": "di", D: "re", "D#": "ri", E: "mi", F: "fa",
  "F#": "fi", G: "sol", "G#": "si", A: "la", "A#": "li", B: "ti",
};

export const INTERVAL_NAMES = [
  "纯一度", "小二度", "大二度", "小三度", "大三度", "纯四度", "三全音",
  "纯五度", "小六度", "大六度", "小七度", "大七度", "纯八度",
];

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq) {
  return 69 + 12 * Math.log2(freq / 440);
}

/** 返回 { midi(四舍五入), name, octave, cents(-50~50), label } */
export function analyzeFreq(freq) {
  const exact = freqToMidi(freq);
  const nearest = Math.round(exact);
  const cents = (exact - nearest) * 100;
  const pc = ((nearest % 12) + 12) % 12;
  const octave = Math.floor(nearest / 12) - 1;
  const name = NOTE_NAMES[pc];
  return { midi: nearest, exact, name, octave, cents, label: `${name}${octave}` };
}

export function midiLabel(midi) {
  const pc = ((midi % 12) + 12) % 12;
  return `${NOTE_NAMES[pc]}${Math.floor(midi / 12) - 1}`;
}

/** C3 = 48, C4 = 60 (中央C) */
export const C3 = 48;
export const C4 = 60;

/** 自然音（C大调白键） */
export const DIATONIC_PC = [0, 2, 4, 5, 7, 9, 11];
export const CHROMATIC_PC = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

export function isBlackKey(pc) {
  return [1, 3, 6, 8, 10].includes(pc);
}

export function centsColor(cents) {
  const a = Math.abs(cents);
  if (a <= 10) return "perfect";
  if (a <= 25) return "good";
  if (a <= 45) return "off";
  return "bad";
}

export function describeCents(cents) {
  const a = Math.abs(cents);
  if (a <= 5) return "很准";
  if (a <= 15) return "基本准";
  if (a <= 30) return cents > 0 ? "偏高" : "偏低";
  return cents > 0 ? "明显偏高" : "明显偏低";
}
