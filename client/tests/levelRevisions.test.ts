import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLevelConfig } from '../assets/scripts/common/LevelConfig';
import { LevelRuntime } from '../assets/scripts/level/LevelRuntime';
import { collectL06, installL07 } from './exploreL06';

const load = (id: string) => parseLevelConfig(JSON.parse(readFileSync(new URL(`../assets/resources/configs/level.${id}.json`, import.meta.url), 'utf8')));

describe('机械楼探索改造', () => {
  it('拆前取得的散板在放置、读档后不能通过拆后热点再次领取', () => {
    const config = load('06'); const r = new LevelRuntime(config, { mode: 'solo' });
    collectL06(r);
    expect(r.useItem('hs_a_slot_bm','board_recovery').ok).toBe(true);
    const restored = new LevelRuntime(config, { mode: 'solo', restore: r.getSnapshot() });
    restored.switchView('B'); restored.goToScene('trial');
    expect(restored.getCurrentScene()).toBe('trial_removed');
    expect(restored.click('hs_b_removed_recovery')).toMatchObject({ok:false,reason:'already-done'});
    expect(restored.getInventory().some(item=>item.itemId==='board_recovery')).toBe(false);
  });

  it('先观察试摆架，不能徒手拆；拿工具后可先拆架再取全部散板', () => {
    const r = new LevelRuntime(load('06'), {mode:'solo',initialView:'B'});
    for (const id of ['hs_b_corridor','hs_b_corridor_trial','hs_b_trial_rack']) expect(r.click(id).ok).toBe(true);
    expect(r.click('hs_b_rack_unscrew').ok).toBe(false);
    expect(r.getCurrentScene()).toBe('trial_detail');
    r.goToScene('corridor'); r.click('hs_b_corridor_prep'); r.click('hs_b_prep_drawer'); r.click('hs_b_take_screwdriver');
    r.goToScene('trial_detail'); r.selectItem('screwdriver'); expect(r.click('hs_b_rack_unscrew').ok).toBe(true);
    for (const id of ['hs_b_removed_route','hs_b_removed_station','hs_b_removed_recovery','hs_b_removed_full']) expect(r.click(id).ok,id).toBe(true);
    expect(r.getInventory().filter(item=>item.itemId.startsWith('board_'))).toHaveLength(4);
    expect(r.getInventory().some(item=>item.itemId==='screwdriver')).toBe(true);
  });

  it('旧版拉墙后的存档可直接由 B 继续领取档案，旧散板拾取记录保留',()=>{
    const r=new LevelRuntime(load('06'),{mode:'solo',restore:{inventory:[],revealed:[],doneHotspots:['hs_a_board_full','hs_a_wall_open'],wrongCount:0,stage:'open',views:{A:'open',B:null}}});
    r.switchView('B');expect(r.click('hs_b_archive').ok).toBe(true);expect(r.getCurrentScene()).toBe('open');
    r.goToScene('trial_removed');expect(r.click('hs_b_removed_full')).toMatchObject({ok:false,reason:'already-done'});
  });

  it('双端协作可完整通关；开盖同步给 A，重复回放不会补发散板或奖励', () => {
    const config=load('06'); const a=new LevelRuntime(config,{mode:'duo',initialView:'A'}); const b=new LevelRuntime(config,{mode:'duo',initialView:'B'});
    const events: any[]=[];
    a.on('sync:out',e=>{events.push(e);b.applyRemote(e);}); b.on('sync:out',e=>{events.push(e);a.applyRemote(e);});
    collectL06(b);
    for (const [slot,item] of [['tl','comic'],['tm','site'],['tr','route'],['bl','full'],['bm','recovery'],['br','station']]) expect(a.useItem('hs_a_slot_'+slot,'board_'+item).ok).toBe(true);
    expect(b.click('hs_b_archive').ok).toBe(false);
    a.click('hs_a_wall'); a.click('hs_a_wall_open');
    b.goToScene('hall'); expect(b.click('hs_b_archive').ok).toBe(true);
    b.selectItem(null);b.selectItem('screwdriver');expect(b.click('hs_b_hatch').ok).toBe(true);
    expect(a.getCurrentScene()).toBe('open');
    expect(a.click('hs_b_draft').ok).toBe(false);
    expect(b.click('hs_b_card06').ok).toBe(false);
    b.click('hs_b_draft');expect(b.click('hs_b_card06').ok).toBe(false);
    b.click('hs_b_fragment_02');expect(b.click('hs_b_card06').ok).toBe(true);
    expect(a.getStatus()).toBe('success');expect(b.getStatus()).toBe('success');
    const inventory=a.getInventory();for(const e of events)a.applyRemote(e);expect(a.getInventory()).toEqual(inventory);
    expect(b.getReview().unlockedNodeIds).toContain('node_train_model');
  });
});

describe('八教车厢探索',()=>{
  it.each([true,false])('操作轴安装与图书馆联锁先后独立：先安装=%s',early=>{
    const r=new LevelRuntime(load('07'),{mode:'solo'});
    expect(r.commandTrain('toggleC')).toBe(false);
    if(early){installL07(r);expect(r.commandTrain('toggleC')).toBe(false);}
    r.commandTrain('run');r.tick(30);r.commandTrain('toggleA');r.commandTrain('run');r.tick(30);
    if(!early){
      expect(r.commandTrain('toggleC')).toBe(false);
      r.switchView('B');r.click('hs_b_enter_train');r.click('hs_b_notebook');
      expect(r.getState().assetKey).toBe('bg/L07_B_page1');r.click('hs_b_page_next');expect(r.getState().assetKey).toBe('bg/L07_B_page2');
      r.goToScene('train1');r.click('hs_b_next_carriage');r.click('hs_b_take_shaft');expect(r.getCurrentScene()).toBe('train2_taken');expect(r.getState().assetKey).toBe('bg/L07_B_train2_taken');expect(r.getState().lastLine).toBeNull();expect(r.click('hs_b_take_shaft').ok).toBe(false);r.switchView('A');
      expect(r.commandTrain('toggleC')).toBe(false); // 仅拾取不算安装
      r.switchView('B');r.goToScene('general');r.selectItem('c_shaft');expect(r.click('hs_b_install_shaft').ok).toBe(true);r.switchView('A');
    }
    const restored=new LevelRuntime(load('07'),{mode:'solo',restore:r.getSnapshot()});
    expect(restored.getTrainModel()).toMatchObject({phase:'round2b',shaftInstalled:true,b:true});
    expect(restored.commandTrain('toggleC')).toBe(true);restored.commandTrain('run');restored.tick(30);
    restored.commandTrain('formal');restored.commandTrain('run');restored.tick(30);expect(restored.getStatus()).toBe('success');
  });
});

it.each([['06','B','hall','hs_b_train_egg'],['08','A','main','hs_a_stands_egg'],['09','B','main','hs_b_binders_egg']] as const)('L%s 彩蛋首次记数、可重复查看、各玩家独立', (id,view,scene,node)=>{
  const config=load(id);const r=new LevelRuntime(config,{mode:'solo',initialView:view});r.goToScene(scene);
  const found: string[]=[];r.on('egg:found',e=>found.push(e.eggId));const before=r.getInventory();
  expect(r.click(node).ok).toBe(true);expect(r.click(node).ok).toBe(true);expect(found).toHaveLength(1);expect(r.getInventory()).toEqual(before);
  const other=new LevelRuntime(config,{mode:'duo',initialView:view});expect(other.getActiveEggIds()).toEqual([]);
});
