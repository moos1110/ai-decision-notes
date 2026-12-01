import type { ContinuationHop } from '../shared/types';
import { uid } from '../shared/utils';

/**
 * 接续链持久化。
 *
 * 为什么不用 IndexedDB：IndexedDB 按站点 origin 隔离，而挂载支持跨 AI
 * （ChatGPT → DeepSeek）。接续关系必须放在扩展域，内容脚本在各站点都能读到；
 * `storage` 权限已在 manifest 中声明。
 *
 * 结构是单向链表：每导出一段就新增一个节点，`parentId` 指向上一次导出，
 * 沿 parent 回溯即可还原「1 号 → 2 号 → 3 号」的完整链路。
 * 每个节点只存本段自己的消息，避免链路越长重复内容越多。
 */

const STORAGE_KEY = 'aidn:chain';

/** 节点上限：超出后从最旧且不可达的节点开始淘汰 */
const MAX_NODES = 40;
/** 链路深度上限：导出时最多向前追溯 8 段 */
export const MAX_DEPTH = 8;
/** 整个状态序列化后的体积上限（chrome.storage.local 默认配额 10MB） */
const MAX_BYTES = 6 * 1024 * 1024;
/** 单段正文超过这个体积时只保留批注，避免一条超长对话把整个链撑爆 */
const MAX_HOP_BYTES = 3 * 1024 * 1024;
/** 绑定过期时间：长期不打开的会话不再占用节点可达性 */
const BIND_TTL = 120 * 24 * 60 * 60 * 1000;
/** 文件名匹配的最短长度：太短的文本不参与兜底识别，避免误命中 */
const MIN_FILENAME_MATCH = 8;

export interface ChainNode {
  id: string;
  parentId: string | null;
  hop: ContinuationHop;
  /** 该次导出生成的文件名，用于手动下载/上传场景的兜底识别 */
  filenames: string[];
  createdAt: number;
}

export interface ChainBind {
  /** 指向「本会话的上一段」，即下一次导出时的父节点 */
  nodeId: string;
  /** 用户是否启用继承；断开后保留节点，可恢复 */
  enabled: boolean;
  updatedAt: number;
}

export interface ChainState {
  version: 1;
  nodes: Record<string, ChainNode>;
  binds: Record<string, ChainBind>;
}

export interface ResolvedChain {
  nodeId: string;
  enabled: boolean;
  /** 更早的对话，按时间从早到晚 */
  hops: ContinuationHop[];
  /** 链路中间有节点已被清理，只拿到部分前缀 */
  truncated: boolean;
}

interface LocalArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function localArea(): LocalArea | null {
  try {
    const area = (globalThis as { chrome?: { storage?: { local?: LocalArea } } }).chrome?.storage?.local;
    return area ?? null;
  } catch {
    // 扩展上下文失效（重载/更新）时访问 chrome.* 会抛错
    return null;
  }
}

function emptyState(): ChainState {
  return { version: 1, nodes: {}, binds: {} };
}

export function bindKey(platform: string, conversationId: string): string {
  return `${platform}:${conversationId}`;
}

function normalize(raw: unknown): ChainState {
  const parsed = raw as Partial<ChainState> | undefined;
  if (!parsed || typeof parsed !== 'object') return emptyState();
  return {
    version: 1,
    nodes: parsed.nodes && typeof parsed.nodes === 'object' ? parsed.nodes : {},
    binds: parsed.binds && typeof parsed.binds === 'object' ? parsed.binds : {},
  };
}

export async function loadChainState(): Promise<ChainState> {
  const area = localArea();
  if (!area) return emptyState();
  try {
    return normalize((await area.get(STORAGE_KEY))[STORAGE_KEY]);
  } catch {
    return emptyState();
  }
}

async function saveChainState(state: ChainState): Promise<boolean> {
  const area = localArea();
  if (!area) return false;
  try {
    await area.set({ [STORAGE_KEY]: state });
    return true;
  } catch {
    return false;
  }
}

/** 备份 / 恢复用的接续链切片：只包含某个平台的绑定与可达节点 */
export interface ChainSlice {
  nodes: Record<string, ChainNode>;
  binds: Record<string, ChainBind>;
}

/**
 * 导出某平台的接续链切片：取 `${platform}:` 开头的绑定，
 * 从绑定节点沿 parentId 回溯收集全部可达节点（每个节点只收一次）。
 * 没有该平台绑定时返回空对象。
 */
export async function exportChainSlice(platform: string): Promise<ChainSlice> {
  const state = await loadChainState();
  const prefix = `${platform}:`;
  const nodes: Record<string, ChainNode> = {};
  const binds: Record<string, ChainBind> = {};

  for (const [key, bind] of Object.entries(state.binds)) {
    if (!key.startsWith(prefix)) continue;
    binds[key] = bind;

    let node: ChainNode | undefined = state.nodes[bind.nodeId];
    let guard = 0;
    while (node && guard < MAX_DEPTH * 2) {
      // 祖先已收过说明整条上游都已收集，直接结束
      if (nodes[node.id]) break;
      nodes[node.id] = node;
      node = node.parentId ? state.nodes[node.parentId] : undefined;
      guard += 1;
    }
  }

  return { nodes, binds };
}

/**
 * 合并导入接续链切片：只补缺失的节点与绑定，不覆盖已有记录，
 * 不改其他节点的 parentId，也不删除任何内容。
 */
export async function importChainSlice(
  slice: ChainSlice,
): Promise<{ addedNodes: number; addedBinds: number }> {
  const state = await loadChainState();
  let addedNodes = 0;
  let addedBinds = 0;

  for (const [id, node] of Object.entries(slice.nodes ?? {})) {
    if (!id || state.nodes[id]) continue;
    state.nodes[id] = node;
    addedNodes += 1;
  }

  for (const [key, bind] of Object.entries(slice.binds ?? {})) {
    if (!key || state.binds[key]) continue;
    // 节点不存在时不写入，避免留下悬空绑定
    if (!bind?.nodeId || !state.nodes[bind.nodeId]) continue;
    state.binds[key] = bind;
    addedBinds += 1;
  }

  if (addedNodes || addedBinds) await saveChainState(state);
  return { addedNodes, addedBinds };
}

/**
 * 撤销删除用：把切片中缺失的节点补回，并把绑定直接写回（覆盖同 key），
 * 用于恢复被删除节点、被 rebind / 断开的绑定；不删除其他平台或无关记录。
 */
export async function restoreChainSlice(platform: string, slice: ChainSlice): Promise<void> {
  const state = await loadChainState();
  const prefix = `${platform}:`;

  for (const [id, node] of Object.entries(slice.nodes ?? {})) {
    if (!id || state.nodes[id]) continue;
    state.nodes[id] = node;
  }

  for (const [key, bind] of Object.entries(slice.binds ?? {})) {
    if (!key || !key.startsWith(prefix)) continue;
    // 节点必须存在才写回，避免留下悬空绑定
    if (!bind?.nodeId || !state.nodes[bind.nodeId]) continue;
    state.binds[key] = bind;
  }

  await saveChainState(state);
}

function byteSize(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}

/** 旧节点可能没有 messages / annotations（新节点只存原文与计数）：补齐数组，避免调用方报错 */
function normalizeHop(hop: ContinuationHop): ContinuationHop {
  if (Array.isArray(hop.messages) && Array.isArray(hop.annotations)) return hop;
  return { ...hop, messages: hop.messages ?? [], annotations: hop.annotations ?? [] };
}

/**
 * 清理：过期绑定 → 不可达节点 → 仍然超限时淘汰最旧的叶子节点（不动链路中间）。
 * 目标节点永远不会被淘汰，否则刚记录的导出会立刻失效。
 */
function prune(state: ChainState, keepId: string | null, now = Date.now()): void {
  for (const [key, bind] of Object.entries(state.binds)) {
    if (now - (bind.updatedAt ?? 0) > BIND_TTL) delete state.binds[key];
  }

  const reachable = new Set<string>();
  for (const bind of Object.values(state.binds)) {
    let current: ChainNode | undefined = state.nodes[bind.nodeId];
    let guard = 0;
    while (current && guard < MAX_DEPTH * 2) {
      reachable.add(current.id);
      current = current.parentId ? state.nodes[current.parentId] : undefined;
      guard += 1;
    }
  }
  if (keepId && state.nodes[keepId]) reachable.add(keepId);

  const sizes = new Map<string, number>();
  let total = 0;
  for (const [id, node] of Object.entries(state.nodes)) {
    const size = byteSize(node);
    sizes.set(id, size);
    total += size;
  }
  const drop = (id: string) => {
    if (!state.nodes[id]) return;
    total -= sizes.get(id) ?? 0;
    delete state.nodes[id];
    sizes.delete(id);
  };
  const count = () => Object.keys(state.nodes).length;
  const oldestFirst = () =>
    Object.keys(state.nodes).sort((a, b) => (state.nodes[a].createdAt ?? 0) - (state.nodes[b].createdAt ?? 0));

  for (const id of oldestFirst()) {
    if (count() <= MAX_NODES && total <= MAX_BYTES) break;
    if (reachable.has(id)) continue;
    drop(id);
  }

  if (count() > MAX_NODES || total > MAX_BYTES) {
    const parents = new Set(Object.values(state.nodes).map((node) => node.parentId).filter(Boolean) as string[]);
    for (const id of oldestFirst()) {
      if (count() <= MAX_NODES && total <= MAX_BYTES) break;
      if (parents.has(id) || reachable.has(id)) continue;
      drop(id);
    }
  }

  for (const [key, bind] of Object.entries(state.binds)) {
    if (!state.nodes[bind.nodeId]) delete state.binds[key];
  }
}

/** 沿 parent 回溯指定节点（含该节点自身的那一段）；返回的 hops 从早到晚 */
export async function resolveFromNode(nodeId: string): Promise<ResolvedChain | null> {
  const state = await loadChainState();
  if (!state.nodes[nodeId]) return null;
  const hops: ContinuationHop[] = [];
  let node: ChainNode | undefined = state.nodes[nodeId];
  let truncated = false;
  let depth = 0;

  while (node && depth < MAX_DEPTH) {
    hops.unshift(normalizeHop(node.hop));
    depth += 1;
    if (!node.parentId) {
      node = undefined;
      break;
    }
    const parent: ChainNode | undefined = state.nodes[node.parentId];
    if (!parent) truncated = true;
    node = parent;
  }
  if (node && depth >= MAX_DEPTH) truncated = true;

  const bind = Object.values(state.binds).find((item) => item.nodeId === nodeId);
  return { nodeId, enabled: bind ? bind.enabled !== false : true, hops, truncated };
}

/** 沿 parent 回溯当前会话所属链路；返回的 hops 从早到晚，不含当前会话 */
export async function resolveChain(platform: string, conversationId: string): Promise<ResolvedChain | null> {
  const state = await loadChainState();
  const bind = state.binds[bindKey(platform, conversationId)];
  if (!bind) return null;
  const resolved = await resolveFromNode(bind.nodeId);
  if (!resolved) return null;
  return { ...resolved, enabled: bind.enabled !== false };
}

export async function resolveBind(platform: string, conversationId: string): Promise<ChainBind | null> {
  const state = await loadChainState();
  return state.binds[bindKey(platform, conversationId)] ?? null;
}

/**
 * 记录一次导出：新增节点并返回 id。
 *
 * 新节点优先保存本轮 Markdown 原文（exportedMarkdown），消息与批注只是
 * 旧数据兼容字段。段体积超限时：有原文就只清空 messages / annotations；
 * 没有原文的旧段则维持旧行为（清空并标记 omitted），保证链不会因一段长对话整体失效。
 */
export async function recordExport(input: {
  parentNodeId: string | null;
  hop: ContinuationHop;
  filename: string;
  now?: number;
}): Promise<string> {
  const now = input.now ?? Date.now();
  let hop: ContinuationHop = input.hop;
  if (byteSize(hop) > MAX_HOP_BYTES) {
    const hasMarkdown = typeof hop.exportedMarkdown === 'string' && hop.exportedMarkdown.length > 0;
    hop = hasMarkdown
      ? { ...hop, messages: [], annotations: [] }
      : { ...hop, messages: [], annotations: [], omitted: true };
  }

  const node: ChainNode = {
    id: uid('chain_'),
    parentId: input.parentNodeId && input.parentNodeId.length ? input.parentNodeId : null,
    hop,
    filenames: input.filename ? [input.filename] : [],
    createdAt: now,
  };

  const state = await loadChainState();
  state.nodes[node.id] = node;
  prune(state, node.id, now);
  await saveChainState(state);
  return node.id;
}

/** 给「新对话」写入绑定：新会话导出时据此回溯链路 */
export async function bind(
  platform: string,
  conversationId: string,
  nodeId: string,
  enabled = true,
  now = Date.now(),
): Promise<void> {
  if (!conversationId || !nodeId) return;
  const state = await loadChainState();
  if (!state.nodes[nodeId]) return;
  state.binds[bindKey(platform, conversationId)] = { nodeId, enabled, updatedAt: now };
  await saveChainState(state);
}

export async function setBindEnabled(
  platform: string,
  conversationId: string,
  enabled: boolean,
  now = Date.now(),
): Promise<void> {
  const state = await loadChainState();
  const key = bindKey(platform, conversationId);
  const bind = state.binds[key];
  if (!bind) return;
  state.binds[key] = { ...bind, enabled, updatedAt: now };
  await saveChainState(state);
}

export async function unbind(platform: string, conversationId: string): Promise<void> {
  const state = await loadChainState();
  const key = bindKey(platform, conversationId);
  if (!state.binds[key]) return;
  delete state.binds[key];
  await saveChainState(state);
}

export interface ChainNodeRemoval {
  /** 删除的节点数 */
  removed: number;
  /** 改接到更早一段的绑定数 */
  rebound: number;
  /** 没有更早节点可接、被迫断开的绑定数 */
  dropped: number;
  /** false = chrome.storage 写入失败（本地数据已删，链没清干净，可重试） */
  saved: boolean;
}

/**
 * 删除「某个会话产生」的接续链节点快照，并修复整条链：
 *  1. 指向被删节点的绑定改接到最近的幸存祖先；
 *  2. 子节点的 parentId 改接到最近的幸存祖先（下游少一段，而不是整条消失）；
 *  3. 最后才删除节点，一次性写回。
 *
 * 首段被删时没有更早一段可接，绑定会被移除（dropped），这是预期行为。
 */
export async function deleteChainNodesForConversation(
  platform: string,
  conversationId: string,
  now = Date.now(),
): Promise<ChainNodeRemoval> {
  if (!conversationId) return { removed: 0, rebound: 0, dropped: 0, saved: true };

  const state = await loadChainState();
  const victims = new Set(
    Object.values(state.nodes)
      .filter((node) => node.hop?.conversation?.id === conversationId)
      .filter((node) => !node.hop.conversation.platform || node.hop.conversation.platform === platform)
      .map((node) => node.id),
  );
  if (!victims.size) return { removed: 0, rebound: 0, dropped: 0, saved: true };

  // 从 startId 沿 parentId 向上跳过连续的待删节点，返回第一个幸存节点
  const survivorOf = (startId: string | null): string | null => {
    let node: ChainNode | undefined = startId ? state.nodes[startId] : undefined;
    let guard = 0;
    while (node && victims.has(node.id) && guard < MAX_DEPTH * 2) {
      node = node.parentId ? state.nodes[node.parentId] : undefined;
      guard += 1;
    }
    return node && !victims.has(node.id) ? node.id : null;
  };

  let rebound = 0;
  let dropped = 0;
  for (const [key, bind] of Object.entries(state.binds)) {
    if (!victims.has(bind.nodeId)) continue;
    const ancestor = survivorOf(state.nodes[bind.nodeId]?.parentId ?? null);
    if (ancestor) {
      state.binds[key] = { ...bind, nodeId: ancestor, updatedAt: now };
      rebound += 1;
    } else {
      delete state.binds[key];
      dropped += 1;
    }
  }

  for (const node of Object.values(state.nodes)) {
    if (node.parentId && victims.has(node.parentId)) {
      node.parentId = survivorOf(node.parentId);
    }
  }

  for (const id of victims) delete state.nodes[id];

  const saved = await saveChainState(state);
  return { removed: victims.size, rebound, dropped, saved };
}

/** 新对话拿到真实 URL ID 后，把临时 ID 上的绑定搬过去 */
export async function renameBind(platform: string, oldId: string, newId: string): Promise<void> {
  if (!oldId || !newId || oldId === newId) return;
  const state = await loadChainState();
  const from = bindKey(platform, oldId);
  const to = bindKey(platform, newId);
  const bind = state.binds[from];
  if (!bind) return;
  delete state.binds[from];
  // 真实 ID 已有绑定时不覆盖：它比临时 ID 的绑定更新
  if (!state.binds[to]) state.binds[to] = { ...bind, updatedAt: Date.now() };
  await saveChainState(state);
}

/**
 * 兜底识别：在当前对话的首条用户消息里按文件名匹配历史导出记录。
 * 用于「下载 .md 后手动上传」的场景，此时没有挂载通道写入的绑定。
 *
 * 只做「消息文本包含完整文件名」这一个方向的匹配：反方向（文件名包含消息文本）
 * 会让「背包系统设计」这种短消息误命中同名对话的文件名，属于不可接受的误判。
 */
export async function findNodeByFilename(
  fragment: string,
  options: { excludeConversationId?: string } = {},
): Promise<{ nodeId: string; hop: ContinuationHop } | null> {
  const text = fragment.trim();
  if (text.length < MIN_FILENAME_MATCH) return null;
  const state = await loadChainState();
  const matches = Object.values(state.nodes)
    .filter((node) => node.hop.conversation.id !== options.excludeConversationId)
    .filter((node) => node.filenames.some((name) => name.length >= MIN_FILENAME_MATCH && text.includes(name)))
    .sort((a, b) => b.createdAt - a.createdAt);
  const best = matches[0];
  return best ? { nodeId: best.id, hop: best.hop } : null;
}

export async function clearChainState(): Promise<void> {
  const area = localArea();
  if (!area) return;
  try {
    await area.remove(STORAGE_KEY);
  } catch {
    // 忽略：数据清不掉时不影响主流程
  }
}

/** 仅测试使用：清理模块级缓存（当前无缓存，保留接口对称性） */
export function resetChainForTests(): void {
  // 无模块级缓存；测试通过重置 fake chrome.storage 实现隔离
}
