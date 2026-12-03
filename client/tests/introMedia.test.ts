import {describe,it,expect,vi} from 'vitest';
import {IntroMediaCache,INTRO_VIDEO_URL,introVideoLayout} from '../assets/scripts/ui/IntroMedia';
import {GuideStory} from '../assets/scripts/level/GuideStory';
import {parseLevelConfig} from '../assets/scripts/common/LevelConfig';
import {readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const here=dirname(fileURLToPath(import.meta.url));
const raw=()=>JSON.parse(readFileSync(resolve(here,'../assets/resources/configs/level.guide.json'),'utf8'));
it('首页预加载和播放共享请求，成功后使用已下载的本地路径',async()=>{
 let path:string|null=null;let finish!:(s:string)=>void;
 const download=vi.fn(()=>new Promise<string>(resolve=>{finish=resolve;}));const cache=new IntroMediaCache({cached:()=>path,download});
 const a=cache.preload(),b=cache.preload();expect(download).toHaveBeenCalledOnce();path='/saved/video.mp4';finish(path);
 expect(await a).toBe(path);expect(await b).toBe(path);expect(await cache.preload()).toBe(path);expect(download).toHaveBeenCalledOnce();
});
it('失败后允许重新下载，浏览器走远程视频',async()=>{
 const download=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue('/saved/video.mp4');
 const c=new IntroMediaCache({cached:()=>null,download});await expect(c.preload()).rejects.toThrow('offline');await expect(c.preload()).resolves.toBe('/saved/video.mp4');
 await expect(new IntroMediaCache(null).preload()).resolves.toBe(INTRO_VIDEO_URL);
});
it('剧情数据完整保留A的关键信息，登记字段和首站解锁关系保持一致',()=>{
 const c=parseLevelConfig(raw());const opening=c.openingDialogue!.join('');const closing=c.closingDialogue!.join('');
 for(const term of ['四年后','四年前','十站记忆展','漫画卡','23:17','十七次','维护记录','联络登记'])expect(opening).toContain(term);
 expect(c.openingText).toContain('建立两个时间端的连接');expect(closing).toContain('归档进度：0/10');expect(closing).toContain('南门迎新广场');
 expect(c.puzzle!.answer).toEqual({岗位:'接线员',编号:'07',地点:'南门内侧迎新广场'});expect(c.rewards.progress).toEqual(['node_gate_plaza']);
 const story=new GuideStory(c.openingDialogue!,c.closingDialogue!);story.start('opening');for(let n=0;n<c.openingDialogue!.length;n++)story.advance();expect(story.active).toBe(false);
 expect(c.rewards.progress).not.toContain('node_tree_road');
});
it.each(['openingDialogue','closingDialogue'])('拒绝空白或非数组剧情字段 %s',key=>{
 for(const value of [[],[''],42]){const r=raw();r[key]=value;expect(()=>parseLevelConfig(r)).toThrow();}
});

it.each([[2556,1179],[1950,900],[1280,720],[1024,768],[900,500]])('视频在%d×%d等比居中，跳过按钮不与原生矩形重叠',(w,h)=>{
 const {video:v,skip:s}=introVideoLayout(w,h,100,32,12,8);
 expect(v.width/v.height).toBeCloseTo(1272/720);expect(v.x).toBeCloseTo((w-v.width)/2);expect(v.y).toBeCloseTo((h-v.height)/2);
 expect(v.width).toBeLessThanOrEqual(w);expect(v.height).toBeLessThanOrEqual(h);
 expect(s.x>=v.x+v.width+7.99||s.y+s.height+7.99<=v.y).toBe(true);
 if(w/h>2.1)expect(v.height).toBeCloseTo(h);
});
