import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {transpileModule,ModuleKind,ScriptTarget} from 'typescript';
import * as introMedia from '../assets/scripts/ui/IntroMedia';
import {afterEach,expect,it,vi} from 'vitest';
const here=dirname(fileURLToPath(import.meta.url));
const source=readFileSync(resolve(here,'../assets/scripts/ui/IntroVideoView.ts'),'utf8');
function harness(){
 let resolveSource!:(s:string)=>void;
 const preload=vi.fn(()=>new Promise<string>(resolve=>{resolveSource=resolve;}));
 const handlers=new Map<string,()=>void>();const buttons=new Map<string,()=>void>();const buttonBoxes=new Map<string,any>();const players:any[]=[];
 class Node{static EventType={TOUCH_START:'start',TOUCH_END:'end'};active=true;on(){}removeFromParent(){}destroy(){}}
 class Graphics{rect(){}fill(){}}
 class UITransform{setContentSize(){}}
 const node=()=>Object.assign(new Node(),{addComponent:()=>new Graphics(),getComponent:()=>new UITransform()});
 const wx={createVideo:vi.fn((options:any)=>{
  const events:any={};const p={options,events,play:vi.fn(),pause:vi.fn(),destroy:vi.fn(),onEnded:(fn:any)=>events.end=fn,onError:(fn:any)=>events.error=fn,onPlay:(fn:any)=>events.play=fn};players.push(p);return p;
 }),getWindowInfo:()=>({windowWidth:900,windowHeight:500})};vi.stubGlobal('wx',wx);
 const cc={Node,Graphics,UITransform,Color:class{},Game:{EVENT_HIDE:'hide',EVENT_SHOW:'show'},game:{on:(k:string,f:()=>void)=>handlers.set(k,f),off:(k:string)=>handlers.delete(k)},view:{getVisibleSize:()=>({width:1280,height:720})}};
 const kit={uiNode:node,addLabel:()=>({string:'',node:node()}),makeButton:(_p:any,name:string,_text:string,_w:number,_h:number,_x:number,_y:number,fn:()=>void)=>{buttons.set(name,fn);buttonBoxes.set(name,{width:_w,height:_h,x:_x,y:_y});return node();}};
 const exp:any={};const code=transpileModule(source,{compilerOptions:{module:ModuleKind.CommonJS,target:ScriptTarget.ES2017}}).outputText;
 new Function('require','exports',code)((id:string)=>id==='cc'?cc:id.endsWith('UiKitView')?kit:{...introMedia,IntroMediaCache:class{preload=preload;}},exp);
 const done=vi.fn();const view=new exp.IntroVideoView(node(),done);
 return{view,done,buttons,buttonBoxes,players,handlers,resolve:(path='/saved/video.mp4')=>resolveSource(path)};
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();};
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it('跳过未完成下载后，迟到的结果不能创建播放器，也不能再次推进故事',async()=>{
 const h=harness();h.buttons.get('skip')!();h.resolve();await flush();expect(h.players).toHaveLength(0);expect(h.done).toHaveBeenCalledOnce();expect(h.handlers.size).toBe(0);
 h.buttons.get('skip')!();expect(h.done).toHaveBeenCalledOnce();
});
it('播放原声、视频居中且不遮挡跳过按钮；错误等待重试或跳过，旧回调不推进故事',async()=>{
 const h=harness();expect(h.buttonBoxes.get('skip')).toEqual({width:150,height:48,x:530,y:266.4});h.resolve();await flush();const p=h.players[0];expect(p.options.muted).toBe(false);expect(p.options.autoplay).toBe(true);expect(p.options.showCenterPlayBtn).toBe(false);expect(p.options.y).toBeCloseTo((500-p.options.height)/2);expect(p.options.x).toBeCloseTo((900-p.options.width)/2);
 p.events.play();p.events.error();expect(p.destroy).toHaveBeenCalledOnce();expect(h.done).not.toHaveBeenCalled();p.events.end();expect(h.done).not.toHaveBeenCalled();
 h.buttons.get('retry')!();h.resolve();await flush();const retry=h.players[1];retry.events.play();retry.events.end();retry.events.end();expect(h.done).toHaveBeenCalledOnce();expect(retry.destroy).toHaveBeenCalledOnce();
});
it('下载期间切后台不启动视频，回前台才播放；播放中后台暂停，回来继续',async()=>{
 const h=harness();h.handlers.get('hide')!();h.resolve();await flush();expect(h.players).toHaveLength(0);
 h.handlers.get('show')!();const p=h.players[0];p.events.play();h.handlers.get('hide')!();expect(p.pause).toHaveBeenCalledOnce();h.handlers.get('show')!();expect(p.play).toHaveBeenCalledTimes(2);h.view.dispose();
});
it('加载超时后迟到的结果不复活，用户仍能跳过',async()=>{
 vi.useFakeTimers();const h=harness();vi.advanceTimersByTime(16001);h.resolve();await flush();expect(h.players).toHaveLength(0);expect(h.done).not.toHaveBeenCalled();h.buttons.get('skip')!();expect(h.done).toHaveBeenCalledOnce();
});

it('实际外层入口先播视频，跳过后只挂载第0关，不提前通关或解锁地图',async()=>{
 const ts=await import('typescript');const shell=readFileSync(resolve(here,'../assets/scripts/ui/AppShellView.ts'),'utf8');
 const ast=ts.createSourceFile('AppShellView.ts',shell,ts.ScriptTarget.Latest,true);
 const cls=ast.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text==='AppShellView') as import('typescript').ClassDeclaration;
 const method=cls.members.find(m=>ts.isMethodDeclaration(m)&&m.name.getText(ast)==='enterLevel')!;
 const code=transpileModule('class Harness{'+method.getText(ast)+'}',{compilerOptions:{target:ScriptTarget.ES2017}}).outputText;
 const selected={levelId:'GUIDE',state:'available'};const saved=new Map<string,string>();let ended!:()=>void;
 const mount=vi.fn((_options:any)=>true),music=vi.fn();const Intro=class{constructor(_node:any,done:()=>void){ended=done;}};
 const Type=new Function('getMapNodes','getSelectedMapNode','INTRO_SEEN_KEY','IntroVideoView','mountLevel',code+';return Harness;')(()=>[selected],()=>selected,'intro-seen',Intro,mount);
 const h=new Type();Object.assign(h,{state:{mode:'solo',completedLevelIds:[],settings:{},library:{eggs:[]}},store:{read:(k:string)=>saved.get(k),write:(k:string,v:string)=>saved.set(k,v)},syncBackgroundMusic:music,isValid:true,reportLevelEvent:vi.fn()});
 h.enterLevel();expect(h.introActive).toBe(true);expect(mount).not.toHaveBeenCalled();expect(saved.size).toBe(0);
 h.enterLevel();expect(music).toHaveBeenCalledOnce();ended();expect(mount).toHaveBeenCalledOnce();expect(mount.mock.calls[0][0].levelId).toBe('GUIDE');expect(saved.size).toBe(0);expect(h.state.completedLevelIds).toEqual([]);
 h.state.completedLevelIds=['GUIDE'];h.enterLevel();expect(h.introActive).toBe(true);expect(mount).toHaveBeenCalledOnce();ended();expect(mount).toHaveBeenCalledTimes(2);
});
