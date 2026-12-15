/** 短暂彩蛋叠图：不挂触摸监听，资源迟到、离场或重开均不能补播。 */
import { Node, Sprite, UIOpacity, UITransform } from 'cc';
import type { SpriteFrame } from 'cc';
import type { Size } from '../common/Coord';
import { fitContain, mapRectIntoBox } from '../common/Coord';
import type { EggTapAnimationConfig } from '../common/LevelTypes';
import { uiNode } from './UiKitView';
import { EggTapCounter, eggAnimationDuration, sampleEggAnimation } from './EggTapAnimation';

export class TapEggView {
  private counter = new EggTapCounter();
  private owner: string | null = null;
  private generation = 0;
  private busy = false;
  private elapsed = 0;
  private landed = false;
  private config: EggTapAnimationConfig | null = null;
  private nodes: Array<{node: Node; opacity: UIOpacity; size: Size}> = [];
  private original: Size = {width: 1, height: 1};
  private box: Size = {width: 1, height: 1};

  constructor(private parent: Node,
    private load: (key: string, done: (frame: SpriteFrame | null) => void) => void,
    private sound: { prepare: (key: string) => Promise<void>; play: (key: string) => void; stop: () => void },
    private onStarted: (nodeId: string) => void) {}

  tap(nodeId: string, config: EggTapAnimationConfig, nowSec: number, original: Size, box: Size): void {
    if (this.owner !== nodeId) { this.clear(); this.owner = nodeId; }
    if (this.busy || !this.counter.tap(nowSec, config.taps, config.maxGapSec)) return;
    this.busy = true;
    const generation = this.generation;
    const frames = config.sprites.map(sprite => new Promise<SpriteFrame | null>(resolve => this.load(sprite.assetKey, resolve)));
    const soundReady = config.soundKey ? this.sound.prepare(config.soundKey) : Promise.resolve();
    void Promise.all([Promise.all(frames), soundReady]).then(([loaded]) => {
      if (generation !== this.generation || !this.parent.isValid) return;
      if (loaded.some(frame => !frame)) { this.clear(); return; }
      this.config = config; this.elapsed = 0; this.landed = false; this.original = original; this.box = box;
      this.nodes = loaded.map((frame, i) => {
        const node = uiNode(`tapEgg:${nodeId}:${i}`, this.parent, 1, 1, 0.5, 0.5);
        const sprite = node.addComponent(Sprite); sprite.sizeMode = Sprite.SizeMode.CUSTOM; sprite.spriteFrame = frame; sprite.trim = false;
        node.angle = config.sprites[i].angleDeg ?? 0;
        return {node, opacity: node.addComponent(UIOpacity), size: frame!.originalSize};
      });
      this.render(); this.onStarted(nodeId);
    });
  }

  update(dt: number, original: Size, box: Size): void {
    if (!this.config) return;
    if (!Number.isFinite(dt) || dt < 0) return;
    this.original = original; this.box = box; this.elapsed += dt;
    if (this.elapsed >= eggAnimationDuration(this.config.kind)) { this.clear(); return; }
    this.render();
    if (this.config.kind === 'cat' && !this.landed && this.elapsed >= 0.45) {
      this.landed = true;
      if (this.config.soundKey) this.sound.play(this.config.soundKey);
    }
  }

  private render(): void {
    const config = this.config!;
    const poses = sampleEggAnimation(config, this.elapsed);
    this.nodes.forEach(({node, opacity, size}, i) => {
      const rect = config.sprites[i].rect, pose = poses[i];
      const mapped = mapRectIntoBox([rect[0] + pose.dx, rect[1] + pose.dy, rect[2], rect[3]], this.original, this.box);
      const fitted = fitContain(size, {width: mapped.w, height: mapped.h});
      node.getComponent(UITransform)!.setContentSize(fitted.w, fitted.h);
      node.setPosition(mapped.x + mapped.w / 2, mapped.y + mapped.h / 2);
      node.setScale(pose.scale, pose.scale, 1); opacity.opacity = Math.round(pose.opacity * 255);
    });
  }

  clear(): void {
    this.generation++; this.counter.reset(); this.owner = null; this.busy = false; this.config = null; this.landed = false;
    this.sound.stop();
    for (const {node} of this.nodes) if (node.isValid) { node.removeFromParent(); node.destroy(); }
    this.nodes = [];
  }
}
