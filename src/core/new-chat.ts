import type { PendingUpload } from '../shared/types';

/**
 * 「新对话 + 挂载文件」的载荷接力。
 *
 * 设计要点：
 * - 用 sessionStorage（同标签页、同源，SPA 路由与整页刷新都能存活）；
 * - peek / clear 分离：只有真正挂载成功才删除，失败可重试；
 * - 读写都带 TTL，过期内容仍保留给用户手动下载。
 */
const STORAGE_KEY = 'aidn:pending-upload';
const TTL = 10 * 60 * 1000;

function readRaw(): PendingUpload | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingUpload;
    if (!parsed || typeof parsed.content !== 'string' || !parsed.filename) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function putPendingUpload(payload: PendingUpload): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 存储不可用时静默失败，由 UI 的失败提示兜住
  }
}

/** 读取但**不删除**，用于重试 */
export function peekPendingUpload(): PendingUpload | null {
  return readRaw();
}

export function updatePendingUpload(patch: Partial<PendingUpload>): PendingUpload | null {
  const current = readRaw();
  if (!current) return null;
  const next = { ...current, ...patch };
  putPendingUpload(next);
  return next;
}

export function clearPendingUpload(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // 忽略
  }
}

export function isExpired(payload: PendingUpload): boolean {
  return Date.now() - (payload.createdAt ?? 0) > TTL;
}

export function buildMarkdownFile(filename: string, content: string): File {
  return new File([content], filename, { type: 'text/markdown;charset=utf-8' });
}

export type UploadWriteResult = 'ok' | 'write-failed' | 'dispatch-failed';

/**
 * 把文件写进 input 并派发事件。
 *
 * 关键：读回必须发生在派发之前。站点常在上传处理器里同步执行 `input.value = ''`
 * （允许重选同一文件），这会把 files 一并清空；派发后再读永远是 0，会把
 * 「写入成功、站点已接受」误判成「浏览器拒绝写入」。
 */
export function setUploadFiles(input: HTMLInputElement, file: File): UploadWriteResult {
  try {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    if ((input.files?.length ?? 0) === 0) return 'write-failed';
  } catch {
    return 'write-failed';
  }

  try {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } catch {
    // 已写入但站点没收到通知，等同于没挂上
    return 'dispatch-failed';
  }
  return 'ok';
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function waitFor<T>(getter: () => T | null, timeout = 15000, interval = 150): Promise<T | null> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const tick = () => {
      const value = getter();
      if (value) {
        resolve(value);
        return;
      }
      if (Date.now() - startedAt >= timeout) {
        resolve(null);
        return;
      }
      window.setTimeout(tick, interval);
    };
    tick();
  });
}

