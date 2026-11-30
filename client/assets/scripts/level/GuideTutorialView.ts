import { Color, Graphics, Label, Node, UITransform } from 'cc';
import type { LocalRect, Size } from '../common/Coord';
import { GUIDE_EGG_TIP, type GuideStep } from './GuideTutorial';
import { addLabel, makeButton, uiNode, type SafeInsets } from './UiKitView';

/** 箭头和描边不拦截操作；只有彩蛋步骤的跳过按钮接收点击。 */
export class GuideTutorialView {
  readonly node: Node;
  private readonly graphics: Graphics;
  private readonly title: Label;
  private readonly note: Label;
  private readonly skip: Node;
  private key = '';

  constructor(parent: Node, onSkipEgg: () => void = () => {}) {
    this.node = uiNode('guideTutorial', parent, 1, 1, 0.5, 0.5);
    this.graphics = this.node.addComponent(Graphics);
    this.title = addLabel(this.node, 'instruction', '', 22, new Color(255, 241, 168), 0.5, 0.5);
    this.title.isBold = true;
    this.note = addLabel(this.node, 'exploration', `${GUIDE_EGG_TIP}\n提示：短按获取下一条，长按查看已解锁提示；回看不消耗次数。`, 16, new Color(242, 238, 214), 0.5, 0.5);
    this.note.lineHeight = 22;
    this.skip = makeButton(this.node, 'skipEgg', '先去登记', 116, 32, 0, 0, onSkipEgg);
    this.skip.active = false;
    this.node.active = false;
  }

  hide(): void { this.node.active = false; }

  render(step: GuideStep, rect: LocalRect | null, box: Size, inset: SafeInsets): void {
    this.node.active = true;
    this.node.setSiblingIndex(this.node.parent!.children.length - 1);
    const key = JSON.stringify([step, rect, box, inset]);
    if (key === this.key) return;
    this.key = key;
    const width = Math.max(280, Math.min(700, box.width - inset.left - inset.right - 340));
    const x = (inset.left - inset.right) / 2;
    const y = box.height / 2 - inset.top - 66;
    const g = this.graphics;
    g.clear();
    g.fillColor = new Color(24, 34, 46, 235);
    g.roundRect(x - width / 2, y - 52, width, 104, 12); g.fill();
    g.strokeColor = new Color(255, 216, 103, 255); g.lineWidth = 2;
    g.roundRect(x - width / 2, y - 52, width, 104, 12); g.stroke();
    this.title.string = step.text;
    this.title.node.setPosition(x - (step.optional ? 64 : 0), y + 28);
    this.title.node.getComponent(UITransform)!.setContentSize(width - (step.optional ? 156 : 24), 38);
    this.title.overflow = Label.Overflow.SHRINK;
    this.note.node.setPosition(x, y - 18);
    this.note.node.getComponent(UITransform)!.setContentSize(width - 24, 48);
    this.note.overflow = Label.Overflow.SHRINK;
    this.note.string = step.target === 'dialog'
      ? `读完后点击小轨的对话框，继续操作引导。\n${GUIDE_EGG_TIP}`
      : `${GUIDE_EGG_TIP}\n提示：短按获取下一条，长按查看已解锁提示；回看不消耗次数。`;
    this.skip.active = !!step.optional;
    this.skip.setPosition(x + width / 2 - 72, y + 28);
    if (!rect) return;
    const pad = 7;
    g.fillColor = new Color(255, 219, 100, 35);
    g.strokeColor = new Color(255, 223, 116, 255); g.lineWidth = 5;
    g.roundRect(rect.x - pad, rect.y - pad, rect.w + pad * 2, rect.h + pad * 2, 10);
    g.fill(); g.stroke();
    // 靠顶部的切换按钮从左侧指向；场景热点从上方指向，避免箭头超出屏幕。
    const side = step.target === 'switch';
    const tipX = side ? rect.x - 13 : rect.x + rect.w / 2;
    const tipY = side ? rect.y + rect.h / 2 : rect.y + rect.h + 13;
    g.lineWidth = 6;
    g.moveTo(side ? tipX - 44 : tipX, side ? tipY : tipY + 44);
    g.lineTo(tipX, tipY);
    g.moveTo(side ? tipX - 14 : tipX - 12, side ? tipY + 12 : tipY + 14);
    g.lineTo(tipX, tipY);
    g.lineTo(side ? tipX - 14 : tipX + 12, side ? tipY - 12 : tipY + 14);
    g.stroke();
  }
}
