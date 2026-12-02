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
 private effects:AudioSource;
 private train:AudioSource;
 private hide=()=>{this.hidden=true;this.cancel();};
 private show=()=>{this.hidden=false;this.syncTrain();};
 constructor(private host:Node,private enabled:()=>boolean) {
  this.effects=host.addComponent(AudioSource);this.effects.playOnAwake=false;this.effects.volume=0.6;
  const trainNode=new Node('train-audio');host.addChild(trainNode);
  this.train=trainNode.addComponent(AudioSource);this.train.playOnAwake=false;this.train.loop=true;this.train.volume=0.5;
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
 play(cues:SoundCue[]):void {if(!this.allowed())return;this.queue.push(...cues);void this.drain();}
 private async drain():Promise<void> {
  if(this.busy||!this.queue.length||!this.allowed())return;
  this.busy=true;const epoch=this.epoch;const cue=this.queue.shift()!;
  const clip=await this.load(cue.key);
  if(epoch!==this.epoch||!this.allowed())return;
  if(!clip){this.busy=false;void this.drain();return;}
  this.effects.clip=clip;this.effects.loop=false;
  try{this.effects.play();}catch{this.busy=false;void this.drain();return;}
  const seconds=Math.min(cue.maxSec??Infinity,clip.getDuration()||0.5);
  this.timer=setTimeout(()=>{if(epoch!==this.epoch)return;this.effects.stop();this.timer=null;this.busy=false;void this.drain();},seconds*1000);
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
  this.epoch++;this.queue=[];this.busy=false;
  if(this.timer!==null)clearTimeout(this.timer);this.timer=null;
  this.effects.stop();this.train.stop();
 }
 dispose():void {
  this.disposed=true;this.cancel();game.off(Game.EVENT_HIDE,this.hide);game.off(Game.EVENT_SHOW,this.show);
  this.clips.forEach(clip=>clip.decRef());this.clips.clear();
 }
}
