import styles from './ui/styles.css?inline';
import { detectPageTheme, resolveTheme } from '../core/theme';
import { PAGE_SQUEEZE_MIN_VIEWPORT } from '../shared/constants';
import type { ResolvedTheme, ThemePreference } from '../shared/types';

const HOST_ID = 'ai-decision-notes-root';
const PAGE_STYLE_ID = 'aidn-page-style';

const PAGE_CSS = `
/* 默认分栏：面板打开时把正文向左收、右侧留出独立区域。squeeze=false 时改为覆盖，不写 main 的宽度 */
html.aidn-panel-squeeze main {
  margin-right: var(--aidn-panel-width, 380px) !important;
}

/* 网页原文标记：背景与下划线是两组互斥规则，按 html[data-aidn-hl] 二选一生效 */
:root {
  --aidn-hl-accept-bg: rgba(47, 125, 79, 0.22);
  --aidn-hl-ok-bg: rgba(93, 107, 125, 0.2);
  --aidn-hl-discuss-bg: rgba(151, 112, 31, 0.26);
  --aidn-hl-reject-bg: rgba(168, 69, 59, 0.22);
  --aidn-hl-accept-line: #2f7d4f;
  --aidn-hl-ok-line: #5d6b7d;
  --aidn-hl-discuss-line: #97701f;
  --aidn-hl-reject-line: #a8453b;
}
/* 站点可能用 class 也可能用 data-theme，两种都认，避免面板判深色而网页标记仍是浅色 */
html.dark,
html[data-theme="dark"] {
  --aidn-hl-accept-bg: rgba(92, 189, 138, 0.26);
  --aidn-hl-ok-bg: rgba(149, 168, 188, 0.24);
  --aidn-hl-discuss-bg: rgba(211, 169, 85, 0.26);
  --aidn-hl-reject-bg: rgba(224, 130, 121, 0.26);
  --aidn-hl-accept-line: #5cbd8a;
  --aidn-hl-ok-line: #95a8bc;
  --aidn-hl-discuss-line: #d3a955;
  --aidn-hl-reject-line: #e08279;
}

html[data-aidn-hl="background"] ::highlight(aidn-hl-accept) { background-color: var(--aidn-hl-accept-bg); }
html[data-aidn-hl="background"] ::highlight(aidn-hl-ok) { background-color: var(--aidn-hl-ok-bg); }
html[data-aidn-hl="background"] ::highlight(aidn-hl-discuss) { background-color: var(--aidn-hl-discuss-bg); }
html[data-aidn-hl="background"] ::highlight(aidn-hl-reject) { background-color: var(--aidn-hl-reject-bg); }

html[data-aidn-hl="underline"] ::highlight(aidn-hl-accept) {
  background-color: transparent;
  text-decoration-line: underline;
  text-decoration-thickness: 2px;
  text-decoration-color: var(--aidn-hl-accept-line);
  text-underline-offset: 2px;
}
html[data-aidn-hl="underline"] ::highlight(aidn-hl-ok) {
  background-color: transparent;
  text-decoration-line: underline;
  text-decoration-thickness: 2px;
  text-decoration-color: var(--aidn-hl-ok-line);
  text-underline-offset: 2px;
}
html[data-aidn-hl="underline"] ::highlight(aidn-hl-discuss) {
  background-color: transparent;
  text-decoration-line: underline;
  text-decoration-thickness: 2px;
  text-decoration-color: var(--aidn-hl-discuss-line);
  text-underline-offset: 2px;
}
html[data-aidn-hl="underline"] ::highlight(aidn-hl-reject) {
  background-color: transparent;
  text-decoration-line: underline;
  text-decoration-thickness: 2px;
  text-decoration-color: var(--aidn-hl-reject-line);
  text-underline-offset: 2px;
}

`;

export interface UiHost {
  host: HTMLElement;
  container: HTMLElement;
  /** 布局：默认分栏，squeeze 为 false 时才覆盖 */
  setLayout(input: { open: boolean; width: number; squeeze: boolean }): void;
  /** 等待新内容加载时撤销所有页面级写入 */
  suspendPage(): void;
  setHighlightMode(mode: 'background' | 'underline' | 'off'): void;
  /** 面板主题偏好：auto 跟随网页，light/dark 为手动覆盖 */
  setThemePreference(pref: ThemePreference): void;
  getResolvedTheme(): ResolvedTheme;
  onThemeChange(cb: (theme: ResolvedTheme) => void): () => void;
  teardown(): void;
}

export function createUiHost(
  options: { theme?: ThemePreference; squeezeTarget?: () => HTMLElement | null } = {},
): UiHost {
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:2147483000;display:block;contain:layout style;';
  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = styles;
  const container = document.createElement('div');
  container.className = 'aidn-root';
  shadow.append(styleEl, container);

  (document.body ?? document.documentElement).appendChild(host);

  let pageStyle = document.getElementById(PAGE_STYLE_ID) as HTMLStyleElement | null;
  if (!pageStyle) {
    pageStyle = document.createElement('style');
    pageStyle.id = PAGE_STYLE_ID;
    pageStyle.textContent = PAGE_CSS;
    document.head.appendChild(pageStyle);
  }

  let preference: ThemePreference = options.theme ?? 'auto';
  let resolved: ResolvedTheme = 'light';
  const themeListeners = new Set<(theme: ResolvedTheme) => void>();

  /**
   * 只写宿主元素的 data-theme，绝不改 html 的 class：
   * 网页原文标记的颜色由 PAGE_CSS 的 html.dark 决定，必须与面板主题解耦。
   */
  const applyTheme = (page: ResolvedTheme) => {
    const next: ResolvedTheme = resolveTheme(preference, page);
    host.dataset.theme = next;
    if (next === resolved) return;
    resolved = next;
    themeListeners.forEach((listener) => listener(next));
  };

  const syncTheme = () => {
    // 手动模式下忽略页面主题变化
    if (preference !== 'auto') return;
    applyTheme(detectPageTheme());
  };

  applyTheme(detectPageTheme());

  const themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  if (document.body) {
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  }

  let layout = { open: false, width: 380, squeeze: true };
  /** 已生效的挤压签名（是否分栏 + 宽度 + 是否走 main CSS），用于避免重复通知站点 */
  let appliedSignature = '';
  let nudgeRaf = 0;
  /** 非 main 站点（DeepSeek）的外部挤压目标与原 margin */
  let externalSqueeze: { el: HTMLElement; margin: string; priority: string } | null = null;

  const restoreExternalSqueeze = () => {
    if (!externalSqueeze) return;
    const { el, margin, priority } = externalSqueeze;
    try {
      if (margin) el.style.setProperty('margin-right', margin, priority);
      else el.style.removeProperty('margin-right');
    } catch {
      // 元素可能已被站点卸载
    }
    externalSqueeze = null;
  };

  const resolveSqueezeTarget = (): HTMLElement | null => {
    try {
      return options.squeezeTarget?.() ?? document.querySelector('main');
    } catch {
      return document.querySelector('main');
    }
  };

  /**
   * 挤压改变的是 main 的宽度，站点的虚拟化轮次容器（固定高度 + contain:size）
   * 高度缓存可能不失效。这里只做一次礼貌通知，让站点自己重新测量：
   * 签名去重 + 单次 rAF，不递归、不每帧派发，也不加 transition。
   */
  const scheduleResizeNudge = () => {
    cancelAnimationFrame(nudgeRaf);
    nudgeRaf = requestAnimationFrame(() => {
      nudgeRaf = 0;
      if (document.visibilityState === 'hidden') return;
      window.dispatchEvent(new Event('resize'));
    });
  };

  const applyLayout = (notifyPage = false) => {
    const html = document.documentElement;
    const squeeze = layout.open && layout.squeeze && window.innerWidth >= PAGE_SQUEEZE_MIN_VIEWPORT;
    const target = squeeze ? resolveSqueezeTarget() : null;
    // 只有 main 才走现有 CSS 规则；DeepSeek 没有 main，用外部目标 + inline margin
    const useMainCss = !target || target.tagName === 'MAIN';

    if (externalSqueeze && (!target || externalSqueeze.el !== target || useMainCss)) {
      restoreExternalSqueeze();
    }

    html.classList.toggle('aidn-panel-squeeze', squeeze && useMainCss);
    if (squeeze && useMainCss) html.style.setProperty('--aidn-panel-width', `${layout.width}px`);
    else html.style.removeProperty('--aidn-panel-width');

    if (squeeze && !useMainCss && target) {
      if (!externalSqueeze || externalSqueeze.el !== target) {
        externalSqueeze = {
          el: target,
          margin: target.style.getPropertyValue('margin-right'),
          priority: target.style.getPropertyPriority('margin-right'),
        };
      }
      target.style.setProperty('margin-right', `${layout.width}px`, 'important');
    }

    host.dataset.squeeze = String(squeeze);
    // 浏览器滚动条画在页面内容之上，面板要让出这段宽度，否则右侧会露出一条亮边
    const scrollbar = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    host.style.setProperty('--aidn-scrollbar-w', `${scrollbar}px`);

    const signature = squeeze ? `1:${layout.width}:${useMainCss ? 'm' : 'x'}` : '0';
    const changed = signature !== appliedSignature;
    appliedSignature = signature;
    // 分栏与退出分栏都改变了正文宽度，都需要让站点重新测量一次
    if (notifyPage && changed) scheduleResizeNudge();
  };

  const onResize = () => applyLayout(true);
  window.addEventListener('resize', onResize);

  return {
    host,
    container,
    setLayout(next) {
      layout = next;
      applyLayout(true);
    },
    suspendPage() {
      cancelAnimationFrame(nudgeRaf);
      nudgeRaf = 0;
      appliedSignature = '';
      restoreExternalSqueeze();
      const html = document.documentElement;
      html.removeAttribute('data-aidn-hl');
      html.classList.remove('aidn-panel-squeeze');
      html.style.removeProperty('--aidn-panel-width');
      host.dataset.squeeze = 'false';
    },
    setHighlightMode(mode) {
      document.documentElement.setAttribute('data-aidn-hl', mode);
    },
    setThemePreference(pref) {
      preference = pref;
      applyTheme(detectPageTheme());
    },
    getResolvedTheme() {
      return resolved;
    },
    onThemeChange(cb) {
      themeListeners.add(cb);
      return () => themeListeners.delete(cb);
    },
    teardown() {
      themeObserver.disconnect();
      themeListeners.clear();
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(nudgeRaf);
      nudgeRaf = 0;
      restoreExternalSqueeze();
      document.documentElement.classList.remove('aidn-panel-squeeze');
      document.documentElement.style.removeProperty('--aidn-panel-width');
      document.documentElement.removeAttribute('data-aidn-hl');
      host.remove();
    },
  };
}
