import type { Attitude } from './types';

export function uid(prefix = ''): string {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return `${prefix}${Date.now().toString(36)}${rand[0].toString(36)}${rand[1].toString(36)}`.slice(0, 40);
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateOnly(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 处理 Windows/macOS/Linux 全部非法字符，保证 UTF-8 文件名安全 */
export function sanitizeFilename(input: string, fallback = '对话'): string {
  let name = (input || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    // eslint-disable-next-line no-useless-escape
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  if (!name) name = fallback;
  // 保留扩展名空间，避免超长路径
  if (name.length > 80) name = name.slice(0, 80).trim();
  return name;
}

export function normalizeText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function debounce<T extends (...args: any[]) => void>(fn: T, wait: number): T & { cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const wrapped = ((...args: any[]) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  }) as T & { cancel(): void };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 是否为可编辑区域（输入框、编辑器），用于排除误选 */
export function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const node = el.closest('input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]');
  return Boolean(node);
}

export function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export function countByAttitude(list: { attitude: Attitude }[]): Record<Attitude, number> {
  const counts: Record<Attitude, number> = { accept: 0, ok: 0, discuss: 0, reject: 0 };
  for (const item of list) counts[item.attitude] += 1;
  return counts;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  // 延迟回收，避免部分浏览器取消下载
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 4000);
}
