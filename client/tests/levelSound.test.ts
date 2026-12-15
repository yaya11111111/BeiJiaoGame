import { collectL06 } from './exploreL06';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe,it,expect } from 'vitest';
import { LevelRuntime } from '../assets/scripts/level/LevelRuntime';
import { LevelSound } from '../assets/scripts/level/LevelSound';
import { parseLevelConfig } from '../assets/scripts/common/LevelConfig';
const here=dirname(fileURLToPath(import.meta.url));
const config=(n:number)=>parseLevelConfig(JSON.parse(readFileSync(resolve(here,`../assets/resources/configs/level.${String(n).padStart(2,'0')}.json`),'utf8')));
function setup(n:number){const c=config(n);const keys:string[]=[];const sound=new LevelSound(c,cues=>keys.push(...cues.map(c=>c.key)));return {c,keys,sound};}
describe('A 的关键音效触发',()=>{
 it('第六关六张展板实际逐张入包各响一次，重复点击和摆入槽位不重播',()=>{
  const {c,keys,sound}=setup(6);const runtime=new LevelRuntime(c,{mode:'solo'});
  runtime.on('item:obtained',({item})=>sound.pickup(item));
  runtime.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,runtime.getInventory().map(i=>i.itemId)));
  collectL06(runtime);
  expect(keys.filter(key=>key==='C01')).toHaveLength(7); // 六板与螺丝刀
  const before=keys.slice();
  runtime.switchView('B'); runtime.goToScene('trial_removed');
  runtime.click('hs_b_removed_recovery');
  expect(keys).toEqual(before);

 });
 it.each(['ev_author','ev_send','ev_transit','ev_receive','ev_exec','restored_task'])('第九关获得新证据或任务单 %s 使用获得声',id=>{
  const {c,keys,sound}=setup(9);
  const h=c.views.A.hotspots.concat(c.views.B.hotspots).find(h=>(Array.isArray(h.itemId)?h.itemId:[h.itemId]).indexOf(id)>=0 || (Array.isArray(h.produces)?h.produces:[h.produces]).indexOf(id)>=0)!;
  expect(h).toBeDefined();
  if(h.action==='pickup')sound.pickup({itemId:id,name:id,fromNodeId:h.nodeId});else sound.used(h.nodeId,[id],[]);
  expect(keys.filter(k=>k==='C01')).toHaveLength(1);
  expect(keys).not.toContain('C04');
 });
 it.each([[4,'hs_b_return_slot','library_card_returned'],[8,'hs_a_start_stand','baton_route'],[8,'hs_a_square_gate','baton_direction'],[8,'hs_a_install_magnet','baton_magnet']] as const)('第%d关物品转换结果 %s 进入背包播放获得声',(n,node,output)=>{
  const {keys,sound}=setup(n);sound.used(node,[output],[output]);expect(keys).toEqual(['C01']);
 });
 it('第二关拼图、第一关盖章、第八关组装的可见产物也播放获得声',()=>{
  for(const [n,node,item,key] of [[2,'hs_b_assemble','route_map','C05'],[1,'hs_a_stamp_device','stamped_ticket','C06'],[8,'hs_a_assemble','baton','C03']] as const){
   const {keys,sound}=setup(n);sound.used(node,[item],[item]);expect(keys).toEqual([key,'C01']);
  }
 });
 it('第八关接收电子接力棒是真正取回物品，播放一次获得声',()=>{
  const {keys,sound}=setup(8);sound.used('hs_b_take_baton',['e_baton'],['e_baton']);sound.used('hs_b_take_baton',['e_baton'],['e_baton']);expect(keys).toEqual(['C01']);
 });
 it('第十关档案柜成功打开有开柜声和获得声，取棱镜与摇柄只有获得声',()=>{
  const {keys,sound}=setup(10);sound.used('hs_b_terminal',['access_card','light_path_map'],[]);expect(keys).toEqual(['C04','C01']);
  keys.length=0;sound.used('hs_a_b1_vault',['prism'],[]);sound.pickup({itemId:'crank',name:'摇柄',fromNodeId:'hs_a_pick_crank'});expect(keys).toEqual(['C01','C01']);
 });
 it('第五关结算没有开柜动作，不播放开柜声',()=>{
  const {keys,sound}=setup(5);sound.success();expect(keys).toEqual(['C02']);
 });

 it('刷卡进入设备库播放开门声，取得棱镜只播放物品获得声',()=>{
  const {keys,sound}=setup(10);
  sound.used('hs_a_equipment_room',['equipment_unlocked'],['equipment_unlocked']);
  expect(keys).toEqual(['C04']);keys.length=0;
  sound.used('hs_a_b1_vault',['prism'],['equipment_unlocked','prism']);
  expect(keys).toEqual(['C01']);
 });

 it('真实运行时密码失败无声，成功开盒产生一次声音序列，重复操作不重播',()=>{
  const {c,keys,sound}=setup(1);const runtime=new LevelRuntime(c,{mode:'solo'});
  runtime.on('item:obtained',({item})=>sound.pickup(item));
  runtime.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,runtime.getInventory().map(i=>i.itemId)));
  runtime.useCode('hs_a_toolbox',['0','0','0']);expect(keys).toEqual([]);
  runtime.tick(60,false);runtime.useCode('hs_a_toolbox',['2','4','1']);expect(keys).toEqual(['C03','C01']);
  runtime.useCode('hs_a_toolbox',['2','4','1']);expect(keys).toEqual(['C03','C01']);
 });
 it('已校准的读档不会在之后的其他动作补播投影音效',()=>{
  const {keys,sound}=setup(10);sound.restore(['prism_ok','crank_ok']);
  sound.used('hs_a_sync_slot',['sync_inserted'],['prism_ok','crank_ok','sync_inserted']);expect(keys).not.toContain('L10-02');
 });

 it('同次开盒获得两件物品只响一声，盖章后有效领取券入包也响',()=>{
  const {keys,sound}=setup(1);sound.used('hs_a_toolbox',['stamp_blue','suction_rod'],[]);expect(keys).toEqual(['C03','C01']);
  sound.used('hs_a_stamp_device',['stamped_ticket'],[]);expect(keys).toEqual(['C03','C01','C06','C01']);
 });
 it('普通阅读无声，海报只响一次，关卡结束奖励只响一次',()=>{
  const {keys,sound}=setup(1);sound.inspect('hs_b_handbook');expect(keys).toEqual([]);
  sound.inspect('hs_a_poster');sound.inspect('hs_a_poster');expect(keys).toEqual(['C05']);
  sound.success();sound.success();expect(keys).toEqual(['C05','C02']);
 });
 it('九张旧卡入场和逐槽放置无声，第十张卡获得只响一次',()=>{
  const {keys,sound}=setup(10);
  for(let n=1;n<=9;n++)sound.pickup({itemId:`card_0${n}`,name:'卡',fromNodeId:'hs_a_cards_entry'});
  sound.used('hs_a_card_slot_1',['placed_10_1'],[]);expect(keys).toEqual(['C05']);keys.length=0;
  sound.pickup({itemId:'card_10',name:'卡10',fromNodeId:'hs_a_take_card10'});sound.success();expect(keys).toEqual(['C02']);
 });
 it('读档不补播漫画卡奖励，重开后可再次获得',()=>{
  const {keys,sound}=setup(10);sound.restore(['card_10']);sound.success();expect(keys).toEqual([]);
  sound.reset();sound.success();expect(keys).toEqual(['C02']);
 });
 it('扫描成功后播扫描声及新证据获得声，纸页阅读和逐槽放置无声',()=>{
  const {keys,sound}=setup(9);sound.pickup({itemId:'seen_A1',name:'纸页',fromNodeId:'hs_a_paper_A1'});
  sound.used('hs_a_evidence_slot_0',['placed_0'],[]);
  expect(keys).toEqual(['C05']);keys.length=0;sound.used('hs_a_scanner',['ev_author','scan_done'],[]);expect(keys).toEqual(['L09-01','C01']);
 });
 it.each([['hs_a_prism','prism_ok','crank_ok'],['hs_a_b1_crank','crank_ok','prism_ok']])('投影只在光路与驱动都完成时响：%s', (node,first,second)=>{
  const {keys,sound}=setup(10);sound.used('first',[first],[first]);expect(keys).not.toContain('L10-02');
  sound.used(node,[second],[first,second]);sound.used('another',[],[first,second]);expect(keys.filter(k=>k==='L10-02')).toHaveLength(1);
 });
 it('动作表对应实际热点和已交付素材',()=>{
  const expected:Record<number,Record<string,string>>={1:{hs_a_toolbox:'C03',hs_a_stamp_device:'C06',hs_a_cabinet:'C04'},2:{hs_b_assemble:'C05',hs_a_signpost:'C05'},3:{hs_b_cabinet:'C04'},4:{hs_a_shelf_order:'C03',hs_b_locker_slot:'C03'},8:{hs_a_assemble:'C03',hs_a_cabinet:'C04'},9:{hs_a_scanner:'L09-01',hs_a_stamp:'C06'},10:{hs_a_keycabinet:'C04',hs_a_equipment_room:'C04',hs_b_terminal:'C04',hs_b_toolbox:'C03',hs_a_b1_main:'L10-01',hs_b_release:'C04'}};
  for(const [n,nodes] of Object.entries(expected))for(const [node,key]of Object.entries(nodes)){
   const {c,sound,keys}=setup(Number(n));expect(c.views.A.hotspots.concat(c.views.B.hotspots).some(h=>h.nodeId===node),node).toBe(true);
   sound.used(node,[],[]);expect(keys,node).toContain(key);expect(existsSync(resolve(here,`../assets/resources/audio/${key}.mp3`)),key).toBe(true);
  }
 });
});
describe('新漫画卡的所有使用入口',()=>{
 it.each([6,7,8,9,10])('第%d关通关展示正反面，资源位于实际加载的 levels bundle',n=>{
  const c=config(n);expect(c.finishCard?.front).toBe(`details/L${String(n).padStart(2,'0')}_card_2`);
  for(const key of [c.finishCard!.front,c.finishCard!.back])expect(existsSync(resolve(here,`../assets/levels/${key}.jpg`))).toBe(true);
 });
 it('九宫格全部有正面、点击特写和背面资源，背字保持原结语',()=>{
  const c=config(10);
  for(let n=1;n<=9;n++){
   const id=String(n).padStart(2,'0');const item=c.items![`card_${id}`];if(typeof item==='string')throw new Error('card');
   expect(item.iconKey).toBe(`details/L${id}_card_2`);expect(item.backIconKey).toBe(`details/L${id}_card_1`);
   const slot=c.views.A.hotspots.find(h=>h.nodeId===`hs_a_card_slot_${n}`)!;
   expect(slot.revealOverlay?.assetKey).toBe(item.iconKey);expect(slot.inspectDoneKey).toBe(item.iconKey);
   expect(item.backText).toBe('知行相伴谜站终有答案'[n-1]);
  }
 });
});

// 实际运行时发出入包事件的路径，防止配置与音效规划器脱节。
it('第1关红章、空白券和已盖章券的真实入包事件均有获得声，重复操作不重播',()=>{
 const {c,keys,sound}=setup(1);const runtime=new LevelRuntime(c,{mode:'solo'});
 runtime.on('item:obtained',({item})=>sound.pickup(item));
 runtime.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,runtime.getInventory().map(i=>i.itemId)));
 runtime.click('hs_a_red_stamp');expect(keys).toEqual(['C01']);runtime.click('hs_a_red_stamp');expect(keys).toEqual(['C01']);
 runtime.useCode('hs_a_toolbox',['2','4','1']);keys.length=0;
 runtime.selectItem('suction_rod');runtime.click('hs_a_slot');expect(keys).toEqual(['C01']);
 keys.length=0;runtime.selectItem('stamp_blue');runtime.click('hs_a_stamp_device');expect(keys).toEqual(['C06','C01']);
});
it('全部关卡的可见物品均有入包音效；隐藏标记和第10关继承的旧卡不补播',()=>{
 for(let n=1;n<=10;n++){
  const c=config(n);
  for(const [id,item]of Object.entries(c.items??{})){
   const keys:string[]=[];const sound=new LevelSound(c,cues=>keys.push(...cues.map(c=>c.key)));
   sound.used('audit-new-item',[id],[id]);
   const silent=(typeof item!=='string'&&item.hidden)||(n===10&&/^card_0[1-9]$/.test(id));
   expect(keys.filter(key=>key==='C01'||key==='C02'),`L${n} ${id}`).toEqual(silent?[]:[/^card_\d\d$/.test(id)?'C02':'C01']);
  }
 }
});

it('实际盖章动画接管C06后，操作确认时只播放领取券获得声，不提前盖章',()=>{
 const {sound,keys}=setup(1);sound.used('hs_a_stamp_device',['stamped_ticket'],['stamped_ticket'],true);expect(keys).toEqual(['C01']);
});

it('第6关实际取得地图残片进入背包时有获得声，其他所有可见地图也有获得声',()=>{
 const {c,keys,sound}=setup(6);const r=new LevelRuntime(c,{mode:'solo',initialView:'B',restore:{inventory:[],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:'open',B:'open'}}});
 r.on('item:obtained',({item})=>sound.pickup(item));
 expect(r.click('hs_b_fragment_02').ok).toBe(true);expect(keys).toEqual(['C01']);
});
it.each([[2,'hs_b_slot_sign'],[6,'hs_a_slot_tl'],[9,'hs_a_evidence_slot_0'],[10,'hs_a_card_slot_1']] as const)('第%d关正确拼放只响一次，重复同步不重播', (n,node)=>{
 const {sound,keys}=setup(n);sound.used(node,[],[]);sound.used(node,[],[]);expect(keys).toEqual(['C05']);
});

it.each(['baton_body','baton_cap','baton','baton_route','baton_direction','magnet_blue','baton_magnet','e_baton'])('接力棒流程实际获得 %s 时播放一次获得声',id=>{
 const {c,keys,sound}=setup(8);
 const entry=Object.entries(c.views).flatMap(([view,v])=>v.hotspots.map(h=>({view,h}))).find(({h})=>{
  const ids=h.action==='pickup'?h.itemId:h.produces;return (typeof ids==='string'?[ids]:ids??[]).includes(id);
 })!;
 const r=new LevelRuntime(c,{mode:'solo',initialView:entry.view as 'A'|'B',restore:{inventory:Object.keys(c.items!).filter(key=>key!==id),revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:entry.view==='A'?entry.h.scene??null:null,B:entry.view==='B'?entry.h.scene??null:null}}});
 r.on('item:obtained',({item})=>sound.pickup(item));r.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,r.getInventory().map(i=>i.itemId)));
 const result=entry.h.action==='pickup'?r.click(entry.h.nodeId):entry.h.acceptedItems?.length?r.useItem(entry.h.nodeId,entry.h.acceptedItems[0]):entry.h.correctChoice?r.useChoice(entry.h.nodeId,entry.h.correctChoice):r.click(entry.h.nodeId);
 expect(result.ok,id).toBe(true);expect(keys.filter(k=>k==='C01'),id).toHaveLength(1);
});
it('同一次获得卡片和草稿时也只播放一次奖励获得声',()=>{
 const {sound,keys}=setup(8);sound.used('hs_a_cabinet',['card_08','relay_draft'],[]);expect(keys).toEqual(['C04','C02']);
});

it('列车同时奖励漫画卡和地图，只响一次获得音效',()=>{
 const {sound,keys}=setup(7);sound.pickup({itemId:'card_07',name:'卡',fromNodeId:'train_finish'});sound.pickup({itemId:'route_fragment_3',name:'地图',fromNodeId:'train_finish'});sound.success();expect(keys).toEqual(['C02']);
});

it.each([
 ['hs_a_stairs_b1','f1','basement_key','down'],
 ['hs_a_equipment_room','down','access_card','equipment'],
] as const)('第10关实际用钥匙或门卡打开 %s 进入场景时播放一次开门声',(node,scene,item,target)=>{
 const {c,keys,sound}=setup(10);const r=new LevelRuntime(c,{mode:'solo',restore:{inventory:[item],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:scene,B:null}}});
 r.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,r.getInventory().map(i=>i.itemId)));
 expect(r.useItem(node,item).ok).toBe(true);expect(r.getCurrentScene()).toBe(target);expect(keys).toEqual(['C04']);
 r.useItem(node,item);expect(keys).toEqual(['C04']);
});
it('第10关恢复供电后的档案室首次进入有开门声，未开门或重复进入不重播',()=>{
 const {c,keys,sound}=setup(10);const make=(powered:boolean)=>new LevelRuntime(c,{mode:'solo',initialView:'B',restore:{inventory:powered?['power_on']:[],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:null,B:'f2_west'}}});
 const locked=make(false);expect(locked.click('hs_b_archive_door').ok).toBe(false);expect(keys).toEqual([]);
 const r=make(true);const result=r.click('hs_b_archive_door');expect(result.ok).toBe(true);
 if(result.ok&&result.effect==='scene-changed')sound.sceneEntered('hs_b_archive_door',result.moved);
 expect(keys).toEqual(['C04']);sound.sceneEntered('hs_b_archive_door',true);expect(keys).toEqual(['C04']);
 sound.sceneEntered('hs_a_equipment_reopen',true);expect(keys).toEqual(['C04']);
});
it.each(['hs_a_b1_switch','hs_a_b1_clamp','hs_a_b1_fuse','hs_a_b1_wire_tri','hs_a_b1_wire_sqr','hs_a_b1_wire_cir'])('第10关修灯成功的机械步骤 %s 有短卡扣声',node=>{
 const {c,sound,keys}=setup(10);const h=c.views.A.hotspots.find(x=>x.nodeId===node)!;
 const ids=new Set([...(typeof h.requiresItem==='string'?[h.requiresItem]:h.requiresItem??[]),...(h.consumes??[]),...(h.acceptedItems??[])]);
 const r=new LevelRuntime(c,{mode:'solo',restore:{inventory:[...ids],revealed:[node],doneHotspots:[],wrongCount:0,stage:'',views:{A:'b1',B:null}}});
 r.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,r.getInventory().map(i=>i.itemId)));
 const result=h.correctChoice?r.useChoice(node,h.correctChoice):r.useItem(node,h.acceptedItems![0]);expect(result.ok).toBe(true);expect(keys.filter(k=>k==='C03')).toHaveLength(1);
});
it('合闸只播放原通电声，不叠加机械卡扣声',()=>{
 const {sound,keys}=setup(10);sound.used('hs_a_b1_main',['power_on'],['power_on']);expect(keys).toEqual(['L10-01']);
});

it('第七关操作杆只有安装成功响一次短机械装配声，未选、选错及重复操作不响',()=>{
 const {c,sound,keys}=setup(7);const r=new LevelRuntime(c,{mode:'solo',initialView:'B',restore:{inventory:['c_shaft','route_fragment_3'],revealed:[],doneHotspots:[],wrongCount:0,stage:'general',views:{A:null,B:'general'}}});
 r.on('hotspot:used',event=>sound.used(event.nodeId,event.produced,r.getInventory().map(i=>i.itemId)));
 expect(r.click('hs_b_install_shaft').ok).toBe(false);expect(keys).toEqual([]);
 r.selectItem('route_fragment_3');expect(r.click('hs_b_install_shaft').ok).toBe(false);expect(keys).toEqual([]);
 r.selectItem('c_shaft');expect(r.click('hs_b_install_shaft').ok).toBe(true);expect(keys).toEqual(['C03']);
 r.click('hs_b_install_shaft');sound.used('hs_b_install_shaft',['c_shaft_installed'],[]);expect(keys).toEqual(['C03']);
});
