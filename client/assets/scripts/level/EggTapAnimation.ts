import type { EggTapAnimationConfig } from '../common/LevelTypes';

/** 连点只按有效热点计数，离开场景或开始播放时清零。 */
export class EggTapCounter {
  private count = 0;
  private last: number | null = null;
  reset(): void { this.count = 0; this.last = null; }
  tap(nowSec: number, taps: number, maxGapSec: number): boolean {
    if (!Number.isFinite(nowSec)) return false;
    if (this.last === null || nowSec < this.last || nowSec - this.last > maxGapSec) this.count = 0;
    this.last = nowSec;
    if (++this.count < taps) return false;
    this.reset(); return true;
  }
}

export interface EggSpritePose { dx: number; dy: number; scale: number; opacity: number }
const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const eggAnimationDuration = (kind: EggTapAnimationConfig['kind']): number => kind === 'graduation' ? 2.2 : 2.8;

/** 原图坐标下的位置偏移，供任意画幅共用同一条时间轴。 */
export function sampleEggAnimation(config: EggTapAnimationConfig, seconds: number): EggSpritePose[] {
  if (config.kind === 'graduation') {
    const fall = 1 - Math.pow(1 - clamp(seconds / 0.35), 2);
    return config.sprites.map((sprite, i) => {
      if (i === 0) return { dx: 0, dy: -sprite.rect[3] / 2 * (1 - fall), scale: 1,
        opacity: clamp(seconds / 0.15) * (1 - clamp((seconds - 1.8) / 0.4)) };
      const start = 0.35 + (i - 1) * 0.08;
      const growth = clamp((seconds - start) / 0.2);
      return { dx: 0, dy: 0, scale: 0.6 + 0.4 * growth,
        opacity: clamp((seconds - start) / 0.12) * (1 - clamp((seconds - 1.0 - (i - 1) * 0.08) / 0.4)) };
    });
  }
  const jump = config.sprites[0].rect, sit = config.sprites[1].rect;
  const p = clamp(seconds / 0.45);
  // 两个姿态以脚底中心对齐，避免按图片左上角切换导致落地瞬移。
  const dx = sit[0] + sit[2] / 2 - (jump[0] + jump[2] / 2);
  const dy = sit[1] + sit[3] - (jump[1] + jump[3]);
  return [
    { dx: dx * p, dy: dy * p - 60 * Math.sin(Math.PI * p), scale: 1,
      opacity: seconds < 0.45 ? clamp(seconds / 0.08) : 0 },
    { dx: 0, dy: 0, scale: 1,
      opacity: seconds < 0.45 ? 0 : 1 - clamp((seconds - 2.45) / 0.35) },
  ];
}
