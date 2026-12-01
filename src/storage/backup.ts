import type { Annotation, ChatMessage, Conversation, Settings } from '../shared/types';
import { exportChainSlice, importChainSlice } from './chain';
import type { ChainState } from './chain';
import { idbClear, idbPutAll } from './db';
import {
  loadAllAnnotations,
  loadAllConversations,
  loadAllMessages,
  loadSettings,
  saveSettings,
} from './repository';

/** 备份文件标识与版本：解析时严格校验，避免导入其他扩展/旧格式文件 */
export const BACKUP_KIND = 'ai-decision-notes-backup';
export const BACKUP_VERSION = 1;
/** 备份文件体积上限：超过时拒绝导入，防止解析卡死页面 */
export const BACKUP_MAX_BYTES = 20 * 1024 * 1024;

/** 备份内容：未勾选的 section 不会出现在文件里 */
export interface BackupSections {
  conversations?: Conversation[];
  annotations?: Annotation[];
  messages?: ChatMessage[];
  settings?: Settings;
  chain?: Pick<ChainState, 'nodes' | 'binds'>;
}

export interface BackupCounts {
  conversations: number;
  annotations: number;
  messages: number;
  chainNodes: number;
}

export interface BackupFile {
  kind: typeof BACKUP_KIND;
  version: 1;
  exportedAt: number;
  platform: string;
  platformName: string;
  sections: BackupSections;
  counts: BackupCounts;
}

export interface BackupOptions {
  includeConversations: boolean;
  includeAnnotations: boolean;
  includeMessages: boolean;
  includeSettings: boolean;
  includeChain: boolean;
}

export interface RestoreOptions {
  strategy: 'merge' | 'overwrite';
  sections: {
    conversations: boolean;
    annotations: boolean;
    messages: boolean;
    settings: boolean;
    chain: boolean;
  };
}

export interface RestoreReport {
  conversations: number;
  annotations: number;
  messages: number;
  settings: boolean;
  chainNodes: number;
  /** 合并模式下因已存在而跳过的记录数 */
  skipped: number;
  /** 写入设置后需要刷新页面才能完全生效 */
  settingsNeedReload: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ensureArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`备份文件的${label}格式不正确`);
  return value;
}

/** 按 id / key 过滤掉结构不合法的记录，避免坏数据写进 IndexedDB */
function usableConversations(list: Conversation[] | undefined): Conversation[] {
  if (!Array.isArray(list)) return [];
  return list.filter((row) => isRecord(row) && typeof row.id === 'string' && row.id.length > 0);
}

function usableAnnotations(list: Annotation[] | undefined): Annotation[] {
  if (!Array.isArray(list)) return [];
  return list.filter((row) => isRecord(row) && typeof row.id === 'string' && row.id.length > 0);
}

function usableMessages(list: ChatMessage[] | undefined): ChatMessage[] {
  if (!Array.isArray(list)) return [];
  return list.filter((row) => isRecord(row) && typeof row.key === 'string' && row.key.length > 0);
}

/** 采集当前站点数据并组装备份文件；`counts` 与实际写入文件的条数一致 */
export async function collectBackup(input: {
  platform: string;
  platformName: string;
  options: BackupOptions;
}): Promise<BackupFile> {
  const { platform, platformName, options } = input;
  const sections: BackupSections = {};

  if (options.includeConversations) sections.conversations = await loadAllConversations();
  if (options.includeAnnotations) sections.annotations = await loadAllAnnotations();
  if (options.includeMessages) sections.messages = await loadAllMessages();
  if (options.includeSettings) sections.settings = await loadSettings();
  if (options.includeChain) sections.chain = await exportChainSlice(platform);

  return {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    platform,
    platformName,
    sections,
    counts: {
      conversations: sections.conversations?.length ?? 0,
      annotations: sections.annotations?.length ?? 0,
      messages: sections.messages?.length ?? 0,
      chainNodes: sections.chain ? Object.keys(sections.chain.nodes).length : 0,
    },
  };
}

/**
 * 解析备份文本：校验体积、`kind` / `version` / `platform` 与 sections 结构。
 * 抛出的错误信息可直接展示给用户。
 */
export function parseBackup(text: string): BackupFile {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > BACKUP_MAX_BYTES) throw new Error('备份文件超过 20MB，无法导入');

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('备份文件不是有效的 JSON');
  }
  if (!isRecord(raw)) throw new Error('备份文件结构不正确');
  if (raw.kind !== BACKUP_KIND) throw new Error('不是本扩展生成的备份文件');
  if (raw.version !== BACKUP_VERSION) {
    throw new Error(`不支持的备份版本：${String(raw.version)}，当前仅支持 v${BACKUP_VERSION}`);
  }

  const platform = typeof raw.platform === 'string' ? raw.platform.trim() : '';
  if (!platform) throw new Error('备份文件缺少站点信息');
  const platformName =
    typeof raw.platformName === 'string' && raw.platformName.trim() ? raw.platformName.trim() : platform;

  const sections: BackupSections = {};
  if (raw.sections !== undefined) {
    if (!isRecord(raw.sections)) throw new Error('备份文件的 sections 结构不正确');
    const source = raw.sections;

    if (source.conversations !== undefined) {
      sections.conversations = ensureArray(source.conversations, '会话记录') as Conversation[];
    }
    if (source.annotations !== undefined) {
      sections.annotations = ensureArray(source.annotations, '摘要') as Annotation[];
    }
    if (source.messages !== undefined) {
      sections.messages = ensureArray(source.messages, '消息缓存') as ChatMessage[];
    }
    if (source.settings !== undefined) {
      if (!isRecord(source.settings)) throw new Error('备份文件的设置结构不正确');
      sections.settings = source.settings as unknown as Settings;
    }
    if (source.chain !== undefined) {
      if (!isRecord(source.chain)) throw new Error('备份文件的接续链结构不正确');
      const chain = source.chain;
      if (
        (chain.nodes !== undefined && !isRecord(chain.nodes)) ||
        (chain.binds !== undefined && !isRecord(chain.binds))
      ) {
        throw new Error('备份文件的接续链结构不正确');
      }
      sections.chain = {
        nodes: (chain.nodes ?? {}) as ChainState['nodes'],
        binds: (chain.binds ?? {}) as ChainState['binds'],
      };
    }
  }

  return {
    kind: BACKUP_KIND,
    version: BACKUP_VERSION,
    exportedAt: typeof raw.exportedAt === 'number' ? raw.exportedAt : 0,
    platform,
    platformName,
    sections,
    counts: {
      conversations: sections.conversations?.length ?? 0,
      annotations: sections.annotations?.length ?? 0,
      messages: sections.messages?.length ?? 0,
      chainNodes: sections.chain ? Object.keys(sections.chain.nodes).length : 0,
    },
  };
}

/**
 * 恢复备份。
 *
 * - 覆盖：先清空当前站点的会话、摘要、消息（不动 settings），再写入勾选的 section；
 * - 合并：按 id（会话/摘要）或 key（消息）只补缺失记录，已存在的跳过；
 * - 设置只在覆盖模式且勾选时写入；
 * - 接续链始终合并，不删除其他平台节点。
 */
export async function restoreBackup(
  backup: BackupFile,
  options: RestoreOptions,
): Promise<RestoreReport> {
  const overwrite = options.strategy === 'overwrite';

  if (overwrite) {
    await idbClear('annotations');
    await idbClear('messages');
    await idbClear('conversations');
  }

  let conversations = 0;
  let annotations = 0;
  let messages = 0;
  let skipped = 0;

  if (options.sections.conversations) {
    const list = usableConversations(backup.sections.conversations);
    if (overwrite) {
      await idbPutAll('conversations', list);
      conversations = list.length;
    } else {
      const existing = new Set((await loadAllConversations()).map((row) => row.id));
      const added = list.filter((row) => !existing.has(row.id));
      if (added.length) await idbPutAll('conversations', added);
      skipped += list.length - added.length;
      conversations = added.length;
    }
  }

  if (options.sections.annotations) {
    const list = usableAnnotations(backup.sections.annotations);
    if (overwrite) {
      await idbPutAll('annotations', list);
      annotations = list.length;
    } else {
      const existing = new Set((await loadAllAnnotations()).map((row) => row.id));
      const added = list.filter((row) => !existing.has(row.id));
      if (added.length) await idbPutAll('annotations', added);
      skipped += list.length - added.length;
      annotations = added.length;
    }
  }

  if (options.sections.messages) {
    const list = usableMessages(backup.sections.messages);
    if (overwrite) {
      await idbPutAll('messages', list);
      messages = list.length;
    } else {
      const existing = new Set((await loadAllMessages()).map((row) => row.key));
      const added = list.filter((row) => !existing.has(row.key));
      if (added.length) await idbPutAll('messages', added);
      skipped += list.length - added.length;
      messages = added.length;
    }
  }

  // 合并模式不覆盖本机设置；覆盖模式且在备份中存在设置时才写入
  let settingsWritten = false;
  if (overwrite && options.sections.settings && backup.sections.settings) {
    await saveSettings(backup.sections.settings);
    settingsWritten = true;
  }

  let chainNodes = 0;
  if (options.sections.chain && backup.sections.chain) {
    const result = await importChainSlice({
      nodes: backup.sections.chain.nodes ?? {},
      binds: backup.sections.chain.binds ?? {},
    });
    chainNodes = result.addedNodes;
  }

  return {
    conversations,
    annotations,
    messages,
    settings: settingsWritten,
    chainNodes,
    skipped,
    settingsNeedReload: settingsWritten,
  };
}
