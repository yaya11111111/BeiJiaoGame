/**
 * 背包面板：单击选择道具，双击查看图标并保持选中；隐藏内部道具。
 * 图标等比显示，面板超过可用高度时滚动，不覆盖提示按钮。
 */

import { Color, Graphics, Label, Mask, Node, Sprite, UITransform } from 'cc';

import { fitContain } from '../common/Coord';
import type { InventoryItem } from './LevelRuntime';
import { clearChildren, COLOR, addLabel, uiNode } from './UiKitView';
import type { SpriteFrame } from 'cc';

/** 和 LevelView 那边同一套「取图 + 缓存」的约定 */
export type FrameLoader = (assetKey: string, onDone: (frame: SpriteFrame | null) => void) => void;

/** 导出面板宽度，供 LevelView 计算位置。 */
export const INVENTORY_PANEL_W = 104;
/** 格子高一些 —— 图标要占大半个格子 */
const SLOT_H = 84;
const GAP = 8;
/** 格子中间那个图标方块的边长。内宽 84，两边各留 8 */
const ICON_BOX = 68;
/**
 * 两次点击间隔小于这个数才算「双击」。300ms 是各平台通用的约定 ——
 * 比这宽会把「点一下、过一会儿再点一下」也吞成双击，比这窄则要手指点得飞快
 */
const DOUBLE_TAP_MS = 300;
/** 底部那行说明的高度 */
const DESC_H = 52;
const PAD = 10;
/**
 * 面板底色：**比通用面板透明**（`COLOR.panelBg` 是 235）。
 * 背包占着左半边，底色太实就把场景挡没了 —— 玩家是来解谜的，不是来看面板的。
 */
const PANEL_BG = new Color(18, 24, 38, 150);

export class InventoryPanelView {
  readonly node: Node;

  private readonly bg: Graphics;
  private readonly viewport: Node;
  private readonly content: Node;
  private readonly desc: Label;

  private open = false;
  /** 拖动滚动的起点（null = 没在拖）。和对话框那套同一个做法 */
  private dragY: number | null = null;
  private scrollY = 0;
  private dragDistance = 0;
  /** 上一次画的内容签名 + 面板高度。一样就跳过重画（见 refresh 里的解释）*/
  private lastSignature = '';
  private lastPanelH = 0;
  /** 双击状态保存在面板上，避免格子重建时丢失时间戳。 */
  private lastTapItemId: string | null = null;
  private lastTapAt = 0;

  constructor(
    parent: Node,
    private readonly onSelect: (itemId: string) => void,
    private readonly loadFrame: FrameLoader,
    /**
     * 双击有图标的道具 → 放大看那张图（外层接成弹特写图）。
     * 不接就只有单击选中，没有这个手势。
     */
    private readonly onInspectIcon: ((iconKey: string, crop?: [number, number, number, number]) => void) | null = null,
  ) {
    this.node = uiNode('inventoryPanel', parent, INVENTORY_PANEL_W, 200, 0.5, 0.5);
    this.bg = this.node.addComponent(Graphics);

    this.viewport = uiNode('viewport', this.node, INVENTORY_PANEL_W - PAD * 2, SLOT_H, 0.5, 0.5);
    // Mask：格子多了要裁掉露出去的部分才能「滚动」
    const mask = this.viewport.addComponent(Mask);
    mask.type = Mask.Type.GRAPHICS_RECT;

    // 内容锚点在**顶边**：格子从上往下排，往下拖就是看后面的
    this.content = uiNode('content', this.viewport, INVENTORY_PANEL_W - PAD * 2, SLOT_H, 0.5, 1);

    this.desc = addLabel(this.node, 'desc', '', 18, COLOR.text, 0.5, 0.5);
    this.desc.enableWrapText = true;
    this.desc.lineHeight = 24;
    // 面板就这么窄，「拼好的新路线图」这种长名字会撑出去 —— 让它自动缩字号
    this.desc.overflow = Label.Overflow.SHRINK;
    this.desc.node.getComponent(UITransform)!.setContentSize(INVENTORY_PANEL_W - PAD * 2, DESC_H);

    // 拖动滚动。面板本身不接监听 —— 免得把「点格子」也吃掉
    this.content.on(Node.EventType.TOUCH_START, (e: { getUILocation(): { y: number } }) => {
      this.dragY = e.getUILocation().y;
      this.dragDistance = 0;
    }, this);
    this.content.on(Node.EventType.TOUCH_MOVE, (e: { getUILocation(): { y: number } }) => {
      if (this.dragY === null) return;
      const y = e.getUILocation().y;
      this.dragDistance += Math.abs(y - this.dragY);
      this.scrollBy(y - this.dragY);
      this.dragY = y;
    }, this);
    const endDrag = () => {
      this.dragY = null;
    };
    this.content.on(Node.EventType.TOUCH_END, endDrag, this);
    this.content.on(Node.EventType.TOUCH_CANCEL, endDrag, this);

    this.node.active = false;
  }

  isOpen(): boolean {
    return this.open;
  }

  openPanel(): void {
    this.open = true;
    this.node.active = true;
    // 每次打开都从头看起；并且把签名作废，逼下一次 refresh 真画一遍
    this.scrollY = 0;
    this.lastSignature = '';
  }

  close(): void {
    this.open = false;
    this.node.active = false;
    this.dragY = null;
  }

  /**
   * 刷新库存与选中状态，返回实际高度供外层定位。
   * maxTotalH 限制总高度，超出部分通过滚动查看；关闭时不重绘。
   */
  refresh(items: InventoryItem[], selectedItemId: string | null, maxTotalH: number): number {
    if (!this.open) return 0;

    // **hidden 的道具不进格子**（第 2 关的「已归位碎片」）
    const visible = items.filter((item) => !item.hidden);

    // 仅在内容、选中态或高度变化时重建，避免每秒刷新打断滚动。
    const signature = `${visible.map((i) => `${i.itemId}:${i.iconKey ?? ''}:${i.faceText ?? ''}`).join(',')}#${selectedItemId ?? ''}#${Math.round(maxTotalH)}`;
    if (signature === this.lastSignature) return this.lastPanelH;
    const rows = Math.max(1, visible.length);
    const contentH = rows * SLOT_H + (rows - 1) * GAP;
    const maxViewH = Math.max(SLOT_H, maxTotalH - PAD * 2 - GAP - DESC_H);
    const viewH = Math.min(contentH, maxViewH);
    const panelH = PAD * 2 + viewH + GAP + DESC_H;

    this.node.getComponent(UITransform)!.setContentSize(INVENTORY_PANEL_W, panelH);
    this.drawBackground(panelH);

    const innerW = INVENTORY_PANEL_W - PAD * 2;
    const viewUt = this.viewport.getComponent(UITransform)!;
    viewUt.setContentSize(innerW, viewH);
    this.viewport.setPosition(0, panelH / 2 - PAD - viewH / 2, 0);

    const contentUt = this.content.getComponent(UITransform)!;
    contentUt.setContentSize(innerW, Math.max(viewH, contentH));

    this.rebuildSlots(visible, selectedItemId, innerW);

    // 说明行只有一句：没选中是「空的」，选中了是那件东西的名字（有说明就补一行）
    const selected = visible.filter((item) => item.itemId === selectedItemId)[0];
    this.desc.string = selected ? selected.desc ?? selected.name : visible.length ? '' : '空的';
    this.desc.node.setPosition(0, -panelH / 2 + PAD + DESC_H / 2, 0);

    // Selection also refreshes the grid; keep the item under the player's finger.
    // Clamp only when an item disappears or the viewport changes.
    this.scrollBy(0);
    this.lastSignature = signature;
    this.lastPanelH = panelH;
    return panelH;
  }

  /** 每次重画都整批重建 —— 格子最多七八个，重建比维护复用简单得多 */
  private rebuildSlots(items: InventoryItem[], selectedItemId: string | null, innerW: number): void {
    clearChildren(this.content);
    if (items.length === 0) return;

    items.forEach((item, index) => {
      const slot = this.makeSlot(item, item.itemId === selectedItemId, innerW);
      // 内容锚点在顶边：第一格的中心在 -SLOT_H/2
      slot.setPosition(0, -SLOT_H / 2 - index * (SLOT_H + GAP), 0);
      this.content.addChild(slot);
    });
  }

  private makeSlot(item: InventoryItem, highlighted: boolean, innerW: number): Node {
    const slot = uiNode('slot', this.content, innerW, SLOT_H, 0.5, 0.5);

    const g = slot.addComponent(Graphics);
    const hw = innerW / 2;
    const hh = SLOT_H / 2;
    g.fillColor = highlighted ? COLOR.chosen : COLOR.button;
    g.roundRect(-hw, -hh, innerW, SLOT_H, 8);
    g.fill();
    g.strokeColor = COLOR.buttonEdge;
    g.lineWidth = 2;
    g.roundRect(-hw, -hh, innerW, SLOT_H, 8);
    g.stroke();

    if (item.iconKey) {
      // 图标异步来。回来时这一格可能已经被重画掉了 —— 用 isValid 挡一下，
      // 避免向已销毁的节点树添加精灵。
      this.loadFrame(item.iconKey, (frame) => {
        if (!frame || !slot.isValid) return;
        // contain：按原图比例撑到最大，**不拉变形**（见文件头第 3 条）。
        // 比格子扁/窄的图，空出来的那圈就是透明的 —— 露的是格子自己的底色，
        // 而不是一块被拉长压扁的图
        const fit = fitContain(
          { width: item.iconRect?.[2] ?? frame.originalSize.width, height: item.iconRect?.[3] ?? frame.originalSize.height },
          { width: ICON_BOX, height: ICON_BOX },
        );
        const box = uiNode('icon', slot, fit.w, fit.h, 0.5, 0.5);
        let image = box;
        if (item.iconRect) {
          const [x, y, w, h] = item.iconRect; const scale = fit.w / w;
          box.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
          image = uiNode('cropImage', box, frame.originalSize.width * scale, frame.originalSize.height * scale, 0, 0);
          image.setPosition(-fit.w / 2 - x * scale, -fit.h / 2 - (frame.originalSize.height - y - h) * scale);
        }
        const sprite = image.addComponent(Sprite);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;
        sprite.spriteFrame = frame;
      });
    } else {
      // **没图才在格子里显示名字** —— 有图的话名字只在选中时出现在下面那行
      // （试玩要求：「已经有图片就不要显示碎片 1，只有点击的时候才有说明」）
      const name = addLabel(slot, 'name', item.faceText ?? item.name, item.faceText ? 42 : 19, COLOR.text, 0.5, 0.5);
      name.node.getComponent(UITransform)!.setContentSize(innerW - 8, SLOT_H - 16);
      name.enableWrapText = true;
      name.overflow = Label.Overflow.SHRINK;
    }

    // `highlighted` 就是「点之前它是不是已经选中」—— 双击那支要用它判断
    // 第一下是不是把选中态切掉了（见 onTapSlot）
    slot.on(Node.EventType.TOUCH_END, () => this.onTapSlot(item, highlighted), this);
    return slot;
  }

  /** 单击切换选中状态；双击查看图片并确保道具保持选中，避免第二次点击将其取消。 */
  private onTapSlot(item: InventoryItem, wasSelected: boolean): void {
    if (this.dragDistance > 6) { this.lastTapItemId = null; return; }
    const now = Date.now();
    const isDoubleTap = this.lastTapItemId === item.itemId && now - this.lastTapAt <= DOUBLE_TAP_MS;
    this.lastTapItemId = item.itemId;
    this.lastTapAt = now;

    if (isDoubleTap && item.iconKey && this.onInspectIcon) {
      // 第一下已经切过一次选中态了，这里补回来 —— 看完图东西得还在手上
      if (!wasSelected) this.onSelect(item.itemId);
      this.onInspectIcon(item.iconKey, item.iconRect);
      return;
    }

    this.onSelect(item.itemId);
  }

  private drawBackground(panelH: number): void {
    const hw = INVENTORY_PANEL_W / 2;
    const hh = panelH / 2;
    this.bg.clear();
    this.bg.fillColor = PANEL_BG;
    this.bg.roundRect(-hw, -hh, INVENTORY_PANEL_W, panelH, 12);
    this.bg.fill();
    this.bg.strokeColor = new Color(COLOR.buttonEdge.r, COLOR.buttonEdge.g, COLOR.buttonEdge.b, 150);
    this.bg.lineWidth = 2;
    this.bg.roundRect(-hw, -hh, INVENTORY_PANEL_W, panelH, 12);
    this.bg.stroke();
  }

  private scrollBy(deltaY: number): void {
    const viewH = this.viewport.getComponent(UITransform)!.height;
    const contentH = this.content.getComponent(UITransform)!.height;
    const max = Math.max(0, contentH - viewH);
    this.scrollY = Math.min(max, Math.max(0, this.scrollY + deltaY));
    this.content.setPosition(0, viewH / 2 + this.scrollY, 0);
  }
}
