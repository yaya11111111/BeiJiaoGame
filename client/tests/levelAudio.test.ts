import { readFileSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileModule,ModuleKind,ScriptTarget,createSourceFile,SyntaxKind,isClassDeclaration,isMethodDeclaration } from 'typescript';
import { afterEach,describe,it,expect,vi } from 'vitest';
const here=dirname(fileURLToPath(import.meta.url));
function harness(){
 const pending:{key:string,done:(err:Error|null,clip:any)=>void}[]=[];
 const sources:any[]=[];const handlers=new Map<string,()=>void>();let enabled=true;
 class AudioClip {addRef=vi.fn();decRef=vi.fn();getDuration=()=>1;}
 class AudioSource {
  playing=false;loop=false;currentTime=0;clip:any;
  play=vi.fn(()=>{this.playing=true;});stop=vi.fn(()=>{this.playing=false;});
  static AudioState={PLAYING:1};
 }
 class Node {isValid=true;constructor(public name=''){} addChild(){} addComponent(Type:any){const s=new Type();sources.push(s);return s;}}
 const cc={AudioClip,AudioSource,Node,Game:{EVENT_HIDE:'hide',EVENT_SHOW:'show'},
  game:{on:(k:string,f:()=>void)=>handlers.set(k,f),off:(k:string)=>handlers.delete(k)},
  resources:{load:(key:string,_type:any,done:any)=>pending.push({key,done})}};
 const code=transpileModule(readFileSync(resolve(here,'../assets/scripts/level/LevelAudioView.ts'),'utf8'),{compilerOptions:{module:ModuleKind.CommonJS,target:ScriptTarget.ES2017}}).outputText;
 const exports:any={};new Function('require','exports',code)(()=>cc,exports);
 const audio=new exports.LevelAudioView(new Node(),()=>enabled);
 return{audio,pending,sources,handlers,AudioClip,setEnabled:(v:boolean)=>{enabled=v;}};
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();};
afterEach(()=>vi.useRealTimers());
describe('实际音频播放器的生命周期',()=>{
 it('开柜和获得奖励按队列顺序播放，短卡扣按指定时长结束',async()=>{
  vi.useFakeTimers();const h=harness();h.audio.play([{key:'C03',maxSec:0.4},{key:'C01'}]);
  expect(h.pending.map(p=>p.key)).toEqual(['audio/C03']);h.pending[0].done(null,new h.AudioClip());await flush();
  expect(h.sources[0].play).toHaveBeenCalledTimes(1);await vi.advanceTimersByTimeAsync(399);expect(h.pending).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);expect(h.pending[1].key).toBe('audio/C01');h.pending[1].done(null,new h.AudioClip());await flush();expect(h.sources[0].play).toHaveBeenCalledTimes(2);h.audio.dispose();
 });
 it.each(['hide','cancel','dispose'])('加载期间%s后，旧声音不能补播',async action=>{
  const h=harness();h.audio.play([{key:'C02'}]);
  if(action==='hide')h.handlers.get('hide')!();else h.audio[action]();
  h.pending[0].done(null,new h.AudioClip());await flush();expect(h.sources[0].play).not.toHaveBeenCalled();h.audio.dispose();
 });
 it('关闭操作音效时不发起播放；列车启动、停止和后台行为正确',async()=>{
  const h=harness();h.setEnabled(false);h.audio.play([{key:'C01'}]);expect(h.pending).toHaveLength(0);
  h.setEnabled(true);h.audio.setTrain(true);h.pending[0].done(null,new h.AudioClip());await flush();
  expect(h.sources[1].playing).toBe(true);expect(h.sources[1].loop).toBe(true);
  h.audio.setTrain(false);expect(h.sources[1].loop).toBe(false);expect(h.sources[1].currentTime).toBeCloseTo(0.55);
  h.handlers.get('hide')!();expect(h.sources[1].playing).toBe(false);h.audio.dispose();expect(h.handlers.size).toBe(0);
 });
 it('后台期间不播放奖励，返回前台只恢复仍在运行的列车',async()=>{
  const h=harness();h.audio.setTrain(true);h.pending[0].done(null,new h.AudioClip());await flush();h.handlers.get('hide')!();
  h.audio.play([{key:'C02'}]);expect(h.pending).toHaveLength(1);h.handlers.get('show')!();await flush();
  expect(h.sources[0].play).not.toHaveBeenCalled();expect(h.sources[1].play).toHaveBeenCalledTimes(2);h.audio.dispose();
 });
});
describe('实际外层背景音乐策略',()=>{
 it('关卡挂载期间与前后台/开关同时生效，退出后恢复，重试不误开音乐',()=>{
  const src=readFileSync(resolve(here,'../assets/scripts/ui/AppShellView.ts'),'utf8');const ast=createSourceFile('AppShellView.ts',src,ScriptTarget.Latest,true);
  const cls=ast.statements.find(s=>isClassDeclaration(s)&&s.name?.text==='AppShellView');if(!cls||!isClassDeclaration(cls))throw Error('class');
  const method=cls.members.find(m=>isMethodDeclaration(m)&&m.name.getText(ast)==='syncBackgroundMusic');if(!method)throw Error('method');
  const code=transpileModule('class Harness { '+method.getText(ast)+' }',{compilerOptions:{target:ScriptTarget.ES2017}}).outputText;
  let mounted:string|null=null;const AudioSource={AudioState:{PLAYING:1}};
  const Type=new Function('AudioSource','mountedLevelId',code+';return Harness;')(AudioSource,()=>mounted);
  const h=new Type();const source={state:0,play:vi.fn(function(this:any){this.state=1;}),pause:vi.fn(function(this:any){this.state=0;})};
  Object.assign(h,{bgmSource:source,bgmClip:{},state:{settings:{bgmEnabled:true}},appHidden:false});
  h.syncBackgroundMusic();expect(source.play).toHaveBeenCalledTimes(1);
  mounted='L10';h.syncBackgroundMusic();h.syncBackgroundMusic();expect(source.pause).toHaveBeenCalledTimes(1);expect(source.play).toHaveBeenCalledTimes(1);
  mounted=null;h.syncBackgroundMusic();expect(source.play).toHaveBeenCalledTimes(2);
  h.appHidden=true;h.syncBackgroundMusic();expect(source.pause).toHaveBeenCalledTimes(2);
  h.appHidden=false;h.state.settings.bgmEnabled=false;h.syncBackgroundMusic();expect(source.play).toHaveBeenCalledTimes(2);
 });
});
