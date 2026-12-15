import { readFileSync } from 'node:fs';
import { resolve,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileModule,ModuleKind,ScriptTarget,createSourceFile,SyntaxKind,isClassDeclaration,isMethodDeclaration } from 'typescript';
import { LevelRuntime } from '../assets/scripts/level/LevelRuntime';
import { LevelSound } from '../assets/scripts/level/LevelSound';
import { parseLevelConfig } from '../assets/scripts/common/LevelConfig';
import { afterEach,describe,it,expect,vi } from 'vitest';
const here=dirname(fileURLToPath(import.meta.url));
function harness(){
 const pending:{key:string,done:(err:Error|null,clip:any)=>void}[]=[];
 const sources:any[]=[];const handlers=new Map<string,()=>void>();let enabled=true;
 class AudioClip {addRef=vi.fn();decRef=vi.fn();getDuration=()=>1;}
 class AudioSource {
  playing=false;loop=false;currentTime=0;clip:any;
  play=vi.fn(()=>{this.playing=true;this.node.emit('started');});stop=vi.fn(()=>{this.playing=false;});
  static AudioState={PLAYING:1};
  static EventType={STARTED:'started',ENDED:'ended'};
  node:any;
 }
 class Node {isValid=true;events=new Map<string,Set<()=>void>>();on(k:string,f:()=>void){if(!this.events.has(k))this.events.set(k,new Set());this.events.get(k)!.add(f);}off(k:string,f:()=>void){this.events.get(k)?.delete(f);}emit(k:string){this.events.get(k)?.forEach(f=>f());}constructor(public name=''){} addChild(){} addComponent(Type:any){const s=new Type();s.node=this;sources.push(s);return s;}}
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
  h.appHidden=false;h.state.settings.bgmEnabled=true;h.introActive=true;h.syncBackgroundMusic();expect(source.play).toHaveBeenCalledTimes(2);
  h.introActive=false;h.syncBackgroundMusic();expect(source.play).toHaveBeenCalledTimes(3);
 });
});

it('盖章落点声使用已准备好的独立通道，不等待正在播放的获得物品声，后台停止',async()=>{
 vi.useFakeTimers();const h=harness();const ready=h.audio.prepare('C06');h.pending[0].done(null,new h.AudioClip());await ready;
 h.audio.play([{key:'C01'}]);h.pending[1].done(null,new h.AudioClip());await flush();
 expect(h.sources[3].play).toHaveBeenCalledOnce();h.audio.playImpact('C06');expect(h.sources[2].play).toHaveBeenCalledOnce();
 expect(h.pending).toHaveLength(2);h.handlers.get('hide')!();expect(h.sources[2].playing).toBe(false);h.audio.playImpact('C06');expect(h.sources[2].play).toHaveBeenCalledOnce();h.audio.dispose();
});

it('平台播放器晚于play调用启动时，操作声不会被提前停止',async()=>{
 vi.useFakeTimers();const h=harness();h.sources[0].play.mockImplementationOnce(()=>{});h.audio.play([{key:'C03'}]);
 h.pending[0].done(null,new h.AudioClip());await flush();await vi.advanceTimersByTimeAsync(1500);expect(h.sources[0].stop).not.toHaveBeenCalled();
 h.sources[0].node.emit('started');await vi.advanceTimersByTimeAsync(999);expect(h.sources[0].stop).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(1);expect(h.sources[0].stop).toHaveBeenCalledOnce();h.audio.dispose();
});

it('图书馆镂空片和借阅卡实际入包时即播获得声，不被未开始的书架动作阻塞',async()=>{
 vi.useFakeTimers();const h=harness();
 const config=parseLevelConfig(JSON.parse(readFileSync(resolve(here,'../assets/resources/configs/level.04.json'),'utf8')));
 const runtime=new LevelRuntime(config,{mode:'solo',restore:{inventory:[],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:'drawer_open',B:'main'}}});
 const sound=new LevelSound(config,cues=>h.audio.play(cues));runtime.on('item:obtained',({item})=>sound.pickup(item));
 const ready=h.audio.prepare('C01');h.pending[0].done(null,new h.AudioClip());await ready;
 h.sources[0].play.mockImplementationOnce(()=>{});h.audio.play([{key:'C03'}]);h.pending[1].done(null,new h.AudioClip());await flush();
 expect(runtime.click('hs_a_stencil').ok).toBe(true);await flush();expect(h.sources[3].play).toHaveBeenCalledOnce();
 runtime.switchView('B');expect(runtime.click('hs_b_card').ok).toBe(true);await flush();expect(h.sources[3].play).toHaveBeenCalledTimes(2);
 expect(runtime.getInventory().map(i=>i.itemId)).toEqual(['transparent_sheet','library_card']);
 runtime.click('hs_b_card');await flush();expect(h.sources[3].play).toHaveBeenCalledTimes(2);
 h.handlers.get('hide')!();expect(h.sources[3].playing).toBe(false);h.audio.dispose();
});
it('通电声预加载后独立播放，不受前一机械声音阻塞，切视角取消时立即停止',async()=>{
 const h=harness();const ready=h.audio.prepare('L10-01');h.pending[0].done(null,new h.AudioClip());await ready;
 h.sources[0].play.mockImplementationOnce(()=>{});h.audio.play([{key:'C03'}]);h.pending[1].done(null,new h.AudioClip());await flush();
 h.audio.play([{key:'L10-01'}]);await flush();expect(h.sources[4].play).toHaveBeenCalledOnce();expect(h.sources[4].clip).toBeDefined();
 h.audio.cancel();expect(h.sources[4].playing).toBe(false);h.audio.dispose();
});
it.each(['C02','C05'])('卡片或拼图声音 %s 在显示时独立播放，不受前一动作阻塞',async key=>{
 const h=harness();const ready=h.audio.prepare(key);h.pending[0].done(null,new h.AudioClip());await ready;
 h.sources[0].play.mockImplementationOnce(()=>{});h.audio.play([{key:'C03'}]);h.pending[1].done(null,new h.AudioClip());await flush();
 h.audio.play([{key}]);await flush();expect(h.sources[4].play).toHaveBeenCalledOnce();h.audio.dispose();
});
it('自然结束和定时结束都到达时，旧声音的回调不会误停下一条声音',async()=>{
 vi.useFakeTimers();const h=harness();h.audio.play([{key:'C03',maxSec:0.2},{key:'C04'}]);
 h.pending[0].done(null,new h.AudioClip());await flush();const oldEnded=[...h.sources[0].node.events.get('ended')][0] as ()=>void;
 await vi.advanceTimersByTimeAsync(200);h.pending[1].done(null,new h.AudioClip());await flush();
 expect(h.sources[0].play).toHaveBeenCalledTimes(2);const stops=h.sources[0].stop.mock.calls.length;oldEnded();
 expect(h.sources[0].stop).toHaveBeenCalledTimes(stops);expect(h.sources[0].playing).toBe(true);h.audio.dispose();
});

it('猫叫使用专属通道，停止彩蛋不打断主线，关闭音效和切后台时不补播',async()=>{
 const h=harness();const ready=h.audio.prepare('C10');h.pending[0].done(null,new h.AudioClip());await ready;
 h.audio.playEgg('C10');expect(h.sources[4].play).toHaveBeenCalledOnce();expect(h.sources[0].play).not.toHaveBeenCalled();
 h.audio.stopEgg();expect(h.sources[4].playing).toBe(false);expect(h.sources[0].stop).not.toHaveBeenCalled();
 h.setEnabled(false);h.audio.playEgg('C10');expect(h.sources[4].play).toHaveBeenCalledOnce();h.setEnabled(true);
 h.handlers.get('hide')!();h.audio.playEgg('C10');expect(h.sources[4].play).toHaveBeenCalledOnce();h.audio.dispose();
});
