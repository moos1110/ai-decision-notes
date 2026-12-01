import { hostOf, isAllowedHost, targetById, type AttachTarget } from '../adapters/targets';

/**
 * 跨 AI 新建的载荷中转。
 *
 * sessionStorage 不能跨源、跨标签页；载荷只放在 `chrome.storage.session`（默认只有
 * Service Worker 可读），按「背景页创建的 tabId」索引。目标页内容脚本认领后立即删除。
 * 这样不把内容暴露到 URL、不写 local，也不依赖 SPA 是否保留 hash。
 */

const PREFIX = 'aidn:xfer:tab:';
const TTL = 5 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024;

export interface XferPayload {
  filename: string;
  content: string;
  createdAt: number;
  /** 接续链节点 id：目标页挂载成功后据此绑定「本对话接续自哪一段」 */
  lineageId?: string;
}

export interface XferStored extends XferPayload {
  targetId: string;
  targetHost: string;
}

interface SessionArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function sessionArea(): SessionArea {
  return chrome.storage.session as unknown as SessionArea;
}

function keyOf(tabId: number): string {
  return `${PREFIX}${tabId}`;
}

/** 清理过期条目；put/claim 时顺手调用，不额外申请 alarms 权限 */
export async function sweep(now = Date.now()): Promise<void> {
  const all = await sessionArea().get(null);
  const stale = Object.entries(all)
    .filter(([key, value]) => {
      if (!key.startsWith(PREFIX)) return false;
      const createdAt = (value as Partial<XferStored> | undefined)?.createdAt;
      return typeof createdAt !== 'number' || now - createdAt > TTL;
    })
    .map(([key]) => key);
  if (stale.length) await sessionArea().remove(stale);
}

export async function put(
  tabId: number,
  input: { filename: string; content: string; target: AttachTarget; createdAt?: number; lineageId?: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!input.filename || !input.content) return { ok: false, reason: 'bad-payload' };
  if (new TextEncoder().encode(input.content).length > MAX_BYTES) return { ok: false, reason: 'too-large' };

  try {
    await sweep();
    const stored: XferStored = {
      filename: input.filename,
      content: input.content,
      createdAt: input.createdAt ?? Date.now(),
      targetId: input.target.id,
      targetHost: hostOf(input.target.newChatUrl),
    };
    if (typeof input.lineageId === 'string' && input.lineageId) stored.lineageId = input.lineageId;
    await sessionArea().set({ [keyOf(tabId)]: stored });
    return { ok: true };
  } catch {
    return { ok: false, reason: 'storage-failed' };
  }
}

export async function claim(
  tabId: number,
  senderUrl: string,
): Promise<{ ok: true; payload: XferPayload } | { ok: false; reason: string }> {
  try {
    const key = keyOf(tabId);
    const stored = (await sessionArea().get(key))[key] as XferStored | undefined;
    if (!stored) {
      await sweep();
      return { ok: false, reason: 'missing' };
    }
    if (Date.now() - stored.createdAt > TTL) {
      await sessionArea().remove(key);
      await sweep();
      return { ok: false, reason: 'expired' };
    }
    if (hostOf(senderUrl) !== stored.targetHost) return { ok: false, reason: 'origin-mismatch' };

    // 一次性认领，防止刷新/重复消息导致二次挂载
    await sessionArea().remove(key);
    await sweep();
    const payload: XferPayload = {
      filename: stored.filename,
      content: stored.content,
      createdAt: stored.createdAt,
    };
    if (typeof stored.lineageId === 'string' && stored.lineageId) payload.lineageId = stored.lineageId;
    return { ok: true, payload };
  } catch {
    return { ok: false, reason: 'storage-failed' };
  }
}

/** 校验目标存在、发送方是受支持的 AI 网页 */
export function validateTarget(
  targetId: string,
  senderUrl: string,
): { ok: true; target: AttachTarget } | { ok: false; reason: string } {
  const target = targetById(targetId);
  if (!target) return { ok: false, reason: 'unsupported-target' };
  if (!isAllowedHost(hostOf(senderUrl))) return { ok: false, reason: 'forbidden-source' };
  return { ok: true, target };
}
