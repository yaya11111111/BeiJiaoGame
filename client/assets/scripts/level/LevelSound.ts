/** A 的关键动作音效表。只接已确认成功的事件；读档和重绘不制造音效。 */
import type { LevelConfig } from '../common/LevelTypes';
import type { InventoryItem } from './LevelRuntime';
export interface SoundCue { key: string; maxSec?: number }
const ACTIONS: Record<string, Record<string, SoundCue[]>> = {
 L01: { hs_a_toolbox:[{key:'C03'}], hs_a_stamp_device:[{key:'C06'}], hs_a_cabinet:[{key:'C04'}] },
 L02: { hs_b_assemble:[{key:'C05'}], hs_a_signpost:[{key:'C05'}] },
 L03: { hs_b_cabinet:[{key:'C04'}] },
 L04: { hs_a_shelf_order:[{key:'C03'}], hs_b_locker_slot:[{key:'C03'}] },
 L07: { hs_b_install_shaft:[{key:'C03',maxSec:0.4}] },
 L08: { hs_a_assemble:[{key:'C03',maxSec:0.4}], hs_a_cabinet:[{key:'C04'}] },
 L09: { hs_a_scanner:[{key:'L09-01'}], hs_a_stamp:[{key:'C06'}] },
 L10: { hs_a_stairs_b1:[{key:'C04'}], hs_a_keycabinet:[{key:'C04'}], hs_a_equipment_room:[{key:'C04'}], hs_b_terminal:[{key:'C04'}], hs_b_toolbox:[{key:'C03'}], hs_a_b1_main:[{key:'L10-01'}], hs_b_release:[{key:'C04'}] },
};
export class LevelSound {
 private heard = new Set<string>();
 constructor(private config: LevelConfig, private emit: (cues: SoundCue[]) => void) {}
 reset(): void { this.heard.clear(); }
 restore(inventory:string[]):void {
  const card='card_'+this.config.levelId.slice(1);
  if(inventory.indexOf(card)>=0)this.heard.add('card');
  if(inventory.indexOf('prism_ok')>=0 && inventory.indexOf('crank_ok')>=0)this.heard.add('projection');
 }
 private once(id:string,cues:SoundCue[]):void {
  if (!cues.length || this.heard.has(id)) return;
  this.heard.add(id);this.emit(cues);
 }
 private obtained(ids:string[]):SoundCue[] {
  const visible=ids.filter(id=>{
   const item=this.config.items?.[id];
   if (!item || (typeof item !== 'string' && item.hidden)) return false;
   // 第十关整理九张旧卡，以及纸页阅读/展板摆放，不是新奖励。
   if (this.config.levelId==='L10' && /^card_0[1-9]$/.test(id)) return false;
   return true;
  });
  const cues:SoundCue[]=[];
  if (visible.some(id=>/^card_\d\d$/.test(id)) && !this.heard.has('card')) {
   this.heard.add('card');cues.push({key:'C02'});
  }
  // 合成、盖章产物也反馈；同一次操作获得多件普通物品只响一声。
  if(!cues.length&&visible.some(id=>!/^card_\d\d$/.test(id)))cues.push({key:'C01'});
  return cues;
 }
 pickup(item:InventoryItem):void {
  const spot=this.config.views.A.hotspots.concat(this.config.views.B.hotspots).find(h=>h.nodeId===item.fromNodeId);
  // use 的产物集中在 used() 中排在开盒/开柜声后，避免播放顺序颠倒。
  if (spot?.action==='use') return;
  const cues=this.obtained([item.itemId]);
  // 同一热点的一批奖励（如列车的卡片与地图）只反馈一次。
  this.once('pickup:'+item.fromNodeId,cues);
 }
 used(nodeId:string,produced:string[],inventory:string[],deferStamp=false):void {
  if(this.heard.has('use:'+nodeId))return;
  const cues=(ACTIONS[this.config.levelId]?.[nodeId] ?? []).filter(cue=>!deferStamp||cue.key!=='C06');
  if (this.config.levelId==='L10' && inventory.indexOf('prism_ok') >= 0 && inventory.indexOf('crank_ok') >= 0 && !this.heard.has('projection')) {
   this.heard.add('projection');cues.push({key:'L10-02'});
  }
  if(this.config.levelId==='L10'&&['hs_a_b1_switch','hs_a_b1_clamp','hs_a_b1_fuse','hs_a_b1_wire_tri','hs_a_b1_wire_sqr','hs_a_b1_wire_cir'].indexOf(nodeId)>=0)cues.push({key:'C03',maxSec:0.4});
  // 拼片、展板、证据及九宫格卡片正确归位；拒绝的操作不会进入 used。
  const paperFit=(this.config.levelId==='L02'&&/^hs_b_slot_/.test(nodeId))
   ||(this.config.levelId==='L06'&&/^hs_a_slot_/.test(nodeId))
   ||(this.config.levelId==='L09'&&/^hs_a_evidence_slot_/.test(nodeId))
   ||(this.config.levelId==='L10'&&/^hs_a_card_slot_/.test(nodeId));
  if(paperFit||(this.config.levelId==='L08'&&produced.indexOf('pattern_ready')>=0))cues.push({key:'C05'});
  cues.push(...this.obtained(produced));this.once('use:'+nodeId,cues);
 }
 sceneEntered(nodeId:string,moved:boolean):void {
  if(this.config.levelId==='L10'&&nodeId==='hs_b_archive_door'&&moved)this.once('door:'+nodeId,[{key:'C04'}]);
 }
 inspect(nodeId:string):void {
  if(this.config.levelId==='L01' && nodeId==='hs_a_poster')this.once('poster',[{key:'C05'}]);
 }
 success():void {
  if (!this.config.finishCard || this.heard.has('card')) return;
  // 结算本身不是开柜操作；只有真实开门热点才配置 C04。
  const cues:SoundCue[]=[];
  this.heard.add('card');cues.push({key:'C02'});this.once('success',cues);
 }
}
