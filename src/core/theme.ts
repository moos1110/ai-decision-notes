import type { ResolvedTheme, ThemePreference } from '../shared/types';

/**
 * 面板主题解析。
 *
 * 面板主题与网页主题是两套：这里只负责「面板该用深色还是浅色」，
 * 网页原文标记的颜色仍由注入页面的 html.dark 决定，不受面板强制深色影响。
 */

/** 页面自己声明的深浅色；没有任何标记时返回 null，交给背景亮度推断 */
function explicitMarker(): ResolvedTheme | null {
  const html = document.documentElement;
  const body = document.body;

  if (html.classList.contains('dark') || html.dataset.theme === 'dark') return 'dark';
  if (body?.classList.contains('dark') || body?.dataset.theme === 'dark') return 'dark';
  // DeepSeek body.light、Gemini html.light-theme、豆包 html[data-theme=light]
  if (
    html.classList.contains('light') ||
    html.classList.contains('light-theme') ||
    html.dataset.theme === 'light'
  ) {
    return 'light';
  }
  if (body?.classList.contains('light') || body?.dataset.theme === 'light') return 'light';
  return null;
}

/** 解析 rgb()/rgba() 的感知亮度；半透明或无法解析时返回 null（不可判定） */
function parseLuma(color: string): number | null {
  const match = /^rgba?\(([^)]+)\)$/.exec(color.trim());
  if (!match) return null;
  const parts = match[1].split(',').map((part) => part.trim());
  if (parts.length < 3) return null;
  const [r, g, b, a = '1'] = parts;
  const alpha = Number(a);
  if (!Number.isFinite(alpha) || alpha < 0.9) return null;
  return 0.2126 * Number(r) + 0.7152 * Number(g) + 0.0722 * Number(b);
}

/** 站点没有显式主题标记时，按页面背景亮度兜底 */
export function detectByBackground(): ResolvedTheme {
  for (const el of [document.body, document.documentElement]) {
    if (!el) continue;
    const luma = parseLuma(getComputedStyle(el).backgroundColor);
    // 阈值取 110（≈ #6e6e6e）：偏暗才算深色，避免浅灰底被误判
    if (luma !== null) return luma < 110 ? 'dark' : 'light';
  }
  if (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function detectPageTheme(): ResolvedTheme {
  return explicitMarker() ?? detectByBackground();
}

export function resolveTheme(pref: ThemePreference, page: ResolvedTheme): ResolvedTheme {
  return pref === 'auto' ? page : pref;
}
