import type { PlayMode, ViewId } from '../common/LevelTypes';

export const GUIDE_EGG_TIP = '场景中还藏着彩蛋，未发现彩蛋也不影响通关。留意物件的特别反应！';
export const GUIDE_OPENING_INSTRUCTION = '请查看南门的招募通知和终端记录，补齐联络登记。';

export interface GuideStep {
  target: 'dialog' | 'hint' | 'hs_a_notice' | 'hs_b_terminal' | 'hs_b_window' | 'hs_b_register' | 'switch' | null;
  text: string;
  optional?: boolean;
  note?: string;
  visible?: boolean;
}

type OwnedStep = GuideStep & { view: ViewId };

/** 固定步骤只由对应操作推进。切到其他视角仅隐藏，不选择、替换或推进步骤。 */
export class GuideTutorial {
  private index = 0;
  private eggFound = false;
  private readonly steps: OwnedStep[];

  constructor(mode: PlayMode, initialView: ViewId) {
    const opening = (view: ViewId): OwnedStep => ({ view, target: 'dialog', text: GUIDE_OPENING_INSTRUCTION });
    const notice: OwnedStep = { view: 'A', target: 'hs_a_notice', text: '先点击箭头指向的招募通知，记下联络编号。' };
    const hints = (view: ViewId): OwnedStep => ({ view, target: 'hint',
      text: '长按“提示”，可以回看已经解锁的提示。',
      note: '短按获取下一条提示；长按回看不消耗次数。现在试着长按一下。' });
    const terminal: OwnedStep = { view: 'B', target: 'hs_b_terminal', text: '点击终端上方的屏幕，查看岗位和起点。' };
    const ending: OwnedStep[] = [
      { view: 'B', target: 'hs_b_window', optional: true, text: '门卫室里好像有人，试着多敲几下窗户。也可以跳过。' },
      { view: 'B', target: 'hs_b_register', text: '线索齐了！点击终端下方的登记区，打开登记表。' },
      { view: 'B', target: 'hs_b_register', text: '把两侧线索填进登记表，再点击提交。关闭后仍可点这里重新打开。' },
    ];
    this.steps = mode === 'duo'
      ? initialView === 'A'
        ? [opening('A'), notice, hints('A'), { view: 'A', target: null, text: '记下通知里的编号，告诉同伴；请同伴查看终端并填写登记表。' }]
        : [opening('B'), terminal, hints('B'), ...ending]
      : [opening('A'), notice, hints('A'),
        { view: 'A', target: 'switch', text: '点击加亮的“切换视角”，去终端一侧寻找岗位和起点。' },
        terminal, ...ending];
  }

  reset(): void { this.index = 0; this.eggFound = false; }

  private current(): OwnedStep { return this.steps[this.index]; }

  private advance(): void {
    this.index = Math.min(this.index + 1, this.steps.length - 1);
    if (this.current().target === 'hs_b_window' && this.eggFound) this.advance();
  }

  isOpening(view?: ViewId): boolean {
    return this.current().target === 'dialog' && (view === undefined || view === this.current().view);
  }

  finishOpening(view: ViewId = this.current().view): boolean {
    if (!this.isOpening(view)) return false;
    this.advance(); return true;
  }

  recordHintHistory(view: ViewId = this.current().view): void {
    if (this.step(view).target === 'hint') this.advance();
  }

  recordViewSwitch(from: ViewId, to: ViewId): void {
    if (this.current().target === 'switch' && from === 'A' && to === 'B') this.advance();
  }

  skipEgg(view: ViewId = 'B'): void {
    if (this.step(view).target === 'hs_b_window') this.advance();
  }

  recordEggFound(eggId: string, view: ViewId = 'B'): void {
    if (eggId !== 'GUIDE_window') return;
    this.eggFound = true;
    if (this.step(view).target === 'hs_b_window') this.advance();
  }

  step(view: ViewId): GuideStep {
    const { view: owner, ...step } = this.current();
    return view === owner ? step : { target: null, text: '', visible: false };
  }

  recordHotspot(nodeId: string, view: ViewId): boolean {
    if (this.step(view).target !== nodeId) return false;
    if (nodeId !== 'hs_a_notice' && nodeId !== 'hs_b_terminal' && nodeId !== 'hs_b_register') return false;
    this.advance(); return true;
  }
}
