import { DB_NAME, DB_VERSION } from '../shared/constants';

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('conversations')) {
        const store = db.createObjectStore('conversations', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('messages')) {
        const store = db.createObjectStore('messages', { keyPath: 'key' });
        store.createIndex('conversationId', 'conversationId');
      }
      if (!db.objectStoreNames.contains('annotations')) {
        const store = db.createObjectStore('annotations', { keyPath: 'id' });
        store.createIndex('conversationId', 'conversationId');
        store.createIndex('messageId', 'messageId');
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB blocked by another tab'));
  });
  return dbPromise;
}

function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export async function idbGet<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  return promisifyRequest(tx.objectStore(store).get(key)) as Promise<T | undefined>;
}

export async function idbGetAll<T>(store: string): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  return promisifyRequest(tx.objectStore(store).getAll()) as Promise<T[]>;
}

export async function idbGetAllByIndex<T>(store: string, index: string, value: IDBValidKey): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  return promisifyRequest(tx.objectStore(store).index(index).getAll(value)) as Promise<T[]>;
}

/**
 * 按索引键分组计数。
 *
 * 用 key 游标只读 `cursor.key`（即索引字段值），**不反序列化任何记录值**——
 * messages 里存的是整条 AI 回复的 markdown，用 getAll 统计会直接把整个库读进内存。
 */
export async function idbTallyByIndex(store: string, index: string): Promise<Map<string, number>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const counts = new Map<string, number>();
    const tx = db.transaction(store, 'readonly');
    const request = tx.objectStore(store).index(index).openKeyCursor();
    request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(counts);
        return;
      }
      const key = String(cursor.key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      cursor.continue();
    };
  });
}

/** 按索引值取主键列表（不读取记录值），用于批量删除 */
export async function idbGetAllKeysByIndex(
  store: string,
  index: string,
  value: IDBValidKey,
): Promise<IDBValidKey[]> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  return promisifyRequest(tx.objectStore(store).index(index).getAllKeys(value)) as Promise<IDBValidKey[]>;
}

/** 单个索引键计数（点查，不读取记录值） */
export async function idbCountByIndex(store: string, index: string, value: IDBValidKey): Promise<number> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  return promisifyRequest(tx.objectStore(store).index(index).count(value)) as Promise<number>;
}

export async function idbPut<T>(store: string, value: T): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value as unknown as object);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB put aborted'));
  });
}

export async function idbPutAll<T>(store: string, values: T[]): Promise<void> {
  if (!values.length) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const objectStore = tx.objectStore(store);
    values.forEach((value) => objectStore.put(value as unknown as object));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB bulk put failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB bulk put aborted'));
  });
}

export async function idbDelete(store: string, key: IDBValidKey): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
}

export async function idbDeleteMany(store: string, keys: IDBValidKey[]): Promise<void> {
  if (!keys.length) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const objectStore = tx.objectStore(store);
    keys.forEach((key) => objectStore.delete(key));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
}

export async function idbClear(store: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB clear failed'));
  });
}

/** 仅测试使用：重置连接，便于 fake-indexeddb 重新初始化 */
export function resetDbForTests(): void {
  dbPromise = null;
}
