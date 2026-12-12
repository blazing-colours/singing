/* 录音回放：一个 <audio> 的封装
 *
 * 三种用法共用同一个播放器，避免两个声音同时响：
 *   load(blob, key)        载入一段录音（key 由调用方给，用来标识来源）
 *   play({ from, to })     从头放，或只放 [from, from+to] 这一段（点某个音回放）
 *   pause() / stop()
 *
 * MediaRecorder 产出的 webm 常常没有时长元数据（audio.duration 是 Infinity），
 * 这里用「把 currentTime 顶到极大值再读 duration」的办法逼 Chromium 重算，
 * 拿不到就用调用方给的墙钟时长兜底。
 */

export function createTakePlayer() {
  const audio = new Audio();
  audio.preload = "auto";

  let key = null;
  let url = "";
  let duration = 0;
  let playing = false;
  let raf = 0;
  let segEnd = 0;
  let ticker = () => {};
  let ender = () => {};

  function emit() {
    ticker({
      key,
      playing,
      current: audio.currentTime || 0,
      duration,
    });
  }

  function cancelLoop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function loop() {
    if (!playing) return;
    if (segEnd > 0 && audio.currentTime >= segEnd - 0.02) {
      pause();
      return;
    }
    if (audio.ended) {
      playing = false;
      cancelLoop();
      emit();
      ender(key);
      return;
    }
    emit();
    raf = requestAnimationFrame(loop);
  }

  function pause() {
    if (!playing) return;
    playing = false;
    cancelLoop();
    try {
      audio.pause();
    } catch {
      /* 已经停了 */
    }
    emit();
  }

  /** 让 Chromium 把 webm 的时长算出来；拿不到就保持 0 */
  async function readDuration(fallback) {
    if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    await new Promise((resolve) => {
      const done = () => resolve();
      const timer = setTimeout(() => {
        audio.removeEventListener("timeupdate", onTime);
        resolve();
      }, 400);
      function onTime() {
        clearTimeout(timer);
        audio.removeEventListener("timeupdate", onTime);
        resolve();
      }
      audio.addEventListener("timeupdate", onTime);
      try {
        audio.currentTime = 1e101;
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
    const d = audio.duration;
    try {
      audio.currentTime = 0;
    } catch {
      /* 忽略 */
    }
    return Number.isFinite(d) && d > 0 ? d : fallback || 0;
  }

  return {
    get key() {
      return key;
    },
    get playing() {
      return playing;
    },
    get current() {
      return audio.currentTime || 0;
    },
    get duration() {
      return duration;
    },

    /** @param {Blob} blob @param {string} k 来源标识 @param {number} fallback 墙钟秒数 */
    async load(blob, k, fallback = 0) {
      if (key === k && url) return duration;
      this.stop();
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      key = k;
      duration = 0;
      audio.src = url;
      audio.load();

      await new Promise((resolve) => {
        if (audio.readyState >= 1) return resolve();
        const done = () => resolve();
        audio.addEventListener("loadedmetadata", done, { once: true });
        audio.addEventListener("error", done, { once: true });
      });

      duration = await readDuration(fallback);
      emit();
      return duration;
    },

    /**
     * @param {{from?: number, to?: number}} opts to 是时长；0 或不给表示一直放到结尾
     */
    async play(opts = {}) {
      if (!key) return false;
      const from = Math.max(0, opts.from || 0);
      const to = opts.to || 0;

      this.stopLoopOnly();
      segEnd = to > 0 ? from + to : 0;
      try {
        audio.currentTime = from;
      } catch {
        /* 元数据还没好，从 0 开始 */
      }
      try {
        await audio.play();
      } catch {
        return false;
      }
      playing = true;
      emit();
      cancelLoop();
      raf = requestAnimationFrame(loop);
      return true;
    },

    /** 内部用：停掉循环但不动播放位置 */
    stopLoopOnly() {
      playing = false;
      cancelLoop();
    },

    pause,

    /** 回到开头 */
    stop() {
      pause();
      segEnd = 0;
      try {
        audio.currentTime = 0;
      } catch {
        /* 忽略 */
      }
      emit();
    },

    /** 彻底释放（换谱、删除录音时用） */
    unload() {
      this.stop();
      try {
        audio.removeAttribute("src");
        audio.load();
      } catch {
        /* 忽略 */
      }
      if (url) URL.revokeObjectURL(url);
      url = "";
      key = null;
      duration = 0;
      emit();
    },

    onTick(fn) {
      ticker = fn;
    },
    onEnd(fn) {
      ender = fn;
    },
  };
}
