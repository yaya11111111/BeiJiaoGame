import type { PlayMode, ViewId } from '../common/LevelTypes';

export const GUIDE_EGG_TIP = '场景中还藏着彩蛋，是否发现它们不影响通关。留意物件的特别反应！';
export const GUIDE_OPENING_INSTRUCTION = '请查看南门的招募通知和终端记录，补齐联络登记。';

export interface GuideStep {
  target: 'dialog' | 'hs_a_notice' | 'hs_b_terminal' | 'hs_b_window' | 'hs_b_register' | 'switch' | null;
  text: string;
  optional?: boolean;
}

/** 只记录当前目标的有效点击；提前探索不会跳过后续教学。 */
export class GuideTutorial {
  private stage: 'opening' | 'notice' | 'terminal' | 'egg' | 'register' | 'form' = 'opening';
  private eggFound = false;

  constructor(private readonly mode: PlayMode, private readonly initialView: ViewId) {
  }

  private firstStage(): 'notice' | 'terminal' {
    return this.mode === 'duo' && this.initialView === 'B' ? 'terminal' : 'notice';
  }

  reset(): void { this.stage = 'opening'; this.eggFound = false; }

  isOpening(): boolean { return this.stage === 'opening'; }

  finishOpening(): void {
    if (this.isOpening()) this.stage = this.firstStage();
  }

  skipEgg(): void { if (this.stage === 'egg') this.stage = 'register'; }

  recordEggFound(eggId: string): void {
    if (eggId !== 'GUIDE_window') return;
    this.eggFound = true;
    if (this.stage === 'egg') this.stage = 'register';
  }

  step(view: ViewId): GuideStep {
    if (this.isOpening()) return { target: 'dialog', text: GUIDE_OPENING_INSTRUCTION };
    if (this.mode === 'duo' && this.initialView === 'A' && this.stage !== 'notice') {
      return { target: null, text: '记下通知里的编号，告诉同伴；请同伴查看终端并填写登记表。' };
    }
    const requiredView = this.stage === 'notice' ? 'A' : 'B';
    if (view !== requiredView) {
      return { target: 'switch', text: this.stage === 'notice'
        ? '点击加亮的“切换视角”，去查看南门招募通知。'
        : '编号已经记下了。点击加亮的“切换视角”，寻找另一半线索。' };
    }
    if (this.stage === 'notice') return { target: 'hs_a_notice', text: '先点击箭头指向的招募通知，记下联络编号。' };
    if (this.stage === 'terminal') return { target: 'hs_b_terminal', text: '点击终端上方的屏幕，查看岗位和起点。' };
    if (this.stage === 'egg') return { target: 'hs_b_window', optional: true,
      text: '门卫室里好像有人，试着多敲几下窗户。也可以先去登记。' };
    return { target: 'hs_b_register', text: this.stage === 'register'
      ? '线索齐了！点击终端下方的登记区，打开登记表。'
      : '把两侧线索填进登记表，再点击提交。关闭后仍可点这里重新打开。' };
  }

  recordHotspot(nodeId: string, view: ViewId): boolean {
    if (this.step(view).target !== nodeId) return false;
    if (this.stage === 'notice') this.stage = 'terminal';
    else if (this.stage === 'terminal') this.stage = this.eggFound ? 'register' : 'egg';
    else if (this.stage === 'register') this.stage = 'form';
    else return false;
    return true;
  }
}
