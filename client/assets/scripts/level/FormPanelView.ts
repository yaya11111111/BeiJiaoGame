/** 多字段选择表单，使用候选项避免移动端文字输入差异。 */

import { Label, Node, Tween, UITransform, Vec3, tween } from 'cc';

import type { InputSpec } from '../common/LevelTypes';
import { clearChildren, ButtonGrid, COLOR, addLabel, makeButton, makePanel, uiNode } from './UiKitView';

const PANEL_WIDTH = 960;
const PADDING = 24;
const ROW_HEIGHT = 56;
const ROW_GAP = 12;
/** 标签列宽。5 个汉字（「饮品补助券」）按 26px 要 130px，留一点余量 */
const LABEL_WIDTH = 200;
const LABEL_GAP = 16;
const SUBMIT_HEIGHT = 52;

export class FormPanelView {
  readonly node: Node;

  private readonly body: Node;
  private readonly onSubmit: (values: Record<string, string>) => void;
  private readonly onIncomplete: () => void;

  private fields: { label: string; options: string[] }[] = [];
  /** 每个空当前选了什么。键就是空的名字 */
  private chosen: Record<string, string> = {};

  constructor(
    parent: Node,
    onSubmit: (values: Record<string, string>) => void,
    onIncomplete: () => void,
  ) {
    this.onSubmit = onSubmit;
    this.onIncomplete = onIncomplete;

    this.node = uiNode('formPanel', parent, PANEL_WIDTH, ROW_HEIGHT, 0.5, 0.5);
    // 面板拦截触摸事件，避免点击字段间的空白区域时触发下层关闭逻辑。
    // 仅点击面板外部区域时关闭表单。
    this.node.on(Node.EventType.TOUCH_END, () => {}, this);
    // 内容每帧重建，所以单独放一层，重建时只清这一层
    this.body = uiNode('body', this.node, PANEL_WIDTH, ROW_HEIGHT, 0.5, 0.5);
  }

  /** 换关卡时重新配置表单。会清掉已选内容 */
  applySpec(spec: InputSpec): void {
    this.stopFeedback();
    this.fields = spec.fields;
    this.chosen = {};
    this.render();
    // 显隐不在这里定：面板默认关着，由 LevelView 决定什么时候弹出来
  }

  reset(): void {
    this.stopFeedback();
    this.chosen = {};
    this.render();
  }

  setVisible(visible: boolean): void {
    if (!visible) this.stopFeedback();
    this.node.active = visible;
  }

  /** 只移动内容层，保留表单选项及外层按屏幕布局的缩放、位置。 */
  shake(): void {
    this.stopFeedback();
    if (!this.node.active) return;
    tween(this.body)
      .to(0.04, { position: new Vec3(-6, 0, 0) })
      .to(0.05, { position: new Vec3(6, 0, 0) })
      .to(0.05, { position: new Vec3(-4, 0, 0) })
      .to(0.05, { position: new Vec3(4, 0, 0) })
      .to(0.06, { position: new Vec3() }).start();
  }

  stopFeedback(): void {
    Tween.stopAllByTarget(this.body);
    if (this.body.isValid) this.body.setPosition(0, 0, 0);
  }

  private render(): void {
    clearChildren(this.body);

    if (this.fields.length === 0) return;

    const heights = this.fields.map(field => {
      const rows = Math.max(1, Math.ceil(field.options.length / 8));
      return Math.max(ROW_HEIGHT, rows * (ROW_HEIGHT - 10) + (rows - 1) * 8);
    });
    const bodyHeight = heights.reduce((sum, h) => sum + h, 0) + (this.fields.length - 1) * ROW_GAP;
    const panelHeight = PADDING * 2 + bodyHeight + ROW_GAP + SUBMIT_HEIGHT;

    // 外层容器要跟着字段数量变高，点击范围才对
    this.node.getComponent(UITransform)!.setContentSize(PANEL_WIDTH, panelHeight);

    this.body.getComponent(UITransform)!.setContentSize(PANEL_WIDTH, panelHeight);
    makePanel(this.body, 'bg', PANEL_WIDTH, panelHeight);

    let rowTop = panelHeight / 2 - PADDING;
    this.fields.forEach((field, index) => {
      const y = rowTop - heights[index] / 2;
      rowTop -= heights[index] + ROW_GAP;

      // 锚点必须是 0.5：下面那个位置是「标签列的正中」。用 0（左对齐）的话
      // 文字会从这个点往右排，4 个汉字直接压进右边的选项按钮里（第 3 关实测）
      const label = addLabel(this.body, `label_${index}`, field.label, 24, COLOR.text, 0.5, 0.5);
      label.node.setPosition(-PANEL_WIDTH / 2 + PADDING + LABEL_WIDTH / 2, y, 0);

      label.node.getComponent(UITransform)!.setContentSize(LABEL_WIDTH, heights[index]);
      label.overflow = Label.Overflow.SHRINK;
      const optionsLeft = -PANEL_WIDTH / 2 + PADDING + LABEL_WIDTH + LABEL_GAP;
      const optionsWidth = PANEL_WIDTH - PADDING * 2 - LABEL_WIDTH - LABEL_GAP;
      const count = field.options.length;
      const cols = Math.max(1, Math.min(8, count));
      const gap = 8;
      const buttonW = count > 0 ? (optionsWidth - (cols - 1) * gap) / cols : optionsWidth;

      const grid = new ButtonGrid(
        this.body,
        `options_${index}`,
        cols,
        buttonW,
        ROW_HEIGHT - 10,
        gap,
        gap,
        (value) => this.pick(field.label, value),
      );
      grid.render(
        field.options.map((option) => ({
          text: option,
          key: option,
          highlighted: this.chosen[field.label] === option,
        })),
      );
      // 单选一行，网格左对齐摆到标签右边
      grid.node.setPosition(optionsLeft + optionsWidth / 2, y, 0);
    });

    const allChosen = this.fields.every((field) => this.chosen[field.label] !== undefined);
    const submitY = -panelHeight / 2 + PADDING + SUBMIT_HEIGHT / 2;
    makeButton(
      this.body,
      'submit',
      allChosen ? '提交' : `还差 ${this.fields.length - Object.keys(this.chosen).length} 项`,
      200,
      SUBMIT_HEIGHT,
      0,
      submitY,
      () => this.submit(),
      allChosen,
    );
  }

  private pick(label: string, value: string): void {
    this.chosen[label] = value;
    this.render();
  }

  private submit(): void {
    const allChosen = this.fields.every((field) => this.chosen[field.label] !== undefined);
    if (!allChosen) {
      this.onIncomplete();
      return;
    }
    // 传递状态副本，避免调用方修改面板内部状态。
    const values: Record<string, string> = {};
    for (const field of this.fields) values[field.label] = this.chosen[field.label];
    this.onSubmit(values);
  }

}
