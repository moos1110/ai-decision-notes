/**
 * 插件全局启用开关。
 *
 * 为什么不用 IndexedDB：内容脚本的 IndexedDB 属于站点 origin，popup 属于扩展
 * origin，读不到同一份数据。开关必须跨站点共享，因此放在 `chrome.storage.local`。
 *
 * 缺省视为启用（fail-open）：老用户升级、测试环境、扩展上下文失效时都保持
 * 原有行为，避免「装了扩展却什么都不出现」。
 */

const ENABLED_KEY = 'aidn:enabled';

interface LocalArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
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

export async function loadEnabled(): Promise<boolean> {
  const area = localArea();
  if (!area) return true;
  try {
    return (await area.get(ENABLED_KEY))[ENABLED_KEY] !== false;
  } catch {
    return true;
  }
}

export async function saveEnabled(enabled: boolean): Promise<boolean> {
  const area = localArea();
  if (!area) return false;
  try {
    await area.set({ [ENABLED_KEY]: enabled });
    return true;
  } catch {
    return false;
  }
}
