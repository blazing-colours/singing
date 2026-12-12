/* 唱谱录音：把麦克风流录成 Blob
 *
 * 只做一件事：开录、停录、给出一段音频。不判音准、不碰 DOM、不知道谱子长什么样。
 * 判定在 melody-core.js，界面在 melody.js。
 */

/** 录音格式。Chromium 默认是 webm/opus；浏览器不支持时返回 null，判定照常走 */
const PREFERRED = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4",
];

function pickMime() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of PREFERRED) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* 个别实现对不认识的 mime 会抛 */
    }
  }
  return "";
}

export function createTakeRecorder() {
  let rec = null;
  let chunks = [];
  let startedAt = 0;
  let mime = "";

  function reset() {
    rec = null;
    chunks = [];
    startedAt = 0;
    mime = "";
  }

  return {
    get recording() {
      return !!rec && rec.state === "recording";
    },

    /**
     * @param {MediaStream} stream 已经开着的麦克风流（Tuner.stream）
     * @returns {boolean} 是否真的开录了。不支持时返回 false，但调用方不该因此中断判定
     */
    start(stream) {
      reset();
      if (!stream || typeof MediaRecorder === "undefined") return false;

      try {
        const type = pickMime();
        rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
        mime = rec.mimeType || type || "audio/webm";
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size) chunks.push(e.data);
        };
        rec.start();
        startedAt = performance.now();
        return true;
      } catch {
        reset();
        return false;
      }
    },

    /**
     * 停止并交出录音。
     * @returns {Promise<{blob: Blob, duration: number, mime: string} | null>}
     *          duration 是墙钟秒数；blob 为空（没采到数据）时返回 null
     */
    stop() {
      if (!rec || rec.state === "inactive") {
        reset();
        return Promise.resolve(null);
      }
      const r = rec;
      const dur = Math.max(0.1, (performance.now() - startedAt) / 1000);
      const type = mime;

      return new Promise((resolve) => {
        r.onstop = () => {
          const parts = chunks;
          reset();
          if (!parts.length) return resolve(null);
          resolve({ blob: new Blob(parts, { type }), duration: dur, mime: type });
        };
        try {
          r.stop();
        } catch {
          reset();
          resolve(null);
        }
      });
    },

    /** 中断：录音直接丢掉，不产生 Blob */
    discard() {
      if (rec && rec.state !== "inactive") {
        rec.ondataavailable = null;
        rec.onstop = null;
        try {
          rec.stop();
        } catch {
          /* 已经停了 */
        }
      }
      reset();
    },
  };
}
