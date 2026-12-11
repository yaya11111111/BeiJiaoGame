/** 现场固定选项面板；文字供玩家查看，key 供运行时判定，不标明正确项。 */

import { Node, UITransform } from 'cc';

import { clearChildren, ButtonGrid, COLOR, addLabel, makeButton, makePanel, uiNode } from './UiKitView';

const PANEL_WIDTH = 620;
const PADDING = 24;
const HINT_HEIGHT = 40;
const BUTTON_H = 56;
const GAP = 12;
const CANCEL_HEIGHT = 48;

/** 按选项数量布局：单项一列，2–4 项两列，更多三列。 */
function columnsFor(count: number): number {
  return count <= 1 ? 1 : count <= 4 ? 2 : 3;
}

export class UsePanelView {
  readonly node: Node;

  private readonly body: Node;
  private readonly onPick: (itemId: string) => void;
  private readonly onCancel: () => void;

  constructor(parent: Node, onPick: (itemId: string) => void, onCancel: () => void) {
    this.onPick = onPick;
    this.onCancel = onCancel;
    this.node = uiNode('usePanel', parent, PANEL_WIDTH, BUTTON_H, 0.5, 0.5);
    this.body = uiNode('body', this.node, PANEL_WIDTH, BUTTON_H, 0.5, 0.5);
    this.node.active = false;
  }

  /** text 为显示文字，key 为提交值，例如名称与道具 ID；两者分别传入。 */
  open(hint: string, options: { text: string; key: string }[]): void {
    this.node.active = true;
    this.render(hint, options);
  }

  close(): void {
    this.node.active = false;
    clearChildren(this.body);
  }

  private render(hint: string, options: { text: string; key: string }[]): void {
    clearChildren(this.body);

    const longOptions = options.some(option => option.text.length > 24);
    const panelWidth = longOptions ? 960 : PANEL_WIDTH;
    const buttonH = longOptions ? 112 : BUTTON_H;
    const cols = columnsFor(options.length);
    // 按钮宽度按列数算，不然 3 列会撑出面板外面
    const buttonW = (panelWidth - PADDING * 2 - (cols - 1) * GAP) / cols;
    const rows = Math.max(1, Math.ceil(options.length / cols));
    const gridH = rows * buttonH + (rows - 1) * GAP;
    const panelH = PADDING * 2 + HINT_HEIGHT + GAP + gridH + GAP + CANCEL_HEIGHT;

    this.node.getComponent(UITransform)!.setContentSize(panelWidth, panelH);
    this.body.getComponent(UITransform)!.setContentSize(panelWidth, panelH);
    makePanel(this.body, 'bg', panelWidth, panelH);

    const hintLabel = addLabel(this.body, 'hint', hint, 24, COLOR.text, 0.5, 0.5);
    hintLabel.node.setPosition(0, panelH / 2 - PADDING - HINT_HEIGHT / 2, 0);

    const grid = new ButtonGrid(
      this.body,
      'items',
      cols,
      buttonW,
      buttonH,
      GAP,
      GAP,
      // 空背包时那个占位按钮的 key 是空串，别把它当道具交上去
      (key) => {
        if (key) this.onPick(key);
      },
    );
    grid.render(
      options.length > 0
        ? options.map((option) => ({ text: option.text, key: option.key, ...(longOptions ? { fontSize: 26 } : {}) }))
        : [{ text: '没有可用的东西', key: '', highlighted: false }],
    );
    grid.node.setPosition(
      0,
      panelH / 2 - PADDING - HINT_HEIGHT - GAP - gridH / 2,
      0,
    );

    makeButton(
      this.body,
      'cancel',
      '算了',
      160,
      CANCEL_HEIGHT,
      0,
      -panelH / 2 + PADDING + CANCEL_HEIGHT / 2,
      () => this.onCancel(),
    );
  }

}
