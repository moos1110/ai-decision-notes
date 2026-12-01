/**
 * 悬浮态度栏定位。
 *
 * 需求：恒在选区下方，避免和网页自带的「选中提问」浮层抢同一块空间。
 * 下方放不下时不翻回上方，而是夹到视口内（最多压住选区最后一两行）。
 */

export const TOOLBAR_GAP = 8;
export const TOOLBAR_EDGE = 10;
/** 28px 按钮 + 上下 4px padding + 边框 */
export const TOOLBAR_H = 40;
/** 仅用于水平夹取，真实宽度由按钮内容撑开 */
export const TOOLBAR_W = 300;

export interface SelectRect {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

export interface ToolbarLayout {
  left: number;
  top: number;
}

export function computeToolbarLayout(
  rect: SelectRect,
  viewport: { width: number; height: number },
): ToolbarLayout {
  const half = TOOLBAR_W / 2;
  // left 是中心点（CSS 用 translate(-50%, 0)）
  const left = Math.min(
    viewport.width - half - TOOLBAR_EDGE,
    Math.max(half + TOOLBAR_EDGE, rect.left + rect.width / 2),
  );

  const maxTop = viewport.height - TOOLBAR_EDGE - TOOLBAR_H;
  const top = Math.max(TOOLBAR_EDGE, Math.min(maxTop, rect.bottom + TOOLBAR_GAP));

  return { left, top };
}
