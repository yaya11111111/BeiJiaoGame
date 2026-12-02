/**
 * 关卡界面的共用零件：建节点、写字、做按钮、排按钮格子。
 *
 * 为什么单独拆出来：输入面板（数字键盘、表单）和 LevelView 都要用这些东西，
 * 复制一份的话改一个圆角要改好几处。和 LevelView 一样，本文件 import 了 'cc'，
 * 所以文件名以 View.ts 结尾，被主 typecheck 排除、走 typecheck:view。
 *
 * 这里的所有东西都只用 Graphics + Label + 触摸事件搭 —— 不用 EditBox 之类的
 * 原生输入组件。理由：这样在浏览器预览和真机上表现完全一致，也不用赌某个
 * 组件在微信端的实现差异。
 */

import { Color, Graphics, Label, Layers, Node, Tween, UITransform, sys, tween } from 'cc';

/** 屏幕四边的安全区边距（刘海 / 状态栏 / home 指示条），单位是设计分辨率 */
export interface SafeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** 角落控件离屏幕边（含安全区）的留白 */
export const CORNER_MARGIN = 20;
/** 角落按钮的统一高度，退出 / 重玩 / 提示 都按它排 */
export const CORNER_BUTTON_H = 44;
/** 同一侧上下两个角落按钮之间的间距 */
export const CORNER_GAP = 8;

/**
 * 算屏幕的安全区边距。
 *
 * 为什么需要：横屏手机上，屏幕最上沿是状态栏/刘海、最下沿是 home 指示条 ——
 * 贴边放的 HUD 会被压在里面看不见、或者点不到。
 *
 * 用 Cocos 的 `sys.getSafeAreaRect()`（官方文档里明确说支持微信 / 字节小游戏），
 * **不碰 `wx`** —— 这个模块有个铁律是「只有 CloudInvoker 碰 wx」，
 * 那样才能在 Node 里跑单测、也不用赌基础库差异。
 *
 * 非异形屏会返回和 visibleSize 一样大的矩形（边距全 0）✓。
 * 但为了防某些平台返回值不可靠，这里给边距加了个上限（各自方向的 12%）——
 * 宁可少留一点白，也不能让一个离谱的返回值把整个 HUD 推出屏幕。
 */
export function safeInsets(width: number, height: number): SafeInsets {
  const raw = sys.getSafeAreaRect();
  const cap = (v: number, dim: number) => Math.max(0, Math.min(v, dim * 0.12));
  return {
    top: cap(height - (raw.y + raw.height), height),
    bottom: cap(raw.y, height),
    left: cap(raw.x, width),
    right: cap(width - (raw.x + raw.width), width),
  };
}

/**
 * 右上/左上角那一列按钮的 y 坐标：从屏幕底边往上数第 slot 个。
 *
 * 0 = 最底下那个（退出），1 = 它上面那个（重玩）。退出按钮在挂载层、
 * 重玩在关卡层，两个文件用同一个函数算，位置才对得上。
 */
export function cornerY(height: number, insets: SafeInsets, slot: number): number {
  return -height / 2 + insets.bottom + CORNER_MARGIN + CORNER_BUTTON_H / 2 + slot * (CORNER_BUTTON_H + CORNER_GAP);
}

export const COLOR = {
  placeholderBg: new Color(28, 36, 52, 255),
  placeholderEdge: new Color(96, 128, 176, 255),
  placeholderText: new Color(150, 172, 200, 255),
  hotspotOn: new Color(90, 220, 140, 220),
  hotspotOff: new Color(140, 140, 140, 160),
  hotspotDone: new Color(90, 140, 220, 180),
  barBg: new Color(0, 0, 0, 140),
  panelBg: new Color(18, 24, 38, 235),
  text: new Color(240, 244, 250, 255),
  textDim: new Color(170, 180, 196, 255),
  success: new Color(120, 230, 150, 255),
  failed: new Color(240, 130, 130, 255),
  button: new Color(81, 112, 151, 240),
  buttonRim: new Color(161, 187, 211, 175),
  buttonEdge: new Color(130, 170, 220, 255),
  buttonAlt: new Color(64, 83, 108, 230),
  chosen: new Color(74, 132, 96, 245),
};

const buttonSkins = new WeakMap<Node, { setFill: (fill: Color) => void }>();

/** 让动态按钮（列车道岔、运行状态）换色时仍保留阴影和按压反馈。 */
export function setButtonFill(node: Node, fill: Color): void {
  buttonSkins.get(node)?.setFill(fill);
}

/** 只缩绘制和文字，不缩触摸节点，边缘长按、松手时命中范围保持稳定。 */
function skinButton(node: Node, width: number, height: number, initialFill: Color, circle = false): void {
  const g = node.addComponent(Graphics);
  const text = node.getChildByName('text')!;
  const textPosition = { x: text.position.x, y: text.position.y, z: text.position.z };
  let fill = initialFill;
  const feedback = { press: 0 };
  const paint = () => {
    if (!node.isValid || !text.isValid) return;
    const press = feedback.press;
    const scale = 1 - press * 0.04;
    const w = width * scale, h = height * scale;
    const y = -2 * press;
    const depth = 3 - 2 * press;
    const shape = (offset: number) => {
      if (circle) g.circle(0, y + offset, w / 2);
      else g.roundRect(-w / 2, -h / 2 + y + offset, w, h, 8);
    };
    g.clear();
    // 淡投影与实色底座分开，底座停在下方，表面按下时靠近底座。
    g.fillColor = new Color(32, 48, 68, Math.round(30 - press * 16));
    shape(-depth - 2); g.fill();
    g.fillColor = new Color(Math.round(fill.r * 0.78), Math.round(fill.g * 0.78), Math.round(fill.b * 0.78), fill.a);
    shape(-depth); g.fill();
    g.fillColor = press === 0 ? fill
      : new Color(Math.min(255, fill.r + 18 * press), Math.min(255, fill.g + 18 * press), Math.min(255, fill.b + 18 * press), fill.a);
    shape(0); g.fill();
    g.strokeColor = COLOR.buttonRim; g.lineWidth = 1.5;
    shape(0); g.stroke();
    // 冷色柔光只沿上缘，避免形成醒目的整圈亮边。
    g.strokeColor = new Color(202, 221, 235, Math.round(72 - press * 36)); g.lineWidth = 1.25;
    if (circle) {
      const radius = w / 2 - 3;
      for (let i = 0; i <= 12; i++) {
        const angle = Math.PI * (0.18 + i / 12 * 0.64);
        const x = Math.cos(angle) * radius, top = y + Math.sin(angle) * radius;
        if (i === 0) g.moveTo(x, top); else g.lineTo(x, top);
      }
    } else {
      g.moveTo(-w / 2 + 10, y + h / 2 - 3);
      g.lineTo(w / 2 - 10, y + h / 2 - 3);
    }
    g.stroke();
    text.setScale(scale, scale, 1);
    text.setPosition(textPosition.x, textPosition.y + y, textPosition.z);
  };
  const stop = () => Tween.stopAllByTarget(feedback);
  const reset = () => { stop(); feedback.press = 0; paint(); };
  buttonSkins.set(node, { setFill: (value) => { fill = value; paint(); } });
  node.on(Node.EventType.TOUCH_START, () => { stop(); feedback.press = 1; paint(); }, node);
  node.on(Node.EventType.TOUCH_END, () => {
    stop();
    if (feedback.press === 0) return;
    tween(feedback).to(0.1, { press: 0 }, { easing: 'quadOut', onUpdate: paint }).call(paint).start();
  }, node);
  node.on(Node.EventType.TOUCH_CANCEL, reset, node);
  node.on(Node.EventType.ACTIVE_IN_HIERARCHY_CHANGED, () => { if (!node.activeInHierarchy) reset(); }, node);
  node.on(Node.EventType.NODE_DESTROYED, stop, node);
  paint();
}

/**
 * 新建一个带 UITransform 的 UI 节点。
 * layer 必须设成 UI_2D —— 运行时建的节点默认不在这个层，UI 相机就不渲染它。
 */
export function uiNode(name: string, parent: Node, w: number, h: number, ax: number, ay: number): Node {
  const node = new Node(name);
  node.layer = Layers.Enum.UI_2D;
  const ut = node.addComponent(UITransform);
  ut.setAnchorPoint(ax, ay);
  ut.setContentSize(w, h);
  parent.addChild(node);
  return node;
}

export function addLabel(
  parent: Node,
  name: string,
  text: string,
  fontSize: number,
  color: Color,
  ax: number,
  ay: number,
): Label {
  const node = uiNode(name, parent, 10, fontSize * 1.4, ax, ay);
  const label = node.addComponent(Label);
  label.string = text;
  label.fontSize = fontSize;
  label.lineHeight = fontSize * 1.3;
  label.color = color;
  label.horizontalAlign = Label.HorizontalAlign.CENTER;
  label.verticalAlign = Label.VerticalAlign.CENTER;
  return label;
}

export interface ButtonSpec {
  /** 显示文字 */
  text: string;
  /** 回调时的标识。不填就用 text */
  key?: string;
  /** 需要高亮时用（例如表单里已选中的那一项） */
  highlighted?: boolean;
  /** Explicit size for multiline options with sufficient button height. */
  fontSize?: number;
}

/**
 * 一排/一格子按钮。
 *
 * 按钮的宽高由外面定，格子只负责按列数摆放和转发点击 —— 数字键盘和
 * 表单的选项列表都是它，省得两处各写一遍绘制和命中。
 */
export class ButtonGrid {
  readonly node: Node;
  private readonly buttons: Node[] = [];

  constructor(
    parent: Node,
    name: string,
    private readonly cols: number,
    private readonly buttonW: number,
    private readonly buttonH: number,
    private readonly gapX: number,
    private readonly gapY: number,
    private readonly onPick: (key: string) => void,
  ) {
    // 先按 1 行 1 列建，render() 时再撑到实际需要的大小
    this.node = uiNode(name, parent, buttonW, buttonH, 0.5, 0.5);
  }

  /**
   * 重画。每次都清空重建 —— 按钮数量很少（数字键盘 12 个、选项通常不到 6 个），
   * 重建的开销远小于维护「哪些按钮该复用」的复杂度。
   */
  render(specs: ButtonSpec[]): void {
    for (const button of this.buttons) {
      button.removeFromParent();
      button.destroy();
    }
    this.buttons.length = 0;

    const rows = Math.ceil(specs.length / this.cols);
    const totalW = this.cols * this.buttonW + (this.cols - 1) * this.gapX;
    const totalH = rows * this.buttonH + (rows - 1) * this.gapY;

    const gridUt = this.node.getComponent(UITransform)!;
    gridUt.setContentSize(totalW, totalH);

    specs.forEach((spec, index) => {
      const col = index % this.cols;
      const row = Math.floor(index / this.cols);
      const button = this.makeButton(spec);
      // 网格以中心为原点，第一行在最上面
      button.setPosition(
        -totalW / 2 + this.buttonW / 2 + col * (this.buttonW + this.gapX),
        totalH / 2 - this.buttonH / 2 - row * (this.buttonH + this.gapY),
        0,
      );
      this.buttons.push(button);
    });
  }

  private makeButton(spec: ButtonSpec): Node {
    const node = uiNode('btn', this.node, this.buttonW, this.buttonH, 0.5, 0.5);
    const fill = spec.highlighted ? COLOR.chosen : COLOR.button;

    // 按钮窄的时候把字缩小：中文一个字大约占一个字号宽，
    // 不缩的话长选项（「社团负责人」「辣椒炒肉」）会撑出按钮外面
    const fitFont = Math.floor((this.buttonW - 16) / Math.max(1, spec.text.length));
    const label = addLabel(node, 'text', spec.text, spec.fontSize ?? Math.max(14, Math.min(26, fitFont)), COLOR.text, 0.5, 0.5);
    label.node.getComponent(UITransform)!.setContentSize(this.buttonW - 16, this.buttonH - 8);
    label.enableWrapText = true;
    label.overflow = Label.Overflow.SHRINK;
    skinButton(node, this.buttonW, this.buttonH, fill);
    node.on(Node.EventType.TOUCH_END, () => this.onPick(spec.key ?? spec.text), this);
    return node;
  }

  setVisible(visible: boolean): void {
    this.node.active = visible;
  }
}

/** 一个圆角按钮，点击回调直接挂在节点上 */
export function makeButton(
  parent: Node,
  name: string,
  text: string,
  w: number,
  h: number,
  x: number,
  y: number,
  onClick: () => void,
  highlighted = false,
): Node {
  const node = uiNode(name, parent, w, h, 0.5, 0.5);
  node.setPosition(x, y, 0);

  const label = addLabel(node, 'text', text, 24, COLOR.text, 0.5, 0.5);
  label.node.getComponent(UITransform)!.setContentSize(w - 16, h - 8);
  label.overflow = Label.Overflow.SHRINK;
  skinButton(node, w, h, highlighted ? COLOR.chosen : COLOR.button);
  node.on(Node.EventType.TOUCH_END, onClick, node);
  return node;
}

/**
 * 圆形按钮：一个圆 + 居中的字。矩形按钮用 `makeButton`。
 *
 * 字**折成两行**（「切换视角」→「切换 / 视角」）：四个字排一行会顶到圆边上 ——
 * 圆里能放字的有效宽度只有内接正方形（直径的 0.71 倍），排两行才能用上竖直空间。
 */
export function makeCircleButton(
  parent: Node,
  name: string,
  text: string,
  diameter: number,
  x: number,
  y: number,
  onClick: () => void,
): Node {
  const node = uiNode(name, parent, diameter, diameter, 0.5, 0.5);
  node.setPosition(x, y, 0);

  // 折行：4 个字（这块地方唯一会用的长度）拆成两行，每行 2 个
  const lines = text.length === 4 ? `${text.slice(0, 2)}\n${text.slice(2)}` : text;
  const rows = lines.split('\n').length;
  // 圆里能放字的有效区域是内接正方形，边长 = 0.707 × 直径。
  // 横向：一行 2 个汉字，宽约 2×字号，留 10% 边 → 字号 ≤ 0.707D×0.9 / 2
  // 纵向：行高约 1.3×字号，rows 行 → 字号 ≤ 0.707D×0.9 / (1.3×rows)
  const inner = diameter * 0.707 * 0.9;
  const fontSize = Math.max(13, Math.min(26, Math.floor(Math.min(inner / 2, inner / (1.3 * rows)))));
  addLabel(node, 'text', lines, fontSize, COLOR.text, 0.5, 0.5);
  skinButton(node, diameter, diameter, COLOR.button, true);
  node.on(Node.EventType.TOUCH_END, onClick, node);
  return node;
}

/** 一块带底色的面板，用来托住输入面板的内容。锚点在中心 */
export function makePanel(parent: Node, name: string, width: number, height: number): Node {
  const panel = uiNode(name, parent, width, height, 0.5, 0.5);
  const g = panel.addComponent(Graphics);
  g.fillColor = COLOR.panelBg;
  g.roundRect(-width / 2, -height / 2, width, height, 12);
  g.fill();
  g.strokeColor = COLOR.buttonEdge;
  g.lineWidth = 2;
  g.roundRect(-width / 2, -height / 2, width, height, 12);
  g.stroke();
  return panel;
}
