import { collectL06 } from './exploreL06';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { fitContain, mapRectIntoBox } from '../assets/scripts/common/Coord';
import { levelConfigPath, parseLevelConfig } from '../assets/scripts/common/LevelConfig';
import { LevelRuntime } from '../assets/scripts/level/LevelRuntime';
import * as eggTapAnimation from '../assets/scripts/level/EggTapAnimation';
import * as trainLayout from '../assets/scripts/level/TrainLayout';
import { trainRoutePoints } from '../assets/scripts/level/TrainRoute';
import { TrainRuntime } from '../assets/scripts/level/TrainRuntime';
import * as dialoguePortrait from '../assets/scripts/common/DialoguePortrait';
import * as routeFragments from '../assets/scripts/level/RouteFragments';
import * as recentKeys from '../assets/scripts/common/RecentKeys';
import * as localStore from '../assets/scripts/ui/LocalStore';
import { GuideStory } from '../assets/scripts/level/GuideStory';
import { GuideTutorial, GUIDE_EGG_TIP, GUIDE_OPENING_INSTRUCTION } from '../assets/scripts/level/GuideTutorial';

const here = dirname(fileURLToPath(import.meta.url));
const configOf = (level: string) => parseLevelConfig(JSON.parse(readFileSync(resolve(here, `../assets/resources/configs/level.${level}.json`), 'utf8')));

// 执行真正的 View 方法，替换 Cocos 节点、Tween 和绘图接口。
// 手动推进 Tween 用于检查异步回调顺序，不模拟 GPU 渲染。
function harness(richTextAvailable = false) {
  class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
  class UITransform { width = 0; height = 0; setContentSize(w: number, h: number) { this.width = w; this.height = h; } setAnchorPoint() {} }
  class UIOpacity { opacity = 255; }
  class Mask { static Type = { GRAPHICS_RECT: 0, GRAPHICS_ELLIPSE: 1 }; enabled = true; }
  class Sprite { static SizeMode = { CUSTOM: 0 }; }
  class Graphics { rect() {} roundRect() {} circle() {} clear() {} fill() {} stroke() {} moveTo() {} lineTo() {} }
  class ScrollView {}
  class Label { static Overflow = { SHRINK: 0, CLAMP: 1 }; static HorizontalAlign = { LEFT: 0, CENTER: 1 }; static VerticalAlign = { TOP: 0, CENTER: 1 }; }
  class ImageAsset {
    refs = 0;
    addRef() { this.refs += 1; return this; }
    decRef(_autoRelease = true) { this.refs -= 1; return this; }
  }
  class SpriteFrame extends ImageAsset {
    originalSize = { width: 100, height: 100 };
    texture = { destroy: vi.fn() };
    destroy = vi.fn();
    static createWithImage(_image: ImageAsset) { return new SpriteFrame(); }
  }
  const loads: { key: string; done: (err: Error | null, asset: any) => void }[] = [];
  class Node {
    static EventType = { TOUCH_START: 'touch-start', TOUCH_MOVE: 'touch-move', TOUCH_END: 'touch-end', TOUCH_CANCEL: 'touch-cancel',
      NODE_DESTROYED: 'node-destroyed', ACTIVE_IN_HIERARCHY_CHANGED: 'active-in-hierarchy-changed' };
    children: Node[] = []; parent: Node | null = null; active = true; isValid = true;
    position = new Vec3(); scale = new Vec3(1, 1, 1); components = new Map<any, any>();
    private listeners = new Map<string, Set<(...args: any[]) => void>>();
    constructor(public name = '') {}
    get activeInHierarchy(): boolean { return this.active && (this.parent?.activeInHierarchy ?? true); }
    addComponent(Type: any): any { const value = new Type(); value.node = this; this.components.set(Type, value); return value; }
    addChild(child: Node) { if (child.parent === this) return; child.parent = this; this.children.push(child); }
    getChildByName(name: string) { return this.children.find(child => child.name === name) ?? null; }
    getComponent(Type: any): any { return this.components.get(Type) ?? null; }
    setPosition(x: number | Vec3, y = 0, z = 0) { this.position = x instanceof Vec3 ? x : new Vec3(x, y, z); }
    setScale(x: number, y: number, z: number) { this.scale = new Vec3(x, y, z); }
    setSiblingIndex(index:number) {
      if (!this.parent) return;
      const siblings=this.parent.children;const old=siblings.indexOf(this);if(old>=0)siblings.splice(old,1);
      siblings.splice(Math.max(0,Math.min(index,siblings.length)),0,this);
    }
    on(type: string, callback: (...args: any[]) => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(callback);
    }
    off(type: string) { this.listeners.delete(type); }
    emit(type: string, ...args: any[]) { this.listeners.get(type)?.forEach(callback => callback(...args)); }
    removeFromParent() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
    destroy() { this.isValid = false; this.emit(Node.EventType.NODE_DESTROYED); }
  }
  const animations: { target: any; steps: (() => void)[]; active: boolean }[] = [];
  const tween = (target: any) => {
    const a = { target, steps: [] as (() => void)[], active: true };
    const chain = {
      delay(_sec:number){a.steps.push(()=>{});return chain;},
      by(_sec:number,_props:object){a.steps.push(()=>{});return chain;},
      to(_sec: number, props: object) { a.steps.push(() => Object.assign(target, props)); return chain; },
      call(callback: () => void) { a.steps.push(callback); return chain; },
      start() { animations.push(a); return chain; },
    }; return chain;
  };
  const complete = () => {
    for (const a of animations.slice()) { for (const step of a.steps) { if (!a.active) break; step(); } a.active = false; }
  };
  const uiNode = (name: string, parent: Node, w = 1, h = 1) => {
    const node = new Node(name); node.parent = parent; parent.children.push(node);
    node.addComponent(UITransform).setContentSize(w, h); return node;
  };
  const cc = {
    Node, UITransform, UIOpacity, Sprite, SpriteFrame, ImageAsset, Graphics, Label, Mask, ScrollView, Vec3,
    Color: class { constructor(public r = 0, public g = 0, public b = 0, public a = 255) {} },
    Layers: { Enum: { UI_2D: 1 } }, sys: { getSafeAreaRect: () => ({ x: 0, y: 0, width: 1280, height: 720 }) },
    ...(richTextAvailable ? { RichText: class {} } : {}),
    resources: { load: (key: string, _type: any, _progress: any, done: (err: Error | null, asset: any) => void) => loads.push({ key, done }) },
    Component: class { node = new Node('level'); },
    _decorator: { ccclass: () => (Type: any) => Type, property: () => () => {} },
    Tween: { stopAllByTarget: (target: any) => { for (const a of animations) if (a.target === target) a.active = false; } },
    tween, view: { getVisibleSize: () => ({ width: 1280, height: 720 }) },
  };
  let sharedKit: any;
  const kit = {
    CORNER_MARGIN:20, CORNER_BUTTON_H:44, CORNER_GAP:8,
    cornerY:(height:number,insets:any,slot:number)=>-height/2+insets.bottom+20+22+slot*52,
    uiNode, COLOR: { buttonEdge: { r: 0, g: 0, b: 0 }, button: {}, chosen: {}, text: {}, textDim: {} }, addLabel: (parent: Node, name: string, text: string, size: number) => { const label = uiNode(name, parent).addComponent(Label); label.string = text; label.fontSize = size; return label; },
    makePanel(parent: Node, name: string, w: number, h: number) { const node = uiNode(name, parent, w, h); node.addComponent(Graphics); return node; }, makeButton(parent: Node, name: string, _text: string, w: number, h: number, x: number, y: number, callback: () => void) {
      const node = uiNode(name, parent, w, h); node.setPosition(x, y); node.addComponent(Graphics);
      uiNode('text', node).addComponent(Label); node.on(Node.EventType.TOUCH_END, callback); return node;
    },
    clearChildren(parent: Node) {
      sharedKit ??= load('UiKitView');
      sharedKit.clearChildren(parent);
    },
    setButtonFill(node: Node, fill: any) { node.getComponent(Graphics).fillColor = fill; },
    ButtonGrid: class { node: Node; constructor(parent: Node, name: string) { this.node = uiNode(name, parent); } render() {} },
  };
  const load = (name: string): any => {
    const code = transpileModule(readFileSync(resolve(here, `../assets/scripts/level/${name}.ts`), 'utf8'), {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2017, experimentalDecorators: true },
    }).outputText;
    const exports: any = {};
    new Function('require', 'exports', code)((id: string) => {
      if (id === 'cc') return cc;
      if (id === './UiKitView') return kit;
      if (id === './LevelAssetsView') return { loadLevelImage: (key: string) => new Promise(resolve => {
        loads.push({ key, done: (_err, asset) => resolve(asset ? asset instanceof SpriteFrame ? { frame: asset } : { image: asset } : null) });
      }) };
      if (id === './RouteFragments') return routeFragments;
      if (id === './GuideStory') return { GuideStory };
      if (id === './GuideTutorial') return { GuideTutorial, GUIDE_EGG_TIP, GUIDE_OPENING_INSTRUCTION };
      if (id === './GuideTutorialView') return { GuideTutorialView: load('GuideTutorialView') };
      if (id === './HintHistoryView') return { HintHistoryView: load('HintHistoryView') };
      if (id === '../ui/LocalStore') return localStore;
      if (id === './RoutePuzzleView') return { RoutePuzzleView: load('RoutePuzzleView') };
      if(id==='../common/RecentKeys')return recentKeys;
      if (id === '../common/DialoguePortrait') return dialoguePortrait;
      if (id === './TrainView') return { TrainView: load('TrainView') };
      if (id === './TapEggView') return { TapEggView: load('TapEggView') };
      if (id === './EggTapAnimation') return eggTapAnimation;
      if (id === './TrainLayout') return trainLayout;
      if (id === './TrainRoute') return { trainRoutePoints };
      if (id === '../common/Coord') return { fitContain, mapRectIntoBox };
      if (id === '../common/LevelConfig') return { levelConfigPath, parseLevelConfig };
      return {};
    }, exports);
    return name === 'UiKitView' ? exports : exports[name];
  };
  const viewFor = (runtime: LevelRuntime, config = configOf('04')) => {
    const View = load('LevelView'); const view = new View();
    view.runtime = runtime; view.config = config; view.collectDetailKeys(config); view.insets = () => ({top:0,bottom:0,left:0,right:0});
    view.box = { width: 1280, height: 720 }; view.originalSize = { width: 1672, height: 941 };
    view.effectLayer = uiNode('effects', view.node);
    view.loadFrame = (_key: string, done: (frame: any) => void) => done({ originalSize: view.originalSize });
    runtime.on('hotspot:used', (event) => view.onHotspotUsed(event));
    runtime.on('state:changed', (state) => view.syncRevealOverlays(state, false));
    return view;
  };
  return { load, Node, UITransform, UIOpacity, SpriteFrame, ImageAsset, Label, Graphics, Mask, loads, animations, complete, viewFor };
}

describe('共用按钮按压反馈', () => {
  it.each(['rectangle', 'circle'])('%s 按下缩小视觉，触摸区域不变，松手只执行一次操作', (shape) => {
    const h = harness(); const kit = h.load('UiKitView');
    const root = new h.Node('root'); const clicked = vi.fn();
    const button = shape === 'circle'
      ? kit.makeCircleButton(root, 'button', '背包', 84, 100, 120, clicked)
      : kit.makeButton(root, 'button', '提示 (3)', 132, 44, 100, 120, clicked);
    const size = button.getComponent(h.UITransform);
    const initialSize = { width: size.width, height: size.height };
    const text = button.getChildByName('text');
    const restY = text.position.y;
    button.emit(h.Node.EventType.TOUCH_START);
    expect(text.scale.x).toBe(0.96);
    expect(text.position.y).toBe(restY - 2);
    expect(button.scale.x).toBe(1);
    expect({ width: size.width, height: size.height }).toEqual(initialSize);
    expect(button.position).toMatchObject({ x: 100, y: 120 });
    expect(clicked).not.toHaveBeenCalled();
    button.emit(h.Node.EventType.TOUCH_END);
    expect(clicked).toHaveBeenCalledOnce();
    h.complete();
    expect(text.scale.x).toBe(1);
    expect(text.position.y).toBe(restY);
  });

  it('取消触摸恢复外观且不触发点击，长按期间不会提前执行短按动作', () => {
    const h = harness(); const kit = h.load('UiKitView'); const clicked = vi.fn();
    const button = kit.makeButton(new h.Node(), 'hint', '提示 (3)', 132, 44, 0, 0, clicked);
    button.emit(h.Node.EventType.TOUCH_START);
    expect(clicked).not.toHaveBeenCalled();
    button.emit(h.Node.EventType.TOUCH_CANCEL);
    expect(button.getChildByName('text').scale.x).toBe(1);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('选项选中态和列车状态换色不会被松手恢复成旧色', () => {
    const h = harness(); const kit = h.load('UiKitView'); const picked = vi.fn();
    const grid = new kit.ButtonGrid(new h.Node(), 'options', 2, 160, 48, 8, 8, picked);
    grid.render([{ text: '已选选项', key: 'selected', highlighted: true }]);
    const button = grid.node.children[0];
    button.emit(h.Node.EventType.TOUCH_START);
    button.emit(h.Node.EventType.TOUCH_END);
    h.complete();
    expect(picked).toHaveBeenCalledExactlyOnceWith('selected');
    const graphics = button.getComponent(h.Graphics);
    expect(graphics.fillColor).toEqual(kit.COLOR.chosen);
    button.emit(h.Node.EventType.TOUCH_START);
    kit.setButtonFill(button, kit.COLOR.buttonAlt);
    button.emit(h.Node.EventType.TOUCH_CANCEL);
    expect(graphics.fillColor).toEqual(kit.COLOR.buttonAlt);
    expect(button.getChildByName('text').scale.x).toBe(1);
  });

  it('快速再次按下不会被旧回弹覆盖，隐藏或销毁时终止回弹', () => {
    const h = harness(); const kit = h.load('UiKitView'); const clicked = vi.fn();
    const button = kit.makeButton(new h.Node(), 'button', '提示 (3)', 132, 44, 0, 0, clicked);
    const text = button.getChildByName('text');
    button.emit(h.Node.EventType.TOUCH_START); button.emit(h.Node.EventType.TOUCH_END);
    button.emit(h.Node.EventType.TOUCH_START); h.complete();
    expect(text.scale.x).toBe(0.96); expect(text.position.y).toBe(-2);
    button.active = false; button.emit(h.Node.EventType.ACTIVE_IN_HIERARCHY_CHANGED);
    expect(text.scale.x).toBe(1); expect(text.position.y).toBe(0);
    button.active = true;
    button.emit(h.Node.EventType.TOUCH_START); button.emit(h.Node.EventType.TOUCH_END);
    button.destroy();
    expect(h.animations.every(animation => !animation.active)).toBe(true);
    h.complete(); expect(clicked).toHaveBeenCalledTimes(2);
  });
});

it('面板清理先移除全部旧子节点，再销毁；保留父节点并允许重复清理', () => {
  const h = harness(); const kit = h.load('UiKitView');
  const parent = new h.Node('panel');
  const children = [new h.Node('first'), new h.Node('second')];
  for (const child of children) {
    parent.addChild(child);
    child.destroy = vi.fn(() => {
      expect(child.parent).toBeNull();
      expect(parent.children).not.toContain(child);
    });
  }
  kit.clearChildren(parent);
  expect(parent.children).toEqual([]);
  expect(parent.isValid).toBe(true);
  kit.clearChildren(parent);
  for (const child of children) expect(child.destroy).toHaveBeenCalledOnce();
});

describe('关卡引导与提示回看', () => {
  it('完整 UI 流程保留 A 的提示和切换教学，B 步骤临时回 A 仅隐藏且不推进', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.guideTutorial = new GuideTutorial('solo', 'A'); view.guideTutorial.finishOpening('A');
    let shown = false;
    view.guideTutorialView = { render: vi.fn(() => { shown = true; }), hide: vi.fn(() => { shown = false; }) };
    view.switchButton = new h.Node('switch'); view.switchButton.addComponent(h.UITransform).setContentSize(96, 96);
    view.hintButton = new h.Node('hint'); view.hintButton.addComponent(h.UITransform).setContentSize(132, 44);
    const target = () => view.guideTutorialView.render.mock.lastCall[0].target;
    view.refreshGuideTutorial(); expect(target()).toBe('hs_a_notice');
    view.onSwitchViewClick(); expect(shown).toBe(false);
    view.onHotspotClick('hs_b_terminal');
    view.onSwitchViewClick(); expect(target()).toBe('hs_a_notice');
    view.onHotspotClick('hs_a_notice'); view.refreshGuideTutorial(); expect(target()).toBe('hint');
    view.onSwitchViewClick(); expect(shown).toBe(false);
    view.openHintHistory(); view.hintHistory.close();
    view.onSwitchViewClick(); expect(target()).toBe('hint');
    view.openHintHistory(); view.hintHistory.close(); view.refreshGuideTutorial();
    expect(target()).toBe('switch');
    expect(view.guideTutorialView.render.mock.lastCall[0].text).toContain('切换视角');
    view.onSwitchViewClick(); expect(target()).toBe('hs_b_terminal');
    const terminal = view.guideTutorial.step('B');
    view.onSwitchViewClick(); expect(shown).toBe(false);
    view.onHotspotClick('hs_a_notice'); view.openHintHistory(); view.hintHistory.close();
    view.onSwitchViewClick(); expect(view.guideTutorial.step('B')).toEqual(terminal);
    expect(target()).toBe('hs_b_terminal');
    view.onHotspotClick('hs_b_terminal'); view.refreshGuideTutorial(); expect(target()).toBe('hs_b_window');
    const egg = view.guideTutorial.step('B');
    view.onSwitchViewClick(); expect(shown).toBe(false);
    view.onSwitchViewClick(); expect(view.guideTutorial.step('B')).toEqual(egg);
    view.guideTutorial.skipEgg('B'); view.refreshGuideTutorial(); expect(target()).toBe('hs_b_register');
    expect(runtime.getState().hintsRemaining).toBe(3);
  });

  it('提前切换、慢加载和过期图片回调都不会把另一视角的引导画到当前背景', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.guideTutorial.finishOpening();
    view.guideTutorial.recordHotspot('hs_a_notice', 'A');
    view.guideTutorial.recordHintHistory();
    view.guideTutorial.recordViewSwitch('A', 'B');
    view.guideTutorialView = { render: vi.fn(), hide: vi.fn() };
    view.bgNode = new h.Node('bg'); view.bgSprite = { spriteFrame: new h.SpriteFrame() };
    view.switchButton = new h.Node('switch'); view.switchButton.addComponent(h.UITransform).setContentSize(96, 96);
    view.displayedSceneKey = view.sceneKeyOf(runtime.getState());
    const pending: Array<(frame: any) => void> = [];
    view.loadFrame = (_key: string, done: (frame: any) => void) => pending.push(done);
    view.layoutBackground = vi.fn(); view.touchBackdrop = vi.fn();
    view.syncHotspots = vi.fn(); view.refreshHud = vi.fn();
    view.syncRevealOverlays = vi.fn(); view.syncEggOverlays = vi.fn();
    const request = (side: 'A' | 'B') => {
      runtime.switchView(side);
      const state = runtime.getState(); view.renderedSceneKey = view.sceneKeyOf(state); view.renderView(state);
    };
    const frame = { originalSize: { width: 1536, height: 864 } };
    request('B'); view.refreshGuideTutorial();
    expect(view.guideTutorialView.render).not.toHaveBeenCalled();
    view.onHotspotClick('hs_b_terminal');
    expect(view.guideTutorial.step('B').target).toBe('hs_b_terminal');
    pending[0](frame); view.refreshGuideTutorial();
    expect(view.guideTutorialView.render.mock.lastCall[0].target).toBe('hs_b_terminal');
    request('A'); request('B');
    pending[1](frame); // A 的过期请求不得覆盖已经显示的 B。
    expect(view.displayedSceneKey).toBe(view.sceneKeyOf(runtime.getState()));
    pending[2](frame); view.refreshGuideTutorial();
    expect(view.guideTutorialView.render.mock.lastCall[0].target).toBe('hs_b_terminal');
    request('A'); pending[3](frame); view.refreshGuideTutorial();
    expect(view.guideTutorialView.hide).toHaveBeenCalled();
    expect(view.guideTutorial.step('A').visible).toBe(false);
    expect(view.guideTutorial.step('B').target).toBe('hs_b_terminal');
  });

  it('第三步只在 A 显示，A 长按回看后先进入独立切换引导，再切 B 看终端', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.guideTutorial.finishOpening('A'); view.guideTutorial.recordHotspot('hs_a_notice', 'A');
    runtime.switchView('B'); expect(view.guideTutorial.step('B').visible).toBe(false);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const touch = { getUILocation: () => ({ x: 0, y: 0 }) };
    try {
      view.onHintPressStart(touch); clock.mockReturnValue(1600); view.onHintRelease();
      view.hintHistory.close(); expect(view.guideTutorial.step('A').target).toBe('hint');
      runtime.switchView('A');
      view.onHintPressStart(touch); clock.mockReturnValue(2200); view.onHintRelease();
      view.hintHistory.close(); expect(view.guideTutorial.step('A').target).toBe('switch');
      view.onSwitchViewClick();
      expect(runtime.getCurrentView()).toBe('B');
      expect(view.guideTutorial.step('B').target).toBe('hs_b_terminal');
      expect(runtime.getState().hintsRemaining).toBe(3);
    } finally { clock.mockRestore(); }
  });

  it('即使步骤给出错误热点，也不读取另一个视角的坐标', () => {
    const h = harness(); const config = configOf('guide');
    const view = h.viewFor(new LevelRuntime(config, { mode: 'solo' }), config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.guideTutorial.finishOpening();
    view.guideTutorial.step = () => ({ target: 'hs_b_terminal', text: '不应显示' });
    view.guideTutorialView = { render: vi.fn(), hide: vi.fn() };
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.render).not.toHaveBeenCalled();
    expect(view.guideTutorialView.hide).toHaveBeenCalled();
  });

  it('每次刷新都把背包按钮、展开面板和对话放在高亮上方，关闭面板不影响指引', () => {
    const h = harness(); const config = configOf('guide');
    const view = h.viewFor(new LevelRuntime(config, { mode: 'solo' }), config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.guideTutorial.finishOpening();
    view.dialogNode = new h.Node('dialog'); view.node.addChild(view.dialogNode);
    view.inventoryButton = new h.Node('inventory'); view.node.addChild(view.inventoryButton);
    const inventoryPanel = new h.Node('inventoryPanel'); view.node.addChild(inventoryPanel);
    view.inventoryPanel = { node: inventoryPanel };
    const Tutorial = h.load('GuideTutorialView');
    view.guideTutorialView = new Tutorial(view.node);
    for (let n = 0; n < 2; n++) {
      view.refreshGuideTutorial();
      expect(view.node.children.indexOf(view.dialogNode)).toBeGreaterThan(view.node.children.indexOf(view.guideTutorialView.node));
      expect(view.node.children.indexOf(view.inventoryButton)).toBeGreaterThan(view.node.children.indexOf(view.guideTutorialView.node));
      expect(view.node.children.indexOf(inventoryPanel)).toBeGreaterThan(view.node.children.indexOf(view.guideTutorialView.node));
    }
    view.dialogNode.active = false;
    inventoryPanel.active = false;
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.node.active).toBe(true);
    expect(view.guideTutorial.step('A').target).toBe('hs_a_notice');
  });

  it('先标亮开场任务句，拖动不跳步，点击对话结束后才指向海报', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.richDialogue = true;
    view.lineLabel = { string: '', fontColor: null };
    view.dialogNode = new h.Node('dialog');
    view.dialogNode.addComponent(h.UITransform).setContentSize(800, 180);
    view.guideTutorialView = { render: vi.fn(), hide: vi.fn() };
    runtime.on('line:shown', ({ text }) => view.showLine(text));
    view.showLine(config.openingText);
    expect(view.lineLabel.string).toContain(`<color=#FFDF74><b>建立两个时间端的连接</b></color>`);
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.render.mock.lastCall[0].target).toBe('dialog');
    view.dialogDragY = 100; view.dialogDragDistance = 20;
    view.endDialogDrag({ getUILocation: () => ({ y: 100 }) });
    expect(view.guideTutorial.step('A').target).toBe('dialog');
    view.dialogDragY = 100; view.dialogDragDistance = 0;
    view.endDialogDrag({ getUILocation: () => ({ y: 100 }) });
    expect(view.dialogNode.active).toBe(false);
    expect(view.guideTutorialView.render.mock.lastCall[0].target).toBe('hs_a_notice');
    expect(runtime.getState().hintsRemaining).toBe(3);
  });

  it('彩蛋引导可以用按钮跳过，找到彩蛋也会正常继续登记', () => {
    const h = harness(); const Tutorial = h.load('GuideTutorialView');
    const guide = new GuideTutorial('duo', 'B');
    guide.finishOpening(); guide.recordHotspot('hs_b_terminal', 'B');
    guide.recordHintHistory();
    const display = new Tutorial(new h.Node(), () => guide.skipEgg());
    display.render(guide.step('B'), null, { width: 1280, height: 720 }, { top: 0, bottom: 0, left: 0, right: 0 });
    const skip = display.node.getChildByName('skipEgg');
    expect(skip.active).toBe(true);
    skip.emit(h.Node.EventType.TOUCH_END);
    expect(guide.step('B').target).toBe('hs_b_register');
    display.render(guide.step('B'), null, { width: 1280, height: 720 }, { top: 0, bottom: 0, left: 0, right: 0 });
    expect(skip.active).toBe(false);
  });

  it('箭头展示不接管触摸；探索其他热点不推进，点当前目标才推进', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.guideTutorial.finishOpening();
    const Tutorial = h.load('GuideTutorialView');
    view.guideTutorialView = new Tutorial(view.node);
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.node.active).toBe(true);
    expect(view.guideTutorialView.node.listeners.size).toBe(0);
    expect(view.guideTutorialView.node.children.filter((node: any) => node.name !== 'skipEgg').every((node: any) => node.listeners.size === 0)).toBe(true);
    expect(view.guideTutorialView.node.getChildByName('skipEgg').active).toBe(false);
    view.onSwitchViewClick();
    view.onHotspotClick('hs_b_window');
    expect(runtime.getStatus()).toBe('playing');
    expect(view.guideTutorial.step('B').visible).toBe(false);
    view.onSwitchViewClick();
    view.onHotspotClick('hs_a_notice');
    expect(view.guideTutorial.step('A').target).toBe('hint');
    view.openHintHistory();
    view.hintHistory.close();
    expect(view.guideTutorial.step('A').target).toBe('switch');
    view.onSwitchViewClick();
    view.onHotspotClick('hs_b_terminal');
    expect(view.guideTutorial.step('B').target).toBe('hs_b_window');
    view.guideTutorial.skipEgg();
    expect(view.guideTutorial.step('B').target).toBe('hs_b_register');
    expect(runtime.getState().hintsRemaining).toBe(3);
    view.autoHintsEnabled = false;
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.node.active).toBe(false);
  });

  it('特写或表单打开时隐藏箭头，关闭后恢复当前步骤', () => {
    const h = harness(); const config = configOf('guide');
    const view = h.viewFor(new LevelRuntime(config, { mode: 'solo' }), config);
    view.guideTutorial = new GuideTutorial('solo', 'A');
    view.guideTutorial.finishOpening();
    view.guideTutorialView = { render: vi.fn(), hide: vi.fn() };
    view.detailPopup = { isOpen: () => true };
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.render).not.toHaveBeenCalled();
    view.detailPopup = { isOpen: () => false };
    view.formPanel = { node: { active: true } };
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.render).not.toHaveBeenCalled();
    view.formPanel.node.active = false;
    view.refreshGuideTutorial();
    expect(view.guideTutorialView.render).toHaveBeenCalledOnce();
  });

  it('短按解锁，长按回看；松手不额外解锁，反复回看不扣次数', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const touch = { getUILocation: () => ({ x: 10, y: 20 }) };
      view.onHintPressStart(touch); clock.mockReturnValue(1100); view.onHintRelease();
      expect(runtime.getState().hintsRemaining).toBe(2);
      view.onHintPressStart(touch); clock.mockReturnValue(1700); view.update(0);
      expect(view.hintHistory.isOpen()).toBe(true);
      expect(runtime.getState().hintsRemaining).toBe(2);
      view.onHintRelease();
      expect(runtime.getState().hintsRemaining).toBe(2);
      view.hintHistory.close();
      view.onHintPressStart(touch); clock.mockReturnValue(2300); view.onHintRelease();
      expect(view.hintHistory.isOpen()).toBe(true);
      expect(runtime.getState().hints).toEqual([config.hints[0]]);
    } finally { clock.mockRestore(); }
  });

  it('没有已解锁提示时展示空状态；取消长按不消耗提示', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.openHintHistory();
    const content = view.hintHistory.node.getChildByName('card').getChildByName('viewport').getChildByName('content');
    expect(view.hintHistory.node.getChildByName('card').getChildByName('note')).toBeNull();
    expect(content.children[0].getComponent(h.Label).string).toContain('还没有解锁提示');
    expect(content.children[0].getComponent(h.Label).string).not.toContain('短按');
    expect(runtime.getState().hintsRemaining).toBe(3);
    view.hintHistory.close();
    view.onHintPressStart({ getUILocation: () => ({ x: 0, y: 0 }) });
    view.cancelHintPress(); view.onHintRelease();
    expect(runtime.getState().hintsRemaining).toBe(3);
  });

  it('提示用完仍可回看全部内容，回看期间不自动解锁提示', () => {
    const h = harness(); const config = configOf('guide');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    runtime.requestHint(); view.openHintHistory(); view.update(90);
    expect(runtime.getState().hintsRemaining).toBe(2);
    view.hintHistory.close(); runtime.requestHint(); runtime.requestHint();
    view.openHintHistory();
    expect(view.hintHistory.isOpen()).toBe(true);
    expect(runtime.getState().hints).toEqual(config.hints);
    expect(runtime.getState().hintsRemaining).toBe(0);
  });
});

function overlayRuntime() {
  return new LevelRuntime(configOf('04'), { mode: 'solo', initialView: 'B', restore: {
    inventory: ['transparent_sheet'], revealed: [], doneHotspots: [], wrongCount: 0,
    stage: 'grid_plain', views: { A: 'main', B: 'grid_plain' },
  } });
}

describe('上方物品通报', () => {
  it('批量获得合成一句，新物品排队，显示在安全区内上方并自动消失', () => {
    const h = harness(); const Notice = h.load('ItemNoticeView'); const notice = new Notice(new h.Node());
    const inset = { top: 20, bottom: 0, left: 40, right: 0 };
    notice.enqueue('蓝章'); notice.enqueue('磁吸杆'); notice.update(0, 1280, 720, inset);
    expect(notice.label.string).toBe('获得蓝章、磁吸杆！');
    expect(notice.node.position.y).toBe(240); expect(notice.node.position.x).toBe(20);
    notice.update(0.2, 1280, 720, inset);
    expect(notice.opacity.opacity).toBe(255);
    notice.enqueue('空白券'); expect(notice.label.string).toBe('获得蓝章、磁吸杆！');
    notice.update(1.5, 1280, 720, inset); expect(notice.label.string).toBe('获得空白券！');
    notice.update(2, 1280, 720, inset); expect(notice.node.active).toBe(false);
    notice.enqueue('旧局物品'); notice.clear(); notice.update(0.2, 1280, 720, inset);
    expect(notice.node.active).toBe(false); expect(notice.remainingSec()).toBe(0);
  });

  it('最后一步的物品提示能够显示完，已有较长的漫画卡展示时不额外延长', () => {
    const h = harness(); const runtime = overlayRuntime(); const view = h.viewFor(runtime);
    const Notice = h.load('ItemNoticeView'); view.itemNotice = new Notice(view.node);
    view.itemNotice.enqueue('漫画卡'); expect(view.finishTotalHoldSec()).toBe(10.4);
    view.config = { ...configOf('04'), finishCard: undefined, finishHoldSec: undefined, closingText: undefined };
    expect(view.finishTotalHoldSec()).toBe(1.6);
  });
});

describe('背包面板', () => {
  const bagItems = (n: number) => Array.from({ length: n }, (_, i) => ({
    itemId: `i${i}`, name: `道具${i}`, fromNodeId: 'n',
  }));

  it('道具多于可视高度时可以拖动滚动，state:changed 重绘不会跳回顶部', () => {
    const h = harness();
    const Panel = h.load('InventoryPanelView');
    const panel = new Panel(new h.Node('root'), () => {}, () => {});
    panel.openPanel();
    const panelH = panel.refresh(bagItems(10), null, 400);
    expect(panelH).toBeLessThanOrEqual(400);

    const content = panel.content;
    const contentH = content.getComponent(h.UITransform).height;
    const viewH = panel.viewport.getComponent(h.UITransform).height;
    // 格子区比可视区高，多出来的部分靠上下拖动看
    expect(contentH).toBeGreaterThan(viewH);

    const startY = content.position.y;
    content.emit(h.Node.EventType.TOUCH_START, { getUILocation: () => ({ y: 100 }) });
    content.emit(h.Node.EventType.TOUCH_MOVE, { getUILocation: () => ({ y: 180 }) });
    expect(content.position.y).toBeGreaterThan(startY);

    // 限时关每秒一次 state:changed —— 内容没变时不能把滚动位置归零
    const scrolledY = content.position.y;
    panel.refresh(bagItems(10), null, 400);
    expect(content.position.y).toBe(scrolledY);
  });

  it('hidden 的道具不画进格子', () => {
    const h = harness();
    const Panel = h.load('InventoryPanelView');
    const panel = new Panel(new h.Node('root'), () => {}, () => {});
    panel.openPanel();
    panel.refresh([
      { itemId: 'a', name: '展板', fromNodeId: 'n' },
      { itemId: 'b', name: '已就位', fromNodeId: 'n', hidden: true },
    ], null, 400);
    expect(panel.content.children).toHaveLength(1);
  });
});

describe('关卡图片的加载与退出', () => {
  it('快速离开又回到同一场景，迟到的背景回调只刷新最后一次',()=>{
    const h=harness();const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});const v=h.viewFor(r,config);
    v.bgNode=new h.Node('bg');v.bgNode.addComponent(h.UITransform);v.bgSprite={spriteFrame:{}};
    v.layoutBackground=vi.fn();v.refreshHud=vi.fn();v.syncHotspots=vi.fn();v.syncEggOverlays=vi.fn();
    const pending:Array<(frame:any)=>void>=[];v.loadFrame=(_key:string,done:any)=>pending.push(done);
    for(let i=0;i<50;i++){
      r.goToScene(i%2===0?'general':'page1');v.renderedSceneKey=v.sceneKeyOf(r.getState());v.renderView(r.getState());
    }
    for(const done of pending)done({originalSize:{width:1536,height:864}});
    expect(v.layoutBackground).toHaveBeenCalledTimes(1);
  });

  it('慢网连续浏览多张背景，已淘汰请求迟到时不会突破三张缓存上限',async()=>{
    vi.useFakeTimers();
    try {
      const h=harness();const View=h.load('LevelView');const v=new View();
      const keys=Array.from({length:10},(_,i)=>'bg/slow-'+i);const frames=keys.map(()=>new h.SpriteFrame());
      for(const key of keys){v.touchBackdrop(key);v.loadFrame(key,()=>{});}
      for(let i=0;i<keys.length;i++){h.loads[i].done(null,frames[i]);await Promise.resolve();}
      vi.runAllTimers();
      expect(v.frameCache.size).toBe(3);expect(frames.slice(0,7).map(f=>f.refs)).toEqual(Array(7).fill(0));
      v.onDestroy();vi.runAllTimers();expect(frames.map(f=>f.refs)).toEqual(Array(10).fill(0));
    } finally {vi.useRealTimers();}
  });

  it('已淘汰的背景在返回前重新进入，保留当前图片且不释放列车常驻线路图',async()=>{
    vi.useFakeTimers();
    try {
      const h=harness();const View=h.load('LevelView');const v=new View();
      v.loadFrame('bg/L08_train_A',()=>{});
      for(const key of ['bg/one','bg/two','bg/three','bg/four']){v.touchBackdrop(key);v.loadFrame(key,()=>{});}
      v.touchBackdrop('bg/one');v.loadFrame('bg/one',()=>{v.displayedBackdropKey='bg/one';});
      const frames=h.loads.map(()=>new h.SpriteFrame());
      for(let i=h.loads.length-1;i>=0;i--){h.loads[i].done(null,frames[i]);await Promise.resolve();}
      vi.runAllTimers();
      expect(h.loads).toHaveLength(5);expect(v.frameCache.has('bg/one')).toBe(true);
      expect(v.frameCache.has('bg/two')).toBe(false);expect(v.frameCache.has('bg/L08_train_A')).toBe(true);
      expect(frames[0].refs).toBe(1);expect(frames[1].refs).toBe(1);
      v.onDestroy();vi.runAllTimers();expect(frames.map(f=>f.refs)).toEqual(Array(5).fill(0));
    } finally {vi.useRealTimers();}
  });

  it('同一张图并发加载只占一份缓存引用，退出一个关卡不会释放另一个关卡的引用', async () => {
    vi.useFakeTimers();
    try {
      const h = harness(); const View = h.load('LevelView');
      const first = new View(); const second = new View();
      const onFirst = vi.fn(); const onSecond = vi.fn(); const frame = new h.SpriteFrame();
      first.loadFrame('badge', onFirst); first.loadFrame('badge', onSecond);
      expect(h.loads).toHaveLength(1);
      h.loads[0].done(null, frame); await Promise.resolve();
      expect(onFirst).toHaveBeenCalledWith(frame); expect(onSecond).toHaveBeenCalledWith(frame);
      expect(frame.refs).toBe(1);
      second.loadFrame('badge', () => {}); h.loads[1].done(null, frame); await Promise.resolve();
      first.onDestroy(); vi.runAllTimers(); expect(frame.refs).toBe(1);
      second.onDestroy(); vi.runAllTimers(); expect(frame.refs).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('退出后图片和配置才返回，不访问已被 Cocos 清空的缓存，也不再挂载关卡', async () => {
    vi.useFakeTimers();
    try {
      const h = harness(); const View = h.load('LevelView'); const view = new View();
      const done = vi.fn(); view.mount = vi.fn(); const mount = view.mount;
      view.loadFrame('late', done); view.loadConfig(); view.onDestroy();
      view.frameCache = null; view.frameLoads = null; view.config = null;
      const frame = new h.SpriteFrame();
      expect(() => h.loads[0].done(null, frame)).not.toThrow();
      expect(() => h.loads[1].done(null, { json: configOf('05') })).not.toThrow();
      await Promise.resolve();
      expect(done).not.toHaveBeenCalled(); expect(mount).not.toHaveBeenCalled();
      vi.runAllTimers(); expect(frame.refs).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('图片降级加载生成的纹理一并释放；退出后的降级结果不再生成纹理', async () => {
    vi.useFakeTimers();
    try {
      const h = harness(); const View = h.load('LevelView'); const view = new View(); const done = vi.fn();
      view.loadFrame('image-only', done);
      const image = new h.ImageAsset(); h.loads[0].done(null, image); await Promise.resolve();
      const frame = done.mock.calls[0][0]; expect(image.refs).toBe(1);
      view.onDestroy(); vi.runAllTimers();
      expect(frame.destroy).toHaveBeenCalledOnce(); expect(frame.texture.destroy).toHaveBeenCalledOnce();
      expect(image.refs).toBe(0);

      const lateView = new View(); const lateDone = vi.fn();
      lateView.loadFrame('late-image', lateDone);
      lateView.onDestroy(); lateView.frameCache = null; lateView.frameLoads = null;
      const lateImage = new h.ImageAsset();
      expect(() => h.loads[1].done(null, lateImage)).not.toThrow();
      await Promise.resolve(); vi.runAllTimers();
      expect(lateImage.refs).toBe(0); expect(lateDone).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

describe('对话框与倒计时', () => {
  it('BB-129：第 1 关双人操作通关两端都发 level.submit（claimRun 幂等），两端仍进入结算', async () => {
    const h = harness();
    const config = configOf('01');
    const host = new LevelRuntime(config, { mode: 'duo', initialView: 'A' });
    const guest = new LevelRuntime(config, { mode: 'duo', initialView: 'B' });
    host.restoreSnapshot({ ...host.getSnapshot(), inventory: ['stamped_ticket'], revealed: ['hs_a_cabinet'] });

    const views = [host, guest].map((runtime) => {
      const levelView = h.viewFor(runtime, config);
      levelView.levelId = config.levelId;
      levelView.roomCode = 'ROOM01';
      levelView.scheduleOnce = vi.fn();
      levelView.flash = vi.fn();
      levelView.cloud = { submit: vi.fn().mockResolvedValue({}) };
      levelView.onFinish = vi.fn();
      runtime.on('level:success', () => levelView.onLevelSuccess());
      return levelView;
    });
    host.on('sync:out', (event) => guest.applyRemote(event));
    host.tick(1);
    host.selectItem('stamped_ticket');
    expect(host.click('hs_a_cabinet')).toMatchObject({ ok: true, effect: 'used' });

    const [hostView, guestView] = views;
    // 动手的一端先报；对面收到 result 后也补一条 —— 恢复进度 / 丢包时
    // 只要有一条落到服务端，双人榜和搭档档案就都写得进去。两端的用时必须一致，
    // 否则后到的那条会把成绩算成另一个数。
    for (const levelView of views) {
      expect(levelView.cloud.submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        code: 'ROOM01', levelId: 'L01', elapsedMs: 1000,
      }));
    }
    await new Promise(resolve => setImmediate(resolve));
    for (const levelView of views) {
      expect(levelView.onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'success', elapsedSec: 1 }));
    }
  });

  it('双人归零时显示正在确认结果，已排队的表单和键盘回调不能提交', () => {
    const h = harness();
    const config = configOf('05');
    const runtime = new LevelRuntime(config, { mode: 'duo', initialView: 'B' });
    const view = h.viewFor(runtime, config);
    view.statusLabel = { string: '', node: new h.Node('status') };
    view.reportSubmit = vi.fn();
    runtime.on('state:changed', (state) => view.refreshHud(state));

    runtime.tick(config.timeLimitSec!);
    view.onFormSubmit({});
    view.onNumberPadSubmit(['1']);

    expect(view.statusLabel.string).toBe('正在确认结果');
    expect(view.reportSubmit).not.toHaveBeenCalled();
  });

  it('海报直接弹特写，可重复查看，且只有查看后才开放领奖券提交', () => {
    const h = harness(); const config = configOf('01');
    const runtime = new LevelRuntime(config, { mode: 'solo' }); const view = h.viewFor(runtime, config);
    view.openDetail = vi.fn();
    expect(runtime.getState().hotspots.some((spot) => spot.nodeId === 'hs_a_cabinet')).toBe(false);
    view.onHotspotClick('hs_a_poster'); view.onHotspotClick('hs_a_poster');
    expect(view.openDetail).toHaveBeenCalledTimes(2);
    expect(view.openDetail).toHaveBeenLastCalledWith('hs_a_poster');
    expect(runtime.getInventory()).toHaveLength(0);
    expect(runtime.getState().hotspots.find((spot) => spot.nodeId === 'hs_a_cabinet')?.enabled).toBe(true);
  });

  it('大字长文能拖动到末尾，倒计时刷新不会重置阅读位置；短文不显示拖动提示', () => {
    const h = harness(); const config = configOf('05');
    const runtime = new LevelRuntime(config, { mode: 'solo' }); const view = h.viewFor(runtime, config);
    const rect = (name: string, w: number, height: number) => {
      const node = new h.Node(name); node.addComponent(h.UITransform).setContentSize(w, height); return node;
    };
    view.lineLabel = { string: '', fontSize: 28, lineHeight: 38 };
    view.dialogNode = new h.Node('dialog'); view.dialogViewport = rect('viewport', 720, 156);
    view.dialogContent = rect('content', 720, 156); view.dialogScrollHint = { node: new h.Node('scrollHint') };
    runtime.on('line:shown', ({ text }) => view.showLine(text));
    runtime.on('state:changed', (state) => view.refreshHud(state));
    runtime.click('hs_a_ticket_pickup');
    expect(view.dialogScrollHint.node.active).toBe(true);
    view.dialogDragY = 100;
    view.endDialogDrag({ getUILocation: () => ({ y: 160 }) });
    expect(view.dialogScrollY).toBe(60); expect(view.dialogDragY).toBeNull();
    view.scrollDialog(10000);
    const contentHeight = view.dialogContent.getComponent(h.UITransform).height;
    expect(view.dialogContent.position.y - contentHeight).toBeCloseTo(-78);
    const scroll = view.dialogScrollY; runtime.tick(1); expect(view.dialogScrollY).toBe(scroll);
    runtime.say('签到成功。');
    expect(view.dialogScrollHint.node.active).toBe(false); expect(view.dialogScrollY).toBe(0);
    expect(view.lineLabel.fontSize).toBe(28);
  });

  it('放宽后的点餐表单仍能完整放进较窄的屏幕', () => {
    const h = harness(); const config = configOf('05');
    const runtime = new LevelRuntime(config, { mode: 'solo' }); const view = h.viewFor(runtime, config);
    const Form = h.load('FormPanelView'); const form = new Form(view.node, () => {}, () => {});
    form.applySpec(runtime.getState().input);
    view.box = { width: 640, height: 720 }; view.dialogTopY = -164;
    view.insets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });
    view.layoutInputPanel(form.node);
    const size = form.node.getComponent(h.UITransform);
    expect(size.width * form.node.scale.x).toBeLessThanOrEqual(592);
    expect(size.height * form.node.scale.y).toBeLessThanOrEqual(524);
    expect(form.node.scale.x).toBe(form.node.scale.y);
  });

  function dialogView() {
    const h = harness(); const config = configOf('05');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config);
    view.lineLabel = { string: '', color: null };
    view.dialogNode = new h.Node('dialog');
    view.scheduleOnce = vi.fn();
    runtime.on('line:shown', ({ text }) => view.showLine(text));
    runtime.on('state:changed', (state) => view.refreshHud(state));
    return { runtime, view };
  }

  it('缺少餐券时的提示保留到下一次操作，不被倒计时清掉', () => {
    const { runtime, view } = dialogView();
    runtime.switchView('B');
    view.onHotspotClick('hs_b_order_terminal');
    expect(view.lineLabel.string).toContain('先在签到台');
    runtime.tick(1);
    expect(view.dialogNode.active).toBe(true);
    expect(view.lineLabel.string).toBe(runtime.getState().lastLine);
    runtime.switchView('A');
    expect(view.dialogNode.active).toBe(false);
  });

  it('还没有读过线索时查看提示，提示不会在下一秒消失', () => {
    const { runtime, view } = dialogView();
    view.onHintClick();
    runtime.tick(1);
    expect(view.lineLabel.string).toBe(configOf('05').hints[0]);
    expect(view.dialogNode.active).toBe(true);
    expect(runtime.getState().hintsRemaining).toBe(2);
    runtime.reset();
    expect(view.lineLabel.string).toBe(configOf('05').openingText);
  });

  it('自动提示等待无操作阈值，关闭新手提示后仍能手动查看', () => {
    const { runtime, view } = dialogView();
    view.update(89);
    expect(runtime.getState().hintsRemaining).toBe(3);
    runtime.noteActivity();
    view.update(89);
    expect(runtime.getState().hintsRemaining).toBe(3);
    view.update(1);
    expect(runtime.getState().hintsRemaining).toBe(2);

    view.autoHintsEnabled = false;
    view.update(90);
    expect(runtime.getState().hintsRemaining).toBe(2);
    view.onHintClick();
    expect(view.lineLabel.string).toBe(configOf('05').hints[1]);
  });
});

describe('特写与表单表现', () => {
  it('子节点先被 Cocos 销毁后，关卡清理仍能完成退订和资源释放', () => {
    const h = harness(); const config = configOf('05');
    const view = h.viewFor(new LevelRuntime(config, { mode: 'solo' }), config);
    const Popup = h.load('DetailPopupView'); const Form = h.load('FormPanelView');
    const Notice = h.load('ItemNoticeView');
    view.detailPopup = new Popup(view.node, (_key: string, done: (frame: any) => void) => done({ originalSize: { width: 100, height: 100 } }));
    view.detailPopup.open('badge', 'pop');
    view.formPanel = new Form(view.node, () => {}, () => {});
    view.itemNotice = new Notice(view.node); view.itemNotice.enqueue('值班牌');
    const off = vi.fn(); const stop = vi.fn();
    view.unsubs = [off]; view.sync = { stop }; view.releaseAllFrames = vi.fn();

    // 对应真实 Cocos 的销毁顺序：子节点已析构，父组件才收到 onDestroy。
    const destroyChild = (node: any): void => {
      for (const child of node.children.slice()) destroyChild(child);
      node.children = null; node.isValid = false;
      node.setPosition = () => { throw new Error('访问了已销毁节点的位置'); };
      node.getComponent = () => { throw new Error('访问了已销毁节点的组件'); };
      Object.defineProperty(node, 'active', { set() { throw new Error('修改了已销毁节点的显隐'); } });
    };
    for (const child of view.node.children.slice()) destroyChild(child);

    expect(() => view.onDestroy()).not.toThrow();
    expect(stop).toHaveBeenCalledOnce(); expect(off).toHaveBeenCalledOnce();
    expect(view.releaseAllFrames).toHaveBeenCalledOnce();
    expect(view.detailPopup.image).toBeNull();
    expect(view.itemNotice.pending).toEqual([]);
  });

  it('第 4 关书架使用明显放大回弹，其他特写保持原来的入场方式', () => {
    const config = configOf('04');
    const shelf = config.views.A.hotspots.find((h) => h.nodeId === 'hs_a_shelf_order')!;
    expect(shelf.detailAnimation).toBe('zoom');
    expect(config.views.B.hotspots.find((h) => h.nodeId === 'hs_b_return_slot')?.detailAnimation).toBe('pop');
    const h = harness(); const Popup = h.load('DetailPopupView');
    const popup = new Popup(new h.Node(), (_key: string, done: (frame: any) => void) => done({ originalSize: { width: 100, height: 100 } }));
    popup.open(shelf.detailKey, shelf.detailAnimation);
    expect(popup.image.scale.x).toBe(0.72);
    h.animations[0].steps[0](); expect(popup.image.scale.x).toBe(1.04);
    h.complete(); expect(popup.image.scale.x).toBe(1);
    expect(popup.image.getComponent(h.UIOpacity).opacity).toBe(255);
  });

  it('关闭、连续打开同一图片时，旧加载回调和旧 Tween 均失效', () => {
    const h = harness(); const Popup = h.load('DetailPopupView');
    const pending: ((frame: any) => void)[] = [];
    const popup = new Popup(new h.Node(), (_key: string, done: (frame: any) => void) => pending.push(done));
    const frame = { originalSize: { width: 100, height: 100 } };
    popup.open('same', 'pop'); popup.open('same', 'rise'); pending[0](frame);
    expect(popup.isOpen()).toBe(false);
    pending[1](frame); expect(popup.isOpen()).toBe(true);
    const holder = popup.image; expect(holder.position.y).toBe(-16);
    popup.close(); h.complete();
    expect(popup.isOpen()).toBe(false); expect(holder.position.y).toBe(-16);
    popup.open('late', 'pop'); popup.close(); pending[2](frame);
    expect(popup.isOpen()).toBe(false);
  });

  it('旧特写直接显示；配置缩放淡入时完成态大小和透明度正确', () => {
    const h = harness(); const Popup = h.load('DetailPopupView');
    const popup = new Popup(new h.Node(), (_key: string, done: (frame: any) => void) => done({ originalSize: { width: 100, height: 100 } }));
    popup.open('old'); expect(h.animations).toHaveLength(0);
    popup.open('new', 'pop'); expect(popup.image.scale.x).toBe(0.92);
    h.complete(); expect(popup.image.scale.x).toBe(1);
    expect(popup.image.getComponent(h.UIOpacity).opacity).toBe(255);
  });

  it('点餐答错保留选项；抖动不改变布局，关闭立即停止', () => {
    const h = harness(); const Form = h.load('FormPanelView'); const config = configOf('05');
    const form = new Form(new h.Node(), () => {}, () => {});
    const runtime = new LevelRuntime(config, { mode: 'solo', restore: {
      inventory: ['meal_voucher'], revealed: [], doneHotspots: [], wrongCount: 0, stage: '', views: { A: null, B: null },
    } });
    form.applySpec(runtime.getState().input);
    const chosen = { ...config.puzzle!.answer, 套餐结算: 'A 套餐' };
    for (const [label, value] of Object.entries(chosen)) form.pick(label, value);
    form.node.setPosition(0, 80, 0); form.node.setScale(0.7, 0.7, 1);
    const view = h.viewFor(runtime, config); view.levelId = 'L05'; view.formPanel = form; view.reportSubmit = vi.fn();
    runtime.on('answer:wrong', () => form.shake()); view.onFormSubmit(chosen);
    expect(runtime.getState().attemptsLeft).toBe(4); expect(form.chosen).toEqual(chosen);
    form.setVisible(false); h.complete();
    expect(form.body.position.x).toBe(0); expect(form.node.position.y).toBe(80); expect(form.node.scale.x).toBe(0.7);
  });
});

describe('显影动画与场景一致性', () => {
  it.each([{ width: 1280, height: 720 }, { width: 1400, height: 600 }, { width: 900, height: 720 }])(
    'L06 各槽位在不同画幅下铺满边框，读档及切回 A 后位置保持一致 %j', (box) => {
      const h = harness(); const config = configOf('06');
      const runtime = new LevelRuntime(config, { mode: 'solo' });
      const view = h.viewFor(runtime, config); view.box = box;
      const slots = config.views.A.hotspots.filter(slot => slot.revealOverlay);
      const assertPlacement = (target: any) => {
        for (const slot of slots) {
          const node = target.revealOverlayNodes.get(slot.nodeId);
          const rect = mapRectIntoBox(slot.rect, view.originalSize, box);
          expect(node.position.x).toBeCloseTo(rect.x);
          expect(node.position.y).toBeCloseTo(rect.y);
          const size = node.getComponent(h.UITransform);
          expect(size.width).toBeCloseTo(rect.w); expect(size.height).toBeCloseTo(rect.h);
          const imageSize = node.getChildByName('image').getComponent(h.UITransform);
          expect(imageSize.width).toBeCloseTo(rect.w); expect(imageSize.height).toBeCloseTo(rect.h);
          expect(node.getComponent(h.Mask)).toBeNull();
        }
      };
      collectL06(runtime);
      for (const slot of slots) {
        const board = slot.acceptedItems![0];
        expect(runtime.useItem(slot.nodeId, board).ok).toBe(true);
      }
      assertPlacement(view);
      const restored = new LevelRuntime(config, { mode: 'solo', restore: runtime.getSnapshot() });
      restored.switchView('B'); restored.switchView('A');
      const restoredView = h.viewFor(restored, config); restoredView.box = box;
      restoredView.syncRevealOverlays(restored.getState(), false);
      assertPlacement(restoredView);
    },
  );

  it('背景图加载晚于叠图时，不清掉正在播放的淡入动画', () => {
    const h = harness(); const runtime = overlayRuntime(); const view = h.viewFor(runtime);
    const pending: ((frame: any) => void)[] = [];
    view.loadFrame = (_key: string, done: (frame: any) => void) => pending.push(done);
    view.touchBackdrop = vi.fn(); view.layoutBackground = vi.fn();
    view.syncHotspots = vi.fn(); view.refreshHud = vi.fn(); view.syncEggOverlays = vi.fn();
    view.renderedSceneKey = 'B:grid_plain'; view.renderView(runtime.getState());
    runtime.useItem('hs_b_overlay_entry', 'transparent_sheet');
    const frame = { originalSize: { width: 1672, height: 941 } };
    pending[1](frame); pending[0](frame);
    expect(runtime.getCurrentScene()).toBe('grid_plain');
    expect(view.revealOverlayNodes.has('hs_b_overlay_entry')).toBe(true);
    h.complete(); expect(runtime.getCurrentScene()).toBe('grid_overlay');
  });

  it('资料盒通关时由成功事件打开完结图，操作回调不能再打开一次', () => {
    const h = harness(); const runtime = new LevelRuntime(configOf('04'), { mode: 'solo', initialView: 'B', restore: {
      inventory: ['library_card_returned'], revealed: [], doneHotspots: [], wrongCount: 0,
      stage: 'box_code_correct', views: { A: 'main', B: 'box_code_correct' },
    } });
    const view = h.viewFor(runtime); const open = vi.fn(); view.detailPopup = { open };
    runtime.on('level:success', () => open('details/L04_archive_paper'));
    runtime.selectItem('library_card_returned');
    view.onHotspotClick('hs_b_locker_slot');
    expect(runtime.getStatus()).toBe('playing');
    runtime.click('hs_b_collect_fragment');
    expect(runtime.getStatus()).toBe('success'); expect(open).toHaveBeenCalledTimes(1);
  });

  it('操作成功只播放一次，倒计时刷新不重播，淡入完成才切场景', () => {
    const h = harness(); const runtime = overlayRuntime(); h.viewFor(runtime);
    expect(runtime.useItem('hs_b_overlay_entry', 'transparent_sheet').ok).toBe(true);
    expect(runtime.getCurrentScene()).toBe('grid_plain');
    runtime.tick(1); runtime.tick(1); expect(h.animations).toHaveLength(1);
    h.complete(); expect(runtime.getCurrentScene()).toBe('grid_overlay'); expect(runtime.getInventory()).toEqual([]);
  });

  it.each(['leave', 'timeout'] as const)('%s 打断后旧动画不能把玩家带回目标场景', (action) => {
    const h = harness(); const runtime = overlayRuntime(); const view = h.viewFor(runtime);
    runtime.useItem('hs_b_overlay_entry', 'transparent_sheet');
    if (action === 'leave') runtime.goToScene('main'); else runtime.tick(900);
    view.clearRevealOverlays(); h.complete();
    expect(runtime.getCurrentScene()).toBe(action === 'leave' ? 'main' : 'grid_plain');
    expect(runtime.getStatus()).toBe(action === 'leave' ? 'playing' : 'failed');
  });

  it('动画中保存后恢复，直接显示完成场景，不重播、不重复消耗', () => {
    const runtime = overlayRuntime(); runtime.useItem('hs_b_overlay_entry', 'transparent_sheet');
    const restored = new LevelRuntime(configOf('04'), { mode: 'solo', initialView: 'B', restore: runtime.getSnapshot() });
    const h = harness(); const view = h.viewFor(restored); view.syncRevealOverlays(restored.getState(), false);
    expect(restored.getCurrentScene()).toBe('grid_overlay'); expect(restored.getInventory()).toEqual([]);
    expect(h.animations).toHaveLength(0);
  });

  it('重复远端 use 不重播；其他视角不显示叠图，切回后直接显示完成态', () => {
    const h = harness(); const runtime = overlayRuntime(); runtime.switchView('A'); const view = h.viewFor(runtime);
    const event = { type: 'use' as const, nodeId: 'hs_b_overlay_entry', consumed: ['transparent_sheet'], produced: [] };
    runtime.applyRemote(event); runtime.applyRemote(event); expect(h.animations).toHaveLength(0);
    runtime.switchView('B'); view.syncRevealOverlays(runtime.getState(), false);
    expect(runtime.getCurrentScene()).toBe('grid_overlay'); expect(runtime.getInventory()).toEqual([]);
  });
});

describe('结算成绩异步返回', () => {
  it('透传服务端成绩且不重复触发通关；旧局的迟到结果不能污染重玩', async () => {
    const config = configOf('05');
    const h = harness();
    const runtime = new LevelRuntime(config, { mode: 'solo', restore: {
      inventory: ['meal_voucher'], revealed: [], doneHotspots: [], wrongCount: 0, stage: '', views: { A: null, B: null },
    } });
    const view = h.viewFor(runtime, config);
    const responses: ((result: object) => void)[] = [];
    view.cloud = { submit: vi.fn(() => new Promise(resolve => responses.push(resolve))) };
    view.onFinish = vi.fn(); view.onScore = vi.fn(); view.levelId = 'L05';
    view.reportSubmit(config.puzzle!.answer); runtime.submit(config.puzzle!.answer); view.notifyFinish();
    responses[0]({ correct: true, score: 980, rank: 3, isNewBest: true }); await new Promise(resolve => setImmediate(resolve));
    expect(view.onScore).toHaveBeenCalledWith(expect.objectContaining({ score: 980, rank: 3 }));
    expect(view.onFinish).toHaveBeenCalledTimes(1);
    expect(view.onFinish).toHaveBeenCalledWith(expect.objectContaining({ score: 980, rank: 3 }));
    view.reportSubmit(config.puzzle!.answer);
    runtime.reset(); view.onScore.mockClear();
    responses[1]({ correct: true, score: 999, rank: 1 }); await Promise.resolve();
    expect(view.onScore).not.toHaveBeenCalled(); expect(runtime.getReview().rank).toBeUndefined();
  });
});

describe('结算请求与收尾展示并行', () => {
  function successfulView() {
    const config = configOf('05'); const h = harness();
    const runtime = new LevelRuntime(config, { mode: 'solo', restore: {
      inventory: ['meal_voucher'], revealed: [], doneHotspots: [], wrongCount: 0, stage: '', views: { A: null, B: null },
    } });
    const view = h.viewFor(runtime, config);
    let respond!: (result: object) => void;
    view.cloud = { submit: () => new Promise(resolve => { respond = resolve; }) };
    view.onFinish = vi.fn(); view.onScore = vi.fn(); view.flash = vi.fn(); view.scheduleOnce = vi.fn();
    view.finishDetail = 'details/L05_receipt_success';
    view.levelId = 'L05'; view.reportSubmit(config.puzzle!.answer); runtime.submit(config.puzzle!.answer);
    view.onLevelSuccess();
    return { view, respond };
  }
  it('云请求用掉的 2 秒不会再次加到奖励图、卡片与结尾文字之后', async () => {
    vi.useFakeTimers(); vi.setSystemTime(10000);
    try {
      const { view, respond } = successfulView();
      const total = view.finishTotalHoldSec(); expect(total).toBeCloseTo(10.4);
      await vi.advanceTimersByTimeAsync(2000);
      respond({ correct: true, score: 980, rank: 3 }); await Promise.resolve(); await Promise.resolve();
      expect(view.onFinish).toHaveBeenCalledOnce();
      expect(view.finishRemainingHoldSec() + 2).toBeCloseTo(total);
      expect(view.getReview()).toMatchObject({ score: 980, rank: 3 });
    } finally { vi.useRealTimers(); }
  });
  it('服务端超时仍在同一展示期限内交接；迟到成绩只补发且不重复结算', async () => {
    vi.useFakeTimers(); vi.setSystemTime(10000);
    try {
      const { view, respond } = successfulView();
      await vi.advanceTimersByTimeAsync(3000);
      expect(view.onFinish).toHaveBeenCalledOnce();
      expect(view.finishRemainingHoldSec()).toBeCloseTo(7.4);
      await vi.advanceTimersByTimeAsync(2000);
      respond({ correct: true, score: 980, rank: 3 }); await Promise.resolve(); await Promise.resolve();
      expect(view.onFinish).toHaveBeenCalledOnce(); expect(view.onScore).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('已经消退的道具通报不会被重复扣除展示时间', async () => {
    vi.useFakeTimers(); vi.setSystemTime(10000);
    try {
      const { view, respond } = successfulView();
      view.config = { ...view.config, finishCard: undefined, closingText: undefined }; view.finishDetail = null;
      view.itemNotice = { remainingSec: () => 1.5 };
      await vi.advanceTimersByTimeAsync(2000);
      expect(view.finishRemainingHoldSec()).toBe(1.5);
      respond({ correct: true }); await Promise.resolve(); await Promise.resolve();
    } finally { vi.useRealTimers(); }
  });
});

describe('第七关 B 侧书页', () => {
  it('按原图右页热点来回翻页，异步加载失败可重试；切换视角和看记录不改变列车', () => {
    const h = harness(); const View = h.load('TrainView'); const model = new TrainRuntime(); const before = model.snapshot();
    const pending: { key: string; done: (frame: any) => void }[] = []; const command = vi.fn();
    const book = new View(new h.Node(), { width: 1280, height: 720 }, { left: 0, right: 0, top: 0, bottom: 0 },
      '维护手册文字说明', (key: string, done: (frame: any) => void) => pending.push({ key, done }), command);
    book.render(model.getModel(), 'B', true);
    const manual = book.rules.getChildByName('manualBook'); const turn = manual.getChildByName('turnManualPage');
    expect(turn.position).toMatchObject({ x: 803 + 684 / 2, y: -115 - 623 / 2 });
    expect(turn.getComponent(h.UITransform)).toMatchObject({ width: 684, height: 623 });
    const requests = () => pending.filter(request => request.key.startsWith('bg/L07_B_page'));
    const first = new h.SpriteFrame(); const second = new h.SpriteFrame();
    expect(requests().map(request => request.key)).toEqual(['bg/L07_B_page1']);
    turn.emit(h.Node.EventType.TOUCH_END); expect(requests()).toHaveLength(1);
    requests()[0].done(first); expect(book.manualSprite.spriteFrame).toBe(first);
    expect(book.manualText.node.active).toBe(false);
    turn.emit(h.Node.EventType.TOUCH_END); expect(book.manualPage).toBe(1);
    requests()[1].done(null); expect(book.manualText.node.active).toBe(true);
    book.render(model.getModel(), 'B', true); expect(requests()).toHaveLength(2);
    turn.emit(h.Node.EventType.TOUCH_END); expect(requests().map(request => request.key)).toEqual([
      'bg/L07_B_page1', 'bg/L07_B_page2', 'bg/L07_B_page2',
    ]);
    requests()[2].done(second); expect(book.manualSprite.spriteFrame).toBe(second);
    book.render(model.getModel(), 'A', true); expect(book.rules.active).toBe(false);
    book.render(model.getModel(), 'B', true); expect(book.manualPage).toBe(1);
    turn.emit(h.Node.EventType.TOUCH_END); expect(book.manualPage).toBe(0);
    expect(book.manualSprite.spriteFrame).toBe(first); expect(requests()).toHaveLength(3);
    book.rules.getChildByName('manualRecords').getChildByName('manualTextToggle').emit(h.Node.EventType.TOUCH_END);
    expect(book.manualText.node.active).toBe(true); expect(book.manualSprite.node.active).toBe(false);
    expect(command).not.toHaveBeenCalled(); expect(model.snapshot()).toEqual(before);
  });
});

describe('第七关长文字与对话人物', () => {
  it('手册固定大字号可上下滚动，滚动不翻页；短检测记录居中', () => {
    const h = harness(); const View = h.load('TrainView'); const model = new TrainRuntime();
    const book = new View(new h.Node(), { width: 1280, height: 720 }, { left: 0, right: 0, top: 0, bottom: 0 },
      '维护手册内容。'.repeat(160), () => {}, vi.fn());
    book.render(model.getModel(), 'B', true);
    expect(book.manualText.fontSize).toBe(26);
    expect(book.manualText.overflow).toBe(h.Label.Overflow.CLAMP);
    const viewport = book.manualTextPanel.node;
    const top = book.manualText.node.position.y;
    const event = (y: number) => ({ getUILocation: () => ({ y }) });
    viewport.emit(h.Node.EventType.TOUCH_START, event(100));
    viewport.emit(h.Node.EventType.TOUCH_MOVE, event(400));
    viewport.emit(h.Node.EventType.TOUCH_END, event(500));
    expect(book.manualText.node.position.y).toBe(top + 400); expect(book.manualPage).toBe(0);
    book.render(model.getModel(), 'B', true);
    expect(book.manualText.node.position.y).toBe(top + 400);
    viewport.emit(h.Node.EventType.TOUCH_START, event(500));
    viewport.emit(h.Node.EventType.TOUCH_END, event(-10000));
    expect(book.manualText.node.position.y).toBe(top);
    expect(book.bLogPanel.label.fontSize).toBe(22);
    expect(book.bLogPanel.label.horizontalAlign).toBe(h.Label.HorizontalAlign.CENTER);
    expect(book.bLogPanel.label.verticalAlign).toBe(h.Label.VerticalAlign.CENTER);
  });
  it('小轨使用较大的智能头像；无台词时人物消失，旧图片不能覆盖新人物', () => {
    const h = harness(); const View = h.load('DialoguePortraitView');
    const pending: { key: string; done: (frame: any) => void }[] = [];
    const portraits = new View(new h.Node(), dialoguePortrait.dialoguePortraitLayout(
      { width: 1280, height: 720 }, { left: 0, right: 0, top: 0, bottom: 0 }),
      (key: string, done: (frame: any) => void) => pending.push({ key, done }));
    portraits.render('小轨：收到。\n海海：出发吧。', 'A');
    expect(pending.map(item => item.key)).toEqual(['overlays/A', 'overlays/XiaoGui']);
    const head = new h.SpriteFrame(); head.originalSize = { width: 935, height: 850 };
    pending[1].done(head);
    expect(portraits.slots[1].image.getComponent(h.Mask)).toMatchObject({ enabled: true, type: h.Mask.Type.GRAPHICS_ELLIPSE });
    expect(portraits.slots[1].image.getComponent(h.UITransform).height).toBeGreaterThan(190);
    portraits.render('海海和小明在学四餐厅停下来吃饭。', 'A');
    expect(portraits.slots.every((slot: any) => !slot.node.active)).toBe(true);
    portraits.render('小明：先吃饭。\n海海：好。', 'B');
    pending[0].done(new h.SpriteFrame());
    expect(portraits.slots[0].node.active).toBe(false);
    expect(portraits.slots[0].role).toBe('B'); expect(portraits.slots[1].role).toBe('XiaoMing');
    portraits.render('', 'B');
    pending[2].done(new h.SpriteFrame()); pending[3].done(new h.SpriteFrame());
    expect(portraits.slots.every((slot: any) => !slot.node.active)).toBe(true);
  });
});

it('对话显示姓名粗体，运行时原始台词保持不变；实际图片脚部对齐底边', () => {
  const h = harness(true); const runtime = new LevelRuntime(configOf('05'), { mode: 'solo' });
  const view = h.viewFor(runtime); view.lineLabel = { string: '', fontColor: null, fontSize: 28, lineHeight: 38 };
  runtime.on('line:shown', ({ text }) => view.showLine(text));
  const text = '小轨：归档完成。\n海海：收到。'; runtime.say(text);
  expect(view.lineLabel.string).toBe('<b>小轨：</b>归档完成。\n\n<b>海海：</b>收到。');
  expect(runtime.getState().lastLine).toBe(text);
  const View = h.load('DialoguePortraitView'); const pending: ((frame: any) => void)[] = [];
  const layout = dialoguePortrait.dialoguePortraitLayout({ width: 1280, height: 720 }, { left: 0, right: 0, top: 0, bottom: 0 });
  const portraits = new View(new h.Node(), layout, (_key: string, done: (frame: any) => void) => pending.push(done));
  portraits.render('海海：出发。', 'A');
  const frame = new h.SpriteFrame(); frame.originalSize = { width: 257, height: 868 }; pending[0](frame);
  const slot = portraits.slots[0]; const image = slot.image.getComponent(h.UITransform);
  expect(image.height).toBeGreaterThan(550);
  expect(slot.node.position.y - image.height / 2).toBeCloseTo(layout.bottom);
});

it.each([false, true])('进关引擎富文本可用=%s：对话组件初始化成功，后续背景仍能开始加载', (available) => {
  const h = harness(available); const config = configOf('05'); const runtime = new LevelRuntime(config, { mode: 'solo' });
  const view = h.viewFor(runtime, config);
  view.dialogContent = new h.Node('dialogContent'); view.dialogNode = new h.Node('dialog');
  expect(() => view.createDialogueLabel(904)).not.toThrow();
  view.setDialogText('小轨：归档完成。');
  expect(view.lineLabel.string).toBe(available ? '<b>小轨：</b>归档完成。' : '小轨：归档完成。');
  view.renderedSceneKey = 'A:main';
  view.touchBackdrop = vi.fn(); view.layoutBackground = vi.fn(); view.syncHotspots = vi.fn(); view.refreshHud = vi.fn();
  view.syncRevealOverlays = vi.fn(); view.syncEggOverlays = vi.fn();
  view.loadFrame = vi.fn();
  expect(() => view.renderView(runtime.getState())).not.toThrow();
  expect(view.loadFrame).toHaveBeenCalledWith('bg/L05_A_scene', expect.any(Function));
});


describe('线路残片拼图窗口', () => {
  it('历史已有②也必须本轮领取，不能进第六关就打开拼图', () => {
    const h = harness(); const config = configOf('06');
    const runtime = new LevelRuntime(config, { mode: 'solo' });
    const view = h.viewFor(runtime, config); view.levelId = 'L06';
    const values = new Map<string, string>();
    view.routeStore = { read: (key: string) => values.get(key) ?? null, write: (key: string, value: string) => values.set(key, value) };
    for (const id of routeFragments.ROUTE_FRAGMENTS) routeFragments.collectRouteFragment(view.routeStore, id);
    routeFragments.completeRoutePuzzle(view.routeStore, 2);
    view.routePuzzle = { open: vi.fn(), isOpen:()=>false };
    view.openRoutePuzzle();
    expect(view.routePuzzle.open.mock.calls[0][0]).toEqual({ fragments: [], assembled: 0 });
  });

  it('打开时隐藏关卡退出按钮，轻点空白处收起并恢复按钮', () => {
    const h = harness(); const Puzzle = h.load('RoutePuzzleView');
    const root = new h.Node(); const stage = new h.Node(); root.addChild(stage);
    const exit = new h.Node('LevelMount.exit'); root.addChild(exit);
    const puzzle = new Puzzle(stage, () => {}, () => true);
    puzzle.open({ fragments: [], assembled: 0 });
    expect(exit.active).toBe(false);
    expect(puzzle.node.getChildByName('close')).toBeNull();
    puzzle.node.emit('touch-end', { type: 'touch-end', propagationStopped: false });
    expect(puzzle.isOpen()).toBe(false); expect(exit.active).toBe(true);
  });

  it('未对齐不完成，拖到接口才吸附；结果可重开，关闭回调只执行一次', () => {
    const h = harness(); const Puzzle = h.load('RoutePuzzleView');
    const completed = vi.fn(() => true); const closed = vi.fn();
    const puzzle = new Puzzle(new h.Node(), (_key: string, done: (frame: any) => void) => done({ originalSize: { width: 100, height: 100 } }), completed);
    const state = { fragments: ['route_fragment_1', 'route_fragment_2'], assembled: 0 };
    puzzle.open(state, closed);
    const board = puzzle.node.getChildByName('board'); const piece = board.getChildByName('piece');
    const event = (x: number, y: number) => ({ getUILocation: () => ({ x, y }), propagationStopped: false });
    piece.emit('touch-start', event(0, 0)); piece.emit('touch-end', event(20, 0));
    expect(completed).not.toHaveBeenCalled();
    const fit = fitContain(routeFragments.routePuzzleSpec(2).size, { width: 1170, height: 560 });
    expect(board.getChildByName('base').position.x).toBeCloseTo(-fit.w / 2 + 7 * fit.w / 1527);
    expect(board.getChildByName('base').position.y).toBeCloseTo(-fit.h / 2 + fit.h / 1248);
    piece.emit('touch-start', event(0, 0));
    piece.emit('touch-end', event(-fit.w * 0.15 - 20, fit.h * 0.14));
    expect(completed).toHaveBeenCalledExactlyOnceWith(2);
    expect(board.getChildByName('result')).not.toBeNull();
    puzzle.close(); puzzle.close(); expect(closed).toHaveBeenCalledTimes(1);
    puzzle.open({ ...state, assembled: 2 });
    expect(puzzle.node.getChildByName('board').getChildByName('result')).not.toBeNull();
    expect(puzzle.node.getChildByName('board').getChildByName('piece')).toBeNull();
  });

  it('第七关补上③，保存完成后下次直接查看全图', () => {
    const h = harness(); const Puzzle = h.load('RoutePuzzleView'); const complete = vi.fn(() => true);
    const puzzle = new Puzzle(new h.Node(), (_key: string, done: (frame: any) => void) => done({ originalSize: { width: 100, height: 100 } }), complete);
    const state = { fragments: routeFragments.ROUTE_FRAGMENTS, assembled: 2 };
    puzzle.open(state);
    const board = puzzle.node.getChildByName('board'); const piece = board.getChildByName('piece');
    const fit = fitContain(routeFragments.routePuzzleSpec(3).size, { width: 1170, height: 560 });
    const event = (x: number, y: number) => ({ getUILocation: () => ({ x, y }), propagationStopped: false });
    piece.emit('touch-start', event(0, 0)); piece.emit('touch-end', event(-fit.w * 0.2, fit.h * 0.06));
    expect(complete).toHaveBeenCalledExactlyOnceWith(3);
    expect(board.getChildByName('result')).not.toBeNull();
    puzzle.open({ ...state, assembled: 3 });
    expect(puzzle.node.getChildByName('board').getChildByName('piece')).toBeNull();
  });

  it('残片未齐时仅显示收集提示，不透露图片或获取位置', () => {
    const h = harness(); const Puzzle = h.load('RoutePuzzleView'); const complete = vi.fn(); const loaded: string[] = [];
    const puzzle = new Puzzle(new h.Node(), (key: string, done: (frame: any) => void) => {
      loaded.push(key); done({ originalSize: { width: 2048, height: 1349 } });
    }, complete);
    puzzle.open({ fragments: ['route_fragment_2'], assembled: 0 });
    expect(loaded).toEqual([]);
    expect(puzzle.node.getChildByName('fragmentPreview')).toBeNull();
    expect(puzzle.node.getChildByName('hint').getComponent(h.Label).string).toBe('请在这一关中收集残片！');
    expect(complete).not.toHaveBeenCalled();
  });

  it('加载中关闭或卸载，不复活窗口；缺图仍能退出', () => {
    const h = harness(); const Puzzle = h.load('RoutePuzzleView');
    const pending: ((frame: any) => void)[] = []; const closed = vi.fn();
    const puzzle = new Puzzle(new h.Node(), (_key: string, done: (frame: any) => void) => pending.push(done), () => true);
    const state = { fragments: ['route_fragment_1', 'route_fragment_2'], assembled: 0 };
    puzzle.open(state, closed); puzzle.cancel(); pending[0]({ originalSize: { width: 100, height: 100 } });
    expect(puzzle.isOpen()).toBe(false); expect(closed).not.toHaveBeenCalled();
    puzzle.open(state, closed); pending[1](null);
    expect(puzzle.node.getChildByName('hint').getComponent(h.Label).string).toContain('重试');
    puzzle.close(); expect(closed).toHaveBeenCalledOnce();
  });

  it('第七关先报成绩，关闭拼图后才交接结算；图片不影响计时成绩', () => {
    const h = harness(); const config = configOf('07');
    const runtime = new LevelRuntime(config, { mode: 'solo', restore: {
      inventory: ['route_fragment_3'], revealed: [], doneHotspots: [], wrongCount: 0, stage: '', views: { A: null, B: null },
    } });
    const view = h.viewFor(runtime, config); view.levelId = 'L07';
    view.scheduleOnce=vi.fn();view.detailPopup={open:vi.fn(),close:vi.fn()};
    view.routePuzzle = { open: vi.fn(), isOpen:()=>false }; view.flash = vi.fn(); view.reportSubmit = vi.fn(); view.notifyFinish = vi.fn();
    view.onLevelSuccess();
    expect(view.reportSubmit).toHaveBeenCalledOnce(); expect(view.notifyFinish).not.toHaveBeenCalled();
    expect(view.routePuzzle.open).toHaveBeenCalledOnce();
    expect(view.detailPopup.open).not.toHaveBeenCalled();
    view.routePuzzle.open.mock.calls[0][1](); expect(view.notifyFinish).toHaveBeenCalledOnce();
    expect(view.detailPopup.open).toHaveBeenCalledWith('details/L07_card_2',undefined,undefined,expect.any(Function));
  });
});

describe('关内扫描表单', () => {
  it('纸页整理通过后立即打开扫描题，失败时保留第一题', () => {
    const h = harness(); const config = configOf('09');
    const runtime = new LevelRuntime(config, {mode:'solo', restore:{
      inventory:['seen_A1','seen_A2','seen_A3','seen_A4','seen_B1','seen_B2','seen_B3','seen_B4'],
      revealed:[],doneHotspots:[],wrongCount:0,stage:'main',views:{A:'main',B:'main'},
    }});
    const view = h.viewFor(runtime,config); view.levelId='L09';
    const form = {node:new h.Node(),applySpec:vi.fn(),setVisible:vi.fn(),reset:vi.fn()};
    view.formPanel=form;view.numberPad={node:new h.Node(),applySpec:vi.fn()};view.layoutInputPanel=vi.fn();
    view.onHotspotClick('hs_a_paper_sort');view.onFormSubmit({});
    expect(view.pendingFormNodeId).toBe('hs_a_paper_sort');
    view.onFormSubmit({海海稿:'A1→A2→A3→A4',小明稿:'B1→B2→B3→B4'});
    expect(view.pendingFormNodeId).toBe('hs_a_scanner');
    expect(form.applySpec.mock.calls[form.applySpec.mock.calls.length - 1][0].fields).toHaveLength(4);
    expect(runtime.getCurrentView()).toBe('A');expect(runtime.getCurrentScene()).toBe('main');
  });

  it('候选项打开表单，答错保留，答对只推进扫描、不上报整关成绩', () => {
    const h = harness(); const config = configOf('09');
    const runtime = new LevelRuntime(config, { mode: 'solo', restore: {
      inventory: ['paper_sorted'], revealed: ['hs_a_scanner'], doneHotspots: ['hs_a_paper_sort'], wrongCount: 0, stage: 'main', views: { A: 'main', B: 'main' },
    } });
    const view = h.viewFor(runtime, config); view.levelId = 'L09'; view.reportSubmit = vi.fn();
    const form = { node: new h.Node(), applySpec: vi.fn(), setVisible: vi.fn(), reset: vi.fn() };
    view.formPanel = form; view.numberPad = { node: new h.Node(), applySpec: vi.fn() };
    view.layoutInputPanel = vi.fn();
    view.onHotspotClick('hs_a_scanner');
    expect(form.applySpec.mock.calls[0][0].fields).toHaveLength(4);
    expect(view.pendingFormNodeId).toBe('hs_a_scanner');
    view.onFormSubmit({}); expect(view.pendingFormNodeId).toBe('hs_a_scanner');
    view.onFormSubmit({ 海海稿第三页:'A3', 海海稿第四页:'A4', 小明稿第三页:'B3', 小明稿第四页:'B4' });
    expect(runtime.getCurrentScene()).toBe('main'); expect(runtime.getCurrentView()).toBe('A'); expect(runtime.getStatus()).toBe('playing');
    expect(view.pendingFormNodeId).toBeNull(); expect(view.reportSubmit).not.toHaveBeenCalled();
  });
});


describe('第八关接力棒局部特写', () => {
  it('只裁显示区域，素材尺寸和共享 SpriteFrame 不变', () => {
    const h = harness(); const Popup = h.load('DetailPopupView');
    const frame = { originalSize: { width: 1672, height: 941 } };
    const popup = new Popup(new h.Node(), (_key: string, done: (frame: any) => void) => done(frame));
    popup.open('parts', undefined, [1220,500,225,215]);
    const holder = popup.image; const image = holder.getChildByName('cropImage');
    expect(holder.getComponent(h.Mask)).not.toBeNull();
    const scale = 576 / 215;
    expect(holder.getComponent(h.UITransform).width).toBeCloseTo(225 * scale);
    expect(image.position.x).toBeCloseTo(-225 * scale / 2 - 1220 * scale);
    expect(image.position.y).toBeCloseTo(-576 / 2 - (941 - 500 - 215) * scale);
    expect(frame.originalSize).toEqual({ width:1672, height:941 });
    popup.close(); expect(popup.isOpen()).toBe(false);
  });
  it('取得零件不弹特写，组装和三次升级弹出对应完成图', () => {
    const h = harness(); const config = configOf('08'); const runtime = new LevelRuntime(config, {mode:'solo'});
    const view = h.viewFor(runtime, config); const open = vi.fn(); view.detailPopup = {open};
    for (const id of ['hs_a_bench','hs_a_endcap','hs_a_assemble','hs_a_start_stand','hs_a_square_gate','hs_a_install_magnet']) view.openDetail(id);
    expect(open.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['details/L08_A_baton_assembled','pop'], ['details/L08_A_baton_route_state','pop'],
      ['details/L08_A_baton_direction_state','pop'], ['details/L08_A_baton_magnet_state','pop'],
    ]);
    expect(config.items?.baton).toMatchObject({iconKey:'details/L08_A_baton_assembled'});
    expect(config.views.A.scenes?.assembled).toBeUndefined();
  });
});


describe('使用选项面板间距', () => {
  it.each([[1,56],[3,124],[9,192]])('%i 个选项时，标题、选项与取消按钮之间均留空', (count, gridHeight) => {
    const h = harness(); const Panel = h.load('UsePanelView'); const panel = new Panel(new h.Node(), () => {}, () => {});
    panel.open('请选择', Array.from({length:count}, (_, i) => ({text:String(i),key:String(i)})));
    const body = panel.node.getChildByName('body'); const items = body.getChildByName('items');
    const cancel = body.getChildByName('cancel'); const hint = body.getChildByName('hint');
    expect(items.position.y - gridHeight / 2 - (cancel.position.y + 24)).toBeGreaterThanOrEqual(12);
    expect(hint.position.y - 20 - (items.position.y + gridHeight / 2)).toBeGreaterThanOrEqual(12);
    expect(body.getComponent(h.UITransform).height).toBe(panel.node.getComponent(h.UITransform).height);
    if (count === 1) expect(items.position.x).toBe(0);
  });
});

describe('第八关操作按钮尺寸', () => {
  it('组装与安装磁片都使用紧凑按钮', () => {
    const h = harness(); const config = configOf('08'); const runtime = new LevelRuntime(config,{mode:'solo'});
    const view = h.viewFor(runtime,config); view.boardLayer = new h.Node(); view.hasBackdrop = true;
    runtime.goToScene('parts'); view.syncHotspots(runtime.getState().hotspots);
    const control = view.hotspotNodes.get('hs_a_assemble').getChildByName('control');
    expect(control.getComponent(h.UITransform).width).toBeLessThanOrEqual(160);
    expect(control.getComponent(h.UITransform).height).toBeLessThanOrEqual(44);
    expect(control.getChildByName('title').getComponent(h.Label).fontSize).toBe(20);
    runtime.goToScene('round'); view.syncHotspots(runtime.getState().hotspots);
    const install = view.hotspotNodes.get('hs_a_install_magnet').getChildByName('control');
    expect(install.getComponent(h.UITransform).width).toBeLessThanOrEqual(160);
    expect(install.getComponent(h.UITransform).height).toBeLessThanOrEqual(44);
    expect(install.getChildByName('title').getComponent(h.Label).string).toBe('安装磁片');
    expect(config.items?.magnet_blue).toMatchObject({iconRect:[1208,532,110,60]});
  });
});


describe('第九关表单与证据显示', () => {
  it('八个选项和字段标签之间有独立间隔，九个选项自动增加行高', () => {
    const h = harness(); const Form = h.load('FormPanelView'); const form = new Form(new h.Node(), () => {}, () => {});
    form.applySpec({ kind:'form',digitCount:0,fields:[{label:'海海稿第三页',options:Array.from({length:8},(_,i)=>String(i))},{label:'下一行',options:['A','B']}] });
    expect(form.node.getComponent(h.UITransform).width).toBe(960);
    const label=form.body.getChildByName('label_0'); const grid=form.body.getChildByName('options_0');
    const right=label.position.x+label.getComponent(h.UITransform).width/2;
    expect(grid.position.x-696/2-right).toBeGreaterThanOrEqual(16);
    const firstHeight=form.node.getComponent(h.UITransform).height;
    form.applySpec({kind:'form',digitCount:0,fields:[{label:'海海稿第三页',options:Array.from({length:9},(_,i)=>String(i))},{label:'下一行',options:['A','B']}]});
    expect(form.node.getComponent(h.UITransform).height).toBeGreaterThan(firstHeight);
  });
  it('证据图保持比例并留边，已放入的证据可以主动查看完整图', () => {
    const h=harness();const config=configOf('09');
    for(const slot of config.views.A.hotspots.filter(s=>s.nodeId.startsWith('hs_a_evidence_slot_'))){
      expect(slot.revealOverlay?.fit).toBe('contain');
      expect(slot.revealOverlay!.rect![2]).toBeLessThan(slot.rect[2]);
    }
    const runtime=new LevelRuntime(config,{mode:'solo',restore:{inventory:[],revealed:[],doneHotspots:['hs_a_evidence_slot_0'],wrongCount:0,stage:'evidence',views:{A:'evidence',B:'main'}}});
    const view=h.viewFor(runtime,config);const open=vi.fn();view.detailPopup={open};
    view.onHotspotClick('hs_a_evidence_slot_0');
    expect(open).toHaveBeenCalledExactlyOnceWith('details/L09_evidence_author');
  });
});

 describe('第十关连续操作回归', () => {
  it('背包底部选中与双击特写都保持滚动位置', () => {
    const h=harness();const Panel=h.load('InventoryPanelView');const inspect=vi.fn();
    const items=Array.from({length:12},(_,i)=>({itemId:String(i),name:String(i),fromNodeId:'n',iconKey:'icon/'+i}));
    let panel:any;
    panel=new Panel(new h.Node(),(id:string)=>panel.refresh(items,id,400),()=>{},inspect);
    panel.openPanel();panel.refresh(items,null,400);panel.scrollBy(650);
    const y=panel.content.position.y;
    panel.content.children[11].emit(h.Node.EventType.TOUCH_END);
    expect(panel.content.position.y).toBe(y);
    panel.content.children[11].emit(h.Node.EventType.TOUCH_END);
    expect(inspect).toHaveBeenCalledExactlyOnceWith('icon/11',undefined);
    expect(panel.content.position.y).toBe(y);
    panel.refresh(items.slice(0,2),'1',400);
    expect(panel.scrollY).toBe(0);
  });
  it('放入棱镜后立即打开方向选项，答对才完成光路校准', () => {
    const h=harness();const config=configOf('10');
    const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['prism','light_path_map'],revealed:[],doneHotspots:[],wrongCount:0,stage:'prism_table',views:{A:'prism_table',B:'f2_west'}}});
    const view=h.viewFor(r,config);view.levelId='L10';
    const open=vi.fn();view.usePanel={node:new h.Node(),open,close:vi.fn()};view.layoutInputPanel=vi.fn();
    r.selectItem('prism');view.onHotspotClick('hs_a_install_prism');
    expect(r.getCurrentScene()).toBe('prism_installed');
    expect(view.pendingUseNodeId).toBe('hs_a_prism');
    expect(open.mock.calls[0][1].map((x:any)=>x.key)).toContain('三角标记朝上');
    expect(r.getInventory().some(i=>i.itemId==='prism_ok')).toBe(false);
    view.onUsePick('三角标记朝上');
    expect(r.getInventory().some(i=>i.itemId==='prism_ok')).toBe(true);
    expect(r.getInventory().some(i=>i.itemId==='prism')).toBe(false);
  });
  it('恢复已放入棱镜的存档后，仍能继续校准而不被已完成操作锁住', () => {
    const h=harness();const config=configOf('10');
    const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['prism','light_path_map'],revealed:[],doneHotspots:['hs_a_install_prism'],wrongCount:0,stage:'prism_table',views:{A:'prism_table',B:'f2_west'}}});
    const view=h.viewFor(r,config);view.usePanel={node:new h.Node(),open:vi.fn(),close:vi.fn()};view.layoutInputPanel=vi.fn();
    view.onHotspotClick('hs_a_install_prism');
    expect(r.getCurrentScene()).toBe('prism_installed');expect(view.pendingUseNodeId).toBe('hs_a_prism');
  });
  it('档案编码表双击打开裁切特写，不弹整张电脑图', () => {
    const h=harness();const config=configOf('10');const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});r.goToScene('f2_archive');
    const view=h.viewFor(r,config);const open=vi.fn();view.detailPopup={open};
    view.onHotspotClick('hs_b_code_table');expect(open).not.toHaveBeenCalled();
    view.onHotspotClick('hs_b_code_table');
    expect(open).toHaveBeenCalledExactlyOnceWith('details/L10_B_comv1',undefined,[0,595,285,285],expect.any(Function));
  });
});

describe('第十关漫画卡缩放', () => {
  it('正面图在槽位内等比居中，卡背不混入陈列，读档后仍可回看', () => {
    const h=harness();const config=configOf('10');
    const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['board_ready','placed_10_1','placed_10_5','placed_10_6','placed_10_7','placed_10_8','placed_10_9'],revealed:[],doneHotspots:['hs_a_card_slot_1','hs_a_card_slot_5','hs_a_card_slot_6','hs_a_card_slot_7','hs_a_card_slot_8','hs_a_card_slot_9'],wrongCount:0,stage:'cards',views:{A:'cards',B:'terminal_open'}}});
    const view=h.viewFor(r,config);view.originalSize={width:1521,height:1476};
    view.loadFrame=(_key:string,done:any)=>done({originalSize:{width:1671,height:941}});
    view.syncRevealOverlays(r.getState(),false);
    for(const id of ['hs_a_card_slot_1','hs_a_card_slot_5','hs_a_card_slot_6','hs_a_card_slot_7','hs_a_card_slot_8','hs_a_card_slot_9']) {
      const overlay=config.views.A.hotspots.find(s=>s.nodeId===id)!.revealOverlay!;
      const patch=mapRectIntoBox(overlay.rect!,view.originalSize,view.box);
      const node=view.revealOverlayNodes.get(id);const size=node.getComponent(h.UITransform);
      expect(size.width).toBeLessThanOrEqual(patch.w + 1e-6);expect(size.height).toBeLessThanOrEqual(patch.h + 1e-6);
      expect(node.position.x+size.width/2).toBeCloseTo(patch.x+patch.w/2);
      expect(node.position.y+size.height/2).toBeCloseTo(patch.y+patch.h/2);
    }
    for (const n of [6,7,8,9]) expect(config.views.A.hotspots.find(s=>s.nodeId===`hs_a_card_slot_${n}`)?.revealOverlay?.assetKey).toBe(`details/L0${n}_card_2`);
    const open=vi.fn();view.detailPopup={open};view.onHotspotClick('hs_a_card_slot_1');
    expect(open).toHaveBeenCalledExactlyOnceWith('details/L01_card_2');
  });
});


it('九宫格的操作按钮固定在画面右侧，尺寸不随卡槽底边缩小', () => {
  const h=harness();const config=configOf('10');const r=new LevelRuntime(config,{mode:'solo'});r.goToScene('cards');
  const view=h.viewFor(r,config);view.originalSize={width:1521,height:1476};view.boardLayer=new h.Node();view.hasBackdrop=true;
  view.syncHotspots(r.getState().hotspots);
  for(const id of ['hs_a_console','hs_a_backs']) {
    const node=view.hotspotNodes.get(id);expect(node.position.x).toBeGreaterThan(1000);
    expect(node.getComponent(h.UITransform).height).toBe(50);
    const control=node.getChildByName('control');expect(control.getComponent(h.UITransform).width).toBe(180);
    expect(control.getComponent(h.UITransform).height).toBe(50);
  }
});

it('九卡未全部归位也能往返翻面，只翻已放入的卡且不弹正面特写', () => {
  const h=harness();const config=configOf('10');
  const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['board_ready','placed_10_1','placed_10_6'],revealed:[],doneHotspots:['hs_a_card_slot_1','hs_a_card_slot_6'],wrongCount:0,stage:'cards',views:{A:'cards',B:'terminal_open'}}});
  const view=h.viewFor(r,config);view.boardLayer=new h.Node();view.hasBackdrop=true;view.originalSize={width:1521,height:1476};
  view.syncHotspots(r.getState().hotspots);view.syncRevealOverlays(r.getState(),false);view.detailPopup={open:vi.fn()};
  const front=view.revealOverlayNodes.get('hs_a_card_slot_1');
  view.onHotspotClick('hs_a_backs');
  expect(view.cardBacksVisible).toBe(true);expect(front.active).toBe(false);
  for(const n of [1,6]) expect(view.hotspotNodes.get(`hs_a_card_slot_${n}`).getChildByName('cardBack').active).toBe(true);
  expect(view.hotspotNodes.get('hs_a_card_slot_6').getChildByName('cardBack').getChildByName('letter').getComponent(h.Label).string).toBe('站');
  expect(view.hotspotNodes.get('hs_a_card_slot_2').getChildByName('cardBack')).toBeNull();
  view.onHotspotClick('hs_a_card_slot_1');expect(view.detailPopup.open).not.toHaveBeenCalled();
  view.onHotspotClick('hs_a_backs');expect(view.cardBacksVisible).toBe(false);expect(front.active).toBe(true);
  expect(view.hotspotNodes.get('hs_a_card_slot_6').getChildByName('cardBack').active).toBe(false);
});

it('取卡10直接弹出结语，关闭后右侧提交入口仍可重开', () => {
  const h=harness();const config=configOf('10');
  const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['release_ready'],revealed:[],doneHotspots:[],wrongCount:0,stage:'released',views:{A:'released',B:'terminal_open'}}});
  const view=h.viewFor(r,config);view.formPanel={node:new h.Node(),applySpec:vi.fn(),setVisible:vi.fn(),reset:vi.fn()};view.numberPad={node:new h.Node(),applySpec:vi.fn(),reset:vi.fn()};view.layoutInputPanel=vi.fn();view.reportSubmit=vi.fn();
  view.onHotspotClick('hs_a_take_card10');expect(view.levelInputNodeId).toBe('hs_a_final_slot');
  expect(r.getCurrentScene()).toBe('released');expect(r.getState().backSceneId).toBeNull();
  view.closeLevelInput();view.onHotspotClick('hs_a_final_slot');expect(view.levelInputNodeId).toBe('hs_a_final_slot');
  view.onFormSubmit({最终结语:'知行相伴谜站终有答案'});expect(r.getStatus()).toBe('success');
  expect(r.getInventory().some(i=>i.itemId==='card_10')).toBe(false);
});


it('翻面也能查看尚在背包中的卡，背字不覆盖物品名称或说明', () => {
  const h=harness();const config=configOf('10');
  const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['card_01','card_06'],revealed:[],doneHotspots:[],wrongCount:0,stage:'cards',views:{A:'cards',B:'terminal_open'}}});
  const view=h.viewFor(r,config);const refresh=vi.fn((_items:any,_selected:any,_height:any)=>200);view.inventoryPanel={isOpen:()=>true,refresh,node:new h.Node()};
  view.cardBacksVisible=true;view.refreshInventoryPanel();
  const backs=refresh.mock.calls[0][0] as any;
  expect(backs.find((i:any)=>i.itemId==='card_01').iconKey).toBe('details/L01_card_1');
  const six=backs.find((i:any)=>i.itemId==='card_06');expect(six.iconKey).toBe('details/L06_card_1');expect(six.faceText).toBeUndefined();expect(six.name).toContain('漫画卡 06');expect(six.desc).toBeUndefined();
  view.cardBacksVisible=false;view.refreshInventoryPanel();
  expect((refresh.mock.calls[1][0] as any).find((i:any)=>i.itemId==='card_06').faceText).toBeUndefined();
  expect(r.getInventory().find(i=>i.itemId==='card_01')?.iconKey).toBe('details/L01_card_2');
});

it('提交结语在重玩上方，后来创建的场景热区不能盖住它，原柜子仍能打开展板', () => {
  const h=harness();const config=configOf('10');
  const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['release_ready','card_10'],revealed:['hs_a_final_slot'],doneHotspots:['hs_a_take_card10'],wrongCount:0,stage:'released',views:{A:'released',B:'terminal_open'}}});
  const view=h.viewFor(r,config);view.boardLayer=new h.Node();view.hasBackdrop=true;view.originalSize={width:1536,height:864};
  view.formPanel={node:new h.Node(),applySpec:vi.fn(),setVisible:vi.fn()};view.numberPad={node:new h.Node(),applySpec:vi.fn(),reset:vi.fn()};view.layoutInputPanel=vi.fn();
  // 刻意在提交按钮之后创建一个较大的场景矩形热点，验证它不会盖住按钮。
  view.syncHotspots(r.getState().hotspots.concat({nodeId:'hs_late_scene',rect:[0,0,1536,864],action:'inspect',enabled:true,done:false}));
  const submit=view.hotspotNodes.get('hs_a_final_slot');const size=submit.getComponent(h.UITransform);
  expect(size.height).toBe(44);expect(submit.position.y-116).toBe(8);
  const x=submit.position.x+size.width/2,y=submit.position.y+size.height/2;
  const hit=view.boardLayer.children.slice().reverse().find((n:any)=>{
    if(!n.name.startsWith('hs_'))return false;
    const box=n.getComponent(h.UITransform);return x>=n.position.x&&x<=n.position.x+box.width&&y>=n.position.y&&y<=n.position.y+box.height;
  });
  expect(hit).toBe(submit);hit.emit(h.Node.EventType.TOUCH_END);expect(view.levelInputNodeId).toBe('hs_a_final_slot');
  const cabinet=view.hotspotNodes.get('hs_a_slot_entry_released');expect(cabinet.getChildByName('control')).toBeNull();
  cabinet.emit(h.Node.EventType.TOUCH_END);expect(r.getCurrentScene()).toBe('cards');
});


it('第七关继承①②并同步给B只读查看，完成③后两方记录一致', () => {
  const h=harness();const config=configOf('07');
  const makeStore=()=>{const values=new Map<string,string>();return {read:(key:string)=>values.get(key)??null,write:(key:string,value:string)=>{values.set(key,value);},remove:(key:string)=>{values.delete(key);}};};
  const A=new LevelRuntime(config,{mode:'duo',initialView:'A',restore:{inventory:['route_fragment_3'],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:null,B:null}}});
  const B=new LevelRuntime(config,{mode:'duo',initialView:'B'});
  const av=h.viewFor(A,config),bv=h.viewFor(B,config);
  av.levelId=bv.levelId='L07';av.playMode=bv.playMode='duo';av.initialView='A';bv.initialView='B';
  av.routeStore=makeStore();bv.routeStore=makeStore();
  routeFragments.mergeRouteBook(av.routeStore,{fragments:routeFragments.ROUTE_FRAGMENTS.slice(),assembled:2});
  av.routePuzzle={open:vi.fn(),isOpen:()=>true};bv.routePuzzle={open:vi.fn(),isOpen:()=>true};
  const send=vi.fn((event:any)=>bv.receiveLevelEvent(event));av.sync={send};
  av.openRoutePuzzle();
  expect(av.routePuzzle.open.mock.calls[0][0].assembled).toBe(2);
  expect(bv.routePuzzle.open.mock.calls[0][2]).toBe(true);
  expect(routeFragments.readRouteBook(bv.routeStore).fragments).toHaveLength(3);
  expect(B.getInventory().some(item=>item.itemId==='route_fragment_3')).toBe(true);
  expect(routeFragments.completeRoutePuzzle(av.routeStore,3)).toBe(true);av.sendRouteBook(true);
  expect(routeFragments.readRouteBook(bv.routeStore).assembled).toBe(3);
});


it('双人旁观不能拖动碎片，单人拖动不再受旧边界限制',()=>{
  const h=harness();const Puzzle=h.load('RoutePuzzleView');const done=vi.fn(()=>true);
  const puzzle=new Puzzle(new h.Node(),(_key:string,cb:any)=>cb({originalSize:{width:1283,height:2048}}),done);
  const book={fragments:routeFragments.ROUTE_FRAGMENTS.slice(),assembled:2};
  puzzle.open(book,undefined,true);let piece=puzzle.node.getChildByName('board').getChildByName('piece');const y=piece.position.y;
  piece.emit(h.Node.EventType.TOUCH_START,{getUILocation:()=>({x:0,y:0})});piece.emit(h.Node.EventType.TOUCH_MOVE,{getUILocation:()=>({x:0,y:-2000})});
  expect(piece.position.y).toBe(y);expect(done).not.toHaveBeenCalled();
  puzzle.open(book);piece=puzzle.node.getChildByName('board').getChildByName('piece');const start=piece.position.y;
  piece.emit(h.Node.EventType.TOUCH_START,{getUILocation:()=>({x:0,y:0})});piece.emit(h.Node.EventType.TOUCH_MOVE,{getUILocation:()=>({x:0,y:-2000})});
  expect(piece.position.y).toBe(start-2000);
});

describe('第十关九宫格统一陈列', () => {
  it.each([{width:1280,height:720},{width:1950,height:900},{width:1024,height:768}])('视口 $width × $height：九张卡等大、同行同列对齐，正反面中心一致',box=>{
    const h=harness();const config=configOf('10');
    const ids=Array.from({length:9},(_,i)=>i+1);
    const runtime=new LevelRuntime(config,{mode:'solo',restore:{
      inventory:['board_ready',...ids.map(n=>`placed_10_${n}`)],revealed:[],
      doneHotspots:ids.map(n=>`hs_a_card_slot_${n}`),wrongCount:0,stage:'cards',views:{A:'cards',B:'terminal_open'},
    }});
    const view=h.viewFor(runtime,config);view.originalSize={width:1521,height:1476};view.box=box;
    view.boardLayer=new h.Node();view.hasBackdrop=true;
    view.loadFrame=(key:string,done:any)=>{
      const meta=JSON.parse(readFileSync(resolve(here,`../assets/levels/${key}.jpg.meta`),'utf8'));
      const size=meta.subMetas.f9941.userData;
      done({originalSize:{width:size.rawWidth,height:size.rawHeight}});
    };
    view.syncHotspots(runtime.getState().hotspots);view.syncRevealOverlays(runtime.getState(),false);
    const rows=[[1,2,3],[6,5,4],[7,8,9]];
    const expectedSize=mapRectIntoBox([0,0,330,330],view.originalSize,box);
    const center=(n:number)=>{
      const front=view.revealOverlayNodes.get(`hs_a_card_slot_${n}`);const size=front.getComponent(h.UITransform);
      // 素材本身近似正方形。保留比例产生的尺寸误差控制在 0.5% 内。
      expect(size.width/expectedSize.w).toBeGreaterThan(0.995);
      expect(size.height/expectedSize.h).toBeGreaterThan(0.995);
      expect(size.width).toBeLessThanOrEqual(expectedSize.w+1e-6);expect(size.height).toBeLessThanOrEqual(expectedSize.h+1e-6);
      return {x:front.position.x+size.width/2,y:front.position.y+size.height/2};
    };
    for(const row of rows)for(const n of row)expect(center(n).y).toBeCloseTo(center(row[0]).y);
    for(let col=0;col<3;col++)for(const row of rows)expect(center(row[col]).x).toBeCloseTo(center(rows[0][col]).x);
    view.onHotspotClick('hs_a_backs');
    for(const n of ids){
      const node=view.hotspotNodes.get(`hs_a_card_slot_${n}`);const back=node.getChildByName('cardBack');const size=back.getComponent(h.UITransform);
      expect(back.active).toBe(true);expect(size.width).toBeCloseTo(expectedSize.w);expect(size.height).toBeCloseTo(expectedSize.h);
      expect(node.position.x+back.position.x).toBeCloseTo(center(n).x);expect(node.position.y+back.position.y).toBeCloseTo(center(n).y);
      expect(view.revealOverlayNodes.get(`hs_a_card_slot_${n}`).active).toBe(false);
    }
    view.onHotspotClick('hs_a_backs');
    for(const n of ids){expect(view.revealOverlayNodes.get(`hs_a_card_slot_${n}`).active).toBe(true);expect(view.hotspotNodes.get(`hs_a_card_slot_${n}`).getChildByName('cardBack').active).toBe(false);}
  });
});

describe('第0关剧情和原教学衔接',()=>{
 function storyView(){
  const h=harness(true);const config=configOf('guide');const runtime=new LevelRuntime(config,{mode:'solo'});const view=h.viewFor(runtime,config);
  view.levelId='GUIDE';view.guideStory=new GuideStory(config.openingDialogue!,config.closingDialogue!);view.guideStory.start('opening');
  view.guideTutorial=new GuideTutorial('solo','A');view.guideTutorialView={hide:vi.fn(),render:vi.fn()};
  view.lineLabel={string:'',fontSize:28,lineHeight:38};view.dialogNode=new h.Node();
  view.flash=vi.fn();view.scheduleOnce=vi.fn();runtime.on('line:shown',({text})=>view.showLine(text));
  return {h,config,runtime,view};
 }
 it('剧情独立于提示开关；剧情中不推进热点、视角、提示或计时，读完再显示任务和箭头',()=>{
  const {config,runtime,view}=storyView();view.autoHintsEnabled=false;view.showLine(config.openingText!);
  expect(view.lineLabel.string).toContain('能听见我说话吗');
  view.onHotspotClick('hs_a_notice');view.onSwitchViewClick();view.onHintClick();
  expect(runtime.getCurrentView()).toBe('A');expect(runtime.getState().hints).toHaveLength(0);
  const before=runtime.getReview().elapsedSec;view.update(10);expect(runtime.getReview().elapsedSec).toBe(before);
  for(let n=0;n<config.openingDialogue!.length;n++)view.advanceGuideStory();
  expect(view.guideStory.active).toBe(false);expect(runtime.getState().lastLine).toContain('建立两个时间端的连接');
  expect(view.guideTutorial.step('A').target).toBe('dialog');
  view.autoHintsEnabled=true;view.dialogDragY=0;view.dialogDragDistance=0;view.endDialogDrag({getUILocation:()=>({y:0})});
  expect(view.guideTutorial.step('A').target).toBe('hs_a_notice');
 });
 it('登记成功后完整读完结尾才交接，不把第一站记成已完成',()=>{
  const {config,runtime,view}=storyView();const done=vi.fn();view.onFinish=done;
  runtime.on('level:success',()=>view.onLevelSuccess());
  runtime.submit({岗位:'接线员',编号:'07',地点:'南门内侧迎新广场'});
  expect(runtime.getStatus()).toBe('success');expect(done).not.toHaveBeenCalled();
  expect(view.lineLabel.string).toContain('0/10');expect(view.lineLabel.string).toContain('联络通道已建立');
  for(let n=0;n<config.closingDialogue!.length-1;n++)view.advanceGuideStory();
  expect(done).not.toHaveBeenCalled();view.advanceGuideStory();expect(done).toHaveBeenCalledOnce();
  expect(done.mock.calls[0][0].unlockedNodeIds).toEqual(['node_gate_plaza']);expect(view.finishRemainingHoldSec()).toBe(0);
 });
 it('重新开始会返回剧情第一页，拖动文字不会翻页',()=>{
  const {runtime,view}=storyView();view.advanceGuideStory();
  const text=view.guideStory.text;view.dialogDragY=0;view.dialogDragDistance=0;view.endDialogDrag({getUILocation:()=>({y:20})});expect(view.guideStory.text).toBe(text);
  // 重开仍使用原有运行时重置路径，已有教学进度不泄漏到新局。
  view.renderView=vi.fn();view.onRestartClick();expect(view.guideStory.isOpening).toBe(true);expect(runtime.getStatus()).toBe('playing');
  expect(view.guideStory.text).toContain('能听见我说话吗');
 });
});

it('盖章声在下压到券面后的落点回调响一次，动画开始和回弹均不重播',()=>{
 const h=harness();const config=configOf('01');const view=h.viewFor(new LevelRuntime(config,{mode:'solo'}),config);
 const impact=vi.fn();view.levelAudio={playImpact:impact};view.stampAnimNode=new h.Node();const stamp=new h.Node();
 const anim=config.views.A.hotspots.find(x=>x.stampAnimation)!.stampAnimation!;
 const done=vi.fn();view.animateStamp(stamp,10,20,anim,done);const steps=h.animations[0].steps;
 steps[0]();steps[1]();expect(stamp.position.y).toBe(20);expect(impact).not.toHaveBeenCalled();
 steps[2]();expect(impact).toHaveBeenCalledExactlyOnceWith('C06');
 for(const step of steps.slice(3))step();expect(impact).toHaveBeenCalledOnce();expect(done).toHaveBeenCalledOnce();
});

it('特写加载与淡入完成后才回调音效，提前关闭的图片不响，遮罩覆盖退出按钮',()=>{
 const h=harness();const Popup=h.load('DetailPopupView');const root=new h.Node();const exit=new h.Node('exit');root.addChild(exit);
 let loaded!:(frame:any)=>void;const shown=vi.fn();const popup=new Popup(root,(_k:string,cb:any)=>loaded=cb);
 popup.open('poster','pop',undefined,shown);expect(shown).not.toHaveBeenCalled();loaded({originalSize:{width:100,height:100}});expect(shown).not.toHaveBeenCalled();
 expect(root.children[root.children.length-1]).toBe(popup.node);h.complete();expect(shown).toHaveBeenCalledOnce();
 popup.open('other','pop',undefined,shown);loaded({originalSize:{width:100,height:100}});popup.close();h.complete();expect(shown).toHaveBeenCalledOnce();
});

it('线路拼图每次真正对齐播放一次音效，查看已拼好的结果不重播',()=>{
 for(const stage of [2,3]){
  const h=harness();const Puzzle=h.load('RoutePuzzleView');const placed=vi.fn();const complete=vi.fn(()=>true);
  const p=new Puzzle(new h.Node(),(_key:string,cb:any)=>cb({originalSize:{width:1606,height:979}}),complete,placed);
  const book={fragments:routeFragments.ROUTE_FRAGMENTS.slice(0,stage),assembled:stage===2?0:2};p.open(book);
  const board=p.node.getChildByName('board');const piece=board.getChildByName('piece');const b=board.getComponent(h.UITransform);
  const x=-b.width*(stage===2?0.15:0.2),y=b.height*(stage===2?0.14:0.06);
  piece.emit(h.Node.EventType.TOUCH_START,{getUILocation:()=>({x:0,y:0})});piece.emit(h.Node.EventType.TOUCH_MOVE,{getUILocation:()=>({x,y})});expect(placed).not.toHaveBeenCalled();
  piece.emit(h.Node.EventType.TOUCH_END,{getUILocation:()=>({x,y})});expect(placed).toHaveBeenCalledOnce();
  p.open({...book,assembled:stage});expect(placed).toHaveBeenCalledOnce();
 }
});

it('漫画卡获得声在卡片图显示之后响，打开特写请求时不提前响',()=>{
 const h=harness();const config=configOf('06');const view=h.viewFor(new LevelRuntime(config,{mode:'solo'}),config);
 const play=vi.fn();const open=vi.fn();view.levelAudio={play};view.pendingCardCues=[{key:'C02'}];view.detailPopup={open};view.scheduleOnce=vi.fn();
 view.presentFinishMedia();expect(play).not.toHaveBeenCalled();expect(open.mock.calls[0][0]).toBe('details/L06_card_2');
 open.mock.calls[0][3]();expect(play).toHaveBeenCalledExactlyOnceWith([{key:'C02'}]);expect(view.pendingCardCues).toEqual([]);
});

it('第10关实际点击档案室入口时把成功进入事件交给音效层，锁定和返回不响',()=>{
 const h=harness();const config=configOf('10');const r=new LevelRuntime(config,{mode:'solo',initialView:'B',restore:{inventory:['power_on'],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:null,B:'f2_west'}}});
 const view=h.viewFor(r,config);const entered=vi.fn();view.levelSound={sceneEntered:entered};
 view.onHotspotClick('hs_b_archive_door');expect(r.getCurrentScene()).toBe('office');expect(entered).toHaveBeenCalledExactlyOnceWith('hs_b_archive_door',true);
});
it('合闸和拾取音效只归操作所属视角，对端同步不响，切视角清理旧声音',()=>{
 const h=harness();const config=configOf('10');const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});const view=h.viewFor(r,config);
 const used=vi.fn(),pickup=vi.fn(),cancel=vi.fn();view.levelSound={used,pickup};view.levelAudio={cancel};
 const event={nodeId:'hs_a_b1_main',viewId:'A',produced:['power_on'],consumed:[]};view.onHotspotUsed(event);expect(used).not.toHaveBeenCalled();
 r.switchView('A');view.onHotspotUsed(event);expect(used).toHaveBeenCalledOnce();
 view.playPickupSound({itemId:'crank',name:'摇柄',fromNodeId:'hs_a_pick_crank'});expect(pickup).toHaveBeenCalledOnce();
 r.switchView('B');view.playPickupSound({itemId:'crank',name:'摇柄',fromNodeId:'hs_a_pick_crank'});expect(pickup).toHaveBeenCalledOnce();
 view.setSoundView('A');view.setSoundView('B');expect(cancel).toHaveBeenCalledOnce();
});

it.each(['fronts-first','background-first','fallback-then-retry'])('第10关离开卡柜后重进，加载顺序%s不改变正反面九宫格布局',order=>{
 const h=harness();const config=configOf('10');const ids=Array.from({length:9},(_,i)=>i+1);
 const r=new LevelRuntime(config,{mode:'solo',restore:{inventory:['board_ready',...ids.map(n=>`placed_10_${n}`)],revealed:[],doneHotspots:ids.map(n=>`hs_a_card_slot_${n}`),wrongCount:0,stage:'cards',views:{A:'cards',B:'terminal_open'}}});
 const view=h.viewFor(r,config);view.originalSize={width:1536,height:864};view.bgNode=new h.Node();view.bgNode.addComponent(h.UITransform);view.bgSprite={spriteFrame:{}};view.boardLayer=new h.Node();
 view.renderedSceneKey='A:cards';view.displayedSceneKey='A:f1';view.refreshHud=vi.fn();
 const state=r.getState();let background!:(frame:any)=>void;const fronts:Array<()=>void>=[];
 view.loadFrame=(key:string,done:any)=>{
  if(key===state.assetKey){background=done;return;}
  const meta=JSON.parse(readFileSync(resolve(here,`../assets/levels/${key}.jpg.meta`),'utf8'));const size=meta.subMetas.f9941.userData;
  const finish=()=>done({originalSize:{width:size.rawWidth,height:size.rawHeight}});
  if(order!=='background-first')finish();else fronts.push(finish);
 };
 if(order==='fallback-then-retry'){view.displayedSceneKey='A:cards';view.syncRevealOverlays(state,false);expect(view.revealOverlayNodes.size).toBe(9);}
 view.renderView(state);view.syncRevealOverlays(state,false);if(order!=='fallback-then-retry')expect(view.revealOverlayNodes.size).toBe(0);
 background({originalSize:{width:1521,height:1476}});for(const finish of fronts)finish();
 for(const row of [[1,2,3],[6,5,4],[7,8,9]])for(const n of row){
  const spot=config.views.A.hotspots.find(x=>x.nodeId===`hs_a_card_slot_${n}`)!;
  const patch=mapRectIntoBox(spot.revealOverlay!.rect!,{width:1521,height:1476},view.box);
  const node=view.revealOverlayNodes.get(spot.nodeId);const size=node.getComponent(h.UITransform);
  expect(node.position.x+size.width/2).toBeCloseTo(patch.x+patch.w/2);expect(node.position.y+size.height/2).toBeCloseTo(patch.y+patch.h/2);
  expect(size.width).toBeLessThanOrEqual(patch.w+1e-6);expect(size.height).toBeLessThanOrEqual(patch.h+1e-6);
 }
 view.onHotspotClick('hs_a_backs');view.onHotspotClick('hs_a_backs');
 for(const n of ids)expect(view.revealOverlayNodes.get(`hs_a_card_slot_${n}`).active).toBe(true);
});

describe('改造关卡的场景表现',()=>{
  it('L07 的 B 侧使用普通多场景背景和热点，专用列车界面只供 A 操作',()=>{
    const h=harness();const config=configOf('07');const runtime=new LevelRuntime(config,{mode:'solo',initialView:'B'});
    const v=h.viewFor(runtime,config);v.bgNode=new h.Node('background');v.bgNode.addComponent(h.UITransform);v.bgSprite={spriteFrame:{}};
    v.trainView={node:new h.Node('train')};v.touchBackdrop=vi.fn();v.layoutBackground=vi.fn();v.refreshHud=vi.fn();v.syncHotspots=vi.fn();v.syncEggOverlays=vi.fn();v.renderedSceneKey='B:general';
    const loads:string[]=[];v.loadFrame=(key:string,done:any)=>{loads.push(key);done({originalSize:{width:1536,height:864}});};
    v.renderView(runtime.getState());expect(loads).toEqual(['bg/L07_B_general']);expect(v.trainView.node.active).toBe(false);expect(v.bgNode.active).toBe(true);
    runtime.click('hs_b_enter_train');v.renderedSceneKey='B:train1';v.renderView(runtime.getState());
    expect(loads).toEqual(['bg/L07_B_general','bg/L07_B_train1']);expect(v.syncHotspots).toHaveBeenLastCalledWith(runtime.getState().hotspots);
  });

  it('成功高亮仅在对应场景播放，清场景时停止临时动画',()=>{
    const h=harness();const config=configOf('09');const runtime=new LevelRuntime(config,{mode:'solo',restore:{inventory:['restored_task'],revealed:[],doneHotspots:[],wrongCount:0,stage:'',views:{A:'main',B:'receiver'}}});
    const v=h.viewFor(runtime,config);v.boardLayer=new h.Node('board');
    runtime.selectItem('restored_task');expect(runtime.click('hs_a_stamp').ok).toBe(true);
    const node=v.revealOverlayNodes.get('feedback:hs_a_stamp');expect(node).toBeDefined();
    v.clearRevealOverlays();expect(node.isValid).toBe(false);h.complete();expect(v.revealOverlayNodes.size).toBe(0);
  });
});

describe('玩家反馈修订',()=>{
  it('背包只显示短名称，不使用道具用途描述替代名称',()=>{
    const h=harness();const Panel=h.load('InventoryPanelView');const panel=new Panel(new h.Node('root'),()=>{},()=>{});
    panel.openPanel();panel.refresh([{itemId:'screwdriver',name:'螺丝刀',desc:'用于卸下展架及检修盖，可重复使用。',fromNodeId:'n'}],'screwdriver',400);
    expect(panel.desc.string).toBe('螺丝刀');
  });

  it('维护手册固定在右侧第三个按钮位置，不与左下返回重叠',()=>{
    const h=harness();const config=configOf('07');const runtime=new LevelRuntime(config,{mode:'solo',initialView:'B'});
    runtime.goToScene('page1');const v=h.viewFor(runtime,config);v.boardLayer=new h.Node('board');v.paintHotspot=vi.fn();
    v.createHotspotNode=()=>{const n=new h.Node('manual');n.addComponent(h.UITransform);v.boardLayer.addChild(n);return n;};
    v.syncHotspots(runtime.getState().hotspots);
    const node=v.hotspotNodes.get('hs_b_rules');expect(node.position.x).toBeGreaterThan(v.box.width/2);
    expect(node.getComponent(h.UITransform).width).toBe(132);
  });

  it('取走操作杆后只显示空景，没有已取走按钮或自动说明弹窗',()=>{
    const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});
    r.click('hs_b_enter_train');r.click('hs_b_next_carriage');r.click('hs_b_take_shaft');
    expect(r.getState().hotspots).toEqual([]);expect(r.getState().lastLine).toBeNull();
    expect(r.getInventory().find(i=>i.itemId==='c_shaft')?.name).toBe('操作杆');
  });

  it('短反馈与长文保持原固定对话框尺寸，轻点仍可关闭',()=>{
    const h=harness();const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo'});const v=h.viewFor(r,config);
    const rect=(name:string,w:number,height:number)=>{const n=new h.Node(name);n.addComponent(h.UITransform).setContentSize(w,height);return n;};
    v.dialogNode=rect('dialog',720,196);v.dialogNode.addComponent(h.Graphics);v.dialogViewport=rect('viewport',680,156);v.dialogContent=rect('content',680,156);
    v.lineLabel={string:'',fontSize:28,lineHeight:38};v.showLine('C 道岔的操作杆不见了。');
    expect(v.dialogNode.getComponent(h.UITransform).height).toBe(196);
    const say=vi.spyOn(r,'say');v.dialogDragY=100;v.dialogDragDistance=0;v.endDialogDrag({getUILocation:()=>({y:100})});expect(say).toHaveBeenCalledWith('');
    v.showLine('维护记录。'.repeat(100));expect(v.dialogNode.getComponent(h.UITransform).height).toBe(196);
  });

  it('接力棒升级动画位于特写图片上层，关闭特写后停止光带动画',()=>{
    const h=harness();const Popup=h.load('DetailPopupView');const popup=new Popup(new h.Node('root'),(_key:string,done:any)=>done({originalSize:{width:1672,height:941}}));
    popup.open('details/L08_A_baton_route_state','pop');const sweep=popup.image.getChildByName('upgradeSweep');
    expect(sweep).toBeDefined();const motion=h.animations.find(a=>a.target===sweep);expect(motion?.active).toBe(true);
    popup.close();expect(motion?.active).toBe(false);expect(sweep.isValid).toBe(false);
  });
});

describe('连点彩蛋叠图生命周期',()=>{
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  it('小猫只在落地叫一次、两姿态互斥、播放中点击不叠加，结束可重播',async()=>{
    const h=harness();const View=h.load('TapEggView');const config=configOf('10').eggs![0].tapAnimation!;
    const board=new h.Node('board');const play=vi.fn();const started=vi.fn();const load=vi.fn((_key:string,done:any)=>done({originalSize:{width:288,height:449}}));
    const v=new View(board,load,{prepare:()=>Promise.resolve(),play,stop:vi.fn()},started);const original={width:1536,height:864},box={width:1280,height:720};
    v.tap('cat',config,0,original,box);expect(board.children).toHaveLength(0);v.tap('cat',config,.2,original,box);await flush();
    expect(started).toHaveBeenCalledTimes(1);expect(board.children).toHaveLength(2);v.tap('cat',config,.3,original,box);expect(load).toHaveBeenCalledTimes(2);
    v.update(.44,original,box);expect(play).not.toHaveBeenCalled();v.update(.01,original,box);expect(play).toHaveBeenCalledExactlyOnceWith('C10');
    expect(v.nodes[0].opacity.opacity).toBe(0);expect(v.nodes[1].opacity.opacity).toBe(255);
    v.update(.5,original,box);expect(play).toHaveBeenCalledTimes(1);v.update(2,original,box);expect(board.children).toHaveLength(0);
    v.tap('cat',config,4,original,box);v.tap('cat',config,4.2,original,box);await flush();expect(started).toHaveBeenCalledTimes(2);
  });
  it('离开场景取消正在加载的彩蛋，旧资源迟到不能补播，返回需重新连击',async()=>{
    const h=harness();const View=h.load('TapEggView');const config=configOf('07').eggs![0].tapAnimation!;const board=new h.Node('board');
    const pending:any[]=[];const started=vi.fn();const stop=vi.fn();const v=new View(board,(_key:string,done:any)=>pending.push(done),{prepare:()=>Promise.resolve(),play:vi.fn(),stop},started);
    const size={width:1536,height:864};v.tap('hat',config,0,size,size);v.tap('hat',config,.2,size,size);v.tap('hat',config,.4,size,size);v.clear();
    for(const done of pending)done({originalSize:{width:100,height:100}});await flush();expect(board.children).toHaveLength(0);expect(started).not.toHaveBeenCalled();
    v.tap('hat',config,1,size,size);v.tap('hat',config,1.2,size,size);expect(pending).toHaveLength(4);expect(stop).toHaveBeenCalled();
  });
  it('帽子三击动画不拦截触摸，尺寸变化后按同一原图重新换算，清理后没有残留',async()=>{
    const h=harness();const View=h.load('TapEggView');const config=configOf('07').eggs![0].tapAnimation!;const board=new h.Node('board');
    const v=new View(board,(_key:string,done:any)=>done({originalSize:{width:164,height:82}}),{prepare:()=>Promise.resolve(),play:vi.fn(),stop:vi.fn()},()=>{});
    const original={width:1536,height:864};for(const t of [0,.2,.4])v.tap('hat',config,t,original,original);await flush();v.update(.35,original,original);
    const first=v.nodes[0].node;expect(first.position.x).toBeCloseTo(1107);expect(first.listeners.size).toBe(0);
    v.update(0,original,{width:768,height:432});expect(first.position.x).toBeCloseTo(553.5);v.clear();expect(board.children).toHaveLength(0);expect(first.isValid).toBe(false);
  });
});

it('第七关实际热点三击才播放，重复触发只记一次个人发现，不弹文字或改变主线',async()=>{
  const h=harness();const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});r.goToScene('page2');
  const v=h.viewFor(r,config);v.boardLayer=new h.Node('board');const found:any[]=[];r.on('egg:found',e=>found.push(e));
  const now=vi.spyOn(Date,'now');
  try {
    for(const t of [0,200]){now.mockReturnValue(t);v.onHotspotClick('hs_b_graduation_egg');}expect(found).toHaveLength(0);
    now.mockReturnValue(400);v.onHotspotClick('hs_b_graduation_egg');await new Promise(resolve=>setImmediate(resolve));expect(found).toHaveLength(1);
    expect(r.getState().lastLine).toBeNull();expect(r.getInventory()).toEqual([]);v.tapEggView.update(3,v.originalSize,v.box);
    for(const t of [4000,4200,4400]){now.mockReturnValue(t);v.onHotspotClick('hs_b_graduation_egg');}await new Promise(resolve=>setImmediate(resolve));
    expect(found).toHaveLength(1);expect(v.tapEggView.nodes).toHaveLength(4);
    v.renderedSceneKey='B:page2';v.renderView=vi.fn();r.goToScene('train1');v.applyState(r.getState());expect(v.tapEggView.nodes).toHaveLength(0);
  } finally {now.mockRestore();}
});

it('第七关检测报告和维护手册与重玩按钮使用相同控件尺寸和24号字',()=>{
 const h=harness();const config=configOf('07');
 for(const scene of ['general','page1']){
  const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});r.goToScene(scene);const v=h.viewFor(r,config);v.boardLayer=new h.Node('board');v.hasBackdrop=true;
  v.syncHotspots(r.getState().hotspots);
  const id=scene==='general'?'hs_b_records':'hs_b_rules';const node=v.hotspotNodes.get(id);const control=node.getChildByName('control');
  expect(node.getComponent(h.UITransform).width).toBe(132);expect(node.getComponent(h.UITransform).height).toBe(44);
  expect(control.getComponent(h.UITransform).width).toBe(132);expect(control.getComponent(h.UITransform).height).toBe(44);
  expect(control.getChildByName('text').getComponent(h.Label).fontSize).toBe(24);
  const click=vi.fn();v.onHotspotClick=click;const event={propagationStopped:false};control.emit(h.Node.EventType.TOUCH_END,event);
  expect(click).toHaveBeenCalledExactlyOnceWith(id);expect(event.propagationStopped).toBe(true);
 }
});

it('彩蛋开始时收起旧对白和背包；特写遮罩打开时取消动画，不在遮罩后继续播放',async()=>{
 const h=harness();const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo',initialView:'B'});r.goToScene('page2');r.say('旧的维护记录');
 const v=h.viewFor(r,config);v.boardLayer=new h.Node('board');v.inventoryPanel={close:vi.fn()};const now=vi.spyOn(Date,'now');
 try {
  for(const t of [0,200,400]){now.mockReturnValue(t);v.onHotspotClick('hs_b_graduation_egg');}await new Promise(resolve=>setImmediate(resolve));
  expect(r.getState().lastLine).toBe('');expect(v.inventoryPanel.close).toHaveBeenCalled();expect(v.tapEggView.nodes).toHaveLength(4);
  v.detailPopup={isOpen:()=>true};v.refreshGuideTutorial=vi.fn();v.isAwaitingResult=()=>false;v.update(.1);
  expect(v.tapEggView.nodes).toHaveLength(0);
 } finally {now.mockRestore();}
});

it('第七关反复切换时不创建多份列车界面，旧车厢加载不得盖回线路图',()=>{
 const h=harness();const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo'});const v=h.viewFor(r,config);
 v.boardLayer=new h.Node('board');v.bgNode=new h.Node('bg');v.bgNode.addComponent(h.UITransform);v.bgSprite={spriteFrame:{}};
 v.refreshHud=vi.fn();v.syncHotspots=vi.fn();v.syncEggOverlays=vi.fn();v.layoutBackground=vi.fn();v.touchBackdrop=vi.fn();
 const pending:Array<{key:string,done:any}>=[];v.loadFrame=(key:string,done:any)=>pending.push({key,done});
 r.on('state:changed',state=>v.applyState(state));v.applyState(r.getState());
 for(let i=0;i<30;i++){
  r.switchView('B');v.update(.02);r.switchView('A');v.update(.02);
 }
 expect(pending.filter(request=>request.key==='bg/L07_B_page1')).toHaveLength(0);
 const applied=v.layoutBackground.mock.calls.length;
 for(const request of pending)request.done({originalSize:{width:1536,height:864}});
 expect(v.layoutBackground.mock.calls).toHaveLength(applied);
 expect(v.boardLayer.children.filter((n:any)=>n.name==='campusTrain')).toHaveLength(1);
 expect(v.trainView.node.active).toBe(true);expect(v.bgNode.active).toBe(false);
 r.switchView('B');for(const request of pending)if(request.key==='bg/L07_B_general')request.done({originalSize:{width:1536,height:864}});
 expect(v.trainView.node.active).toBe(false);expect(v.bgNode.active).toBe(true);
});

it('第七关混合乱点5000次后倒计时继续，热点与列车界面不重复挂载',()=>{
 const h=harness();const config=configOf('07');const r=new LevelRuntime(config,{mode:'solo'});const v=h.viewFor(r,config);
 v.boardLayer=new h.Node('board');v.bgNode=new h.Node('bg');v.bgNode.addComponent(h.UITransform);v.bgSprite={spriteFrame:{}};
 v.refreshHud=vi.fn();v.layoutBackground=vi.fn();v.touchBackdrop=vi.fn();
 const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
 let seed=711;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
 r.on('state:changed',state=>v.applyState(state));
 try {
  v.applyState(r.getState());const before=r.getState().timeLeftSec;
  for(let i=0;i<5000;i++){
   const state=r.getState();const choice=random()%5;
   if(choice===0)r.switchView(state.currentView==='A'?'B':'A');
   else if(choice===1&&state.backSceneId)r.goToScene(state.backSceneId);
   else if(choice===2)r.selectItem(state.inventory.length?state.inventory[random()%state.inventory.length].itemId:null);
   else {const spots=state.hotspots;r.click(spots.length?spots[random()%spots.length].nodeId:'empty-background');}
   r.tick(.002,false);v.update(.002);h.complete();
   expect(v.hotspotNodes.size).toBeLessThanOrEqual(config.views.B.hotspots.length);
  }
  expect(r.getStatus()).toBe('playing');expect(r.getState().timeLeftSec).toBeLessThan(before!);
  expect(v.boardLayer.children.filter((n:any)=>n.name==='campusTrain')).toHaveLength(1);
  expect(errors).not.toHaveBeenCalled();
 } finally {errors.mockRestore();}
});

it('连续开关特写1000次且资源延迟返回，只展示最后一次且动画可清理',()=>{
 const h=harness();const Popup=h.load('DetailPopupView');const pending:Array<(frame:any)=>void>=[];
 const popup=new Popup(new h.Node('root'),(_key:string,done:any)=>pending.push(done));
 for(let i=0;i<1000;i++){popup.open('details/L07_B_rules','pop');if(i%2===0)popup.close();}
 for(const done of pending)done({originalSize:{width:1536,height:864}});
 expect(popup.body.children).toHaveLength(3);expect(h.animations.filter(a=>a.active)).toHaveLength(2);
 popup.close();expect(popup.body.children).toHaveLength(0);expect(h.animations.filter(a=>a.active)).toHaveLength(0);
});

it('同一按钮快速点击1000次只保留一个按压动画',()=>{
 const h=harness();const kit=h.load('UiKitView');const clicked=vi.fn();const root=new h.Node('root');
 const button=kit.makeButton(root,'button','切换视角',132,44,0,0,clicked);
 for(let i=0;i<1000;i++){button.emit(h.Node.EventType.TOUCH_START);button.emit(h.Node.EventType.TOUCH_END);}
 expect(clicked).toHaveBeenCalledTimes(1000);expect(root.children).toHaveLength(1);
 expect(h.animations.filter(a=>a.active)).toHaveLength(1);button.destroy();expect(h.animations.filter(a=>a.active)).toHaveLength(0);
});

it('接力棒接收后等待页覆盖旧提示，单人指引切视角，双人指引搭档，未接收不提前显示',()=>{
 const h=harness();const config=configOf('08');
 for(const mode of ['solo','duo'] as const){
  const r=new LevelRuntime(config,{mode,initialView:'A',restore:{inventory:[],revealed:[],doneHotspots:[],wrongCount:0,stage:'waiting',views:{A:'waiting',B:'received'}}});
  const v=h.viewFor(r,config);v.boardLayer=new h.Node('board');v.displayedSceneKey='A:waiting';
  v.syncRelayReceipt(r.getState());expect(v.revealOverlayNodes.has('relay-receipt')).toBe(false);
  r.applyRemote({type:'use',nodeId:'hs_b_take_baton',consumed:['baton_waiting'],produced:['e_baton']});
  v.syncRelayReceipt(r.getState());const node=v.revealOverlayNodes.get('relay-receipt');const label=node.getChildByName('receipt').getComponent(h.Label);
  expect(label.string).toContain(mode==='solo'?'请切换视角':'请搭档');expect(label.string).toContain('提交终点');expect(label.string).not.toContain('等待接收');
  expect(node.listeners.size).toBe(0);r.goToScene('main');v.syncRelayReceipt(r.getState());expect(v.revealOverlayNodes.has('relay-receipt')).toBe(false);
  const restored=new LevelRuntime(config,{mode,initialView:'A',restore:{...r.getSnapshot(),views:{A:'waiting',B:'received'}}});
  v.syncRelayReceipt(restored.getState());expect(v.revealOverlayNodes.has('relay-receipt')).toBe(true);
 }
});
