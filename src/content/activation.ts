import type { PlatformAdapter } from '../adapters/types';

/**
 * 启动稳定判定：页面/对话还在加载或生成时，扩展不写任何页面属性。
 * 三个阈值都刻意留了余量，宁可晚 1 秒，也不要打断 ChatGPT 的渲染。
 */
export const QUIET_MS = 900;
export const BUSY_GRACE_MS = 2500;
export const MAX_WAIT_MS = 12_000;
export const SAMPLE_MS = 250;

export interface StabilityInput {
  /** document.readyState === 'complete' */
  ready: boolean;
  /** 站点仍在生成 / 工具调用中 */
  busy: boolean;
  /** 距最后一次 DOM 插删的毫秒数 */
  sinceActivity: number;
  /** 距开始等待的毫秒数 */
  sinceStart: number;
}

export function shouldActivate(input: StabilityInput): boolean {
  if (!input.ready) return false;
  // 绝对兜底：无论页面多忙，12s 后都让面板出现
  if (input.sinceStart >= MAX_WAIT_MS) return true;
  // 长回复不阻塞面板，但给它 2.5s 的宽限，避免刚出字就挂载
  if (input.busy) return input.sinceStart >= BUSY_GRACE_MS;
  return input.sinceActivity >= QUIET_MS;
}

/** 等待页面稳定；只观察插删，不监听 class 抖动与逐字文本变化 */
export function waitForStable(adapter: PlatformAdapter, cancelled: () => boolean = () => false): Promise<void> {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    let lastActivity = startedAt;

    // 观察滚动容器而不是 body，避免侧栏/弹层动画也把等待无限推后
    let root: HTMLElement = adapter.getScrollContainer() ?? document.body;
    const observer = new MutationObserver(() => {
      lastActivity = performance.now();
    });
    const bind = () => {
      observer.disconnect();
      root = adapter.getScrollContainer() ?? document.body;
      observer.observe(root, { childList: true, subtree: true });
    };
    bind();

    const timer = window.setInterval(() => {
      const now = performance.now();
      // SPA 切换后滚动容器会被替换，旧容器收不到变化，必须重绑
      const currentRoot = adapter.getScrollContainer() ?? document.body;
      if (currentRoot !== root) {
        bind();
        lastActivity = now;
      }
      if (cancelled()) {
        window.clearInterval(timer);
        observer.disconnect();
        return;
      }
      const ok = shouldActivate({
        ready: document.readyState === 'complete',
        busy: adapter.isBusy(),
        sinceActivity: now - lastActivity,
        sinceStart: now - startedAt,
      });
      if (ok) {
        window.clearInterval(timer);
        observer.disconnect();
        resolve();
      }
    }, SAMPLE_MS);
  });
}
