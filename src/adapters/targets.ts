/**
 * 跨 AI 新建挂载的目标清单。
 * 纯数据 + 纯函数：内容脚本、后台 Service Worker 共用，不能 import DOM 适配器。
 */

export interface AttachTarget {
  id: string;
  name: string;
  newChatUrl: string;
  hosts: string[];
}

export const ATTACH_TARGETS: AttachTarget[] = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    newChatUrl: 'https://chatgpt.com/',
    hosts: ['chatgpt.com', 'chat.openai.com'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    newChatUrl: 'https://chat.deepseek.com/',
    hosts: ['chat.deepseek.com'],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    newChatUrl: 'https://gemini.google.com/app',
    hosts: ['gemini.google.com'],
  },
  {
    id: 'doubao',
    name: '豆包',
    newChatUrl: 'https://www.doubao.com/chat/',
    hosts: ['www.doubao.com', 'doubao.com'],
  },
  {
    id: 'glm',
    name: '智谱清言',
    newChatUrl: 'https://chatglm.cn/',
    hosts: ['chatglm.cn'],
  },
  {
    id: 'qianwen',
    name: '千问',
    newChatUrl: 'https://www.qianwen.com/',
    hosts: ['www.qianwen.com', 'qianwen.com'],
  },
];

export function targetById(id: string): AttachTarget | undefined {
  return ATTACH_TARGETS.find((target) => target.id === id);
}

export function hostOf(url: string | undefined | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isAllowedHost(host: string): boolean {
  return ATTACH_TARGETS.some((target) => target.hosts.includes(host.toLowerCase()));
}

export function hostInTarget(host: string, target: AttachTarget): boolean {
  return target.hosts.includes(host.toLowerCase());
}
