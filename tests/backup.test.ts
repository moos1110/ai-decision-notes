import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKUP_KIND,
  BACKUP_VERSION,
  collectBackup,
  parseBackup,
  restoreBackup,
  type BackupFile,
  type BackupOptions,
} from '../src/storage/backup';
import {
  bind,
  clearChainState,
  exportChainSlice,
  importChainSlice,
  loadChainState,
  recordExport,
  type ChainNode,
} from '../src/storage/chain';
import { resetDbForTests } from '../src/storage/db';
import {
  loadAllAnnotations,
  loadAllConversations,
  loadAllMessages,
  loadAnnotation,
  loadSettings,
  saveAnnotation,
  saveMessages,
  saveSettings,
  upsertConversation,
} from '../src/storage/repository';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import type { Annotation, ChatMessage, ContinuationHop, Conversation } from '../src/shared/types';

const NOW = 1_700_000_000_000;

const chainStore = new Map<string, unknown>();

/** 与 tests/chain.test.ts 等价的 chrome.storage.local 替身 */
function fakeLocal() {
  return {
    async get(keys: string | string[] | null) {
      if (keys === null) return Object.fromEntries(chainStore);
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => chainStore.has(key)).map((key) => [key, chainStore.get(key)]));
    },
    async set(items: Record<string, unknown>) {
      Object.entries(items).forEach(([key, value]) => chainStore.set(key, value));
    },
    async remove(keys: string | string[]) {
      (Array.isArray(keys) ? keys : [keys]).forEach((key) => chainStore.delete(key));
    },
  };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetDbForTests();
  chainStore.clear();
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { local: fakeLocal() } },
  });
});

const ALL: BackupOptions = {
  includeConversations: true,
  includeAnnotations: true,
  includeMessages: true,
  includeSettings: true,
  includeChain: true,
};

function makeConversation(id: string, updatedAt = NOW, title = `会话 ${id}`): Conversation {
  return {
    id,
    platform: 'chatgpt',
    title,
    url: `https://chatgpt.com/c/${id}`,
    createdAt: updatedAt,
    updatedAt,
  };
}

function makeAnnotation(id: string, conversationId: string, messageId = 'm1', quote = `引文 ${id}`): Annotation {
  return {
    id,
    conversationId,
    platform: 'chatgpt',
    messageId,
    messageIndex: 2,
    quote,
    attitude: 'discuss',
    note: '',
    refined: '',
    sourceUrl: 'https://chatgpt.com/c/x',
    createdAt: NOW,
    updatedAt: NOW,
    active: true,
    history: [],
  };
}

function makeMessage(conversationId: string, id: string, index: number, markdown = `消息 ${id}`): ChatMessage {
  return {
    key: `${conversationId}|${id}`,
    id,
    conversationId,
    platform: 'chatgpt',
    role: 'assistant',
    index,
    order: index,
    markdown,
    streaming: false,
    attachments: 0,
    updatedAt: NOW,
  };
}

function hop(conversationId: string): ContinuationHop {
  return { conversation: makeConversation(conversationId), messages: [], annotations: [], capturedAt: NOW };
}

async function seedData(): Promise<void> {
  await upsertConversation(makeConversation('conv-a', 3000, '会话 A'));
  await upsertConversation(makeConversation('conv-b', 1000, '会话 B'));
  await saveAnnotation(makeAnnotation('a1', 'conv-a'));
  await saveAnnotation(makeAnnotation('a2', 'conv-a', 'm2'));
  await saveAnnotation(makeAnnotation('b1', 'conv-b'));
  await saveMessages([
    makeMessage('conv-a', 'm1', 0),
    makeMessage('conv-a', 'm2', 1),
    makeMessage('conv-b', 'm1', 0),
  ]);
  const settings = await loadSettings();
  await saveSettings({ ...settings, panelWidth: 500, highlightMode: 'underline' });
}

async function seedChain(): Promise<{ a: string; b: string; c: string }> {
  const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
  const b = await recordExport({ parentNodeId: a, hop: hop('B'), filename: 'B.md' });
  await bind('chatgpt', 'X', b);
  const c = await recordExport({ parentNodeId: null, hop: hop('C'), filename: 'C.md' });
  await bind('deepseek', 'Y', c);
  return { a, b, c };
}

function makeBackup(): BackupFile {
  return {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    exportedAt: NOW,
    platform: 'chatgpt',
    platformName: 'ChatGPT',
    sections: {
      conversations: [makeConversation('conv-a', 3000, '备份 A'), makeConversation('conv-b', 1000, '备份 B')],
      annotations: [
        makeAnnotation('a1', 'conv-a', 'm1', '备份 a1'),
        makeAnnotation('a2', 'conv-a', 'm2', '备份 a2'),
      ],
      messages: [makeMessage('conv-a', 'm1', 0, '备份 m1'), makeMessage('conv-a', 'm2', 1, '备份 m2')],
      settings: { ...DEFAULT_SETTINGS, panelWidth: 500, highlightMode: 'underline' },
    },
    counts: { conversations: 2, annotations: 2, messages: 2, chainNodes: 0 },
  };
}

describe('备份采集', () => {
  it('按勾选收集当前站点数据，counts 与 sections 一致', async () => {
    await seedData();
    await seedChain();

    const backup = await collectBackup({ platform: 'chatgpt', platformName: 'ChatGPT', options: ALL });

    expect(backup.kind).toBe(BACKUP_KIND);
    expect(backup.version).toBe(BACKUP_VERSION);
    expect(backup.platform).toBe('chatgpt');
    expect(backup.platformName).toBe('ChatGPT');
    expect(backup.counts).toEqual({ conversations: 2, annotations: 3, messages: 3, chainNodes: 2 });
    expect(backup.sections.conversations).toHaveLength(2);
    expect(backup.sections.annotations).toHaveLength(3);
    expect(backup.sections.messages).toHaveLength(3);
    expect(backup.sections.settings?.panelWidth).toBe(500);
    // 接续链只带当前平台的绑定与可达节点，deepseek 的链不进来
    expect(Object.keys(backup.sections.chain?.binds ?? {})).toEqual(['chatgpt:X']);
    expect(Object.keys(backup.sections.chain?.nodes ?? {})).toHaveLength(2);
  });

  it('不勾选消息缓存与接续链时文件里没有对应 section，counts 归零', async () => {
    await seedData();
    const backup = await collectBackup({
      platform: 'chatgpt',
      platformName: 'ChatGPT',
      options: { ...ALL, includeMessages: false, includeChain: false },
    });

    expect(backup.sections.messages).toBeUndefined();
    expect(backup.sections.chain).toBeUndefined();
    expect(backup.counts.messages).toBe(0);
    expect(backup.counts.chainNodes).toBe(0);
    expect(backup.sections.annotations).toHaveLength(3);
  });
});

describe('备份解析', () => {
  it('合法 JSON 往返保持结构', async () => {
    await seedData();
    const original = await collectBackup({ platform: 'chatgpt', platformName: 'ChatGPT', options: ALL });
    const parsed = parseBackup(JSON.stringify(original));
    expect(parsed).toEqual(original);
  });

  it('错误 kind / version / 非 JSON / 缺平台都给出中文错误', () => {
    const base = makeBackup();
    expect(() => parseBackup(JSON.stringify({ ...base, kind: 'other' }))).toThrow('不是本扩展生成的备份文件');
    expect(() => parseBackup(JSON.stringify({ ...base, version: 2 }))).toThrow('不支持的备份版本');
    expect(() => parseBackup('{oops')).toThrow('备份文件不是有效的 JSON');
    expect(() => parseBackup(JSON.stringify({ ...base, platform: '' }))).toThrow('备份文件缺少站点信息');
  });

  it('超过 20MB 直接拒绝，不进入 JSON 解析', () => {
    const huge = 'x'.repeat(20 * 1024 * 1024 + 2);
    expect(() => parseBackup(huge)).toThrow('超过 20MB');
  });
});

describe('备份恢复', () => {
  it('合并模式跳过已存在记录，不覆盖本机数据与设置', async () => {
    await upsertConversation(makeConversation('conv-a', 3000, '本机 A'));
    await saveAnnotation(makeAnnotation('a1', 'conv-a', 'm1', '本机 a1'));
    await saveMessages([makeMessage('conv-a', 'm1', 0, '本机 m1')]);

    const report = await restoreBackup(makeBackup(), {
      strategy: 'merge',
      sections: { conversations: true, annotations: true, messages: true, settings: true, chain: false },
    });

    expect(report).toMatchObject({ conversations: 1, annotations: 1, messages: 1, settings: false, skipped: 3 });
    expect((await loadAnnotation('a1'))?.quote).toBe('本机 a1');
    expect((await loadAllConversations()).find((row) => row.id === 'conv-a')?.title).toBe('本机 A');
    expect((await loadAllMessages()).find((row) => row.key === 'conv-a|m1')?.markdown).toBe('本机 m1');
    expect(await loadAnnotation('a2')).toBeTruthy();
    expect((await loadAllConversations()).some((row) => row.id === 'conv-b')).toBe(true);
    expect((await loadAllMessages()).some((row) => row.key === 'conv-a|m2')).toBe(true);
    // 合并模式不写设置
    expect((await loadSettings()).panelWidth).toBe(DEFAULT_SETTINGS.panelWidth);
  });

  it('覆盖模式先清空当前站点数据，再写入并写入设置', async () => {
    await upsertConversation(makeConversation('conv-old', 1, '旧会话'));
    await saveAnnotation(makeAnnotation('old', 'conv-old'));
    await saveMessages([makeMessage('conv-old', 'm1', 0)]);

    await seedChain();
    const slice = await exportChainSlice('chatgpt');
    await clearChainState();
    const backup = makeBackup();
    backup.sections.chain = slice;

    const report = await restoreBackup(backup, {
      strategy: 'overwrite',
      sections: { conversations: true, annotations: true, messages: true, settings: true, chain: true },
    });

    expect(report).toMatchObject({
      conversations: 2,
      annotations: 2,
      messages: 2,
      settings: true,
      settingsNeedReload: true,
      chainNodes: 2,
      skipped: 0,
    });
    expect(await loadAllConversations()).toHaveLength(2);
    expect(await loadAllAnnotations()).toHaveLength(2);
    expect(await loadAllMessages()).toHaveLength(2);
    expect(await loadAnnotation('old')).toBeUndefined();
    expect((await loadAnnotation('a1'))?.quote).toBe('备份 a1');
    expect((await loadAllConversations()).find((row) => row.id === 'conv-a')?.title).toBe('备份 A');
    expect((await loadAllMessages()).find((row) => row.key === 'conv-a|m1')?.markdown).toBe('备份 m1');

    const settings = await loadSettings();
    expect(settings.panelWidth).toBe(500);
    expect(settings.highlightMode).toBe('underline');

    const chain = await loadChainState();
    expect(Object.keys(chain.nodes)).toHaveLength(2);
    expect(Object.keys(chain.binds)).toEqual(['chatgpt:X']);
  });

  it('接续链恢复只合并，不删除其他平台节点', async () => {
    const { a, b, c } = await seedChain();
    const slice = await exportChainSlice('chatgpt');
    const backup = makeBackup();
    backup.sections.chain = slice;

    const report = await restoreBackup(backup, {
      strategy: 'overwrite',
      sections: { conversations: false, annotations: false, messages: false, settings: false, chain: true },
    });

    // 节点与绑定都已存在，只合并不重复写入
    expect(report.chainNodes).toBe(0);
    const chain = await loadChainState();
    expect(Object.keys(chain.nodes).sort()).toEqual([a, b, c].sort());
    expect(Object.keys(chain.binds).sort()).toEqual(['chatgpt:X', 'deepseek:Y']);
  });
});

describe('接续链切片', () => {
  it('只导出当前平台绑定与可达祖先节点', async () => {
    const { a, b } = await seedChain();
    const slice = await exportChainSlice('chatgpt');

    expect(Object.keys(slice.binds)).toEqual(['chatgpt:X']);
    expect(Object.keys(slice.nodes).sort()).toEqual([a, b].sort());
    expect(slice.nodes[b].parentId).toBe(a);
  });

  it('导入只补缺失节点与绑定，重复导入不改变', async () => {
    const { a, b } = await seedChain();
    const slice = await exportChainSlice('chatgpt');
    await clearChainState();

    const first = await importChainSlice(slice);
    expect(first).toEqual({ addedNodes: 2, addedBinds: 1 });
    const state = await loadChainState();
    expect(Object.keys(state.nodes).sort()).toEqual([a, b].sort());
    expect(state.binds['chatgpt:X'].nodeId).toBe(b);

    const second = await importChainSlice(slice);
    expect(second).toEqual({ addedNodes: 0, addedBinds: 0 });

    const extra: ChainNode = { ...state.nodes[a], id: 'node-extra' };
    const third = await importChainSlice({
      nodes: { ...slice.nodes, 'node-extra': extra },
      binds: { ...slice.binds, 'chatgpt:Y': { nodeId: 'node-extra', enabled: true, updatedAt: NOW } },
    });
    expect(third).toEqual({ addedNodes: 1, addedBinds: 1 });
  });
});
