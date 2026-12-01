import { describe, expect, it } from 'vitest';
import {
  computeToolbarLayout,
  TOOLBAR_EDGE,
  TOOLBAR_GAP,
  TOOLBAR_H,
} from '../src/core/toolbar-position';

const viewport = { width: 1200, height: 900 };

describe('computeToolbarLayout', () => {
  it('始终贴在选区下方', () => {
    const layout = computeToolbarLayout({ left: 400, top: 200, bottom: 230, width: 200 }, viewport);
    expect(layout.top).toBe(230 + TOOLBAR_GAP);
    expect(layout.left).toBe(500);
  });

  it('下方放不下时夹到视口底部，不会翻到上方', () => {
    const layout = computeToolbarLayout({ left: 400, top: 810, bottom: 880, width: 200 }, viewport);
    expect(layout.top).toBe(viewport.height - TOOLBAR_EDGE - TOOLBAR_H);
    expect(layout.top).toBeLessThanOrEqual(viewport.height - TOOLBAR_EDGE - TOOLBAR_H);
  });

  it('水平方向左右都收敛在视口内', () => {
    expect(computeToolbarLayout({ left: 0, top: 100, bottom: 120, width: 40 }, viewport).left).toBe(160);
    expect(computeToolbarLayout({ left: 1160, top: 100, bottom: 120, width: 40 }, viewport).left).toBe(1040);
  });

  it('极矮视口不会出现负坐标', () => {
    const layout = computeToolbarLayout({ left: 400, top: 10, bottom: 40, width: 200 }, { width: 800, height: 60 });
    expect(layout.top).toBe(TOOLBAR_EDGE);
    expect(layout.top).toBeGreaterThanOrEqual(0);
  });
});
