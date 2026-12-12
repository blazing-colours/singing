/* 我的谱：手打简谱的收藏库（纯函数，不碰 DOM、不碰音频）
 *
 * 和「曲谱」模块的区别：
 *   曲谱  = 图片库，看的是别人给的谱（吉他谱 / 简谱扫描图）
 *   我的谱 = 文本库，存的是你自己一个字符一个字符敲出来的谱
 *
 * 存储用 localStorage，不用 IndexedDB。一条谱就是几百到几千字符的纯文本，
 * 200 条也就几百 KB，远不到 5MB 上限；而 IndexedDB 是异步的，读一次要点
 * 一次 await，对「一进页面就要显得出列表」这类小数据反而更麻烦。
 * （录音用 IndexedDB 是因为那是 MB 级的二进制，两回事。）
 *
 * 这个文件可注入 storage，便于在 Node 里用内存实现跑测试。
 */

export const MAX_SCORES = 200;
const KEY = "eartrainer.scorelib";

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/**
 * 没填名字时的默认名，带日期便于事后翻。「0912 手写谱」。
 * @param {Date} [d]
 */
export function defaultScoreName(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}${p(d.getDate())} 手写谱`;
}

/**
 * @param {Storage} storage 实现了 getItem / setItem 的对象
 */
export function createScoreLib(storage) {
  function read() {
    let raw;
    try {
      raw = storage.getItem(KEY);
    } catch {
      return [];
    }
    if (!raw) return [];
    let arr;
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(arr)) return [];
    // 手工改坏过文件也不能让整个列表挂掉：单条坏了就跳过这条
    return arr.filter(
      (x) => x && typeof x.id === "string" && typeof x.text === "string"
    ).map((x) => ({
      id: x.id,
      name: typeof x.name === "string" && x.name.trim() ? x.name : "未命名谱",
      text: x.text,
      bpm: Number.isFinite(x.bpm) ? x.bpm : 80,
      at: Number.isFinite(x.at) ? x.at : 0,
    }));
  }

  function write(items) {
    try {
      storage.setItem(KEY, JSON.stringify(items));
      return true;
    } catch {
      return false;   // 配额满 / 隐私模式
    }
  }

  /**
   * 按最后写入时间倒序。最近碰过的在最上面。
   */
  function list() {
    return read().sort((a, b) => b.at - a.at);
  }

  /**
   * 时间戳只到毫秒，连存两条模板谱会撞在同一毫秒上，「最新在上」就变成
   * 随机的。这里保证严格递增：撞了就往后再推 1ms。
   */
  function stamp(items, exceptId) {
    let max = 0;
    for (const x of items) if (x.id !== exceptId && x.at > max) max = x.at;
    return Math.max(Date.now(), max + 1);
  }

  function get(id) {
    return read().find((x) => x.id === id) || null;
  }

  /**
   * 给一个不重复的名字。用户不填名字时按「未命名谱 1 / 2 / 3」往下排。
   */
  function uniqueName(base) {
    const want = (base || "未命名谱").trim() || "未命名谱";
    const names = new Set(read().map((x) => x.name));
    if (!names.has(want)) return want;
    for (let i = 2; i < 10000; i++) {
      const tryName = `${want} (${i})`;
      if (!names.has(tryName)) return tryName;
    }
    return `${want} (${Date.now()})`;
  }

  /**
   * @param {{name?:string, text:string, bpm?:number}} item
   * @returns {{ok:true, item:object} | {ok:false, error:string}}
   */
  function add(item) {
    const text = (item.text || "").trim();
    if (!text) return { ok: false, error: "谱子是空的，先写点东西再存" };

    const items = read();
    if (items.length >= MAX_SCORES) {
      return { ok: false, error: `最多存 ${MAX_SCORES} 张，先删掉几张不用的` };
    }

    const one = {
      id: uid(),
      name: uniqueName(item.name),
      text,
      bpm: Number.isFinite(item.bpm) ? item.bpm : 80,
      at: stamp(items),
    };
    items.push(one);
    if (!write(items)) return { ok: false, error: "存不进去（存储空间可能满了）" };
    return { ok: true, item: one };
  }

  /**
   * 改名字 / 改文本 / 改速度。只接受这三个字段，别的一律忽略。
   * @returns {boolean} 是否写成功
   */
  function update(id, patch) {
    const items = read();
    const i = items.findIndex((x) => x.id === id);
    if (i < 0) return false;

    const cur = items[i];
    const next = { ...cur, at: stamp(items, cur.id) };
    if (typeof patch.name === "string") next.name = patch.name.trim() || cur.name;
    if (typeof patch.text === "string" && patch.text.trim()) next.text = patch.text.trim();
    if (Number.isFinite(patch.bpm)) next.bpm = patch.bpm;

    items[i] = next;
    return write(items);
  }

  /**
   * 覆盖指定条目的内容，但保留 id 和（默认）名字。
   * 用于「我从库里载入这张谱，改完再存回去」。
   */
  function overwrite(id, { text, bpm, name }) {
    return update(id, { text, bpm, ...(name ? { name } : {}) });
  }

  function remove(id) {
    const items = read();
    const rest = items.filter((x) => x.id !== id);
    if (rest.length === items.length) return false;
    return write(rest);
  }

  /**
   * 已经有内容和这个一模一样吗？用于「别存重复的」提示。
   * 忽略首尾空白与行尾空格，粘来粘去的不算不同。
   */
  function findByText(text) {
    const norm = (s) => (s || "").replace(/\s+$/gm, "").trim();
    const want = norm(text);
    if (!want) return null;
    return read().find((x) => norm(x.text) === want) || null;
  }

  function count() {
    return read().length;
  }

  return { list, get, add, update, overwrite, remove, findByText, uniqueName, count, MAX: MAX_SCORES };
}
