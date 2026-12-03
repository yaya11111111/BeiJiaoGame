/**
 * 特写图弹窗：点热点之后弹出一张放大的图，让玩家看清背景图上太小、看不清的物件。
 *
 * **图本身不能互动**，只有关闭 —— 它是个查看器，不是玩法装置。所以这里刻意
 * 不提供手势缩放、拖拽或翻页；配置的入场 Tween 只用于操作反馈。
 *
 * 为什么遮罩自己也挂一个触摸监听：本层是**模态**的，弹窗开着的时候下层
 * 一个热点都不该点得到。Cocos 只把触摸派发给最上面那个注册了监听的节点，
 * 所以遮罩挂上监听就顺手把下层挡掉了 —— 一箭双雕，不用额外的拦截组件。
 * （它同时让「点遮罩关闭」成立。）
 *
 * 图片加载走外面传进来的 loader，不自己复制一份：LevelView 已经有一套
 * 「SpriteFrame 取不到就按 ImageAsset 再取一次 + 缓存」的逻辑，
 * 两份迟早会走岔。同时这也让特写图和背景图共用同一个缓存。
 *
 * 本文件 import 了 'cc'，所以文件名以 View.ts 结尾。
 */

import { Color, Graphics, Mask, Node, Sprite, Tween, UIOpacity, UITransform, Vec3, tween, view } from 'cc';

import { fitContain } from '../common/Coord';
import { COLOR, addLabel, uiNode } from './UiKitView';
import type { SpriteFrame } from 'cc';
import type { DetailAnimation } from '../common/LevelTypes';

/** 图片最多占屏幕的多大一块。留出边距，免得图贴到屏幕边上、看着像被裁了 */
const MAX_AREA_RATIO = 0.8;
/** 「点击任意处关闭」那行提示离屏幕底边的距离 */
const CLOSE_MARGIN_BOTTOM = 44;

export type FrameLoader = (assetKey: string, onDone: (frame: SpriteFrame | null) => void) => void;

export class DetailPopupView {
  readonly node: Node;

  private readonly body: Node;

  /**
   * 图片请求的版本号，关闭或再次打开时递增。
   *
   * 图是异步来的，玩家点得快就可能连着点两个热点：前一张图回来的时候
   * 后一张已经在路上了，照画下去就会把后一张盖成前一张。
   * 和 LevelView.renderView 挡切视角竞态是同一招。
   */
  private requestId = 0;
  private image: Node | null = null;

  constructor(parent: Node, private readonly loadFrame: FrameLoader) {
    this.node = uiNode('detailPopup', parent, 10, 10, 0.5, 0.5);
    this.body = uiNode('body', this.node, 10, 10, 0.5, 0.5);
    this.node.active = false;
  }

  isOpen(): boolean {
    return this.node.active;
  }

  /**
   * 弹出某个 key 的特写图。
   *
   * 图找不到时**不弹**，只打日志 —— A/B 漏交一张图不该让玩家卡住：
   * 点这个热点的其他反馈（文字、道具面板）照常发生。
   */
  open(assetKey: string, animation?: DetailAnimation, crop?: [number, number, number, number], onShown?:()=>void): void {
    this.close();
    const request = this.requestId;

    this.loadFrame(assetKey, (frame) => {
      // 加载期间又点了别的热点，这次回调已经过期
      if (this.requestId !== request || !this.node.isValid) return;

      if (!frame) {
        console.warn(
          `[DetailPopup] 找不到特写图 ${assetKey}，这次不弹。` +
            'A/B 把图按这个 key 命名放进 assets/levels/details/ 下即可。',
        );
        return;
      }
      this.render(frame, animation, crop, onShown);
    });
  }

  close(): void {
    this.requestId += 1;
    if (this.image?.isValid) {
      Tween.stopAllByTarget(this.image);
      const opacity = this.image.getComponent(UIOpacity);
      if (opacity) Tween.stopAllByTarget(opacity);
    }
    this.image = null;
    if (this.node.isValid) this.node.active = false;
    this.clearBody();
  }

  private render(frame: SpriteFrame, animation?: DetailAnimation, crop?: [number, number, number, number], onShown?:()=>void): void {
    const screen = view.getVisibleSize();
    // 先抬到最上层：HUD、数字键盘、道具面板都是 this.node 的兄弟节点，
    // 弹窗是模态的，必须在它们上面（退出按钮在桥接层，那个另说）
    this.node.setSiblingIndex(this.node.parent!.children.length - 1);

    const ut = this.node.getComponent(UITransform)!;
    ut.setContentSize(screen.width, screen.height);

    const area = {
      width: screen.width * MAX_AREA_RATIO,
      height: screen.height * MAX_AREA_RATIO,
    };
    // contain：整张图都看得见。**这里允许放大** —— 特写图存在的意义就是放大，
    // 所以不能用「超过原尺寸就不放大」那种夹法
    const content = fitContain(
      { width: crop?.[2] ?? frame.originalSize.width, height: crop?.[3] ?? frame.originalSize.height },
      area,
    );

    const bodyUt = this.body.getComponent(UITransform)!;
    bodyUt.setContentSize(screen.width, screen.height);

    const backdrop = uiNode('backdrop', this.body, screen.width, screen.height, 0.5, 0.5);
    const g = backdrop.addComponent(Graphics);
    g.fillColor = new Color(0, 0, 0, 205);
    g.rect(-screen.width / 2, -screen.height / 2, screen.width, screen.height);
    g.fill();
    // 点哪儿都关（包括点图片本身——它没有别的用处）
    backdrop.on(Node.EventType.TOUCH_END, () => this.close(), this);

    const holder = uiNode('image', this.body, content.w, content.h, 0.5, 0.5);
    this.image = holder;
    let image = holder;
    if (crop) {
      const [x, y, w, h] = crop; const scale = content.w / w;
      holder.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
      image = uiNode('cropImage', holder, frame.originalSize.width * scale, frame.originalSize.height * scale, 0, 0);
      image.setPosition(-content.w / 2 - x * scale, -content.h / 2 - (frame.originalSize.height - y - h) * scale);
    }
    const sprite = image.addComponent(Sprite);
    sprite.sizeMode = Sprite.SizeMode.CUSTOM;
    sprite.spriteFrame = frame;

    // 关闭方式就只有「点任意处」这一个（监听挂在下面的 backdrop 上）。
    // 不再摆「关闭」按钮 —— 提示文字已经写了「点击任意处关闭」，再放一个按钮
    // 等于给了两个入口，而且按钮还压着图的下缘。
    addLabel(this.body, 'hint', '点击任意处关闭', 20, COLOR.textDim, 0.5, 0.5)
      .node.setPosition(0, -screen.height / 2 + CLOSE_MARGIN_BOTTOM, 0);

    this.node.active = true;
    if (animation) {
      const opacity = holder.addComponent(UIOpacity);
      opacity.opacity = 0;
      const rising = animation === 'rise';
      const zooming = animation === 'zoom';
      const startScale = rising ? 0.97 : zooming ? 0.72 : 0.92;
      holder.setScale(startScale, startScale, 1);
      holder.setPosition(0, rising ? -16 : 0, 0);
      const duration = rising ? 0.3 : 0.25;
      if (zooming) {
        // 先快速显出书脊，再用足够可见的幅度放大，末尾轻微回落。
        tween(holder).to(0.38, { scale: new Vec3(1.04, 1.04, 1) }, { easing: 'quadOut' })
          .to(0.12, { scale: new Vec3(1, 1, 1) }, { easing: 'quadInOut' }).start();
      } else {
        tween(holder).to(duration, { scale: new Vec3(1, 1, 1), position: new Vec3() }, { easing: 'backOut' }).start();
      }
      const request=this.requestId;
      tween(opacity).to(zooming ? 0.18 : duration, { opacity: 255 }, { easing: 'quadOut' })
        .call(()=>{if(this.requestId===request&&this.node.active&&holder.isValid)onShown?.();}).start();
    }else onShown?.();
  }

  private clearBody(): void {
    // Cocos 销毁父节点时，子节点会先于 LevelView.onDestroy 被销毁。
    if (!this.body.isValid) return;
    // 先摘再销毁：destroy() 帧末才生效，只调它的话当帧还查得到旧节点
    for (const child of this.body.children.slice()) {
      child.removeFromParent();
      child.destroy();
    }
  }
}
