/* 录音库：IndexedDB
 *
 * 每录完一段就自动存一条，列表里累积，几天前的也还在。
 * 元数据和音频分两个 store 存：列表页只读元数据，不去反序列化几十 MB 的 Blob。
 * 上限 50 条，超出按时间删最旧的。拿不到 IndexedDB（隐私模式之类）时
 * 所有方法都返回失败，界面改为提示「保存为文件」，不影响录音与判定。
 */

const DB_NAME = "eartrainer-takes";
const DB_VERSION = 1;
const META = "meta";
const BLOBS = "blobs";
export const MAX_TAKES = 50;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "id" });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx(db, mode) {
  // 两个 store 一起开：只开其中一个再取另一个会抛 NotFoundError，
  // 单条删除/读取都要顺带清另一个，索性统一。
  const t = db.transaction([META, BLOBS], mode);
  return {
    t,
    meta: t.objectStore(META),
    blobs: t.objectStore(BLOBS),
    done: new Promise((resolve) => {
      t.oncomplete = () => resolve(true);
      t.onerror = () => resolve(false);
      t.onabort = () => resolve(false);
    }),
  };
}

function reqDone(req) {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

/** 只读元数据，按时间从新到旧 */
export async function listTakes() {
  const db = await openDb();
  if (!db) return [];
  try {
    const { meta, done } = tx(db, "readonly");
    const all = (await reqDone(meta.getAll())) || [];
    await done;
    return all.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

/**
 * @param {{blob: Blob, duration: number, scoreText?: string, shift?: number, summary?: object, label?: string}} take
 * @returns {Promise<object|null>} 存下来的元数据；失败返回 null
 */
export async function addTake(take) {
  const db = await openDb();
  if (!db) return null;

  const at = Date.now();
  const meta = {
    id: `${at}-${Math.random().toString(36).slice(2, 8)}`,
    at,
    duration: Math.round((take.duration || 0) * 10) / 10,
    size: take.blob.size,
    mime: take.blob.type || "audio/webm",
    scoreText: (take.scoreText || "").slice(0, 200),
    shift: take.shift || 0,
    summary: take.summary || null,
    label: (take.label || "").slice(0, 40),
  };

  try {
    const { meta: ms, blobs, done } = tx(db, "readwrite");
    ms.put(meta);
    blobs.put(take.blob, meta.id);
    if (!(await done)) return null;
    await prune(db);
    return meta;
  } catch {
    return null;
  }
}

/** 超出上限就删最旧的几条 */
async function prune(db) {
  try {
    const { meta, blobs, done } = tx(db, "readwrite");
    const all = (await reqDone(meta.getAll())) || [];
    if (all.length <= MAX_TAKES) {
      await done;
      return;
    }
    const extra = all.sort((a, b) => a.at - b.at).slice(0, all.length - MAX_TAKES);
    for (const x of extra) {
      meta.delete(x.id);
      blobs.delete(x.id);
    }
    await done;
  } catch {
    /* 清理失败不影响这次保存 */
  }
}

export async function getTakeBlob(id) {
  const db = await openDb();
  if (!db) return null;
  try {
    const { blobs, done } = tx(db, "readonly");
    const blob = await reqDone(blobs.get(id));
    await done;
    return blob || null;
  } catch {
    return null;
  }
}

export async function removeTake(id) {
  const db = await openDb();
  if (!db) return false;
  try {
    const { meta, blobs, done } = tx(db, "readwrite");
    meta.delete(id);
    blobs.delete(id);
    return await done;
  } catch {
    return false;
  }
}

/** 改备注名。只动 meta；空字符串 = 清掉备注，回到按时间显示 */
export async function renameTake(id, label) {
  const db = await openDb();
  if (!db) return null;
  try {
    const { meta, done } = tx(db, "readwrite");
    const item = await reqDone(meta.get(id));
    if (!item) {
      await done;
      return null;
    }
    item.label = (label || "").trim().slice(0, 40);
    meta.put(item);
    if (!(await done)) return null;
    return item;
  } catch {
    return null;
  }
}
