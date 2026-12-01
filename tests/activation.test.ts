import { describe, expect, it } from 'vitest';
import { shouldActivate } from '../src/content/activation';

const base = { ready: true, busy: false, sinceActivity: 0, sinceStart: 0 };

describe('启动稳定判定', () => {
  it('页面未加载完成时永不启动', () => {
    expect(shouldActivate({ ...base, ready: false, sinceStart: 60_000 })).toBe(false);
  });

  it('空闲且静默不足 900ms 时继续等待', () => {
    expect(shouldActivate({ ...base, sinceActivity: 800, sinceStart: 2000 })).toBe(false);
    expect(shouldActivate({ ...base, sinceActivity: 950, sinceStart: 2000 })).toBe(true);
  });

  it('生成中给 2.5s 宽限，之后放行', () => {
    expect(shouldActivate({ ...base, busy: true, sinceActivity: 5000, sinceStart: 2400 })).toBe(false);
    expect(shouldActivate({ ...base, busy: true, sinceActivity: 10_000, sinceStart: 2600 })).toBe(true);
  });

  it('12s 后无论如何都启动', () => {
    expect(shouldActivate({ ...base, busy: true, sinceActivity: 0, sinceStart: 12_000 })).toBe(true);
  });
});
