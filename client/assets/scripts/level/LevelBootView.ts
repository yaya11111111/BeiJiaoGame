/** 关卡开发入口：在场景启动后自动挂载指定关卡并提供切换按钮；默认关闭。 */

import { Director, Node, director, view } from 'cc';
import { EDITOR_NOT_IN_PREVIEW, PREVIEW } from 'cc/env';

import { LEVEL_ORDER } from '../common/LevelConfig';
import { LevelView } from './LevelView';
import { mountLevel as mountGameLevel } from './LevelMountView';
import { COLOR, addLabel, makeButton, uiNode } from './UiKitView';
import type { PlayMode } from '../common/LevelTypes';

/** 自动挂载关卡 ID；null 禁用。调试时可设为 GUIDE 或 L01 等已配置关卡。 */
const AUTO_BOOT_LEVEL: string | null = null;

/** 开发入口使用的游戏模式。 */
const AUTO_BOOT_MODE: PlayMode = 'solo';

/**
 * 默认显示玩家用的占位标签。校对坐标时可打开调试框，显示技术 ID。
 */
const AUTO_BOOT_DEBUG = false;

/** 开发切换列表，与已提供配置的关卡保持一致；正式选关使用地图入口。 */
const DEV_LEVELS = LEVEL_ORDER;

/** 仅在运行环境中挂载，包括浏览器预览、模拟器、真机和构建产物。 */
const AUTO_BOOT_OK = !EDITOR_NOT_IN_PREVIEW;

const DEV_BAR_NAME = 'DevLevelBar';

function hostNode(): Node | null {
  return director.getScene()?.getChildByName('Canvas') ?? null;
}

/** 开发入口复用正式挂载流程，统一处理旧关卡清理和退出控件。 */
function mountLevel(levelId: string): void {
  if (!mountGameLevel({ levelId, playMode: AUTO_BOOT_MODE, debugHotspots: AUTO_BOOT_DEBUG })) return;
  const host = hostNode();
  if (host) buildDevBar(host, levelId);
}

/** 左上角开发切换条，使用独立样式标识调试入口。 */
function buildDevBar(host: Node, current: string): void {
  const stale = host.getChildByName(DEV_BAR_NAME);
  if (stale) {
    stale.removeFromParent();
    stale.destroy();
  }

  const labelW = 96;
  const buttonW = 90;
  const buttonH = 38;
  const gap = 8;
  const rowW = DEV_LEVELS.length * buttonW + (DEV_LEVELS.length - 1) * gap;
  const barW = labelW + gap + rowW;
  const barH = 38;

  const bar = uiNode(DEV_BAR_NAME, host, barW, barH, 0.5, 0.5);
  const visible = view.getVisibleSize();
  // 为高度为 56 的顶部状态栏预留空间，避免控件重叠。
  bar.setPosition(-visible.width / 2 + barW / 2 + 12, visible.height / 2 - 84, 0);

  const hint = addLabel(bar, 'hint', '开发用 ·', 18, COLOR.textDim, 0.5, 0.5);
  hint.node.setPosition(-barW / 2 + labelW / 2, 0, 0);

  DEV_LEVELS.forEach((levelId, index) => {
    makeButton(
      bar,
      `dev_${levelId}`,
      index === 0 ? '引导' : `第 ${index} 关`,
      buttonW,
      buttonH,
      -barW / 2 + labelW + gap + buttonW / 2 + index * (buttonW + gap),
      0,
      () => {
        if (levelId !== current) mountLevel(levelId);
      },
      // 当前这一关高亮，一眼看出在测哪关
      levelId === current,
    );
  });
}

function boot(): void {
  if (!AUTO_BOOT_OK) return;
  // 仅编辑器浏览器预览接受测试入口，正式构建仍使用正常地图入口。
  const trainPreview = PREVIEW && typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('trainPreview') === '1';
  const targetLevel = trainPreview ? 'L07' : AUTO_BOOT_LEVEL;
  if (targetLevel === null) return;
  if (!hostNode()) return;

  // 场景切换后可能再次调用，需避免重复挂载。（AUTO_BOOT_LEVEL 为 null 时不能建按钮条，
  // 那条路是留给编辑器搭场景的，不该混进开发 UI）
  const existing = hostNode()!.getComponentInChildren(LevelView);
  if (existing) return;

  if (trainPreview) {
    // 和正式入口一样挂载，包含右下角退出；不能只挂 LevelView 漏掉外层控件。
    mountGameLevel({ levelId: 'L07', playMode: 'solo', debugHotspots: false });
    return;
  }

  mountLevel(targetLevel);
}

director.on(Director.EVENT_AFTER_SCENE_LAUNCH, boot);

// 万一这个模块的加载晚于首个场景的启动（引擎启动顺序在不同平台上有差别），
// 上面的回调就再也不会触发。这里补一次，boot 内部的去重判断保证不会挂两遍。
if (director.getScene()) boot();
