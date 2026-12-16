/** 开场视频按版本独立托管，不占小游戏主包；下载成功后复用本地缓存。 */
export const INTRO_VIDEO_VERSION='v2';
export const INTRO_VIDEO_URL='https://cloudbase-d2gvkcghabfaf9768-1492195043.tcloudbaseapp.com/media/opening-v2.mp4';
export const INTRO_VIDEO_BYTES=31621509;
export interface IntroCachePort { cached():string|null; download():Promise<string> }
export class IntroMediaCache {
 private request:Promise<string>|null=null;
 constructor(private port:IntroCachePort|null){}
 preload():Promise<string>{
  const cached=this.port?.cached();if(cached)return Promise.resolve(cached);
  if(!this.port)return Promise.resolve(INTRO_VIDEO_URL);
  if(!this.request)this.request=this.port.download().then(path=>{this.request=null;return path;},error=>{this.request=null;throw error;});
  return this.request;
 }
}

/** 按原片1272×720等比居中。按钮放侧边空白，放不下时上下对称预留。 */
export function introVideoLayout(width:number,height:number,buttonWidth:number,buttonHeight:number,margin:number,gap:number){
 const skip={x:width-margin-buttonWidth,y:65-buttonHeight/2,width:buttonWidth,height:buttonHeight};
 const fit=(availableHeight:number,availableWidth=width)=>{
  const scale=Math.min(availableWidth/1272,availableHeight/720);
  const w=1272*scale,h=720*scale;
  return{x:(width-w)/2,y:(height-h)/2,width:w,height:h};
 };
 let video=fit(height);
 if(skip.x<video.x+video.width+gap&&skip.y+skip.height+gap>video.y){
  const vertical=fit(Math.max(1,height-2*(skip.y+skip.height+gap)));
  const horizontal=fit(height,Math.max(1,width-2*(buttonWidth+margin+gap)));
  video=horizontal.width>vertical.width?horizontal:vertical;
 }
 return{video,skip};
}
