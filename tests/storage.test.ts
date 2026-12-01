import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { idbGet, idbPut, resetDbForTests } from '../src/storage/db';
import {
  clearAllData,
  deleteAnnotation,
  deleteConversation,
  deleteConversationAnnotations,
  deleteConversationCascade,
  deleteConversationMessages,
  ensureConversationRecord,
  listConversationSummaries,
  loadAnnotation,
  loadAnnotations,
  loadMessages,
  loadSettings,
  migrateConversationId,
  saveAnnotation,
  saveMessages,
  saveSettings,
  touchConversationUpdatedAt,
  upsertConversation,
} from '../src/storage/repository';
import { DEFAULT_PROMPT_TEMPLATE } from '../src/shared/prompt';
import type { Annotation, ChatMessage, Conversation } from '../src/shared/types';

function makeAnnotation(id: string, conversationId: string, messageId = 'm1'): Annotation {
  return {
    id,
    conversationId,
    platform: 'chatgpt',
    messageId,
    messageIndex: 2,
    quote: `引文 ${id}`,
    attitude: 'discuss',
    note: '',
    refined: '',
    sourceUrl: 'https://chatgpt.com/c/x',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    active: true,
    history: [],
  };
}

function makeMessage(conversationId: string, id: string, index: number): ChatMessage {
  return {
    key: `${conversationId}|${id}`,
    id,
    conversationId,
    platform: 'chatgpt',
    role: 'assistant',
    index,
    order: index,
    markdown: `消息 ${id}`,
    streaming: false,
    attachments: 0,
    updatedAt: Date.now(),
  };
}

function makeConversation(id: string, updatedAt: number, title = `会话 ${id}`): Conversation {
  return {
    id,
    platform: 'chatgpt',
    title,
    url: `https://chatgpt.com/c/${id}`,
    createdAt: updatedAt,
    updatedAt,
  };
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetDbForTests();
});

describe('本地存储', () => {
  it('首次读取设置时回落到默认值（含内置提示词）', async () => {
    const settings = await loadSettings();
    expect(settings.promptTemplate).toBe(DEFAULT_PROMPT_TEMPLATE);
    expect(settings.exportOptions.mode).toBe('full');
    expect(settings.panelWidth).toBeGreaterThan(300);
    expect(settings.highlightMode).toBe('background');
    expect(settings.quoteHeight).toBeNull();
    expect(settings.theme).toBe('auto');
    expect(settings.squeezePage).toBe(true);
    expect(settings.rememberExportOptions).toBe(false);
  });

  it('设置可保存并部分合并', async () => {
    const settings = await loadSettings();
    await saveSettings({
      ...settings,
      promptTemplate: '自定义提示词',
      exportOptions: { ...settings.exportOptions, includeNotes: false },
      highlightMode: 'underline',
      quoteHeight: 200,
      theme: 'dark',
      rememberExportOptions: true,
    });
    const reloaded = await loadSettings();
    expect(reloaded.promptTemplate).toBe('自定义提示词');
    expect(reloaded.exportOptions.includeNotes).toBe(false);
    expect(reloaded.exportOptions.includeTime).toBe(true);
    expect(reloaded.highlightMode).toBe('underline');
    expect(reloaded.quoteHeight).toBe(200);
    expect(reloaded.theme).toBe('dark');
    expect(reloaded.rememberExportOptions).toBe(true);
  });

  it('旧设置没有 theme 字段时归一化为 auto', async () => {
    await idbPut('settings', { key: 'app', value: { panelWidth: 420 } });
    const settings = await loadSettings();
    expect(settings.theme).toBe('auto');
    expect(settings.panelWidth).toBe(420);
    expect(settings.rememberExportOptions).toBe(false);
  });

  it('分栏布局迁移：没有意图标记时跟随新默认（分栏）', async () => {
    await idbPut('settings', { key: 'app', value: { squeezePage: false } });
    const settings = await loadSettings();
    expect(settings.squeezePage).toBe(true);
    expect(settings.squeezePageCustomized).toBe(false);
  });

  it('分栏布局迁移：用户显式关闭后保持覆盖', async () => {
    await idbPut('settings', { key: 'app', value: { squeezePage: false, squeezePageCustomized: true } });
    const settings = await loadSettings();
    expect(settings.squeezePage).toBe(false);
    expect(settings.squeezePageCustomized).toBe(true);
  });

  it('分栏布局迁移：用户显式开启后保持分栏', async () => {
    await idbPut('settings', { key: 'app', value: { squeezePage: true, squeezePageCustomized: true } });
    const settings = await loadSettings();
    expect(settings.squeezePage).toBe(true);
    expect(settings.squeezePageCustomized).toBe(true);
  });

  it('标注可写入、读取、删除', async () => {
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveAnnotation(makeAnnotation('a2', 'conv-a'));
    expect((await loadAnnotations('conv-a')).map((a) => a.id).sort()).toEqual(['a1', 'a2']);

    await deleteAnnotation('a1');
    expect((await loadAnnotations('conv-a')).map((a) => a.id)).toEqual(['a2']);
  });

  it('不同会话的标注互相隔离', async () => {
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveAnnotation(makeAnnotation('b1', 'conv-b', 'mm'));
    expect((await loadAnnotations('conv-a')).map((a) => a.id)).toEqual(['a1']);
    expect((await loadAnnotations('conv-b')).map((a) => a.id)).toEqual(['b1']);
  });

  it('消息按序号读取，空文本消息也会保留（图片/附件消息）', async () => {
    await saveMessages([
      makeMessage('conv-a', 'm2', 2),
      makeMessage('conv-a', 'm1', 0),
      { ...makeMessage('conv-a', 'm3', 4), markdown: '' },
    ]);
    const messages = await loadMessages('conv-a');
    expect(messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('新会话临时 ID 可迁移为真实 ID', async () => {
    await saveAnnotation(makeAnnotation('a1', 'pending-abc'));
    await saveMessages([makeMessage('pending-abc', 'm1', 0)]);

    await migrateConversationId('pending-abc', 'real-conv-id');

    expect(await loadAnnotations('pending-abc')).toHaveLength(0);
    const migrated = await loadAnnotations('real-conv-id');
    expect(migrated).toHaveLength(1);
    expect(migrated[0].conversationId).toBe('real-conv-id');

    const messages = await loadMessages('real-conv-id');
    expect(messages[0].key).toBe('real-conv-id|m1');
  });

  it('可清除单个会话与全部数据', async () => {
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveAnnotation(makeAnnotation('b1', 'conv-b'));
    await saveMessages([makeMessage('conv-a', 'm1', 0)]);

    await deleteConversation('conv-a');
    expect(await loadAnnotations('conv-a')).toHaveLength(0);
    expect(await loadMessages('conv-a')).toHaveLength(0);
    expect(await loadAnnotations('conv-b')).toHaveLength(1);

    await clearAllData();
    expect(await loadAnnotations('conv-b')).toHaveLength(0);
  });
});

describe('数据管理', () => {
  it('合并「有记录」与「仅缓存」会话，并给出计数与排序', async () => {
    await upsertConversation(makeConversation('conv-a', 3000, '会话 A'));
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveAnnotation(makeAnnotation('a2', 'conv-a'));
    await saveMessages([
      makeMessage('conv-a', 'm1', 0),
      makeMessage('conv-a', 'm2', 1),
      makeMessage('conv-a', 'm3', 2),
    ]);
    // conv-b 只有消息缓存、从未标注 → conversations 表里没有记录
    await saveMessages([makeMessage('conv-b', 'm1', 0), makeMessage('conv-b', 'm2', 1)]);

    const rows = await listConversationSummaries();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: 'conv-a',
      title: '会话 A',
      updatedAt: 3000,
      annotationCount: 2,
      messageCount: 3,
      hasRecord: true,
    });
    expect(rows[1]).toMatchObject({
      id: 'conv-b',
      title: '',
      updatedAt: null,
      annotationCount: 0,
      messageCount: 2,
      hasRecord: false,
    });
  });

  it('只有摘要、消息缓存被清空的会话仍在列表里', async () => {
    await saveAnnotation(makeAnnotation('a1', 'conv-x'));
    const rows = await listConversationSummaries();
    expect(rows.find((row) => row.id === 'conv-x')).toMatchObject({
      annotationCount: 1,
      messageCount: 0,
    });
  });

  it('删除会话摘要只清摘要，不动消息缓存', async () => {
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveAnnotation(makeAnnotation('a2', 'conv-a'));
    await saveMessages([makeMessage('conv-a', 'm1', 0)]);

    expect(await deleteConversationAnnotations('conv-a')).toBe(2);
    expect(await loadAnnotations('conv-a')).toHaveLength(0);
    expect(await loadMessages('conv-a')).toHaveLength(1);
  });

  it('删除会话消息缓存只清消息，不动摘要', async () => {
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveMessages([makeMessage('conv-a', 'm1', 0), makeMessage('conv-a', 'm2', 1)]);

    expect(await deleteConversationMessages('conv-a')).toBe(2);
    expect(await loadMessages('conv-a')).toHaveLength(0);
    expect(await loadAnnotations('conv-a')).toHaveLength(1);
  });

  it('级联删除会清掉摘要、消息与会话记录', async () => {
    await upsertConversation(makeConversation('conv-a', 1000));
    await saveAnnotation(makeAnnotation('a1', 'conv-a'));
    await saveMessages([makeMessage('conv-a', 'm1', 0)]);
    await upsertConversation(makeConversation('conv-b', 2000));
    await saveAnnotation(makeAnnotation('b1', 'conv-b'));

    const result = await deleteConversationCascade('conv-a');
    expect(result).toEqual({ annotations: 1, messages: 1 });
    expect(await idbGet('conversations', 'conv-a')).toBeUndefined();
    expect(await loadAnnotations('conv-a')).toHaveLength(0);
    expect(await loadMessages('conv-a')).toHaveLength(0);
    // 其它会话不受影响
    expect(await loadAnnotations('conv-b')).toHaveLength(1);
    expect(await idbGet('conversations', 'conv-b')).toBeTruthy();
  });

  it('补写会话记录时保留原 createdAt，只更新标题与时间', async () => {
    await upsertConversation({
      id: 'conv-a',
      platform: 'chatgpt',
      title: '旧标题',
      url: 'https://chatgpt.com/c/old',
      createdAt: 100,
      updatedAt: 100,
    });

    await ensureConversationRecord({
      id: 'conv-a',
      platform: 'chatgpt',
      title: '新标题',
      url: 'https://chatgpt.com/c/new',
      now: 500,
    });

    const record = await idbGet<Conversation>('conversations', 'conv-a');
    expect(record).toMatchObject({
      title: '新标题',
      url: 'https://chatgpt.com/c/new',
      createdAt: 100,
      updatedAt: 500,
    });
  });

  it('刷新会话时间时保留 createdAt；没有记录的会话跳过', async () => {
    await upsertConversation({
      id: 'conv-a',
      platform: 'chatgpt',
      title: '会话 A',
      url: 'u',
      createdAt: 100,
      updatedAt: 200,
    });

    await touchConversationUpdatedAt('conv-a', 900);
    expect(await idbGet<Conversation>('conversations', 'conv-a')).toMatchObject({
      createdAt: 100,
      updatedAt: 900,
    });

    // 仅缓存会话没有记录，调用应是 no-op
    await touchConversationUpdatedAt('conv-missing', 900);
    expect(await idbGet('conversations', 'conv-missing')).toBeUndefined();
  });
});

describe('删除撤销（数据层）', () => {
  it('删除单条摘要后可按快照写回', async () => {
    const annotation = makeAnnotation('a1', 'conv-a');
    await saveAnnotation(annotation);

    await deleteAnnotation('a1');
    expect(await loadAnnotation('a1')).toBeUndefined();

    await saveAnnotation(annotation);
    expect((await loadAnnotation('a1'))?.quote).toBe(annotation.quote);
  });

  it('删除消息缓存后可按快照写回', async () => {
    const snapshot = [makeMessage('conv-a', 'm1', 0), makeMessage('conv-a', 'm2', 1)];
    await saveMessages(snapshot);

    await deleteConversationMessages('conv-a');
    expect(await loadMessages('conv-a')).toHaveLength(0);

    await saveMessages(snapshot);
    expect((await loadMessages('conv-a')).map((message) => message.id)).toEqual(['m1', 'm2']);
  });
});
