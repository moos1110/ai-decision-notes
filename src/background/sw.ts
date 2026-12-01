/** 后台 Service Worker：快捷键转发、徽标计数，以及跨 AI 新建的载荷中转。 */

import { targetById } from '../adapters/targets';
import { claim, put, validateTarget } from './xfer';

interface BadgeMessage {
  type: 'aidn:badge';
  count?: number;
}

interface XferOpenMessage {
  type: 'aidn:xfer:open';
  targetId?: string;
  filename?: string;
  content?: string;
  lineageId?: string;
}

interface XferClaimMessage {
  type: 'aidn:xfer:claim';
}

type Message = BadgeMessage | XferOpenMessage | XferClaimMessage;

async function toggleOnTab(tabId: number | undefined): Promise<void> {
  if (!tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'aidn:toggle' });
  } catch {
    // 当前标签页没有内容脚本（非支持页面），静默忽略
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-panel') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await toggleOnTab(tab?.id);
});

/** 先开 about:blank → 写入载荷 → 再导航，保证目标页内容脚本认领时载荷一定已就绪 */
async function openCrossAi(message: XferOpenMessage, sender: chrome.runtime.MessageSender) {
  const checked = validateTarget(String(message.targetId ?? ''), sender.url ?? '');
  if (!checked.ok) return { ok: false, reason: checked.reason };

  const filename = typeof message.filename === 'string' ? message.filename : '';
  const content = typeof message.content === 'string' ? message.content : '';
  const lineageId = typeof message.lineageId === 'string' ? message.lineageId : undefined;

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  } catch {
    return { ok: false, reason: 'create-failed' };
  }
  if (!tab.id) return { ok: false, reason: 'no-tab' };

  const stored = await put(tab.id, { filename, content, target: checked.target, lineageId });
  if (!stored.ok) {
    await chrome.tabs.remove(tab.id).catch(() => undefined);
    return stored;
  }

  try {
    await chrome.tabs.update(tab.id, { url: checked.target.newChatUrl });
  } catch {
    await chrome.tabs.remove(tab.id).catch(() => undefined);
    return { ok: false, reason: 'navigate-failed' };
  }
  return { ok: true, target: targetById(checked.target.id)?.name ?? checked.target.id };
}

chrome.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
  if (message?.type === 'aidn:badge') {
    const count = typeof message.count === 'number' ? message.count : 0;
    const tabId = sender.tab?.id;
    const options = tabId ? { tabId } : {};
    void chrome.action.setBadgeBackgroundColor({ color: '#5d6b7d', ...options });
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      void chrome.action.setBadgeTextColor({ color: '#ffffff', ...options });
    }
    void chrome.action.setBadgeText({ text: count > 0 ? String(count) : '', ...options });
    return;
  }

  if (message?.type === 'aidn:xfer:open') {
    void openCrossAi(message, sender).then(sendResponse);
    return true;
  }

  if (message?.type === 'aidn:xfer:claim') {
    const tabId = sender.tab?.id;
    if (!tabId) {
      sendResponse({ ok: false, reason: 'no-tab' });
      return;
    }
    void claim(tabId, sender.url ?? '').then(sendResponse);
    return true;
  }

  return;
});
