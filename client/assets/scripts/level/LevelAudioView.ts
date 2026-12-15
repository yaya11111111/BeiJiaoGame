/** 一局持有的音频播放器：按序播放，加载完成后仍检查前后台、开关和局次。 */
import { AudioClip, AudioSource, Game, Node, game, resources } from 'cc';
import type { SoundCue } from './LevelSound';
export class LevelAudioView {
 private clips = new Map<string,AudioClip>();
 private pending = new Map<string,Promise<AudioClip|null>>();
 private queue:SoundCue[]=[];
 private epoch=0;
 private busy=false;
 private disposed=false;
 private hidden=false;
 private trainWanted=false;
 private timer:ReturnType<typeof setTimeout>|null=null;
 private clearEffectListeners:()=>void=()=>{};
 private effects:AudioSource;
 private train:AudioSource;
 private impact:AudioSource;
 private obtain:AudioSource;
 private egg:AudioSource|null=null;
 private systemSounds=new Map<string,AudioSource>();
 private hide=()=>{this.hidden=true;this.cancel();};
 private show=()=>{this.hidden=false;this.syncTrain();};
 constructor(private host:Node,private enabled:()=>boolean) {
  this.effects=host.addComponent(AudioSource);this.effects.playOnAwake=false;this.effects.volume=0.6;
  const trainNode=new Node('train-audio');host.addChild(trainNode);
  this.train=trainNode.addComponent(AudioSource);this.train.playOnAwake=false;this.train.loop=true;this.train.volume=0.5;
  const impactNode=new Node('impact-audio');host.addChild(impactNode);
  this.impact=impactNode.addComponent(AudioSource);this.impact.playOnAwake=false;this.impact.volume=0.6;
  const obtainNode=new Node('obtain-audio');host.addChild(obtainNode);
  this.obtain=obtainNode.addComponent(AudioSource);this.obtain.playOnAwake=false;this.obtain.volume=0.8;
  game.on(Game.EVENT_HIDE,this.hide);game.on(Game.EVENT_SHOW,this.show);
 }
 private allowed():boolean {return !this.disposed&&!this.hidden&&this.host.isValid&&this.enabled();}
 private load(key:string):Promise<AudioClip|null> {
  if(this.clips.has(key))return Promise.resolve(this.clips.get(key)!);
  const existing=this.pending.get(key);if(existing)return existing;
  const request=new Promise<AudioClip|null>(resolve=>resources.load('audio/'+key,AudioClip,(error,clip)=>{
   this.pending.delete(key);
   if(error||!clip||this.disposed){resolve(null);return;}
   clip.addRef();this.clips.set(key,clip);resolve(clip);
  }));this.pending.set(key,request);return request;
 }
 prepare(key:string):Promise<void>{return this.load(key).then(clip=>{
  if(!clip||this.disposed)return;
  if(key==='C01')this.obtain.clip=clip;
  if(key==='C06')this.impact.clip=clip;
  if((['C02','C05','L10-01','L10-02'].indexOf(key)>=0)&&!this.systemSounds.has(key)){
   const node=new Node('system-audio-'+key);this.host.addChild(node);const source=node.addComponent(AudioSource);
   source.playOnAwake=false;source.volume=0.6;source.clip=clip;this.systemSounds.set(key,source);
  }
 });}
 /** 猫叫不排队，也不抢占主线操作声；离场只停止这个专属通道。 */
 playEgg(key:string):void {
  const clip=this.clips.get(key);if(!clip||!this.allowed())return;
  if(!this.egg){const node=new Node('egg-audio');this.host.addChild(node);this.egg=node.addComponent(AudioSource);this.egg.playOnAwake=false;this.egg.volume=0.6;}
  this.egg.stop();this.egg.clip=clip;this.egg.loop=false;this.egg.play();
 }
 stopEgg():void {this.egg?.stop();}
 /** 动画落点使用独立通道，不排在获得物品等音效后面。 */
 playImpact(key:string):void {
  const clip=this.clips.get(key);if(!clip||!this.allowed())return;
  this.impact.stop();this.impact.clip=clip;this.impact.loop=false;this.impact.play();
 }
 private async playObtain():Promise<void>{
  const epoch=this.epoch,clip=await this.load('C01');
  if(!clip||epoch!==this.epoch||!this.allowed())return;
  this.obtain.stop();if(this.obtain.clip!==clip)this.obtain.clip=clip;
  this.obtain.loop=false;this.obtain.play();
 }
 private async playSystem(key:string):Promise<void>{
  const epoch=this.epoch;await this.prepare(key);if(epoch!==this.epoch||!this.allowed())return;
  const source=this.systemSounds.get(key);if(source){source.stop();source.play();}
 }
 play(cues:SoundCue[]):void {if(!this.allowed())return;
  // 独立拾取不排在先前的开柜、特写或拼图声音后面；同次动作的声音序列保持原顺序。
  if(cues.length===1&&(['C02','C05','L10-01','L10-02'].indexOf(cues[0].key)>=0)){void this.playSystem(cues[0].key);return;}
  if(cues.length===1&&cues[0].key==='C01'){void this.playObtain();return;}this.queue.push(...cues);void this.drain();}
 private async drain():Promise<void> {
  if(this.busy||!this.queue.length||!this.allowed())return;
  this.busy=true;const epoch=this.epoch;const cue=this.queue.shift()!;
  const clip=await this.load(cue.key);
  if(epoch!==this.epoch||!this.allowed())return;
  if(!clip){this.busy=false;void this.drain();return;}
  this.effects.clip=clip;this.effects.loop=false;
  let finished=false;
  const finish=()=>{
   if(finished||epoch!==this.epoch)return;finished=true;
   this.clearEffectListeners();this.clearEffectListeners=()=>{};
   if(this.timer!==null)clearTimeout(this.timer);this.timer=null;
   this.effects.stop();this.busy=false;void this.drain();
  };
  const started=()=>{
   if(finished||epoch!==this.epoch)return;
   if(this.timer!==null)clearTimeout(this.timer);
   const seconds=Math.min(cue.maxSec??Infinity,clip.getDuration()||0.5);
   this.timer=setTimeout(finish,seconds*1000);
  };
  const ended=()=>finish();
  const startEvent=AudioSource.EventType.STARTED,endEvent=AudioSource.EventType.ENDED;
  this.host.on(startEvent,started);this.host.on(endEvent,ended);
  this.clearEffectListeners=()=>{this.host.off(startEvent,started);this.host.off(endEvent,ended);};
  // clip 解码和平台播放器创建是异步的，不能从调用 play 时就开始截断声音。
  this.timer=setTimeout(finish,10000);
  try{this.effects.play();}catch{finish();}
 }
 setTrain(running:boolean):void {this.trainWanted=running;this.syncTrain();}
 private syncTrain():void {
  if(!this.allowed()){this.train.stop();return;}
  if(!this.trainWanted){
   // 同一条列车素材的末尾作短收尾，离开/后台的 cancel 则立即停止。
   if(this.train.playing && this.train.loop && this.train.clip){
    this.train.loop=false;this.train.currentTime=Math.max(0,this.train.clip.getDuration()-0.45);
   }
   return;
  }
  if(this.train.playing)return;
  const epoch=this.epoch;
  void this.load('L07-01').then(clip=>{
   if(!clip||epoch!==this.epoch||!this.trainWanted||!this.allowed()||this.train.playing)return;
   this.train.clip=clip;this.train.loop=true;this.train.currentTime=0;this.train.play();
  });
 }
 /** 重开、退出或转后台时，旧的异步加载不得在新局补播。 */
 cancel():void {
  this.epoch++;this.queue=[];this.busy=false;this.clearEffectListeners();this.clearEffectListeners=()=>{};
  if(this.timer!==null)clearTimeout(this.timer);this.timer=null;
  this.stopEgg();this.effects.stop();this.train.stop();this.impact.stop();this.obtain.stop();this.systemSounds.forEach(source=>source.stop());
 }
 dispose():void {
  this.disposed=true;this.cancel();game.off(Game.EVENT_HIDE,this.hide);game.off(Game.EVENT_SHOW,this.show);
  this.clips.forEach(clip=>clip.decRef());this.clips.clear();
 }
}
