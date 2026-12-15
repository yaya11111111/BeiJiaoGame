/** 特写图查看器：点击关闭并拦截下层操作；通过外部 loader 复用图片缓存。 */

import { Color, Graphics, Mask, Node, Sprite, Tween, UIOpacity, UITransform, Vec3, tween, view } from 'cc';

import { fitContain } from '../common/Coord';
import { clearChildren, COLOR, addLabel, uiNode } from './UiKitView';
import type { SpriteFrame } from 'cc';
import type { DetailAnimation } from '../common/LevelTypes';

/** 图片占屏幕尺寸的最大比例，预留边距以明确图片边界。 */
const MAX_AREA_RATIO = 0.8;
/** 「点击任意处关闭」那行提示离屏幕底边的距离 */
const CLOSE_MARGIN_BOTTOM = 44;

export type FrameLoader = (assetKey: string, onDone: (frame: SpriteFrame | null) => void) => void;

export class DetailPopupView {
  readonly node: Node;

  private readonly body: Node;

  /** 请求版本号，关闭或重新打开时递增，避免过期图片覆盖当前内容。 */
  private requestId = 0;
  private image: Node | null = null;
  private upgradeSweep: Node | null = null;

  constructor(parent: Node, private readonly loadFrame: FrameLoader) {
    this.node = uiNode('detailPopup', parent, 10, 10, 0.5, 0.5);
    this.body = uiNode('body', this.node, 10, 10, 0.5, 0.5);
    this.node.active = false;
  }

  isOpen(): boolean {
    return this.node.active;
  }

  /** 展示特写图；资源缺失时跳过，不阻塞热点的其他反馈。 */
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
      this.render(frame, animation, crop, onShown, !!animation && /^details\/L08_A_baton_(assembled|route_state|direction_state|magnet_state)$/.test(assetKey));
    });
  }

  close(): void {
    this.requestId += 1;
    if (this.image?.isValid) {
      Tween.stopAllByTarget(this.image);
      const opacity = this.image.getComponent(UIOpacity);
      if (opacity) Tween.stopAllByTarget(opacity);
    }
    if (this.upgradeSweep?.isValid) {
      Tween.stopAllByTarget(this.upgradeSweep);
      this.upgradeSweep.removeFromParent(); this.upgradeSweep.destroy();
    }
    this.upgradeSweep = null;
    this.image = null;
    if (this.node.isValid) this.node.active = false;
    if (this.body.isValid) clearChildren(this.body);
  }

  private render(frame: SpriteFrame, animation?: DetailAnimation, crop?: [number, number, number, number], onShown?:()=>void, upgrading = false): void {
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
    // 点击任意位置关闭弹窗，包括图片区域。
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
      const duration = upgrading ? 0.55 : rising ? 0.3 : 0.25;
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
      if (upgrading) {
        // 升级反馈绘制在特写图自身之上，不在被弹图遮住的场景底层播放。
        if (!holder.getComponent(Mask)) holder.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        const bandW = Math.max(28, content.w * 0.07);
        const sweep = uiNode('upgradeSweep', holder, bandW, content.h, 0.5, 0.5);
        this.upgradeSweep = sweep;
        const shine = sweep.addComponent(Graphics);
        shine.fillColor = new Color(178, 236, 255, 75);
        shine.rect(-bandW / 2, -content.h / 2, bandW, content.h); shine.fill();
        sweep.setPosition(-content.w / 2 - bandW, 0);
        tween(sweep).delay(0.15).to(0.75, { position: new Vec3(content.w / 2 + bandW, 0, 0) }, { easing: 'quadInOut' })
          .call(() => {
            if (this.upgradeSweep === sweep) this.upgradeSweep = null;
            if (sweep.isValid) { sweep.removeFromParent(); sweep.destroy(); }
          }).start();
      }
    }else onShown?.();
  }

}
