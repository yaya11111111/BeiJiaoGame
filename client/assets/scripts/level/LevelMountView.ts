/**
 * 管理关卡挂载、卸载与外层结果回调。
 * 挂载期间隐藏外层节点，卸载时恢复原状态；不修改外层节点内容。
 */

import { Color, Graphics, Node, director, view } from 'cc';

import { LevelView } from './LevelView';
import type { EggFound, LevelProgressSnapshot, LevelReview } from './LevelRuntime';
import { COLOR, CORNER_BUTTON_H, CORNER_MARGIN, addLabel, cornerY, makeButton, makePanel, safeInsets, uiNode } from './UiKitView';
import type { PlayMode } from '../common/LevelTypes';

/**
 * 背景资源缺失时使用的默认底色，防止下层地图透出。
 * 与 LevelView 的占位背景保持一致。
 */
const BACKDROP = COLOR.placeholderBg;

/**
 * 通关展示结束后移交外层结算页面的默认延迟（秒），0 表示不额外等待。
 * 失败在下一帧移交外层，由外层提供重试入口。
 */
const DEFAULT_HANDOFF_DELAY_SEC = 0;

const ROOT_NAME = 'LevelMount';
const STAGE_NAME = 'LevelMount.stage';
const EXIT_NAME = 'LevelMount.exit';

const EXIT_BUTTON_W = 132;

/**
 * 队友退出提示的展示时长（秒）。
 * 提示展示完成后返回房间，使玩家能够了解页面切换的原因。
 */
const PEER_LEFT_EXIT_SEC = 1.6;

/** 两个模态面板（退出确认 / 队友退出通知）的尺寸 */
const MODAL_W = 460;
const MODAL_H_CONFIRM = 190;
const MODAL_H_NOTICE = 190;
/** 退出占 slot 0，重玩占 slot 1；与 LevelView 共用 safeInsets 和 cornerY 定位。 */
const EXIT_SLOT = 0;

export interface LevelMountOptions {
  /** 关卡 id：GUIDE 或 L01~L10 */
  levelId: string;
  /** 默认使用 solo；duo 模式需提供房间信息。 */
  playMode?: PlayMode;
  /** 双人房间码，用于服务端校验 level.submit。 */
  roomCode?: string;
  /** 服务端 startedAt 标识本轮，双方传入同一个原始值 */
  runId?: string;
  /** 双人房间由服务端分配的初始视角。 */
  initialView?: 'A' | 'B';
  /** 双人房间由服务端生成的统一开局时间。 */
  startedAtMs?: number;
  autoHintsEnabled?: boolean;
  sfxEnabled?: boolean;
  /** 恢复存档时优先使用 resume 的已用时间与局内快照，避免将离线时间计入用时。 */
  resume?: { elapsedSec: number; progress?: LevelProgressSnapshot };
  /** 之前已经发现过的彩蛋 id（E 的图鉴）。只用于累计数，本局彩蛋可重新触发 */
  knownEggIds?: string[];
  /**
   * 发现一枚彩蛋的**瞬间**。外层接成 `library.add` 就能做到中途退出也不丢。
   * 不接就只在结算的 `review.eggs` 里汇总。
   */
  onEggFound?: (egg: EggFound) => void;
  /** 画热点调试框，A/B 量坐标时打开 */
  debugHotspots?: boolean;
  /**
   * 挂载期间隐藏的外层节点，卸载时恢复。
   * 关卡独立创建在 Canvas 下，不应作为此节点的子节点，以免一同被隐藏。
   */
  hideWhileMounted?: Node | null;
  /** **只有通关**才调。E 在这里接 completeLevel */
  onComplete?: (review: LevelReview) => void;
  /** 成绩晚于结算返回时补发一次回顾；外层按需接，不会重复触发 onComplete。 */
  onScore?: (review: LevelReview) => void;
  /** 超时 / 次数用完时交给外层结算；未提供时使用 onExit。 */
  onFailed?: (review: LevelReview) => void;
  /**
   * 玩家主动退出时调用，成功、失败及进行中均可触发。
   * 调用方通过 review.status 区分导航与埋点，仅 playing 状态记录中途退出。
   */
  onExit?: (review: LevelReview) => void;
  /** 退出按钮的文字。默认退出 */
  exitText?: string;
  /** 通关展示结束后移交外层的延迟，默认 0 秒，见 DEFAULT_HANDOFF_DELAY_SEC。 */
  handoffDelaySec?: number;
}

interface MountedLevel {
  root: Node;
  view: LevelView;
  options: LevelMountOptions;
  /** 挂载期间被藏起来的外层节点，拆的时候要恢复 */
  hiddenHost: Node | null;
  /** 记录隐藏前的 active 状态，卸载时据此恢复。 */
  hostWasActive: boolean;
  /** 通关后自动交回外层的回调；玩家自己点了退出就取消它 */
  handoff: (() => void) | null;
}

/** 同一时间只允许挂一关 —— 换关就是整棵拆掉重挂 */
let mounted: MountedLevel | null = null;

/** UI 仅挂载到 Canvas；未找到时返回 null，由调用方处理失败，不回退至 Scene 根节点。 */
function canvasHost(): Node | null {
  return director.getScene()?.getChildByName('Canvas') ?? null;
}

/**
 * 挂载指定关卡；无法获取挂载点时返回 false，由调用方处理失败。
 *
 * 已有挂载实例时先卸载，再创建新实例，确保关卡配置及节点状态完整更新。
 */
export function mountLevel(options: LevelMountOptions): boolean {
  unmountLevel();//清理之前的关卡

  const host = canvasHost();
  if (!host || !host.isValid) {
    console.error('[LevelMount] 场景里找不到 Canvas，关卡没挂上');
    return false;
  }

  const size = view.getVisibleSize();

  const root = uiNode(ROOT_NAME, host, size.width, size.height, 0.5, 0.5);
  root.setPosition(0, 0, 0);

  const backdrop = root.addComponent(Graphics);
  backdrop.fillColor = BACKDROP;
  backdrop.rect(-size.width / 2, -size.height / 2, size.width, size.height);
  backdrop.fill();

  const stage = uiNode(STAGE_NAME, root, size.width, size.height, 0.5, 0.5);
  stage.setPosition(0, 0, 0);

  const levelView = stage.addComponent(LevelView);//添加一个 LevelView 组件，启动
  levelView.modalHost = root;
  levelView.levelId = options.levelId;
  levelView.playMode = options.playMode ?? 'solo';
  levelView.roomCode = options.roomCode ?? '';
  levelView.runId = options.runId ?? '';
  levelView.initialView = options.initialView ?? 'A';
  levelView.startedAtMs = options.startedAtMs ?? 0;
  levelView.autoHintsEnabled = options.autoHintsEnabled ?? true;
  levelView.sfxEnabled = options.sfxEnabled ?? true;
  levelView.resume = options.resume ?? null;
  levelView.knownEggIds = options.knownEggIds ? options.knownEggIds.slice() : [];
  levelView.onEggFound = options.onEggFound ?? null;
  levelView.debugHotspots = options.debugHotspots ?? false;

  const outer = options.hideWhileMounted && options.hideWhileMounted.isValid ? options.hideWhileMounted : null;
  const record: MountedLevel = {
    root,
    view: levelView,
    options,
    hiddenHost: outer,
    hostWasActive: outer ? outer.active : false,
    handoff: null,
  };

  levelView.onFinish = (review) => reportResult(record, review);
  levelView.onScore = options.onScore ?? null;
  // 队友中途退出了关卡 → 提示一句、一起回房间页
  levelView.onPeerLeft = () => openPeerLeftNotice(root, record);

  // 退出按钮挂在 root 上、而不是 stage 下面：LevelView 的 start() 是**下一帧**才跑的，
  // 它的 HUD 那时候才建出来，挂在它子树里会被后建的 HUD 盖住、点不到。
  // root 的子节点里 stage 先建、按钮后建，所以按钮在最上面，盖住关卡的结算层也对。
  buildExitButton(root, record);

  // mounted 和藏外层都放在最后：前面任何一步抛错，都不该留下
  // 已经算挂上了或者外层被藏起来了这种半截状态
  if (outer) outer.active = false;
  mounted = record;

  return true;
}

/**
 * 拆掉当前这关并恢复外层。重复调用是安全的。
 *
 * 通关后是自动调的（见 reportResult），玩家点退出也是调的它。
 */
export function unmountLevel(): void {
  const record = mounted;
  if (!record) return;
  mounted = null;

  if (record.handoff && record.view.isValid) {
    record.view.unschedule(record.handoff);
  }
  record.handoff = null;
  // 节点销毁延迟至帧末执行，先解除回调，避免运行时继续触发结果通知。
  record.view.onFinish = null;
  record.view.onScore = null;
  record.view.onPeerLeft = null;

  // removeFromParent + destroy 必须成对：destroy() 是帧末才生效的，
  // 仅调用 destroy 时，当帧仍可通过 getChildByName 获取节点，因此先移出父节点。
  if (record.root.isValid) {
    record.root.removeFromParent();
    record.root.destroy();
  }

  if (record.hiddenHost && record.hiddenHost.isValid) {
    record.hiddenHost.active = record.hostWasActive;
  }
}

/** 现在挂着哪一关（没挂返回 null）。E 要防重复进入时用它 */
export function mountedLevelId(): string | null {
  return mounted ? mounted.view.levelId : null;
}

/** 处理关卡结果并移交外层。回调发生在事件派发期间，卸载需延后，避免后续事件访问已销毁节点。 */
function reportResult(record: MountedLevel, review: LevelReview): void {
  const won = review.status === 'success';
  if (!won) {
    // 等运行时本次事件发完，再把失败交给外层并拆关卡。
    const handoff = () => {
      if (mounted !== record) return;
      try {
        const callback = record.options.onFailed ?? record.options.onExit;
        callback?.(review);
      } catch (err) {
        console.error('[LevelMount] 失败结算回调抛错：', err);
      } finally {
        if (mounted === record) unmountLevel();
      }
    };
    record.handoff = handoff;
    record.view.scheduleOnce(handoff, 0);
    return;
  }
  const callback = record.options.onComplete;
  if (callback) {
    try {
      callback(review);
    } catch (err) {
      console.error('[LevelMount] 结算回调抛错：', err);
    }
  }

  if (record.handoff && record.view.isValid) {
    record.view.unschedule(record.handoff);
  }

  // 取两边大的：外层显式设置的延迟，和收尾展示的剩余时间（云请求已占用的时间不再重算）。
  // **关卡自己配的完结图停留**
  // （第 1 关是 2 秒，让玩家看清 06 号柜里那张卡）。图还没停够就不该拆关 ——
  // 拆了图跟着一起没，玩家只看到一闪
  const delay = Math.max(
    0,
    record.options.handoffDelaySec ?? DEFAULT_HANDOFF_DELAY_SEC,
    record.view.finishRemainingHoldSec(),
  );
  const handoff = () => {
    // 定时器到点时玩家可能已经自己点了退出，mounted 就不是这一关了
    if (mounted === record) unmountLevel();
  };
  record.handoff = handoff;
  record.view.scheduleOnce(handoff, delay);
}

/** 自己确认退出或收到队友退出通知时，先交回含进度的回顾，再拆关卡。 */
function exitLevel(record: MountedLevel): void {
  if (mounted !== record || record.view.isAwaitingResult()) return;

  const review = record.view.getReview();
  const callback = record.options.onExit;
  // **无条件调**（见 onExit 的注释）：这里只负责谁想知道了，不替调用方
  // 判断该不该报 —— 双人的退出回房间页在失败/通关后也得走这条路
  if (review && callback) {
    try {
      callback(review);
    } catch (err) {
      console.error('[LevelMount] onExit 回调抛错：', err);
    }
  }
  unmountLevel();
}

/** 退出按钮用于恢复被隐藏的外层页面。 */
function buildExitButton(root: Node, record: MountedLevel): void {
  const size = view.getVisibleSize();
  const inset = safeInsets(size.width, size.height);
  makeButton(
    root,
    EXIT_NAME,
    record.options.exitText ?? '退出',
    EXIT_BUTTON_W,
    CORNER_BUTTON_H,
    // 右边缘同样按安全区往里让
    size.width / 2 - inset.right - CORNER_MARGIN - EXIT_BUTTON_W / 2,
    cornerY(size.height, inset, EXIT_SLOT),
    () => {
      if (record.view.isAwaitingResult() || record.view.isDetailOpen?.()) return;
      // 双人退出影响双方流程，操作前显示确认提示，避免误触。
      // 单人不用问 —— 那只是回地图，没有第二个人受影响。
      if (record.options.playMode === 'duo') openExitConfirm(root, record);
      else exitLevel(record);
    },
  );
}

/** 全屏模态遮罩拦截下层触摸；提供 onBackdrop 时点击执行回调，否则不关闭。 */
function openModalLayer(
  root: Node,
  name: string,
  /** 点空白处关不关。确认框要（= 取消，安全的那一侧），通知层不要（它自己会走） */
  backdropCloses = true,
): { layer: Node; close: () => void } {
  const size = view.getVisibleSize();
  const layer = uiNode(name, root, size.width, size.height, 0.5, 0.5);
  layer.setPosition(0, 0, 0);

  // close 定义在挂监听之前，免得闭包自己引用自己
  const close = () => {
    if (!layer.isValid) return;
    // removeFromParent + destroy 必须成对：destroy() 帧末才生效，只调它当帧还查得到
    layer.removeFromParent();
    layer.destroy();
  };

  const back = uiNode('backdrop', layer, size.width, size.height, 0.5, 0.5);
  const g = back.addComponent(Graphics);
  g.fillColor = new Color(0, 0, 0, 170);
  g.rect(-size.width / 2, -size.height / 2, size.width, size.height);
  g.fill();
  back.on(Node.EventType.TOUCH_END, () => {
    if (backdropCloses) close();
  }, layer);

  return { layer, close };
}

/** 确认后发送 leave 并退出关卡，队友收到提示后返回房间；不执行离开房间操作。 */
function openExitConfirm(root: Node, record: MountedLevel): void {
  const { layer, close } = openModalLayer(root, 'exitConfirm');

  const panel = makePanel(layer, 'panel', MODAL_W, MODAL_H_CONFIRM);
  addLabel(panel, 'title', '要退出关卡吗？', 26, COLOR.text, 0.5, 0.5).node.setPosition(0, 46, 0);

  makeButton(panel, 'cancel', '继续玩', 170, 52, -95, -42, () => close());
  makeButton(panel, 'confirm', '退出', 170, 52, 95, -42, () => {
    close();
    if (record.view.isAwaitingResult()) return;
    // 先告诉队友（他这会儿还在关卡里），再走正常退出流程
    record.view.leaveForPeer();
    exitLevel(record);
  }, true);
}

/**
 * 队友退出提示的展示时长（秒）。
 * 提示展示完成后返回房间，使玩家能够了解页面切换的原因。
 */
function openPeerLeftNotice(root: Node, record: MountedLevel): void {
  const { layer, close } = openModalLayer(root, 'peerLeft', false);

  const panel = makePanel(layer, 'panel', MODAL_W, MODAL_H_NOTICE);
  addLabel(panel, 'title', '队友退出了关卡', 26, COLOR.text, 0.5, 0.5).node.setPosition(0, 42, 0);
  addLabel(panel, 'hint', '正在返回房间…', 20, COLOR.textDim, 0.5, 0.5).node.setPosition(0, -8, 0);

  // 用 view 的调度：它这会儿还活着，而且**拆掉之后会自动取消**，
  // 不会留下一个对已销毁节点的回调（用全局 setTimeout 就得自己管这件事）
  record.view.scheduleOnce(() => {
    close();
    exitLevel(record);
  }, PEER_LEFT_EXIT_SEC);
}
