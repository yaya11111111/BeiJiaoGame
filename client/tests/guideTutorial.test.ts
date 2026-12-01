import { describe, expect, it } from 'vitest';
import { GuideTutorial } from '../assets/scripts/level/GuideTutorial';

function toSwitch(guide: GuideTutorial) {
  guide.finishOpening('A'); guide.recordHotspot('hs_a_notice', 'A'); guide.recordHintHistory('A');
}
function toTerminal(guide: GuideTutorial) {
  toSwitch(guide); guide.recordViewSwitch('A', 'B');
}

describe('固定步骤、按所属视角显示的引导', () => {
  it('保留完整顺序：A 开场、海报、提示、切换，然后 B 终端、彩蛋、登记', () => {
    const guide = new GuideTutorial('solo', 'A');
    expect(guide.step('A').target).toBe('dialog');
    guide.finishOpening('A');
    expect(guide.step('A').target).toBe('hs_a_notice');
    guide.recordHotspot('hs_a_notice', 'A');
    expect(guide.step('A').target).toBe('hint');
    guide.recordHintHistory('A');
    expect(guide.step('A').target).toBe('switch');
    expect(guide.step('A').text).toContain('切换视角');
    guide.recordViewSwitch('A', 'B');
    expect(guide.step('B').target).toBe('hs_b_terminal');
    guide.recordHotspot('hs_b_terminal', 'B');
    expect(guide.step('B')).toMatchObject({ target: 'hs_b_window', optional: true });
    guide.skipEgg('B');
    expect(guide.step('B').target).toBe('hs_b_register');
    guide.recordHotspot('hs_b_register', 'B');
    expect(guide.step('B').text).toContain('提交');
    guide.reset(); expect(guide.step('A').target).toBe('dialog');
  });

  it('提前切换、点其他物件或在另一视角长按，都不会推进 A 的当前步骤', () => {
    const guide = new GuideTutorial('solo', 'A');
    expect(guide.finishOpening('B')).toBe(false);
    expect(guide.step('B')).toMatchObject({ visible: false });
    guide.finishOpening('A');
    const notice = guide.step('A');
    guide.recordViewSwitch('A', 'B');
    expect(guide.recordHotspot('hs_b_terminal', 'B')).toBe(false);
    guide.recordHintHistory('B'); guide.recordViewSwitch('B', 'A');
    expect(guide.step('A')).toEqual(notice);
    guide.recordHotspot('hs_a_notice', 'A');
    const hints = guide.step('A');
    guide.recordViewSwitch('A', 'B'); guide.recordHintHistory('B');
    expect(guide.step('B')).toMatchObject({ visible: false });
    guide.recordViewSwitch('B', 'A'); expect(guide.step('A')).toEqual(hints);
    guide.recordHintHistory('A');
    expect(guide.step('A').target).toBe('switch');
    guide.recordViewSwitch('B', 'A');
    expect(guide.step('A').target).toBe('switch');
    guide.recordViewSwitch('A', 'B');
    expect(guide.step('B').target).toBe('hs_b_terminal');
  });

  it('B 终端步骤切到 A 时隐藏，切回 B 仍是原步骤，不出现下一步', () => {
    const guide = new GuideTutorial('solo', 'A'); toTerminal(guide);
    const terminal = guide.step('B');
    for (let i = 0; i < 4; i++) {
      guide.recordViewSwitch('B', 'A');
      expect(guide.step('A')).toEqual({ target: null, text: '', visible: false });
      guide.recordHotspot('hs_a_notice', 'A'); guide.recordHintHistory('A'); guide.skipEgg('A');
      guide.recordViewSwitch('A', 'B');
      expect(guide.step('B')).toEqual(terminal);
    }
    guide.recordHotspot('hs_b_terminal', 'B');
    const egg = guide.step('B');
    guide.recordViewSwitch('B', 'A'); expect(guide.step('A').visible).toBe(false);
    guide.recordViewSwitch('A', 'B'); expect(guide.step('B')).toEqual(egg);
    guide.skipEgg('B');
    const registration = guide.step('B');
    guide.recordViewSwitch('B', 'A'); expect(guide.step('A').visible).toBe(false);
    guide.recordViewSwitch('A', 'B'); expect(guide.step('B')).toEqual(registration);
  });

  it('找到彩蛋才推进当前彩蛋步骤；以前已发现的彩蛋无需重复触发', () => {
    const guide = new GuideTutorial('solo', 'A'); toTerminal(guide);
    guide.recordEggFound('GUIDE_window');
    expect(guide.step('B').target).toBe('hs_b_terminal');
    guide.recordHotspot('hs_b_terminal', 'B');
    expect(guide.step('B').target).toBe('hs_b_register');
    guide.reset(); toTerminal(guide); guide.recordHotspot('hs_b_terminal', 'B');
    guide.recordEggFound('unrelated'); expect(guide.step('B').target).toBe('hs_b_window');
    guide.recordEggFound('GUIDE_window', 'B'); expect(guide.step('B').target).toBe('hs_b_register');
  });

  it('双人只展示本侧任务，保留各自的提示教学', () => {
    const a = new GuideTutorial('duo', 'A'); toSwitch(a);
    expect(a.step('A').target).toBeNull(); expect(a.step('A').text).toContain('告诉同伴');
    expect(a.step('B').visible).toBe(false);
    const b = new GuideTutorial('duo', 'B'); b.finishOpening('B');
    expect(b.step('B').target).toBe('hs_b_terminal');
    b.recordHotspot('hs_b_terminal', 'B'); expect(b.step('B').target).toBe('hint');
    b.recordHintHistory('B'); expect(b.step('B').target).toBe('hs_b_window');
    expect(b.step('A').visible).toBe(false);
  });
});
