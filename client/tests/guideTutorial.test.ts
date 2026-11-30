import { describe, expect, it } from 'vitest';
import { GuideTutorial } from '../assets/scripts/level/GuideTutorial';

describe('自由探索式引导', () => {
  it('只响应当前目标，提前点击其他目标不跳步，错误切视角会引导返回', () => {
    const guide = new GuideTutorial('solo', 'A');
    expect(guide.step('A').target).toBe('dialog');
    expect(guide.recordHotspot('hs_a_notice', 'A')).toBe(false);
    guide.finishOpening();
    expect(guide.recordHotspot('hs_b_terminal', 'B')).toBe(false);
    expect(guide.recordHotspot('hs_b_window', 'A')).toBe(false);
    expect(guide.step('A').target).toBe('hs_a_notice');
    expect(guide.step('B').target).toBe('switch');
    expect(guide.recordHotspot('hs_a_notice', 'A')).toBe(true);
    expect(guide.step('A').target).toBe('switch');
    expect(guide.step('B').target).toBe('hs_b_terminal');
    expect(guide.recordHotspot('hs_b_register', 'B')).toBe(false);
    expect(guide.recordHotspot('hs_b_terminal', 'B')).toBe(true);
    expect(guide.step('B')).toMatchObject({ target: 'hs_b_window', optional: true });
    expect(guide.recordHotspot('hs_b_register', 'B')).toBe(false);
    guide.skipEgg();
    expect(guide.step('B').target).toBe('hs_b_register');
    expect(guide.recordHotspot('hs_b_register', 'B')).toBe(true);
    expect(guide.step('B').text).toContain('提交');
    guide.reset();
    expect(guide.step('A').target).toBe('dialog');
  });

  it('双人两侧只引导本侧任务，不要求切换到同伴视角', () => {
    const a = new GuideTutorial('duo', 'A');
    const b = new GuideTutorial('duo', 'B');
    a.finishOpening(); b.finishOpening();
    a.recordHotspot('hs_a_notice', 'A');
    expect(a.step('A')).toMatchObject({ target: null });
    expect(a.step('A').text).toContain('告诉同伴');
    expect(b.step('B').target).toBe('hs_b_terminal');
    b.recordHotspot('hs_b_terminal', 'B');
    b.recordEggFound('GUIDE_window');
    expect(b.step('B').target).toBe('hs_b_register');
    b.reset();
    expect(b.step('B').target).toBe('dialog');
  });

  it('找到彩蛋后继续登记，提前找到也不要求再找一次', () => {
    const guide = new GuideTutorial('duo', 'B');
    guide.finishOpening(); guide.recordHotspot('hs_b_terminal', 'B');
    guide.recordEggFound('unrelated');
    expect(guide.step('B').target).toBe('hs_b_window');
    guide.recordEggFound('GUIDE_window');
    expect(guide.step('B').target).toBe('hs_b_register');
    guide.reset(); guide.finishOpening();
    guide.recordEggFound('GUIDE_window');
    guide.recordHotspot('hs_b_terminal', 'B');
    expect(guide.step('B').target).toBe('hs_b_register');
  });
});
