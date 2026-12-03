/** 剧情翻页与操作教学分开；翻页不会写入关卡进度或解锁地图。 */
export class GuideStory {
 private stage:'opening'|'closing'|null=null;
 private index=0;
 constructor(private opening:readonly string[],private closing:readonly string[]) {}
 get active():boolean{return this.stage!==null;}
 get isOpening():boolean{return this.stage==='opening';}
 get text():string{return this.stage?(this.stage==='opening'?this.opening:this.closing)[this.index]:'';}
 get progress():string {const pages=this.stage==='opening'?this.opening:this.closing;return this.stage?`点击继续（${this.index+1}/${pages.length}）`:'';}
 start(stage:'opening'|'closing'):boolean {this.index=0;this.stage=(stage==='opening'?this.opening:this.closing).length?stage:null;return this.active;}
 advance():'opening'|'closing'|null {
  const stage=this.stage;if(!stage)return null;
  const pages=stage==='opening'?this.opening:this.closing;
  if(this.index+1<pages.length){this.index++;return null;}
  this.stage=null;this.index=0;return stage;
 }
}
