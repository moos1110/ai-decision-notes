import { beforeEach, describe, expect, it } from 'vitest';
import { detectPageTheme, resolveTheme } from '../src/core/theme';

function resetThemeMarkers() {
  document.documentElement.className = '';
  delete document.documentElement.dataset.theme;
  document.body.className = '';
  delete document.body.dataset.theme;
  document.body.style.background = '';
  document.documentElement.style.background = '';
}

describe('detectPageTheme', () => {
  beforeEach(resetThemeMarkers);

  it('html.dark 判为深色', () => {
    document.documentElement.classList.add('dark');
    expect(detectPageTheme()).toBe('dark');
  });

  it('html[data-theme=dark] 判为深色', () => {
    document.documentElement.dataset.theme = 'dark';
    expect(detectPageTheme()).toBe('dark');
  });

  it('body.dark 判为深色', () => {
    document.body.classList.add('dark');
    expect(detectPageTheme()).toBe('dark');
  });

  it('html[data-theme=light] 判为浅色', () => {
    document.documentElement.dataset.theme = 'light';
    expect(detectPageTheme()).toBe('light');
  });

  it('站点专用的浅色标记（light / light-theme / body.light）', () => {
    document.documentElement.classList.add('light');
    expect(detectPageTheme()).toBe('light');

    resetThemeMarkers();
    document.documentElement.classList.add('light-theme');
    expect(detectPageTheme()).toBe('light');

    resetThemeMarkers();
    document.body.classList.add('light');
    expect(detectPageTheme()).toBe('light');
  });

  it('没有标记时按页面背景亮度判断', () => {
    document.body.style.background = 'rgb(33, 33, 33)';
    expect(detectPageTheme()).toBe('dark');

    document.body.style.background = 'rgb(255, 255, 255)';
    expect(detectPageTheme()).toBe('light');
  });

  it('半透明背景不参与判定，也不会抛错', () => {
    document.body.style.background = 'rgba(0, 0, 0, 0)';
    expect(() => detectPageTheme()).not.toThrow();
    expect(detectPageTheme()).toBe('light');
  });
});

describe('resolveTheme', () => {
  it('auto 跟随页面', () => {
    expect(resolveTheme('auto', 'dark')).toBe('dark');
    expect(resolveTheme('auto', 'light')).toBe('light');
  });

  it('手动偏好忽略页面', () => {
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
  });
});
