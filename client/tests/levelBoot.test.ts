import { readFileSync } from 'node:fs';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { describe, expect, it, vi } from 'vitest';

function bootHarness({ preview = false, editor = false, development = false, canvas = true } = {}) {
  const source = readFileSync(new URL('../assets/scripts/level/LevelBootView.ts', import.meta.url), 'utf8');
  const mounts = vi.fn(() => true);
  const buttons: { level: string; click: () => void }[] = [];
  const bars = new Map<string, any>();
  const host = { getComponentInChildren: () => null, getChildByName: (name: string) => bars.get(name) };
  const scene = { getChildByName: () => canvas ? host : null };
  const node = () => ({ setPosition() {}, removeFromParent() {}, destroy: vi.fn() });
  const modules: Record<string, unknown> = {
    cc: { Director: { EVENT_AFTER_SCENE_LAUNCH: 'launch' }, director: { getScene: () => scene, on: vi.fn() },
      view: { getVisibleSize: () => ({ width: 1280, height: 720 }) } },
    'cc/env': { EDITOR_NOT_IN_PREVIEW: editor, PREVIEW: preview },
    '../common/LevelConfig': { LEVEL_ORDER: ['GUIDE', 'L01', 'L02'] },
    './LevelView': { LevelView: class {} },
    './LevelMountView': { mountLevel: mounts },
    './UiKitView': { COLOR: {},
      uiNode: (name: string) => { const bar = node(); bars.set(name, bar); return bar; },
      addLabel: () => ({ node: node() }),
      makeButton: (_host: unknown, name: string, _text: string, _w: number, _h: number,
        _x: number, _y: number, click: () => void) => buttons.push({ level: name, click }),
    },
  };
  const code = transpileModule(development
    ? source.replace('const AUTO_BOOT_LEVEL: string | null = null;', "const AUTO_BOOT_LEVEL: string | null = 'L01';")
    : source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2015 } }).outputText;
  const run = () => new Function('require', 'window', 'exports', code)(
    (id: string) => modules[id], { location: { search: '?trainPreview=1' } }, {});
  return { run, mounts, buttons, bars };
}

describe('关卡开发入口复用正式挂载流程', () => {
  it('默认入口和编辑器非预览状态不自动挂载', () => {
    for (const options of [{}, { editor: true, development: true }]) {
      const h = bootHarness(options); h.run(); expect(h.mounts).not.toHaveBeenCalled();
    }
  });

  it('列车预览通过正式入口加载 L07，不创建开发按钮条', () => {
    const h = bootHarness({ preview: true }); h.run();
    expect(h.mounts).toHaveBeenCalledExactlyOnceWith({ levelId: 'L07', playMode: 'solo', debugHotspots: false });
    expect(h.buttons).toHaveLength(0);
  });

  it('开发选关复用正式挂载，切换后销毁旧按钮条并重新创建', () => {
    const h = bootHarness({ development: true }); h.run();
    expect(h.mounts).toHaveBeenCalledWith({ levelId: 'L01', playMode: 'solo', debugHotspots: false });
    const previous = h.bars.get('DevLevelBar');
    h.buttons.find(button => button.level === 'dev_L02')!.click();
    expect(h.mounts).toHaveBeenLastCalledWith({ levelId: 'L02', playMode: 'solo', debugHotspots: false });
    expect(previous.destroy).toHaveBeenCalledOnce();
    expect(h.bars.get('DevLevelBar')).not.toBe(previous);
  });

  it('缺少 Canvas 时不挂载关卡', () => {
    const h = bootHarness({ development: true, canvas: false }); h.run();
    expect(h.mounts).not.toHaveBeenCalled();
  });
});
