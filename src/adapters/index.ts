import { ChatGptAdapter } from './chatgpt';
import { DeepSeekAdapter } from './deepseek';
import { DoubaoAdapter } from './doubao';
import { GeminiAdapter } from './gemini';
import { GlmAdapter } from './glm';
import { QianwenAdapter } from './qianwen';
import type { PlatformAdapter } from './types';

const ADAPTERS: PlatformAdapter[] = [
  new ChatGptAdapter(),
  new DeepSeekAdapter(),
  new DoubaoAdapter(),
  new GeminiAdapter(),
  new GlmAdapter(),
  new QianwenAdapter(),
];

/** 按当前 URL 选择适配器；后续接入新站点只需在此注册 */
export function getAdapter(url: string): PlatformAdapter | null {
  return ADAPTERS.find((adapter) => adapter.matches(url)) ?? null;
}

/** 供「导出/新对话」界面展示的目标清单做一致性校验 */
export function listAdapters(): PlatformAdapter[] {
  return ADAPTERS;
}

export type { PlatformAdapter, MessageUnit } from './types';
