import { Color, Graphics, Label, Mask, Node, ScrollView, UITransform } from 'cc';
import { COLOR, addLabel, makeButton, makePanel, uiNode } from './UiKitView';

/** 只展示已解锁的提示，不向运行时申请新提示。 */
export class HintHistoryView {
  readonly node: Node;

  constructor(parent: Node) {
    this.node = uiNode('hintHistory', parent, 1, 1, 0.5, 0.5);
    this.node.addComponent(Graphics);
    this.node.active = false;
  }

  isOpen(): boolean { return this.node.isValid && this.node.active; }
  close(): void { if (this.node.isValid) this.node.active = false; }

  open(hints: readonly string[], width: number, height: number): void {
    for (const child of this.node.children.slice()) { child.removeFromParent(); child.destroy(); }
    this.node.getComponent(UITransform)!.setContentSize(width, height);
    this.node.setSiblingIndex(this.node.parent!.children.length - 1);
    this.node.active = true;
    const shade = this.node.getComponent(Graphics)!;
    shade.clear(); shade.fillColor = new Color(0, 0, 0, 130);
    shade.rect(-width / 2, -height / 2, width, height); shade.fill();
    // 背景关闭；卡片内的操作交给滚动视图和关闭按钮。
    this.node.off(Node.EventType.TOUCH_END);
    this.node.on(Node.EventType.TOUCH_END, () => this.close());
    const panelW = Math.min(780, width - 64);
    const panelH = Math.min(460, height - 96);
    const panel = makePanel(this.node, 'card', panelW, panelH);
    for (const type of [Node.EventType.TOUCH_START, Node.EventType.TOUCH_END]) {
      panel.on(type, (event: { propagationStopped: boolean }) => { event.propagationStopped = true; });
    }
    const title = addLabel(panel, 'title', '已解锁提示', 26, COLOR.text, 0.5, 0.5);
    title.isBold = true;
    title.node.setPosition(0, panelH / 2 - 36);
    title.node.getComponent(UITransform)!.setContentSize(panelW - 40, 40);
    const viewportH = panelH - 150;
    const viewport = uiNode('viewport', panel, panelW - 48, viewportH, 0.5, 0.5);
    viewport.setPosition(0, 5);
    viewport.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
    const textWidth = panelW - 80;
    const content = uiNode('content', viewport, panelW - 48, viewportH, 0.5, 1);
    content.setPosition(0, viewportH / 2);
    let usedHeight = 0;
    const rows = hints.length ? hints.map((hint, index) => `${index + 1}. ${hint}`)
      : ['还没有解锁提示。\n短按“提示”获取下一条，长按可随时回看。'];
    for (const text of rows) {
      const lines = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / Math.floor(textWidth / 22))), 0);
      const rowHeight = lines * 30 + 20;
      const label = addLabel(content, 'hint', text, 22, COLOR.text, 0, 1);
      label.horizontalAlign = Label.HorizontalAlign.LEFT;
      label.verticalAlign = Label.VerticalAlign.TOP;
      label.enableWrapText = true; label.lineHeight = 30;
      label.overflow = Label.Overflow.CLAMP;
      label.node.getComponent(UITransform)!.setContentSize(textWidth, rowHeight);
      label.node.setPosition(-textWidth / 2, -usedHeight);
      usedHeight += rowHeight;
    }
    content.getComponent(UITransform)!.setContentSize(panelW - 48, Math.max(viewportH, usedHeight));
    const scroll = viewport.addComponent(ScrollView);
    scroll.content = content; scroll.horizontal = false; scroll.vertical = true;
    scroll.inertia = true;
    makeButton(panel, 'close', '关闭', 140, 42, 0, -panelH / 2 + 38, () => this.close());
  }
}
