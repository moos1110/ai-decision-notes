import { loadEnabled, saveEnabled } from '../storage/enabled';

const toggle = document.getElementById('toggle') as HTMLButtonElement | null;
const hint = document.getElementById('hint');

function render(enabled: boolean): void {
  if (!toggle) return;
  toggle.setAttribute('aria-checked', String(enabled));
}

async function currentTabId(): Promise<number | undefined> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id;
  } catch {
    return undefined;
  }
}

async function init(): Promise<void> {
  if (!toggle || !hint) return;

  render(await loadEnabled());
  toggle.disabled = false;
  hint.textContent = '切换后会自动刷新当前网页。';

  toggle.addEventListener('click', async () => {
    if (toggle.disabled) return;
    // 开关先乐观更新：保存失败再回滚
    const next = toggle.getAttribute('aria-checked') !== 'true';
    render(next);
    toggle.disabled = true;

    if (!(await saveEnabled(next))) {
      render(!next);
      toggle.disabled = false;
      hint.textContent = '保存失败，请重试。';
      return;
    }

    const tabId = await currentTabId();
    if (tabId === undefined) {
      hint.textContent = '已保存，请手动刷新当前页面。';
      toggle.disabled = false;
      return;
    }

    // 关闭后内容脚本不会再运行，徽标要在这里清掉
    if (!next) {
      await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
    }

    try {
      await chrome.tabs.reload(tabId);
      window.close();
    } catch {
      toggle.disabled = false;
      hint.textContent = '已保存，请手动刷新当前页面。';
    }
  });
}

void init();
