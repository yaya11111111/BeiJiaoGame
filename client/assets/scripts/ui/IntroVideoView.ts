import { Color, Game, Graphics, UITransform, Label, Node, game, view } from 'cc';
import { addLabel, makeButton, uiNode } from '../level/UiKitView';
import { INTRO_VIDEO_BYTES, INTRO_VIDEO_URL, INTRO_VIDEO_VERSION, IntroMediaCache, introVideoLayout } from './IntroMedia';
interface NativeVideo {
 play():Promise<unknown>|void;pause():void;destroy():void;
 onEnded(callback:()=>void):void;onError(callback:()=>void):void;onPlay(callback:()=>void):void;onPause?(callback:()=>void):void;
}
interface WxVideoApi {
 env?:{USER_DATA_PATH:string};
 getWindowInfo?:()=>{windowWidth:number;windowHeight:number};
 getSystemInfoSync?:()=>{windowWidth:number;windowHeight:number};
 getFileSystemManager?:()=>{statSync(path:string):{size:number};unlinkSync(path:string):void};
 downloadFile?:(options:{url:string;filePath:string;timeout:number;success:(res:{statusCode:number})=>void;fail:()=>void})=>unknown;
 createVideo?:(options:{x:number;y:number;width:number;height:number;src:string;autoplay:boolean;controls:boolean;muted:boolean;objectFit:string;showCenterPlayBtn:boolean})=>NativeVideo;
}
const wxApi=()=> (globalThis as unknown as {wx?:WxVideoApi}).wx;
let cache:IntroMediaCache|null=null;
export function introVideoCache():IntroMediaCache {
 if(cache)return cache;
 const wx=wxApi();const fs=wx?.getFileSystemManager?.();const root=wx?.env?.USER_DATA_PATH;
 if(!fs||!root||!wx?.downloadFile)return cache=new IntroMediaCache(null);
 const path=root+'/opening-'+INTRO_VIDEO_VERSION+'.mp4';
 const cached=()=>{try{return fs.statSync(path).size===INTRO_VIDEO_BYTES?path:null;}catch{return null;}};
 cache=new IntroMediaCache({cached,download:()=>new Promise((resolve,reject)=>{
  wx.downloadFile!({url:INTRO_VIDEO_URL,filePath:path,timeout:15000,success:res=>{
   if(res.statusCode===200&&cached()){resolve(path);return;}
   try{fs.unlinkSync(path);}catch{}reject(new Error('视频下载未完成'));
  },fail:()=>{try{fs.unlinkSync(path);}catch{}reject(new Error('视频下载失败'));}});
 })});return cache;
}
/** 视频等比居中，跳过按钮位于原生视频矩形之外。 */
export class IntroVideoView {
 readonly node:Node;
 private layout:ReturnType<typeof introVideoLayout>;
 private status:Label;
 private retry:Node;
 private native:NativeVideo|null=null;
 private html:HTMLVideoElement|null=null;
 private epoch=0;
 private disposed=false;
 private settled=false;
 private playing=false;
 private appPaused=false;
 private hidden=false;
 private pendingSource:{src:string;epoch:number}|null=null;
 private timer:ReturnType<typeof setTimeout>|null=null;
 private hide=()=>{this.hidden=true;this.appPaused=this.playing;this.native?.pause();this.html?.pause();};
 private show=()=>{
  this.hidden=false;
  if(this.pendingSource){const {src,epoch}=this.pendingSource;this.pendingSource=null;this.startPlayer(src,epoch);}
  else if(this.appPaused){this.appPaused=false;this.resume();}
 };
 constructor(parent:Node,private done:()=>void){
  const size=view.getVisibleSize();this.node=uiNode('openingVideo',parent,size.width,size.height,0.5,0.5);
  // 使用同一套 UI 画底色及按钮，不向页面暴露资源路径或下载实现。
  this.status=addLabel(this.node,'message','开场视频准备中…',24,new Color(245,242,230),0.5,0.5);
  this.status.node.getComponent(UITransform)!.setContentSize(size.width-80,160);
  this.retry=makeButton(this.node,'retry','重试播放',150,48,-90,-size.height/2+40,()=>void this.begin());this.retry.active=false;
  const screen=wxApi()?.getWindowInfo?.()??wxApi()?.getSystemInfoSync?.()??{windowWidth:typeof window!=='undefined'?window.innerWidth:size.width,windowHeight:typeof window!=='undefined'?window.innerHeight:size.height};
  this.layout=introVideoLayout(screen.windowWidth,screen.windowHeight,150*screen.windowWidth/size.width,48*screen.windowHeight/size.height,35*screen.windowWidth/size.width,12*screen.windowWidth/size.width);
  makeButton(this.node,'skip','跳过',150,48,size.width/2-110,size.height/2-65*size.height/screen.windowHeight,()=>this.finish());
  this.node.on(Node.EventType.TOUCH_START,()=>{},this);this.node.on(Node.EventType.TOUCH_END,()=>{},this);
  const panel=this.node.addComponent(Graphics);panel.fillColor=new Color(12,19,29,255);panel.rect(-size.width/2,-size.height/2,size.width,size.height);panel.fill();
  game.on(Game.EVENT_HIDE,this.hide);game.on(Game.EVENT_SHOW,this.show);
  void this.begin();
 }
 private clearTimer():void{if(this.timer!==null)clearTimeout(this.timer);this.timer=null;}
 private clearPlayer():void{const native=this.native;this.native=null;try{native?.destroy();}catch{}this.pendingSource=null;this.appPaused=false;if(this.html){this.html.pause();this.html.removeAttribute('src');this.html.load();this.html.remove();this.html=null;}this.playing=false;}
 private failed(epoch:number):void{
  if(this.disposed||this.settled||epoch!==this.epoch)return;
  this.epoch++;this.clearTimer();this.clearPlayer();this.status.string='暂时无法播放视频，可以重试或跳过，继续进入故事。';this.retry.active=true;
 }
 private async begin():Promise<void>{
  if(this.disposed||this.settled)return;
  const epoch=++this.epoch;this.clearTimer();this.clearPlayer();this.retry.active=false;this.status.string='开场视频准备中…';
  this.timer=setTimeout(()=>this.failed(epoch),16000);
  try{
   const src=await introVideoCache().preload();
   if(this.disposed||this.settled||epoch!==this.epoch)return;
   if(this.hidden){this.pendingSource={src,epoch};this.clearTimer();return;}
   this.startPlayer(src,epoch);
  }catch{this.failed(epoch);}
 }
 private startPlayer(src:string,epoch:number):void{
  if(this.disposed||this.settled||epoch!==this.epoch)return;
  this.clearTimer();this.timer=setTimeout(()=>this.failed(epoch),16000);
  try{
   const ended=()=>{if(epoch===this.epoch)this.finish();};
   const playing=()=>{
    if(epoch!==this.epoch)return;this.clearTimer();
    if(this.hidden){this.appPaused=true;this.native?.pause();this.html?.pause();return;}
    this.playing=true;this.status.string='';
   };
   const wx=wxApi();
   if(wx?.createVideo){
    const video=wx.createVideo({...this.layout.video,src,autoplay:true,controls:true,muted:false,objectFit:'contain',showCenterPlayBtn:false});
    this.native=video;video.onEnded(ended);video.onError(()=>this.failed(epoch));video.onPlay(playing);video.onPause?.(()=>{this.playing=false;});this.resume();
   }else if(typeof document!=='undefined'){
    const video=document.createElement('video');this.html=video;video.autoplay=true;video.preload='auto';video.src=src;video.controls=true;video.muted=false;video.playsInline=true;
    const rect=this.layout.video;
    video.style.cssText=`position:fixed;left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px;object-fit:contain;background:#0c131d;z-index:9999`;
    video.onended=ended;video.onplaying=playing;video.onpause=()=>{this.playing=false;};video.onerror=()=>this.failed(epoch);document.body.appendChild(video);
    void video.play().catch(()=>this.failed(epoch));
   }else this.failed(epoch);
  }catch{this.failed(epoch);}
 }
 private resume():void{
  if(this.disposed||this.settled||this.hidden)return;
  const epoch=this.epoch;
  try{const result=this.native?.play();if(result)void result.catch(()=>this.failed(epoch));
   if(this.html)void this.html.play().catch(()=>this.failed(epoch));
  }catch{this.failed(epoch);}
 }
 private finish():void{if(this.disposed||this.settled)return;this.settled=true;this.dispose();this.done();}
 dispose():void{if(this.disposed)return;this.disposed=true;this.epoch++;this.clearTimer();this.clearPlayer();game.off(Game.EVENT_HIDE,this.hide);game.off(Game.EVENT_SHOW,this.show);this.node.removeFromParent();this.node.destroy();}
}
