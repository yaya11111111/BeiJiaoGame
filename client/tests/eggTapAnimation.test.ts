import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLevelConfig } from '../assets/scripts/common/LevelConfig';
import { LevelRuntime } from '../assets/scripts/level/LevelRuntime';
import { EggTapCounter, sampleEggAnimation, eggAnimationDuration } from '../assets/scripts/level/EggTapAnimation';
const config = (n: string) => parseLevelConfig(JSON.parse(readFileSync(new URL(`../assets/resources/configs/level.${n}.json`,import.meta.url),'utf8')));

describe('连点彩蛋计数与时间轴',()=>{
  it('建筑三击：间隔恰好一秒有效，超时重计，触发后不沿用旧点击',()=>{
    const c=new EggTapCounter();expect(c.tap(0,3,1)).toBe(false);expect(c.tap(1,3,1)).toBe(false);expect(c.tap(2,3,1)).toBe(true);
    expect(c.tap(3,3,1)).toBe(false);expect(c.tap(4.01,3,1)).toBe(false);expect(c.tap(4.5,3,1)).toBe(false);expect(c.tap(5,3,1)).toBe(true);
    c.reset();expect(c.tap(5.1,3,1)).toBe(false);
  });
  it('帽子先落下，三颗星依次出现并先淡出，2.2秒恢复空景',()=>{
    const a=config('07').eggs![0].tapAnimation!;
    expect(sampleEggAnimation(a,0)[0]).toMatchObject({dy:-41,opacity:0});
    const landed=sampleEggAnimation(a,.35);expect(landed[0].dy).toBeCloseTo(0);expect(landed[0].opacity).toBe(1);expect(landed.slice(1).every(p=>p.opacity===0)).toBe(true);
    const staggered=sampleEggAnimation(a,.42);expect(staggered[1].opacity).toBeGreaterThan(0);expect(staggered[2].opacity).toBe(0);
    expect(sampleEggAnimation(a,1.6).slice(1).every(p=>p.opacity===0)).toBe(true);expect(sampleEggAnimation(a,1.6)[0].opacity).toBe(1);
    expect(sampleEggAnimation(a,eggAnimationDuration(a.kind)).every(p=>p.opacity<1e-10)).toBe(true);
  });
  it('小猫按双击规则；落地两姿态脚底中心对齐，坐姿两秒后淡出',()=>{
    const a=config('10').eggs![0].tapAnimation!;expect(a.taps).toBe(2);const c=new EggTapCounter();expect(c.tap(0,2,1)).toBe(false);expect(c.tap(.2,2,1)).toBe(true);
    const poses=sampleEggAnimation(a,.45);expect(poses[0].opacity).toBe(0);expect(poses[1].opacity).toBe(1);
    const [jump,sit]=a.sprites.map(s=>s.rect);
    expect(jump[0]+jump[2]/2+poses[0].dx).toBeCloseTo(sit[0]+sit[2]/2);
    expect(jump[1]+jump[3]+poses[0].dy).toBeCloseTo(sit[1]+sit[3]);
    expect(sampleEggAnimation(a,2.4)[1].opacity).toBe(1);expect(sampleEggAnimation(a,2.6)[1].opacity).toBeLessThan(1);
    expect(sampleEggAnimation(a,2.8)[1].opacity).toBeCloseTo(0);
  });
  it.each([['07','page2','hs_b_graduation_egg'],['10','office','hs_b_cat_egg']])('L%s 普通单击不记发现，动画实际开始才记录，重复动画不重复计数',(n,scene,node)=>{
    const r=new LevelRuntime(config(n),{mode:'solo',initialView:'B'});r.goToScene(scene);const events:any[]=[];r.on('egg:found',e=>events.push(e));const inventory=r.getInventory();
    expect(r.click(node).ok).toBe(true);expect(events).toHaveLength(0);expect(r.triggerEgg(node)).toBe(true);expect(r.triggerEgg(node)).toBe(false);
    expect(events).toHaveLength(1);expect(r.getInventory()).toEqual(inventory);
    const restored=new LevelRuntime(config(n),{mode:'solo',initialView:'B',restore:r.getSnapshot()});expect(restored.getActiveEggIds()).toEqual(r.getActiveEggIds());
  });
  it('其他场景和视角不能绕过热点记发现；非法动画配置在加载时拒绝',()=>{
    const c=config('07');const r=new LevelRuntime(c,{mode:'solo'});expect(r.triggerEgg('hs_b_graduation_egg')).toBe(false);
    r.switchView('B');expect(r.triggerEgg('hs_b_graduation_egg')).toBe(false);
    const raw=JSON.parse(readFileSync(new URL('../assets/resources/configs/level.07.json',import.meta.url),'utf8'));raw.eggs[0].tapAnimation.taps=0;expect(()=>parseLevelConfig(raw)).toThrow(/taps/);
  });
});
