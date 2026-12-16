/**
 * Cocos 关卡适配层：展示运行时状态并转发输入，规则与计时由运行时处理。
 * 热点使用 mapRectIntoBox 换算原图坐标；本文件通过 typecheck:view 检查。
 *
 * 从进入关卡开始，可按下面的调用顺序阅读：
 * ① 外层 AppShellView.enterLevel() → LevelMountView.mountLevel() 创建并配置本组件。
 * ② 引擎调用 start() → buildShell() 建界面 → loadConfig() 加载并校验关卡配置。
 * ③ 配置成功 → mount() 创建 LevelRuntime、安装事件监听 → applyState() 接收首屏状态。
 * ④ applyState() → renderView()：普通场景异步换背景；第七关线路视角使用 TrainView。
 *    图片返回后布局背景、syncHotspots() 建热点、refreshHud() 更新控件并恢复已完成叠图。
 * ⑤ 点击热点 → onHotspotClick() → LevelRuntime.click()；按结果弹特写或打开输入面板。
 *    面板确认再接运行时的使用/提交方法，成功事件负责动画，状态事件负责刷新场景。
 * ⑥ 切视角或点返回 → 运行时 switchView()/goToScene() → applyState() → renderView()。
 *    当前视角、场景和背包的事实都以运行时为准，界面只转发操作并展示结果。
 * ⑦ update() 每帧推进运行时与列车；成功事件 → onLevelSuccess()，失败事件 → notifyFinish()。
 * ⑧ notifyFinish() → LevelMountView.reportResult() → 外层结算回调；收尾展示后卸载组件。
 *    onDestroy() 取消异步副作用并释放资源；下一关由外层页面决定何时重新 mountLevel()。
 */

import {
  _decorator,
  Color,
  Component,
  EventTouch,
  Graphics,
  ImageAsset,
  JsonAsset,
  Label,
  RichText,
  Mask,
  Node,
  Sprite,
  SpriteFrame,
  Tween,
  UIOpacity,
  UITransform,
  Vec3,
  resources,
  tween,
  view,
} from 'cc';

import { dialoguePortraitLayout, formatDialogueText, layoutDialogueText } from '../common/DialoguePortrait';
import { DialoguePortraitView } from './DialoguePortraitView';
import { levelConfigPath, parseLevelConfig } from '../common/LevelConfig';
import { fitContain, mapRectIntoBox, type LocalRect, type Size } from '../common/Coord';
import { touchRecent } from '../common/RecentKeys';
import type {
  EggFound,
  HotspotRuntime,
  HotspotUsedEvent,
  LevelSyncEvent,
  LevelProgressSnapshot,
  LevelReview,
  LevelViewModel,
} from './LevelRuntime';
import { LevelRuntime } from './LevelRuntime';
import type { InventoryItem } from './LevelRuntime';
import { LevelSound } from './LevelSound';
import type { SoundCue } from './LevelSound';
import { LevelAudioView } from './LevelAudioView';
import { TrainView } from './TrainView';
import { TapEggView } from './TapEggView';
import { loadLevelImage } from './LevelAssetsView';
import { DetailPopupView } from './DetailPopupView';
import { LevelSync } from './LevelSync';
import { FormPanelView } from './FormPanelView';
import { NumberPadView } from './NumberPadView';
import { UsePanelView } from './UsePanelView';
import { INVENTORY_PANEL_W, InventoryPanelView } from './InventoryPanelView';
import { ItemNoticeView } from './ItemNoticeView';
import { RoutePuzzleView } from './RoutePuzzleView';
import { GuideStory } from './GuideStory';
import { GuideTutorial, GUIDE_OPENING_INSTRUCTION } from './GuideTutorial';
import { GuideTutorialView } from './GuideTutorialView';
import { HintHistoryView } from './HintHistoryView';
import { collectRouteFragment, completeRoutePuzzle, readRouteBook, mergeRouteBook, ROUTE_FRAGMENTS } from './RouteFragments';
import { createKeyValueStore } from '../ui/LocalStore';
import type { KeyValueStore } from '../ui/LocalStore';
import {
  COLOR,
  CORNER_BUTTON_H,
  CORNER_MARGIN,
  addLabel,
  cornerY,
  makeButton,
  makeCircleButton,
  safeInsets,
  setButtonFill,
  uiNode,
  type SafeInsets,
} from './UiKitView';
import { CloudApi, type CloudAnswer } from '../common/CloudApi';
import { createWechatCloudInvoker } from '../common/CloudInvoker';
import type {
  DetailAnimation,
  EggConfig,
  EggGlowConfig,
  HotspotConfig,
  InputSpec,
  LevelConfig,
  PlayMode,
  RevealOverlayConfig,
  StampAnimationConfig,
  ViewId,
} from '../common/LevelTypes';

const { ccclass, property } = _decorator;

/** 背景未加载时使用的原图基准；加载成功后改用 SpriteFrame.originalSize。 */
const FALLBACK_ORIGINAL_SIZE: Size = { width: 1280, height: 720 };
/** 通关后漫画卡正反面各停多久（秒）。配置的 `finishCard.holdSec` 可以覆盖 */
const DEFAULT_FINISH_CARD_HOLD_SEC = 1.2;
/** 成功后局部揭示的默认淡入时长（秒）。配置的 `revealOverlay.fadeSec` 可以覆盖 */
const DEFAULT_REVEAL_FADE_SEC = 0.5;

/**
 * 仅保留最近 3 张背景，以控制解码内存；不淘汰背包图标及特写。
 * 图片内存约为宽 × 高 × 4 字节，与压缩文件大小不同，例如 1536×864 约占 5.1 MiB。
 */
const BACKDROP_CACHE_LIMIT = 3;
/** 手工包装的 SpriteFrame 没有导入依赖记录，需要单独释放生成的纹理。 */
const wrappedFrameSources = new WeakMap<SpriteFrame, ImageAsset>();

/** 节点在帧末销毁，图片延至下一帧释放，避免当帧精灵仍引用纹理；清理异常仅记录日志。 */
function releaseFramesLater(frames: SpriteFrame[]): void {
  if (frames.length === 0) return;
  setTimeout(() => {
    for (const frame of frames) {
      try {
        const source = wrappedFrameSources.get(frame);
        if (source) {
          const texture = frame.texture;
          wrappedFrameSources.delete(frame);
          frame.decRef(false);
          frame.destroy();
          texture.destroy();
          source.decRef();
        } else {
          // 每个关卡缓存持有一份引用，避免旧关卡强制释放新关卡正在使用的图。
          frame.decRef();
        }
      } catch (err) {
        console.warn('[LevelView] 释放图片失败（不影响游玩）', err);
      }
    }
  }, 0);
}

/** 对话框固定字号并支持滚动，右侧预留重玩、退出按钮空间。 */
const DIALOG_MAX_W = 1080;
const DIALOG_H = 196;
const DIALOG_FONT_SIZE = 28;
const DIALOG_LINE_HEIGHT = 38;
const CLOSING_TEXT_HOLD_SEC = 6;
/** 对话框离屏幕底边（安全区之外）的留白 */
const DIALOG_MARGIN_BOTTOM = 16;
/** 右侧那列角落按钮占的宽度（给对话框让位用）：按钮宽 + 边距 + 一点间隙 */
const CORNER_COLUMN_W = 132;

/**
 * 左上角那一列：第一行是会变的数字（倒计时 / 剩余次数），第二行才是提示按钮。
 * 这两个数决定两行之间的间距 —— 数字那行按 22 号字量，留一点余量给⏱ 2:59这种长串。
 */
const STATUS_LINE_H = 32;
const STATUS_GAP = 6;

/** 右上角那个圆形切换视角按钮的直径 */
const SWITCH_BUTTON_SIZE = 96;
/** 与微信右上角胶囊轻微重叠，保持角落布局紧凑。 */
const SWITCH_BUTTON_TOP_OFFSET = 40;

/** 左下角那个圆形背包按钮的直径。比切视角小一点 —— 它更靠边角 */
const BAG_BUTTON_SIZE = 84;

@ccclass('LevelView')
export class LevelView extends Component {
  private trainView: TrainView | null = null;
  private tapEggView: TapEggView | null = null;
  private presentedScenes = new Set<string>();
  modalHost:Node|null=null;
  isDetailOpen():boolean{return this.detailPopup?.isOpen()??false;}
  private guideStory: GuideStory | null = null;
  private levelAudio: LevelAudioView | null = null;
  private levelSound: LevelSound | null = null;
  private pendingCardCues:SoundCue[]=[];
  private soundView:ViewId|null=null;
  private detailSounds=new Map<string,()=>void>();
  sfxEnabled = true;
  @property({ tooltip: '关卡 ID：GUIDE 或 L01~L10' })
  levelId = 'GUIDE';

  /** 显示热点范围和 ID，用于校对坐标；背景缺失时自动开启可见提示。 */
  @property({ tooltip: '把每个热点的 rect 画成半透明框并标出 nodeId，A/B 量坐标时打开' })
  debugHotspots = false;

  /** 双人模式的视角由服务端指派；单人模式允许在关卡内切换。 */
  playMode: PlayMode = 'solo';
  initialView: ViewId = 'A';
  roomCode = '';
  runId = '';
  /** 双人模式的统一服务端开局时间。 */
  startedAtMs = 0;
  autoHintsEnabled = true;

  /** 云存档的时间和快照优先于 startedAtMs，恢复时不累计离线时间。 */
  resume: { elapsedSec: number; progress?: LevelProgressSnapshot } | null = null;

  /**
   * 之前已经发现过的彩蛋 id（E 的图鉴）。只影响 `review.eggs.found` 的累计数，
   * 新一局的场景表现独立初始化。
   */
  knownEggIds: string[] = [];

  /**
   * 发现一枚彩蛋的瞬间（不等通关）。外层接成 `library.add` 就能做到
   * 中途退出也不丢发现记录。
   */
  onEggFound: ((egg: EggFound) => void) | null = null;

  /**
   * 通关或失败后回调一次，外层通过 review.status 区分结果。
   * 回调发生在事件派发期间，关卡节点需延迟销毁。
   */
  onFinish: ((review: LevelReview) => void) | null = null;
  onScore: ((review: LevelReview) => void) | null = null;
  private pendingSubmit: Promise<void> | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  private finishStartedAtMs: number | null = null;
  /** 本端操作通关上报标记；双人双方均上报，单人重开时复位。 */
  private successReported = false;

  /** 进行中收到队友退出时通知挂载层，提示并返回房间；不打断已有结算。 */
  onPeerLeft: (() => void) | null = null;

  /** 卸载前发送中途退出通知；已结束的关卡不发送，以免打断队友结算。 */
  leaveForPeer(): void {
    if (this.runtime?.getStatus() === 'playing') this.sync?.notifyLeave();
  }

  isAwaitingResult(): boolean {
    return this.runtime?.isAwaitingResult() ?? false;
  }

  private handlePeerLeft(): void {
    // 等待结果和通关收尾期间由结算流程负责拆关。
    if (this.runtime?.getStatus() === 'success' || this.isAwaitingResult()) return;
    this.onPeerLeft?.();
  }

  private runtime: LevelRuntime | null = null;
  private config: LevelConfig | null = null;
  private unsubs: Array<() => void> = [];

  private box: Size = { width: 0, height: 0 };
  private originalSize: Size = FALLBACK_ORIGINAL_SIZE;

  private bgSprite: Sprite | null = null;
  private bgNode: Node | null = null;
  /** 场景表现层：局部揭示 / 淡入的叠图放在这里，位于背景之上、热点之下 */
  private effectLayer: Node | null = null;
  private boardLayer: Node | null = null;
  private hotspotNodes = new Map<string, Node>();
  /** nodeId → 热点配置。成功动画要按 nodeId 查 revealOverlay */
  private hotspotConfigs = new Map<string, HotspotConfig>();
  /** nodeId → 彩蛋配置。发现时按 nodeId 查 overlay */
  private eggByNode = new Map<string, EggConfig>();
  /** 已经画出来的 revealOverlay，按 nodeId 去重（防止每秒 state:changed 重播） */
  private revealOverlayNodes = new Map<string, Node>();
  /** 正在播的盖章动画（模态，一次只有一个） */
  private stampAnimNode: Node | null = null;
  /** 连点彩蛋的计数：eggId → 已点次数 / 本轮拉黑阈值 */
  private knockCounters = new Map<string, { count: number; threshold: number }>();

  private statusLabel: Label | null = null;
  private lineLabel: RichText | Label | null = null;
  private richDialogue = typeof RichText === 'function';
  /** 对话框整块。平时藏着，点到东西有文字了才出现（见 setDialogText） */
  private dialogNode: Node | null = null;
  private dialoguePortraits: DialoguePortraitView | null = null;
  /** 对话框里带遮罩的视口 + 可拖动的内容节点，两者配合做长说明上下滑 */
  private dialogViewport: Node | null = null;
  private dialogContent: Node | null = null;
  private dialogScrollHint: Label | null = null;
  /** 对话框上沿的 y。输入面板只能摆在它上面，不能压上去 */
  private dialogTopY = 0;
  /** 已向下滚了多少（0 = 在最顶上）；拖动过程中上一帧的触点 y */
  private dialogScrollY = 0;
  private dialogDragY: number | null = null;
  private dialogDragDistance = 0;
  private hintButton: Node | null = null;
  private hintHistory: HintHistoryView | null = null;
  private hintPressStartedAt: number | null = null;
  private hintPressOrigin: { x: number; y: number } | null = null;
  private hintLongPressHandled = false;
  private switchButton: Node | null = null;
  private guideTutorial: GuideTutorial | null = null;
  private guideTutorialView: GuideTutorialView | null = null;
  /**
   * 左下角的返回。**只在当前场景配了 backScene 时才出现**（第 2 关的左右岔路图）。
   * 位置是界面定的固定按钮 —— 不占原图坐标，A/B 不用为它量位置。
   */
  private backButton: Node | null = null;
  /** 左下角那个圆形背包按钮。点它开/关背包面板 */
  private inventoryButton: Node | null = null;
  /** 背包面板。道具的选中/取消都由它转发给运行时 */
  private inventoryPanel: InventoryPanelView | null = null;
  private overlay: Node | null = null;
  private numberPad: NumberPadView | null = null;
  private formPanel: FormPanelView | null = null;
  private usePanel: UsePanelView | null = null;
  private detailPopup: DetailPopupView | null = null;
  private routePuzzle: RoutePuzzleView | null = null;
  private routeOnClose: (()=>void) | undefined;
  private routeStore: KeyValueStore | null = null;
  private itemNotice: ItemNoticeView | null = null;
  /** 挂载时建立 nodeId 到特写 key 的索引，避免刷新时遍历配置。 */
  private detailKeys = new Map<string, string>();
  /**
   * 本关的完结图—— 操作通关热点（`completes: true`）或答题通关的提交热点
   * （`puzzle.submitNodeId`）上配的那张 detailKey。
   * 没有就是 null。和 detailKeys 一样在 mount 时收一次。
   */
  private finishDetail: string | null = null;
  private finishDetailAnimation?: DetailAnimation;
  /** 正在挑东西的那台装置。挑完要把它交回给运行时 */
  private cardBacksVisible = false;
  private lastDetailTapNode = '';
  private lastDetailTapAt = 0;
  private pendingUseNodeId: string | null = null;
  /** 正在输密码的那台装置。一关可以有多个密码门，所以记的是哪一台而不是是不是在输密码 */
  private pendingCodeNodeId: string | null = null;
  /** 当前谜题输入面板的来源热点，null 表示关闭。 */
  private levelInputNodeId: string | null = null;
  private pendingFormNodeId: string | null = null;
  /** 上次从运行时拿到的输入规格，refreshInputVisibility 要用 */
  private currentSpec: InputSpec | null = null;

  /** 缓存输入规格，仅在规格变化时重配控件，避免每秒刷新清空未完成的输入。 */
  private lastInputKey = '';

  /** 本关图片缓存：成功才缓存，失败允许重试；背景按最近使用顺序淘汰，卸载时全部释放。 */
  private frameCache = new Map<string, SpriteFrame | null>();
  private frameLoads = new Map<string, Array<(frame: SpriteFrame | null) => void>>();
  private disposed = false;
  /** 最近用过的背景 key，最新的在末尾。超上限就从前面释放（见 BACKDROP_CACHE_LIMIT） */
  private backdropOrder: string[] = [];
  /** 尚未加载完成就被淘汰的背景，迟到后也必须释放。 */
  private discardedBackdrops = new Set<string>();
  /** 当前实际显示的背景，异步换图期间保持引用，避免提前淘汰仍在使用的纹理。 */
  private displayedBackdropKey: string | null = null;

  /** 已渲染的“视角:场景”标识，用于判断是否需要更换背景。 */
  private renderedSceneKey: string | null = null;
  /** 同一场景可能离开后又返回，场景名相同不代表旧请求仍有效。 */
  private backgroundRequestId = 0;
  /** 背景实际完成切换的场景；与正在请求的 renderedSceneKey 分开记录。 */
  private displayedSceneKey: string | null = null;

  /**
   * 当前视角是否已加载背景图片。
   * 背景缺失时强制绘制热点调试框，避免透明命中区域缺少可见提示；
   * 背景加载成功后自动恢复正常显示。
   */
  private hasBackdrop = false;

  /** 云接口不可用时为 null；本地可继续交互，但无法持久化进度。 */
  private cloud: CloudApi | null = null;

  /** 仅双人模式且具有云接口、房间码时创建同步实例。 */
  private sync: LevelSync | null = null;

  /**
   * 流程②：挂载层赋好关卡编号等属性后，由引擎在组件启动时调用。
   * 先初始化音效和 buildShell() 的公共界面，再跳到 loadConfig()，此时尚未创建运行时。
   */
  start(): void {
    this.levelAudio = new LevelAudioView(this.node, () => this.sfxEnabled);
    void this.levelAudio.prepare('C01');void this.levelAudio.prepare('C02');void this.levelAudio.prepare('C05');
    this.buildShell();
    const invoker = createWechatCloudInvoker();
    this.cloud = invoker ? new CloudApi(invoker) : null;
    this.loadConfig();
  }

  /**
   * 流程⑦：进入关卡后的逐帧入口，runtime.tick() 推进倒计时和规则，sync.tick() 推进双人同步。
   * 运行时若发出新状态，会同步进入 applyState()；本方法随后更新可见列车及临时效果。
   * 新手开场对白期间暂缓运行时计时；普通特写和背包不暂停倒计时。
   */
  update(dt: number): void {
    if (this.hintPressStartedAt !== null && Date.now() - this.hintPressStartedAt >= 550) {
      this.hintPressStartedAt = null;
      this.hintLongPressHandled = true;
      this.openHintHistory();
    }
    // 核心不起定时器，时间由这里推进 —— 否则单测就得等真实时间
    if (!this.guideStory?.isOpening) this.runtime?.tick(dt, this.autoHintsEnabled && !this.detailPopup?.isOpen() &&
      !this.stampAnimNode && !this.routePuzzle?.isOpen() && !this.hintHistory?.isOpen() && this.dialogDragY === null);
    this.sync?.tick(dt, this.isAwaitingResult());
    // 另开特写/拼图时结束场景彩蛋，避免在遮罩后继续播放或补响猫叫。
    if (this.detailPopup?.isOpen() || this.routePuzzle?.isOpen() || this.hintHistory?.isOpen() || this.stampAnimNode) this.tapEggView?.clear();
    else this.tapEggView?.update(dt, this.originalSize, this.box);
    const train = this.runtime?.getTrainModel();
    if (train && this.runtime) {
      // 车厢已由普通多场景界面接管。隐藏的旧手册不能逐帧重画或持有已淘汰的背景。
      if (this.runtime.getCurrentView() === 'A') this.trainView?.render(train, 'A', this.runtime.canInteract());
      else if (this.trainView) this.trainView.node.active = false;
    }
    if (this.itemNotice?.remainingSec()) this.itemNotice.update(dt, this.box.width, this.box.height, this.insets());
    this.refreshGuideTutorial();
  }

  /**
   * 流程⑧的清理出口：LevelMountView.unmountLevel() 销毁节点后由引擎调用。
   * 先标记已销毁，使迟到回调失效，再停止音效/同步/动画、退订事件并释放图片引用。
   * 清理结束后由外层显示结算、地图或房间；下一次进关会重新创建本组件。
   */
  onDestroy(): void {
    // 异步资源回调可能晚于节点析构返回；此后不能再访问已被 Cocos 清空的字段。
    this.disposed = true;
    this.tapEggView?.clear();
    this.levelAudio?.dispose();
    this.levelAudio = null;
    if (this.finishTimer !== null) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.frameLoads.clear();
    // 停同步和退订的先后无所谓：`stop()` 是直接发一条网络请求（close），
    // 不走 runtime 的事件总线，所以先退订不会把最后那条 close 掐掉。
    // 已经发出去的 `send()` 同理，早在操作发生的那一帧就发出去了。
    this.sync?.stop();
    this.sync = null;
    this.routePuzzle?.cancel();
    this.detailPopup?.close();
    this.itemNotice?.clear();
    this.formPanel?.stopFeedback();
    this.clearRevealOverlays();
    for (const off of this.unsubs) off();
    this.unsubs = [];
    // **把这一关加载过的图全放掉。**
    // 原来这里只停同步、一张图都不放 —— 于是玩过的每一关的图都一直挂在内存里，
    // 直到 App 退出。双人一局要打好几关，累积起来足够让微信小游戏
    // 运行内存不够被系统杀掉（黑屏 / 闪退）。见 BACKDROP_CACHE_LIMIT 的注释。
    this.releaseAllFrames();
  }

  /**
   * 当前这一关的结算回顾（`LevelRuntime.getReview()` 的转发）。
   * 配置还没加载完时返回 null —— 外层（LevelMountView）拿它处理中途退出。
   */
  getReview(): LevelReview | null {
    return this.runtime ? this.runtime.getReview() : null;
  }

  /** 卡片正反面各停多久。配置没写就用默认值 */
  private finishCardHoldSec(): number {
    return this.config?.finishCard?.holdSec ?? DEFAULT_FINISH_CARD_HOLD_SEC;
  }

  /** 完结图和漫画卡展示结束后，再显示章节结尾。 */
  private finishImagesHoldSec(): number {
    const first = this.finishDetail && (this.config?.finishHoldSec ?? 0) > 0
      ? this.config!.finishHoldSec!
      : 0;
    const card = this.config?.finishCard ? this.finishCardHoldSec() * 2 : 0;
    return first + card;
  }

  /** 挂载层按收尾时长交接结算。通关时已停止计时。 */
  finishTotalHoldSec(): number {
    const closing = this.levelId === 'GUIDE' && this.config?.closingDialogue?.length ? 0 : this.config?.closingText ? CLOSING_TEXT_HOLD_SEC : 0;
    return Math.max(this.finishImagesHoldSec() + closing, this.itemNotice?.remainingSec() ?? 0);
  }

  /** 云端请求与收尾动画同时进行，挂载层只等待尚未展示完的部分。 */
  finishRemainingHoldSec(): number {
    const elapsed = this.finishStartedAtMs === null ? 0 : Math.max(0, (Date.now() - this.finishStartedAtMs) / 1000);
    const closing = this.levelId === 'GUIDE' && this.config?.closingDialogue?.length ? 0 : this.config?.closingText ? CLOSING_TEXT_HOLD_SEC : 0;
    return Math.max(0, this.finishImagesHoldSec() + closing - elapsed, this.itemNotice?.remainingSec() ?? 0);
  }

  // ---------------------------------------------------------------- 装配

  private buildShell(): void {
    this.node.on(Node.EventType.TOUCH_START, () => this.runtime?.noteActivity(), this, true);
    const visible = view.getVisibleSize();
    this.box = { width: visible.width, height: visible.height };

    const ut = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform);
    ut.setAnchorPoint(0.5, 0.5);
    ut.setContentSize(this.box.width, this.box.height);

    // 背景只负责显示，不参与命中判定
    this.bgNode = uiNode('bg', this.node, this.box.width, this.box.height, 0.5, 0.5);
    this.bgSprite = this.bgNode.addComponent(Sprite);
    this.bgSprite.sizeMode = Sprite.SizeMode.CUSTOM;

    // 场景表现层：局部揭示 / 淡入的叠图。夹在背景和热点之间 ——
    // 玩家该看到动画，但热点仍要能点（热点不能压在动画下面）。
    // 坐标和 board 一样用左下原点，直接套 mapRectIntoBox 的结果。
    this.effectLayer = uiNode('effects', this.node, this.box.width, this.box.height, 0, 0);
    this.effectLayer.setPosition(-this.box.width / 2, -this.box.height / 2, 0);

    // 命中层铺满整屏、原点在屏幕左下角，热点用绝对坐标放进来。
    // 不把热点挂在背景节点下面，是为了让热点位置只依赖屏幕这一个参考系：
    // 背景换图、留边变化都不会连带把热点带偏。
    this.boardLayer = uiNode('board', this.node, this.box.width, this.box.height, 0, 0);
    this.boardLayer.setPosition(-this.box.width / 2, -this.box.height / 2, 0);

    // 空白点击层置于热点下方，用于关闭对话框和输入面板，不拦截上层热点与 HUD。
    const emptyClick = uiNode('emptyClick', this.boardLayer, this.box.width, this.box.height, 0, 0);
    emptyClick.on(
      Node.EventType.TOUCH_END,
      () => {
        this.setDialogText('');
        // 点空白也把答题面板收起来 —— 表单是模态的，点场景任何地方都该退出。
        // 点别的热点走 onHotspotClick 那支，本来就会关（换个 nodeId 就关）。
        this.closeLevelInput();
      },
      this,
    );

    this.buildHud();
  }

  /**
   * 流程②加载配置：由 start() 进入，levelConfigPath() 把关卡编号映射到配置资源路径。
   * 资源返回后先 parseLevelConfig() 校验；成功跳到 mount(config)，失败显示错误页并停止装配。
   * 图片资源在后续 renderView()/loadFrame() 按需加载，这里只读取关卡规则配置。
   */
  private loadConfig(): void {
    const path = levelConfigPath(this.levelId);

    resources.load(path, JsonAsset, null, (err, asset) => {
      if (this.disposed) return;
      if (err || !asset) {
        console.error(`[LevelView] 关卡配置加载失败：${path}`, err);
        this.showFatal(`配置加载失败\n${path}`);
        return;
      }

      let config: LevelConfig;
      try {
        config = parseLevelConfig(asset.json, this.levelId);
      } catch (e) {
        // 配置校验失败在编辑器里是静音的，不打日志会变成「真机白屏、毫无线索」
        console.error('[LevelView] 关卡配置校验失败', e);
        this.showFatal(`配置校验失败\n${(e as Error).message}`);
        return;
      }

      this.config = config;
      this.mount(config);
    });
  }

  /**
   * 流程③装配本局：创建 LevelRuntime，恢复存档，再配置音效、教学与双人同步。
   * 下面的事件订阅是两份核心文件的连接点：状态 → applyState()，操作成功 → onHotspotUsed()，
   * 通关 → onLevelSuccess()，失败 → notifyFinish()，对白 → showLine()。
   * 监听器安装完成后，最后调用 getState() → applyState() 开始显示首屏。
   */
  private mount(config: LevelConfig): void {
    // 存档恢复优先：`resume.elapsedSec` 是服务端算好的「已用秒数」，直接采用；
    // `startedAtMs` 只用于双人统一开局 / E 本地快照那条旧路径。
    const elapsedSec = this.resume
      ? Math.max(0, this.resume.elapsedSec)
      : this.startedAtMs > 0
        ? Math.max(0, (Date.now() - this.startedAtMs) / 1000)
        : 0;
    this.runtime = new LevelRuntime(config, {
      mode: this.playMode,
      initialView: this.initialView,
      initialElapsedSec: elapsedSec,
      restore: this.resume?.progress,
      knownEggIds: this.knownEggIds,
      // 双人用房间码当种子，两端随机彩蛋结果一致；单人每次进关重新抽
      seed: this.roomCode || `${this.levelId}:${Date.now()}`,
    });
    this.levelSound = new LevelSound(config, cues => {
      const immediate=cues.filter(cue=>cue.key!=='C02'||!config.finishCard);
      this.pendingCardCues.push(...cues.filter(cue=>cue.key==='C02'&&!!config.finishCard));
      this.levelAudio?.play(immediate);
    });
    this.levelSound.restore(this.runtime.getInventory().map(item => item.itemId));
    this.collectDetailKeys(config);
    if(config.levelId==='L10'){void this.levelAudio?.prepare('L10-01');void this.levelAudio?.prepare('L10-02');}
    if (config.levelId === 'GUIDE') {
      this.guideStory = new GuideStory(config.openingDialogue ?? [], config.closingDialogue ?? []);
      if (!this.resume) this.guideStory.start('opening');
      this.guideTutorial = new GuideTutorial(this.playMode, this.initialView);
      for (const eggId of this.runtime.getActiveEggIds()) this.guideTutorial.recordEggFound(eggId);
      this.guideTutorialView = new GuideTutorialView(this.node, () => {
        this.guideTutorial?.skipEgg(this.runtime?.getCurrentView()); this.refreshGuideTutorial();
      });
    }

    // 双人同步：本地操作广播出去、对面的操作拉回来应用。
    // **单人（或没拿到房间码 / 离线）时 sync 是 null** —— 那样 `sync:out` 没人收，
    // 运行时照常发，等于空转，行为和不做同步时一模一样。
    if (this.playMode === 'duo' && this.roomCode && this.cloud) {
      this.sync = new LevelSync(
        this.cloud,
        this.roomCode,
        config.levelId,
        (event) => this.receiveLevelEvent(event),
        (message, error) => console.warn(message, error),
        () => this.handlePeerLeft(),
        this.runId,
      );
      // begin 是异步的（要广播 start + 探一次流水），探测完之前不会回放任何东西 ——
      // 否则会把上一轮的 result 当成自己的，一进关卡就"通关"
      void this.sync.begin().then(()=>this.sendRouteBook(false));
    } else if (this.playMode === 'duo') {
      // 说清楚为什么不同步。**这条分支以前是静默的**，而它的症状（「对面看不到我
      // 拿的东西」）和「对面没进关卡」「网络慢」长得一模一样 ——
      // 真机上排查只能靠这一行日志，别删。
      console.warn(
        this.roomCode
          ? '[LevelView] 双人模式拿不到云接口（wx.cloud 没 init / 预览环境）—— 本次不做实时同步'
          : '[LevelView] 双人模式没拿到房间码 —— 本次不做实时同步',
      );
    }

    // 注意：这里**不报** level:enter / level:finish 的埋点。
    //
    // event.report 归外层（E 的 AppShellView）—— 只有外层知道 mode 和 roomCode，
    // 双人统计要用；而关卡里报的话两边会各报一次，C 那边一次进关卡记两行。
    // 这个模块只负责**业务上报** level.submit（答案、背包、耗时只有关卡知道）。

    this.unsubs.push(
      this.runtime.on('state:changed', (state) => this.applyState(state)),
      // 背包同步给两端；拾取音效只归实际操作所属视角。
      this.runtime.on('item:obtained', ({ item }) => {
        this.playPickupSound(item);
        this.itemNotice?.enqueue(item.name);
        this.rememberRouteFragment(item.itemId);
      }),
      this.runtime.on('line:shown', ({ text }) => this.showLine(text)),
      // 文案由运行时的 showLine 给 —— 它会区分「还剩 N 次」和「N 秒后才能再试」，
      // 这里再写一遍措辞就会两边不同步。视图只负责把这一行染红。
      this.runtime.on('answer:wrong', () => {
        if (this.lineLabel) this.setDialogueColor(COLOR.failed);
        if (this.levelId === 'L05') this.formPanel?.shake();
      }),
      this.runtime.on('level:success', () => this.onLevelSuccess()),
      this.runtime.on('level:failed', ({ reason }) => {
        this.itemNotice?.clear();
        this.flash(reason === 'timeout' ? '时间到了。' : '次数用完了。', COLOR.failed);
        this.notifyFinish();
      }),
      // 本地操作 → 广播给房间。失败/**对面没人在线**都不影响自己玩下去。
      // 「一人完成 → 全队完成」就是靠对面收到 result 后自己也 succeed 实现的
      this.runtime.on('sync:out', (event) => this.sync?.send(event)),
      // 成功动画只认运行时确认过的 use 成功；本地和远端都走这里
      this.runtime.on('hotspot:used', (event) => this.onHotspotUsed(event)),
      // 彩蛋是**每个玩家自己**的发现，不走 sync:out；发现瞬间就交给外层上报
      this.runtime.on('egg:found', (egg) => {
        this.guideTutorial?.recordEggFound(egg.eggId, this.runtime?.getCurrentView());
        this.playEggOverlay(egg);
        try {
          this.onEggFound?.(egg);
        } catch (err) {
          console.error('[LevelView] onEggFound 回调抛错：', err);
        }
      }),
    );

    const state = this.runtime.getState();
    this.applyState(state);
    if (state.lastLine) this.showLine(state.lastLine);
  }

  /**
   * 流程⑦成功展示：运行时 succeed() 发出的 level:success 事件进入这里。
   * 展示奖励、完结图或结尾对白，同时上报服务端成绩；最后接 notifyFinish() 交回挂载层。
   * 展示期间仍保留本组件，实际卸载时机由挂载层按剩余展示时间决定。
   */
  private onLevelSuccess(): void {
    if(this.runtime?.getCurrentView()===this.finishSoundView())this.levelSound?.success();
    this.flash('通了！', COLOR.success);
    const closingStory = this.guideStory?.start('closing') ?? false;
    if (closingStory) this.runtime?.say(this.guideStory!.text);
    else if (this.levelId !== 'L07' || !this.routePuzzle) this.presentFinishMedia();
    // 谜题提交时已上报；操作通关由双人两端分别上报，降低单端请求失败导致进度遗漏的风险。
    // 服务端按 room.startedAt 幂等结算，远端 result 提供统一用时。
    if (!this.config?.puzzle && !this.successReported) {
      this.successReported = true;
      this.reportSubmit();
    }
    if (closingStory) return;
    // 列车已通关、计时已停止；关闭拼图窗口后再进入 E 的结算页。
    if (this.levelId === 'L07' && this.routePuzzle) {
      for (const item of this.runtime?.getReview().collectedItems ?? []) this.rememberRouteFragment(item.itemId);
      this.openRoutePuzzle(() => { this.presentFinishMedia(); this.notifyFinish(); });
    } else this.notifyFinish();
  }

  /** 拼图关闭后展示正反面和结束对话，延迟回调只作用于当前局次。 */
  private presentFinishMedia(): void {
    this.finishStartedAtMs = Date.now();
    const runtime = this.runtime;
    const generation = runtime?.getRunGeneration();
    const later = (callback: () => void, delay: number) => this.scheduleOnce(() => {
      if (!this.disposed && this.runtime === runtime && runtime?.getRunGeneration() === generation && runtime?.getStatus() === 'success') callback();
    }, delay);
    // 本地和远端通关均从成功事件播放收尾：完结图 → 卡片正面 → 卡片背面。
    // 展示总时长须与 finishTotalHoldSec() 一致，挂载层据此安排卸载。
    const card = this.config?.finishCard;
    const firstDetail = this.finishDetail && (this.config?.finishHoldSec ?? 0) > 0
      ? this.finishDetail
      : null;
    if (firstDetail) this.detailPopup?.open(firstDetail, this.finishDetailAnimation);
    if (card) {
      const firstHold = firstDetail ? (this.config?.finishHoldSec ?? 0) : 0;
      const cardHold = this.finishCardHoldSec();
      // 两面都先起加载，翻面时才不会空一下
      this.loadFrame(card.front, () => {});
      this.loadFrame(card.back, () => {});
      const showFront=()=>this.detailPopup?.open(card.front,undefined,undefined,()=>{
        const cues=this.pendingCardCues;this.pendingCardCues=[];this.levelAudio?.play(cues);
      });
      if (!firstDetail) showFront();else later(showFront,firstHold);
      later(() => this.detailPopup?.open(card.back), firstHold + cardHold);
    }
    const closing = this.config?.closingText;
    if (closing) {
      const showClosing = () => {
        this.detailPopup?.close();
        this.runtime?.say(closing);
      };
      const imagesHold = this.finishImagesHoldSec();
      if (imagesHold > 0) later(showClosing, imagesHold);
      else showClosing();
    }
  }

  /**
   * 流程⑧结果交接：成功和失败共用，调用 onFinish(runtime.getReview())。
   * onFinish 在 LevelMountView.mountLevel() 中接到 reportResult()，再进入外层成功/失败页面。
   * 成绩请求可与收尾展示并行；轮次变化或组件销毁后，旧请求不得再次交接结果。
   */
  private notifyFinish(): void {
    const runtime = this.runtime;
    const callback = this.onFinish;
    if (!runtime || !callback) return;
    const generation = runtime.getRunGeneration();
    let notified = false;
    const finish = () => {
      if (notified) return;
      notified = true;
      if (this.disposed || this.runtime !== runtime || runtime.getRunGeneration() !== generation) return;
      if (this.finishTimer !== null) clearTimeout(this.finishTimer);
      this.finishTimer = null;
      try { callback(runtime.getReview()); }
      catch (err) { console.error('[LevelView] onFinish 回调抛错：', err); }
    };
    if (runtime.getStatus() === 'success' && this.pendingSubmit) {
      // 成绩请求与展示并行，最多等 3 秒且不能超过展示期限；迟到结果走 onScore。
      this.finishTimer = setTimeout(finish, Math.min(3000, this.finishRemainingHoldSec() * 1000));
      void this.pendingSubmit.then(finish, finish);
    } else finish();
  }

  // ---------------------------------------------------------------- 渲染

  private setSoundView(view:ViewId):void {
    if(this.soundView!==null&&this.soundView!==view){this.levelAudio?.cancel();this.detailSounds.clear();this.pendingCardCues=[];}
    this.soundView=view;
  }
  private playPickupSound(item:InventoryItem):void {
    const view=(['A','B'] as ViewId[]).find(v=>this.config?.views[v].hotspots.some(h=>h.nodeId===item.fromNodeId))
      ??(item.fromNodeId==='train_finish'?'A':undefined);
    if(view&&view===this.runtime?.getCurrentView())this.levelSound?.pickup(item);
  }
  private finishSoundView():ViewId {
    if(this.levelId==='L07')return 'A';
    const submit=this.config?.puzzle?.submitNodeId;
    return (['A','B'] as ViewId[]).find(v=>this.config?.views[v].hotspots.some(h=>h.completes||!!submit&&h.nodeId===submit))??this.initialView;
  }
  /**
   * 流程③/④的刷新入口：首次由 mount() 调用，此后由运行时 state:changed 事件驱动。
   * 换场景或结束时先关闭旧面板，再更新输入规格和背包；场景改变才转 renderView() 换背景。
   * 场景不变时只同步热点、状态栏及叠图；第七关线路视角交给 TrainView 显示。
   * 下一次操作仍从 onHotspotClick() 或各控件回调进入运行时，不在这里修改谜题答案。
   */
  private applyState(state: LevelViewModel): void {
    this.setSoundView(state.currentView);
    if (this.routePuzzle) for (const item of state.inventory) this.rememberRouteFragment(item.itemId);
    // 关卡结束、或者换了画面（切视角 / 换场景），输入面板就该收起来：
    // 前者别盖在结算页上，后者那台装置已经不在当前画面上了。
    // 顺序要在 applyInputSpec 之前 —— 收起密码门后它会把关卡自己的输入控件重新配回来
    this.levelAudio?.setTrain(state.status === 'playing' && !!state.train?.running && state.currentView === 'A');
    const sceneKey = this.sceneKeyOf(state);
    const viewChanged = sceneKey !== this.renderedSceneKey;
    if (state.status !== 'playing' || state.awaitingResult || viewChanged) {
      this.tapEggView?.clear();
      this.cancelHintPress();
      this.hintHistory?.close();
      this.pendingFormNodeId = null; this.lastInputKey = '';
      this.closeUsePanel();
      this.closeCodeGate();
      this.closeLevelInput();
      // 盖章动画是模态的：换画面或者关卡结束都要收掉，别盖在下一屏上
      this.closeStampAnimation();
      // 背包面板也跟着收 —— 换了画面那台装置就不在了，挑好的道具留不留由运行时说了算
      this.inventoryPanel?.close();
      // 特写图是模态的，本来就挡着换画面。关卡结束时一般也要收掉，别压在结算层下面。
      // **但通关 + 本关配了完结图停留时是例外**：那张图就是给玩家看的收尾画面，
      // 交回外层前一直留着（挂载层会等 finishHoldSec 秒才拆），这里收掉就等于没显示。
      // 失败那支照收 —— 底下是「再来一次」层，被图盖着就没法重试了
      if (!(state.status === 'success' && this.finishTotalHoldSec() > 0)) {
        this.detailPopup?.close();
      }
      // 切换画面时清除旧反馈；保留运行时显式携带的 lastLine 和终局提示。
      if (viewChanged && !state.lastLine) this.setDialogText('');
    }

    this.applyInputSpec(state);
    // 库存/选中变了就把背包面板重画一遍（面板关着时它自己会跳过）
    this.refreshInventoryPanel();

    if (state.train && state.currentView === 'A') {
      this.renderedSceneKey = sceneKey;
      this.renderView(state);
      return;
    }

    // 换画面（视角或场景）要换背景图，是重活；其余状态变化只更新热点和 HUD
    if (sceneKey !== this.renderedSceneKey) {
      this.clearRevealOverlays();
      this.renderedSceneKey = sceneKey;
      this.renderView(state);
      return;
    }

    this.syncHotspots(state.hotspots);
    this.refreshHud(state);
    // 补一次「已完成的揭示」：正常情况事件那支已经画好，这里只处理恢复 / 漏事件
    this.syncRevealOverlays(state, false);
    this.syncEggOverlays(state, false);
  }

  /** 异步上报提交供服务端校验及持久化；失败记录日志，不阻塞本地交互。 */
  private reportSubmit(answer?: CloudAnswer): void {
    const runtime = this.runtime;
    // 失败后可能仍有输入回调到达，不能再向服务端提交答案或上报通关。
    if (!runtime || runtime.getStatus() === 'failed') return;
    const generation = runtime.getRunGeneration();
    this.fireAndForget(() => {
      const pending = this.cloud?.submit({
        levelId: this.levelId,
        ...(answer === undefined ? {} : { answer }),
        // 服务端无法获取背包，配了 requiredItems 的关要客户端如实上报
        inventory: runtime ? runtime.getInventory().map((item) => item.itemId) : [],
        // 服务端按毫秒算；本次用时取结算回顾里的值
        elapsedMs: runtime ? Math.round(runtime.getReview().elapsedSec * 1000) : undefined,
        ...(this.roomCode ? { code: this.roomCode } : {}),
      }).then((result) => {
        if (!result.correct || this.disposed || this.runtime !== runtime || runtime.getRunGeneration() !== generation) return;
        runtime.setServerScore(result);
        this.onScore?.(runtime.getReview());
      });
      this.pendingSubmit = pending ?? null;
      return pending;
    });
  }

  /** 发送非阻塞请求，并记录请求失败信息。 */
  private fireAndForget(send: () => Promise<unknown> | undefined): void {
    try {
      const pending = send();
      if (pending) {
        pending.catch((err) => console.warn('[LevelView] 云请求失败（不影响本地游玩）', err));
      }
    } catch (err) {
      console.warn('[LevelView] 云请求抛异常（不影响本地游玩）', err);
    }
  }

  /** 输入控件的重配只在规格真的变了时才做，见 lastInputKey 的注释 */
  private applyInputSpec(state: LevelViewModel): void {
    const spec = state.input;
    // 键里带上空名：字段数量一样但名字换了（换关）时也要重配
    const key = `${spec.kind}:${spec.digitCount}:${spec.fields.map((f) => f.label).join(',')}`;
    if (key !== this.lastInputKey) {
      this.lastInputKey = key;
      this.currentSpec = spec;
      // 关卡自己的键盘不能「返回」关掉（它不是密码门）—— closable 传 false
      this.numberPad?.applySpec(spec, false);
      this.formPanel?.applySpec(spec);
      // 面板尺寸是 applySpec 时才定下来的（字段数决定高度），所以摆位要跟在后面
      if (this.numberPad) this.layoutInputPanel(this.numberPad.node);
      if (this.formPanel) this.layoutInputPanel(this.formPanel.node);
    }
    this.refreshInputVisibility();
  }

  /** 将输入面板等比缩放至屏幕顶部与对话框之间，避免溢出或遮挡。 */
  private layoutInputPanel(node: Node): void {
    const inset = this.insets();
    const top = this.box.height / 2 - inset.top;
    const bottom = this.dialogTopY;
    const available = Math.max(1, top - bottom);
    const size = node.getComponent(UITransform)!;
    const height = Math.max(1, size.height);
    const availableWidth = Math.max(1, this.box.width - inset.left - inset.right - 48);
    const scale = Math.min(1, available / height, availableWidth / Math.max(1, size.width));
    node.setScale(scale, scale, 1);
    node.setPosition(0, (top + bottom) / 2, 0);
  }

  /** 统一控制输入面板显隐；默认关闭，装置输入优先于关卡谜题输入。 */
  private refreshInputVisibility(): void {
    if (!this.numberPad || !this.formPanel) return;

    if (this.pendingFormNodeId) {
      this.numberPad.node.active = false; this.formPanel.setVisible(true); return;
    }
    if (this.pendingCodeNodeId) {
      this.numberPad.node.active = true;
      this.formPanel.setVisible(false);
      return;
    }

    const kind = this.currentSpec ? this.currentSpec.kind : 'none';
    const open = this.levelInputNodeId !== null;
    this.numberPad.node.active = open && kind === 'numberpad';
    this.formPanel.setVisible(open && kind === 'form');
  }

  private openLevelInput(nodeId: string): void {
    this.closeUsePanel();
    this.closeCodeGate();
    this.levelInputNodeId = nodeId;
    this.refreshInputVisibility();
  }

  private closeLevelInput(): void {
    if (this.pendingFormNodeId) {
      this.pendingFormNodeId = null; this.lastInputKey = '';
      this.formPanel?.setVisible(false);
    }
    if (this.levelInputNodeId === null) return;
    this.levelInputNodeId = null;
    this.refreshInputVisibility();
  }

  private onNumberPadSubmit(digits: string[]): void {
    const runtime = this.runtime;
    if (!runtime?.canInteract()) return;

    // 键盘可能是在给某台装置输密码（一关可以有多个密码门），
    // 也可能是在答关卡自己的题 —— 靠 pendingCodeNodeId 区分
    const codeNodeId = this.pendingCodeNodeId;
    if (codeNodeId) {
      const result = runtime.useCode(codeNodeId, digits);

      // 输错了就把位数清空、键盘留着 —— 玩家直接重输就行。
      // 收掉键盘的话他得再点一次那个装置，白多一步
      if (!result.ok && result.reason === 'rejected') {
        this.numberPad?.reset();
        return;
      }

      this.closeCodeGate();
      if (!result.ok) {
        if (result.reason === 'not-usable') this.flash('这里不用输密码。', COLOR.textDim);
        // 冷却期间提交时显示剩余时间，说明当前无法提交的原因。
        if (result.reason === 'cooldown') {
          this.flash(`还要等 ${this.runtime?.getState().cooldownLeftSec ?? 0} 秒。`, COLOR.textDim);
        }
        return;
      }
      // 密码对了：这台装置配了特写图的话弹出来（和道具门那条路一致）
      this.openDetail(codeNodeId);
      return;
    }

    // 数字密码是**有序**答案，所以按数组形状交
    this.reportSubmit(digits);
    if (runtime.submit(digits)) return;

    // 没通过就把键盘清空：密码盒的惯例是错一次全部重输，
    // 而且清空后玩家能立刻看出「可以重来了」
    this.numberPad?.reset();
  }

  /**
   * 打开一台带密码的装置。复用同一个数字键盘，只是把提交目标换成那台装置。
   *
   * 位数由运行时给（`digitCount`）—— 界面无法获取 code 本身，也不该拿。
   */
  private openCodeGate(nodeId: string, digitCount: number, prompt: string): void {
    this.closeUsePanel();
    this.pendingCodeNodeId = nodeId;
    this.numberPad?.applySpec({ kind: 'numberpad', digitCount, fields: [] }, true);
    // click() 可能提前返回且不广播状态，打开密码门后需立即刷新可见性。
    this.refreshInputVisibility();
    // 键盘面板没有标题位，所以把那句话写进线索栏 —— 不然玩家不知道在给什么输密码
    if (prompt) this.showLine(prompt);
  }

  private closeCodeGate(): void {
    if (!this.pendingCodeNodeId) return;
    this.pendingCodeNodeId = null;
    // 密码门关掉后要把键盘还给关卡自己：逼 applyInputSpec 重新配一遍。
    // 不重置 lastInputKey 的话它以为规格没变，会一直显示密码门的位数
    this.lastInputKey = '';
    const state = this.runtime?.getState();
    if (state) this.applyInputSpec(state);
    this.numberPad?.reset();
  }

  /** 现场摆着几个选项，选一个（三条岔路、三张通知）。选项本身是看得见的，哪个对不告诉 */
  private openChoiceGate(nodeId: string, choices: string[], prompt: string): void {
    this.pendingUseNodeId = nodeId;
    this.usePanel?.open(prompt || '选哪个？', choices.map((choice) => ({ text: choice, key: choice })));
    if (this.usePanel) this.layoutInputPanel(this.usePanel.node);
  }

  private onUsePick(value: string): void {
    const runtime = this.runtime;
    const nodeId = this.pendingUseNodeId;
    this.closeUsePanel();
    if (!runtime || !nodeId) return;

    // 挑错时运行时已经把 rejectText 写进 lastLine 了，这里不再补一句。
    // 只有它不吭声的几种情况才需要界面出声
    const result = runtime.useChoice(nodeId, value);
    if (result.ok) {
      // 用成功了才弹特写图（「翻开之后才看得清」那种场景，见 detailKey 的注释）
      if (runtime.getStatus() === 'playing') { this.openDetail(nodeId); this.openFollowup(nodeId); }
      return;
    }
    if (result.reason === 'already-done') this.flash('这里已经处理过了。', COLOR.textDim);
    if (result.reason === 'not-usable') this.flash('这里用不了。', COLOR.textDim);
    if (result.reason === 'cooldown') {
      this.flash(`还要等 ${runtime.getState().cooldownLeftSec} 秒。`, COLOR.textDim);
    }
  }

  private closeUsePanel(): void {
    this.pendingUseNodeId = null;
    this.usePanel?.close();
  }

  /**
   * 把配置里所有配了 detailKey 的热点收成一张表，点击时按 nodeId 查。
   * 顺带挑出**完结图** —— 操作通关热点（completes）或答题通关的提交热点
   * （puzzle.submitNodeId）上那张（通关时要停一下再交回外层）。
   */
  private collectDetailKeys(config: LevelConfig): void {
    this.detailKeys.clear();
    this.hotspotConfigs.clear();
    this.eggByNode.clear();
    for (const egg of config.eggs ?? []) this.eggByNode.set(egg.nodeId, egg);
    this.finishDetail = null;
    this.finishDetailAnimation = undefined;
    const submitNodeId = config.puzzle?.submitNodeId;
    for (const viewId of ['A', 'B'] as ViewId[]) {
      const view = config.views[viewId];
      if (!view) continue;
      for (const hotspot of view.hotspots) {
        this.hotspotConfigs.set(hotspot.nodeId, hotspot);
        if (!hotspot.detailKey) continue;
        this.detailKeys.set(hotspot.nodeId, hotspot.detailKey);
        // 一关只有一条通关路，取第一张就行
        const isFinishHotspot = hotspot.completes || hotspot.nodeId === submitNodeId;
        if (isFinishHotspot && !this.finishDetail) {
          this.finishDetail = hotspot.detailKey;
          this.finishDetailAnimation = hotspot.detailAnimation;
        }
      }
    }
  }

  /** 展示已配置的热点特写；调用方负责触发时机，未配置则跳过。 */
  private openDetail(nodeId: string, force = false): void {
    if ((nodeId === 'hs_a_fragment_02' || nodeId === 'hs_b_fragment_02') && this.routePuzzle) {
      this.openRoutePuzzle();
      return;
    }
    const hotspot = this.hotspotConfigs.get(nodeId);
    if (hotspot?.detailOnDoubleTap && !force) return;
    // 盖章这类「有动作」的特写走专门的表现，不再直接弹静态图
    if (hotspot?.stampAnimation) {
      // 本地成功时已由 hotspot:used 播放动画；此处仅补充未播放的情况，避免重复播放。
      if (!this.stampAnimNode) this.playStampAnimation(hotspot.stampAnimation);
      return;
    }
    const key = this.detailKeys.get(nodeId);
    if (key) {
      this.detailPopup?.open(key,hotspot?.detailAnimation,hotspot?.detailRect,()=>{const play=this.detailSounds.get(nodeId);this.detailSounds.delete(nodeId);play?.();this.levelSound?.inspect(nodeId);});
    }
  }

  /** 播放盖章按压与回弹，结束后展示结果图；stageKey 决定使用背景或独立舞台。 */
  private playStampAnimation(anim: StampAnimationConfig): void {
    this.closeStampAnimation();
    const layer = uiNode('stampAnim', this.modalHost??this.node, this.box.width, this.box.height, 0.5, 0.5);
    this.stampAnimNode = layer;

    // 透明挡板：动画期间不让玩家点到下面的热点；结果出来后再由结果层接管点击
    const blocker = uiNode('blocker', layer, this.box.width, this.box.height, 0.5, 0.5);
    blocker.on(Node.EventType.TOUCH_END, () => {}, this);

    const start=()=>{
      if(this.disposed||this.stampAnimNode!==layer||!layer.isValid)return;
      if(anim.stageKey)this.playStageStamp(anim,layer);else this.playSceneStamp(anim,layer);
    };
    // 动画开始前备好音频，落章帧只负责播放，不等待加载。
    if(this.levelAudio)void this.levelAudio.prepare('C06').then(start);else start();
  }

  /** 直接盖在当前场景上（坐标用背景原图坐标） */
  private playSceneStamp(anim: StampAnimationConfig, layer: Node): void {
    this.loadFrame(anim.stampKey, (stampFrame) => {
      if (!stampFrame || !layer.isValid) {
        this.closeStampAnimation();
        return;
      }
      const patch = mapRectIntoBox(anim.stampRect, this.originalSize, this.box);
      const targetX = patch.x + patch.w / 2 - this.box.width / 2;
      const targetY = patch.y + patch.h / 2 - this.box.height / 2;
      const scale = anim.stampScale ?? 1;

      const stamp = uiNode('stamp', layer, patch.w * scale, patch.h * scale, 0.5, 0.5);
      const sprite = stamp.addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      sprite.spriteFrame = stampFrame;
      stamp.angle = anim.stampAngleDeg ?? 0;

      this.animateStamp(stamp, targetX, targetY, anim, () => this.showStampResult(anim, layer));
    });
  }

  /** 铺一张特写舞台，再在舞台上盖 */
  private playStageStamp(anim: StampAnimationConfig, layer: Node): void {
    this.loadFrame(anim.stageKey!, (stageFrame) => {
      if (!stageFrame || !layer.isValid) {
        this.closeStampAnimation();
        return;
      }
      const ratio = anim.stageAreaRatio ?? 0.8;
      const area = { width: this.box.width * ratio, height: this.box.height * ratio };
      const stageSize = {
        width: stageFrame.originalSize.width,
        height: stageFrame.originalSize.height,
      };
      const content = fitContain(stageSize, area);

      const backdrop = uiNode('backdrop', layer, this.box.width, this.box.height, 0.5, 0.5);
      const g = backdrop.addComponent(Graphics);
      g.fillColor = new Color(0, 0, 0, 205);
      g.rect(-this.box.width / 2, -this.box.height / 2, this.box.width, this.box.height);
      g.fill();

      const stage = uiNode('stage', layer, content.w, content.h, 0.5, 0.5);
      const stageSprite = stage.addComponent(Sprite);
      stageSprite.sizeMode = Sprite.SizeMode.CUSTOM;
      stageSprite.spriteFrame = stageFrame;

      this.loadFrame(anim.stampKey, (stampFrame) => {
        if (!stampFrame || !layer.isValid) return;
        const stampRect = mapRectIntoBox(anim.stampRect, stageSize, { width: content.w, height: content.h });
        const targetX = stampRect.x + stampRect.w / 2 - content.w / 2;
        const targetY = stampRect.y + stampRect.h / 2 - content.h / 2;
        const scale = anim.stampScale ?? 1;

        const stamp = uiNode('stamp', stage, stampRect.w * scale, stampRect.h * scale, 0.5, 0.5);
        const sprite = stamp.addComponent(Sprite);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;
        sprite.spriteFrame = stampFrame;
        stamp.angle = anim.stampAngleDeg ?? 0;

        this.animateStamp(stamp, targetX, targetY, anim, () => this.showStampResult(anim, layer));
      });
    });
  }

  /** 下压 → 停顿 → 回弹，结束后弹结果 */
  private animateStamp(
    stamp: Node,
    targetX: number,
    targetY: number,
    anim: StampAnimationConfig,
    onDone: () => void,
  ): void {
    const layer=this.stampAnimNode;
    const generation=this.runtime?.getRunGeneration();
    const pressSec = anim.pressSec ?? 0.15;
    const holdSec = anim.holdSec ?? 0.08;
    const releaseSec = anim.releaseSec ?? 0.2;
    stamp.setPosition(targetX, targetY + 76, 0);
    stamp.setScale(1.18, 1.18, 1);
    tween(stamp)
      // 先让「空白券 + 印章」同框停一下，再压下去 —— 不然看起来像凭空落下
      .delay(0.15)
      .to(pressSec, {
        position: new Vec3(targetX, targetY, 0),
        scale: new Vec3(1, 1, 1),
      }, { easing: 'quadIn' })
      .call(()=>{if(!this.disposed&&stamp.isValid&&layer?.isValid&&this.stampAnimNode===layer&&this.runtime?.getRunGeneration()===generation)this.levelAudio?.playImpact('C06');})
      .delay(holdSec)
      .by(0.08, { position: new Vec3(0, 14, 0) }, { easing: 'quadOut' })
      .to(releaseSec, { position: new Vec3(targetX, targetY, 0) }, { easing: 'bounceOut' })
      .call(onDone)
      .start();
  }

  /** 盖完之后：压暗背景，弹出已盖章的领奖券 */
  private showStampResult(anim: StampAnimationConfig, layer: Node): void {
    if (!layer.isValid) return;
    const backdrop = uiNode('resultBackdrop', layer, this.box.width, this.box.height, 0.5, 0.5);
    const g = backdrop.addComponent(Graphics);
    g.fillColor = new Color(0, 0, 0, 205);
    g.rect(-this.box.width / 2, -this.box.height / 2, this.box.width, this.box.height);
    g.fill();
    backdrop.on(Node.EventType.TOUCH_END, () => this.closeStampAnimation(), this);

    if (!anim.resultKey) {
      this.addStampHint(layer);
      return;
    }

    this.loadFrame(anim.resultKey, (frame) => {
      if (!frame || !layer.isValid) {
        this.addStampHint(layer);
        return;
      }
      // 和空白券同一个显示比例：两张券图都只有 235×132（本来是背包图标），
      // 放大越多越糊。要真正清晰得让 B 补一张大图，见配置里的注释
      const ratio = anim.stageAreaRatio ?? 0.35;
      const area = { width: this.box.width * ratio, height: this.box.height * ratio };
      const content = fitContain(
        { width: frame.originalSize.width, height: frame.originalSize.height },
        area,
      );
      const holder = uiNode('result', layer, content.w, content.h, 0.5, 0.5);
      const sprite = holder.addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      sprite.spriteFrame = frame;

      holder.setScale(0.88, 0.88, 1);
      const opacity = holder.addComponent(UIOpacity);
      opacity.opacity = 0;
      tween(holder).to(0.25, { scale: new Vec3(1, 1, 1) }, { easing: 'backOut' }).start();
      tween(opacity).to(0.2, { opacity: 255 }).start();
      this.addStampHint(layer);
    });
  }

  private addStampHint(layer: Node): void {
    addLabel(layer, 'hint', '点击任意处关闭', 20, COLOR.textDim, 0.5, 0.5)
      .node.setPosition(0, -this.box.height / 2 + 44, 0);
  }

  private closeStampAnimation(): void {
    if (!this.stampAnimNode) return;
    this.destroyNode(this.stampAnimNode);
    this.stampAnimNode = null;
  }

  // ---------------------------------------------------------------- 成功后的场景表现

  /** 本地及远端操作共用成功动画入口；揭示叠图按 nodeId 去重。 */
  private onHotspotUsed(event: HotspotUsedEvent): void {
    if (this.config?.levelId === 'L08' && event.produced.indexOf('baton_waiting') !== -1
      && this.runtime?.getCurrentView() === 'B' && this.runtime.getCurrentScene() === 'receiver') {
      const button = this.hotspotConfigs.get('hs_b_take_baton');
      if (button) this.showSuccessFeedback(button);
    }
    if(event.viewId!==this.runtime?.getCurrentView())return;
    const hotspot = this.hotspotConfigs.get(event.nodeId);
    const animatingStamp = !!hotspot?.stampAnimation;
    const generation=this.runtime?.getRunGeneration();
    const playSound=()=>{if(this.runtime?.getCurrentView()===event.viewId&&this.runtime?.getRunGeneration()===generation)this.levelSound?.used(event.nodeId,event.produced,this.runtime?.getInventory().map(item=>item.itemId)??[],animatingStamp);};
    if(hotspot?.detailKey&&!hotspot.completes&&!hotspot.stampAnimation&&!hotspot.detailOnDoubleTap
      &&(!hotspot.scene||hotspot.scene===this.runtime?.getCurrentScene())&&this.runtime?.getStatus()==='playing')this.detailSounds.set(event.nodeId,playSound);
    else playSound();
    if (hotspot?.scene && hotspot.scene !== this.runtime?.getCurrentScene()) return;
    // 盖章动画：本地和远端都在这里播；本地点完还会走一次 openDetail，那里会去重
    if (hotspot?.stampAnimation && !this.stampAnimNode) {
      this.playStampAnimation(hotspot.stampAnimation);
    }
    if (hotspot && ['hs_a_triangle_gate','hs_a_stamp','hs_b_replace'].indexOf(event.nodeId) !== -1) {
      this.showSuccessFeedback(hotspot);
    }
    const overlay = hotspot?.revealOverlay;
    if (!overlay || this.revealOverlayNodes.has(event.nodeId)) return;

    const runtime = this.runtime;
    const targetScene = overlay.gotoSceneAfter;
    this.showRevealOverlay(hotspot!, true, targetScene
      ? () => {
          // 淡入完再切场景；切的时候保留运行时那句话（它说的就是新场景）。
          // 第三个参数 false：不广播 scene —— 对面收到同一条 use 事件后会自己淡完再切，
          // 先切的这一端不该把对面的动画盖掉。
          // 淡入期间玩家切了视角的话，这次切换已经过期（避免对已切换的视角执行过期操作）
          if (this.runtime === runtime && runtime?.getCurrentView() === event.viewId
            && (!hotspot?.scene || runtime.getCurrentScene() === hotspot.scene)) {
            runtime?.goToScene(targetScene, true, false);
          }
        }
      : undefined);
  }

  /** 只在本次成功时画临时反馈；无触摸处理，不遮挡后续操作。 */
  private showSuccessFeedback(hotspot: HotspotConfig): void {
    if (!this.boardLayer) return;
    const rect = mapRectIntoBox(hotspot.rect, this.originalSize, this.box);
    const key = `feedback:${hotspot.nodeId}`;
    const node = uiNode(key, this.boardLayer, rect.w, rect.h, 0.5, 0.5);
    node.setPosition(rect.x + rect.w / 2, rect.y + rect.h / 2);
    const graphics = node.addComponent(Graphics);
    graphics.strokeColor = new Color(100, 224, 187); graphics.lineWidth = 3;
    graphics.roundRect(-rect.w / 2, -rect.h / 2, rect.w, rect.h, 6); graphics.stroke();
    const opacity = node.addComponent(UIOpacity);
    this.revealOverlayNodes.set(key, node);
    const hide = () => {
      if (this.revealOverlayNodes.get(key) === node) this.revealOverlayNodes.delete(key);
      if (node.isValid) this.destroyNode(node);
    };
    if (['hs_b_replace','hs_a_triangle_gate','hs_b_take_baton'].indexOf(hotspot.nodeId) !== -1) {
      tween(node).to(0.12, { scale: new Vec3(1.04, 1.04, 1) }, { easing: 'quadOut' })
        .to(0.18, { scale: new Vec3(1, 1, 1) }, { easing: 'quadInOut' }).call(hide).start();
    } else {
      opacity.opacity = 0;
      tween(opacity).to(0.12, { opacity: 180 }, { easing: 'quadOut' }).delay(0.35)
        .to(0.2, { opacity: 0 }, { easing: 'quadIn' }).call(hide).start();
    }
  }

  /** 按状态补齐揭示效果，供读档、切场景及事件遗漏时使用；animate=false 直接显示最终态。 */
  private syncRevealOverlays(state: LevelViewModel, animate: boolean): void {
    // 重进九宫格时，卡片可能已缓存、卡柜背景仍在加载；不可沿用上一场景的尺寸。
    if(this.config?.levelId==='L10'&&state.sceneId==='cards'&&this.bgNode&&this.displayedSceneKey!==this.sceneKeyOf(state))return;
    for (const spot of state.hotspots) {
      if (!spot.done) continue;
      const hotspot = this.hotspotConfigs.get(spot.nodeId);
      const overlay = hotspot?.revealOverlay;
      if (!overlay) continue;
      if (overlay.gotoSceneAfter) {
        // 事件那支正在播动画，别在这里抢先把场景切掉
        if (this.revealOverlayNodes.has(spot.nodeId)) continue;
        // 存档恢复时可能停在「已经显影、但还没来得及切场景」的那一帧：
        // 直接补切过去，不重播动画
        if (hotspot!.scene === state.sceneId) this.runtime?.goToScene(overlay.gotoSceneAfter, true, false);
        continue;
      }
      if (!this.revealOverlayNodes.has(spot.nodeId)) this.showRevealOverlay(hotspot!, animate);
    }
  }

  private showRevealOverlay(hotspot: HotspotConfig, animate: boolean, onShown?: () => void): void {
    if (hotspot.revealOverlay) this.showOverlay(hotspot.nodeId, hotspot.revealOverlay, animate, onShown);
  }

  /** 彩蛋发现时叠图（第 2 关点灯）。和 revealOverlay 共用同一套绘制 */
  private playEggOverlay(egg: EggFound): void {
    const config = this.eggByNode.get(egg.nodeId);
    if (config?.glow) {
      this.showGlow(`glow:${egg.eggId}`, config.glow, true);
      return;
    }
    if (config?.door) {
      // 正门随机二选一：只有「人物」有叠图；纸条已经在运行时进背包了
      if (egg.variant === 'character') {
        this.showOverlay(`egg:${egg.eggId}`, config.door.characterOverlay, true);
      }
      return;
    }
    if (config?.overlay) this.showOverlay(`egg:${egg.eggId}`, config.overlay, true);
  }

  /** 恢复已发现彩蛋的持久叠图，换场景或读档时直接显示最终态。 */
  private syncEggOverlays(state: LevelViewModel, animate: boolean): void {
    const discovered = new Set(this.runtime?.getActiveEggIds() ?? []);
    for (const egg of this.eggByNode.values()) {
      if (!discovered.has(egg.eggId)) continue;
      // 只在彩蛋所在的那个场景上画（该热点此刻可见才算在这一屏）
      if (!state.hotspots.some((spot) => spot.nodeId === egg.nodeId)) continue;

      // 代码光圈：发现后一直亮着，换场景回来直接补上
      if (egg.glow) {
        const glowKey = `glow:${egg.eggId}`;
        if (!this.revealOverlayNodes.has(glowKey)) this.showGlow(glowKey, egg.glow, animate);
        continue;
      }

      // autoHide 的是「看一眼就散」的反馈（哭脸 / 人物），不该在读档后一直挂着；
      // door 的结果在运行时（道具）或一次性叠图里，也不在这里恢复
      if (!egg.overlay || egg.door || egg.overlay.autoHideSec) continue;
      const key = `egg:${egg.eggId}`;
      if (!this.revealOverlayNodes.has(key)) this.showOverlay(key, egg.overlay, animate);
    }
  }

  private handleTapEgg(nodeId: string): boolean {
    const animation = this.eggByNode.get(nodeId)?.tapAnimation;
    if (!animation) return false;
    if (!this.boardLayer || !this.runtime?.getState().hotspots.some(spot => spot.nodeId === nodeId && spot.enabled)) return true;
    if (!this.tapEggView) this.tapEggView = new TapEggView(this.boardLayer,
      (key, done) => this.loadFrame(key, done), {
        prepare: key => this.levelAudio?.prepare(key) ?? Promise.resolve(),
        play: key => this.levelAudio?.playEgg(key), stop: () => this.levelAudio?.stopEgg(),
      }, id => {
        if (this.detailPopup?.isOpen() || this.routePuzzle?.isOpen() || this.hintHistory?.isOpen() || this.stampAnimNode) {
          this.tapEggView?.clear(); return;
        }
        // 猫的落点在下半屏，清除旧对白和展开的背包，不改变对话框尺寸。
        this.inventoryPanel?.close();
        if (this.runtime?.getState().lastLine) this.runtime.say('');
        this.runtime?.triggerEgg(id);
      });
    this.tapEggView.tap(nodeId, animation, Date.now() / 1000, this.originalSize, this.box);
    return true;
  }

  /**
   * 连点彩蛋（GUIDE 窗户）。返回 true = 本次点击已由彩蛋逻辑处理，不再派发至运行时热点。
   *
   * 计数在本局内累计，重玩后从头开始。
   */
  private handleKnock(nodeId: string): boolean {
    const egg = this.eggByNode.get(nodeId);
    const knock = egg?.knock;
    if (!egg || !knock) return false;

    // 已经变黑了：之后不再回应
    if (this.runtime?.getActiveEggIds().indexOf(egg.eggId) !== -1) return true;

    let state = this.knockCounters.get(egg.eggId);
    if (!state) {
      const min = knock.darkAfter[0];
      const max = knock.darkAfter[1];
      state = { count: 0, threshold: min + Math.floor(Math.random() * (max - min + 1)) };
      this.knockCounters.set(egg.eggId, state);
    }
    state.count += 1;

    if (state.count >= state.threshold) {
      this.runtime?.triggerEgg(nodeId);
      return true;
    }

    const message = knock.messages.filter((m) => m.at === state!.count)[0];
    if (message) {
      const options = message.options ?? [];
      const text = message.text ?? (options.length > 0
        ? options[Math.floor(Math.random() * options.length)]
        : '');
      if (text) this.runtime?.say(text);
    }
    return true;
  }

  /**
   * 代码画的光圈（第 2 关路灯）。不用整盏灯的照片 —— 点击后直接出现一圈
   * 暖色光晕 + 亮核心，比图更明显，也不会盖住原来的灯。
   */
  private showGlow(key: string, glow: EggGlowConfig, animate: boolean): void {
    const layer = this.effectLayer;
    if (!layer || this.revealOverlayNodes.has(key)) return;
    if (glow.points) {
      this.showGlowOutline(key, glow, layer);
      return;
    }

    const patch = mapRectIntoBox(glow.rect, this.originalSize, this.box);
    const node = uiNode(`glow_${key}`, layer, patch.w, patch.h, 0.5, 0.5);
    // effectLayer 的 anchor 是 (0,0)，子节点坐标本来就是左下原点 ——
    // 这里不能再减半个屏幕，否则光圈会被推到屏幕外（之前「一点都看不见」就是这个）
    node.setPosition(patch.x + patch.w / 2, patch.y + patch.h / 2, 0);
    this.revealOverlayNodes.set(key, node);

    const g = node.addComponent(Graphics);
    // 沿着路灯灯罩画**竖椭圆**，不是大圆 —— 光晕不超出灯头，也不溢出背景图
    const rx = patch.w / 2;
    const ry = patch.h / 2;
    g.fillColor = new Color(255, 232, 155, 24);
    g.ellipse(0, 0, rx * 1.08, ry * 1.02);
    g.fill();
    g.fillColor = new Color(255, 228, 135, 52);
    g.ellipse(0, 0, rx * 0.82, ry * 0.88);
    g.fill();
    g.fillColor = new Color(255, 245, 175, 88);
    g.ellipse(0, 0, rx * 0.56, ry * 0.7);
    g.fill();
    g.fillColor = new Color(255, 250, 210, 145);
    g.ellipse(0, 0, rx * 0.34, ry * 0.48);
    g.fill();
    // 灯泡中心一点高光
    g.fillColor = new Color(255, 255, 240, 225);
    g.circle(0, Math.min(rx, ry) * 0.18, Math.min(rx, ry) * 0.17);
    g.fill();

    // 出现即亮，只做一次很轻的放大
    const opacity = node.addComponent(UIOpacity);
    opacity.opacity = 255;
    if (animate) {
      node.setScale(0.92, 0.92, 1);
      tween(node).to(0.2, { scale: new Vec3(1.03, 1.03, 1) }, { easing: 'backOut' })
        .to(0.12, { scale: new Vec3(1, 1, 1) })
        .start();
    }
  }

  /**
   * 沿物件轮廓描一圈光（第 2 关路灯）。只描边、不填充 ——
   * 光在灯罩边框上，不会看起来像灯里点了根蜡烛。
   */
  private showGlowOutline(key: string, glow: EggGlowConfig, layer: Node): void {
    const container = uiNode(`glow_${key}`, layer, this.box.width, this.box.height, 0, 0);
    container.setPosition(0, 0, 0);
    this.revealOverlayNodes.set(key, container);

    // 先叠灯图（只露灯头那一块），再在它上面描边
    if (glow.lamp) {
      const lamp = glow.lamp;
      const target = mapRectIntoBox(lamp.rect, this.originalSize, this.box);
      const holder = uiNode('lampImage', container, target.w, target.h, 0, 0);
      holder.setPosition(target.x, target.y, 0);
      holder.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;

      this.loadFrame(lamp.assetKey, (frame) => {
        if (!frame || !container.isValid) return;
        const frameW = frame.originalSize.width;
        const frameH = frame.originalSize.height;
        const [cx, cy, cw, ch] = lamp.crop;
        const sx = target.w / cw;
        const sy = target.h / ch;
        const image = uiNode('image', holder, frameW * sx, frameH * sy, 0, 0);
        // crop 是原图左上角坐标；换算到左下原点，让裁出来的灯头正好盖住 target
        image.setPosition(-cx * sx, -(frameH - (cy + ch)) * sy, 0);
        const sprite = image.addComponent(Sprite);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;
        sprite.spriteFrame = frame;
        const opacity = image.addComponent(UIOpacity);
        opacity.opacity = lamp.opacity ?? 200;
      });
    }

    const content = fitContain(this.originalSize, this.box);
    const sx = content.w / this.originalSize.width;
    const sy = content.h / this.originalSize.height;
    const mapped = (glow.points ?? []).map(([x, y]) => [
      content.x + x * sx,
      content.y + (this.originalSize.height - y) * sy,
    ] as [number, number]);

    const outline = uiNode('outline', container, this.box.width, this.box.height, 0, 0);
    const g = outline.addComponent(Graphics);
    const stroke = (width: number, color: Color): void => {
      if (mapped.length < 2) return;
      g.lineWidth = width;
      g.strokeColor = color;
      g.moveTo(mapped[0][0], mapped[0][1]);
      for (let i = 1; i < mapped.length; i += 1) g.lineTo(mapped[i][0], mapped[i][1]);
      g.close();
      g.stroke();
    };
    // 由外到内几层描边，形成沿灯罩边沿的柔光（外圈比之前稍微大一点）
    stroke(30, new Color(255, 228, 140, 20));
    stroke(18, new Color(255, 235, 160, 52));
    stroke(9, new Color(255, 244, 190, 120));
    stroke(3.5, new Color(255, 253, 232, 230));
  }

  /** patch 用整图裁出 rect，sprite 将局部图摆入 rect；无 rect 时使用全屏。 */
  private showOverlay(
    key: string,
    overlay: RevealOverlayConfig,
    animate: boolean,
    onShown?: () => void,
  ): void {
    const layer = this.effectLayer;
    if (!layer) return;

    // 同一帧里事件和 state:changed 都会来，先占个位，防止异步回调重入
    if (this.revealOverlayNodes.has(key)) return;
    const pending = uiNode(`reveal_${key}`, layer, 1, 1, 0, 0);
    this.revealOverlayNodes.set(key, pending);

    this.loadFrame(overlay.assetKey, (frame) => {
      // 加载期间换了场景 / 拆了关卡：这一层已经没用了
      if (!layer.isValid || this.effectLayer !== layer || !pending.isValid) return;
      if (this.revealOverlayNodes.get(key) !== pending) return;
      if (!frame) {
        this.revealOverlayNodes.delete(key);
        pending.removeFromParent();
        pending.destroy();
        // 资源加载失败时仍执行淡入结束后的回调，避免交互流程停滞。
        onShown?.();
        return;
      }

      const frameSize = { width: frame.originalSize.width, height: frame.originalSize.height };
      const sceneContent = fitContain(frameSize, this.box);
      let container = pending;
      let imageW = sceneContent.w;
      let imageH = sceneContent.h;
      let imageX = 0;
      let imageY = 0;

      if (overlay.rect && overlay.mode === 'sprite') {
        // 局部小图：默认等比居中；展板可显式铺满槽位，保留完整线路。
        const patch = mapRectIntoBox(overlay.rect, this.originalSize, this.box);
        const fit = overlay.fit === 'stretch'
          ? { w: patch.w, h: patch.h }
          : fitContain(frameSize, { width: patch.w, height: patch.h });
        container = uiNode(`reveal_${key}`, layer, fit.w, fit.h, 0, 0);
        container.setPosition(patch.x + (patch.w - fit.w) / 2, patch.y + (patch.h - fit.h) / 2, 0);
        imageW = fit.w;
        imageH = fit.h;
        pending.removeFromParent();
        pending.destroy();
        this.revealOverlayNodes.set(key, container);
      } else if (overlay.rect) {
        // 整张新图 + Mask：只露出 rect 那一块，和背景完全对齐
        const patch = mapRectIntoBox(overlay.rect, this.originalSize, this.box);
        container = uiNode(`reveal_${key}`, layer, patch.w, patch.h, 0, 0);
        container.setPosition(patch.x, patch.y, 0);
        container.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT;
        imageX = sceneContent.x - patch.x;
        imageY = sceneContent.y - patch.y;
        pending.removeFromParent();
        pending.destroy();
        this.revealOverlayNodes.set(key, container);
      } else {
        const ut = pending.getComponent(UITransform) ?? pending.addComponent(UITransform);
        ut.setContentSize(sceneContent.w, sceneContent.h);
        pending.setPosition(sceneContent.x, sceneContent.y, 0);
      }

      if (this.hotspotConfigs.get(key)?.scene === 'cards') container.active = !this.cardBacksVisible;
      const image = uiNode('image', container, imageW, imageH, 0, 0);
      image.setPosition(imageX, imageY, 0);
      const sprite = image.addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      sprite.spriteFrame = frame;

      const opacity = image.getComponent(UIOpacity) ?? image.addComponent(UIOpacity);
      const fadeSec = overlay.fadeSec ?? DEFAULT_REVEAL_FADE_SEC;
      const hide = (): void => {
        if (!container.isValid) return;
        if (this.revealOverlayNodes.get(key) === container) this.revealOverlayNodes.delete(key);
        this.destroyNode(container);
      };

      if (!animate) {
        opacity.opacity = 255;
        if (overlay.autoHideSec) {
          tween(opacity).delay(overlay.autoHideSec).to(0.2, { opacity: 0 }).call(hide).start();
        } else {
          onShown?.();
        }
        return;
      }

      opacity.opacity = 0;
      const anim = tween(opacity).to(fadeSec, { opacity: 255 }, { easing: 'quadOut' });
      if (overlay.autoHideSec) {
        anim.delay(overlay.autoHideSec).to(0.2, { opacity: 0 }).call(hide).start();
      } else {
        anim.call(() => onShown?.()).start();
      }
    });
  }

  /** 换场景 / 拆关卡时把旧叠图层清掉；下一次 sync 会按新状态补回来 */
  private clearRevealOverlays(): void {
    for (const node of this.revealOverlayNodes.values()) {
      if (node.isValid) this.destroyNode(node);
    }
    this.revealOverlayNodes.clear();
  }

  private onFormSubmit(values: Record<string, string>): void {
    const runtime = this.runtime;
    if (!runtime?.canInteract()) return;

    if (this.pendingFormNodeId) {
      const nodeId = this.pendingFormNodeId;
      if (runtime.useForm(nodeId, values).ok) {
        this.pendingFormNodeId = null; this.lastInputKey = ''; this.formPanel?.setVisible(false);
        this.applyInputSpec(runtime.getState()); this.openDetail(nodeId);
        // 后继表单揭示后继续当前交互，不要求玩家再点一次场景热点。
        const next = this.hotspotConfigs.get(nodeId)?.revealsNode;
        if (next && this.hotspotConfigs.get(next)?.form) this.onHotspotClick(next);
      }
      return;
    }
    // 表单是**按键**答案（顺序无关），按对象形状交
    this.reportSubmit(values);
    if (runtime.submit(values)) return;

    // 点餐表单答错后保留选项，玩家可以只修改需要调整的项。
    if (this.levelId !== 'L05') this.formPanel?.reset();
  }

  /** 「视角:场景」——背景重画的判据（见 renderedSceneKey） */
  private sceneKeyOf(state: LevelViewModel): string {
    return `${state.currentView}:${state.sceneId ?? ''}`;
  }

  /**
   * 流程④场景显示：applyState() 确认需要换场景后进入。
   * 普通场景经 loadFrame() 异步取得背景，再 layoutBackground() → syncHotspots() → refreshHud()。
   * 第七关线路视角直接创建/复用 TrainView；车厢等普通场景仍走背景加载分支。
   * 每次请求带版本号，离开后又返回同名场景时，旧回调也不能重新绘制当前界面。
   */
  private renderView(state: LevelViewModel): void {
    const config = this.config;
    if (!config) return;
    const requestId = ++this.backgroundRequestId;
    if (config.mechanic === 'campusTrain' && state.train && state.currentView === 'A') {
      if (this.bgNode) this.bgNode.active = false;
      if (!this.trainView && this.boardLayer) {
        this.trainView = new TrainView(this.boardLayer, this.box, this.insets(), config.views.B.hotspots[0]?.text ?? '',
          (key, done) => this.loadFrame(key, done), command => this.runtime?.commandTrain(command));
      }
      this.syncHotspots([]);
      this.trainView?.render(state.train, state.currentView, state.status === 'playing');
      this.refreshHud(state);
      return;
    }

    if (this.trainView) this.trainView.node.active = false;
    if (this.bgNode) this.bgNode.active = true;

    // 背景图由运行时按「当前场景」算好放在 state.assetKey 里，界面不自己去翻配置
    const assetKey = state.assetKey;
    const sceneKey = this.sceneKeyOf(state);

    // 更新背景的最近使用记录，并按 BACKDROP_CACHE_LIMIT 释放较早使用的资源。
    this.touchBackdrop(assetKey);

    if (!this.bgSprite?.spriteFrame && this.bgNode) {
      this.drawPlaceholder(this.bgNode, fitContain(this.originalSize, this.box), assetKey, true);
    }
    this.loadFrame(assetKey, (frame) => {
      // 换图是异步的。加载期间玩家又换了一次画面（切视角或走岔路）的话，
      // 这次回调已经过期 —— 照画下去会把背景换成上一张图。
      // 缓存命中时不会发生（同步回调），只在第一次加载某张图时才会露出来
      if (this.disposed || requestId !== this.backgroundRequestId || this.renderedSceneKey !== sceneKey) return;

      // 有真图就以真图的像素为准，没有就用兜底基准 —— 这样 A/B 把图丢进
      // levels/ 之后不需要改任何配置，热点的换算基准会自动跟着变
      if(config.levelId==='L10'&&state.sceneId==='cards'&&frame
        &&(this.originalSize.width!==frame.originalSize.width||this.originalSize.height!==frame.originalSize.height))this.clearRevealOverlays();
      this.originalSize = frame
        ? { width: frame.originalSize.width, height: frame.originalSize.height }
        : FALLBACK_ORIGINAL_SIZE;
      // 必须在 syncHotspots 之前 —— 它要靠这个决定画不画调试框
      this.hasBackdrop = frame !== null;

      this.layoutBackground(frame, assetKey);
      // 首次实际探索新场景时淡入；初次挂载/恢复和重复查看直接呈现最终图。
      if (frame && this.bgNode && this.displayedSceneKey !== sceneKey) {
        const opacity = this.bgNode.getComponent(UIOpacity) ?? this.bgNode.addComponent(UIOpacity);
        Tween.stopAllByTarget(opacity); opacity.opacity = 255;
        if (this.displayedSceneKey && !this.presentedScenes.has(sceneKey)
          && ['L06','L07','L08','L09'].indexOf(config.levelId) !== -1) {
          opacity.opacity = 0;
          tween(opacity).to(0.25, { opacity: 255 }, { easing: 'quadOut' }).start();
        }
        this.presentedScenes.add(sceneKey);
      }
      this.displayedSceneKey = sceneKey;
      // **必须取最新状态，不能用闭包里那份**：换图是异步的，回调可能比
      // 「切场景后马上说的那句话」还晚。用旧快照刷 HUD 的话，那份里 lastLine
      // 还是 null（goToScene 清掉了），会把刚显示出来的线索对话框又收起来 ——
      // 第 3 关紫外线揭示时那句成功提示就是这样一闪而过的。
      const latest = this.runtime?.getState() ?? state;
      this.syncHotspots(latest.hotspots);
      this.refreshHud(latest);
      // 换场景后旧揭示图不能留（第 2 关拼合后是另一张地图）；
      // 已完成的揭示按新状态直接补回最终画面，不重播动画
      this.syncRevealOverlays(latest, false);
      this.syncEggOverlays(latest, false);
    });
  }

  private layoutBackground(frame: SpriteFrame | null, assetKey: string): void {
    const bg = this.bgNode;
    if (!bg) return;

    // contain：整张图都看得见。不能用 cover，被裁掉的区域热点就点不到了
    const content = fitContain(this.originalSize, this.box);
    const ut = bg.getComponent(UITransform)!;
    ut.setContentSize(content.w, content.h);

    // 屏幕中心为原点，把图摆到 contain 算出来的位置
    bg.setPosition(
      content.x + content.w / 2 - this.box.width / 2,
      content.y + content.h / 2 - this.box.height / 2,
      0,
    );

    if (frame && this.bgSprite) {
      this.bgSprite.spriteFrame = frame;
      // 记下「此刻显示的是哪张」—— 淘汰时要钉住它（见 displayedBackdropKey）
      this.displayedBackdropKey = assetKey;
      this.clearNodes(bg, ['placeholder']);
      return;
    }

    this.drawPlaceholder(bg, content, assetKey);
  }

  /**
   * 美术还没出图时的占位：一块底色 + 期望的 assetKey + 四角标记。
   * 四角标记是为了让「坐标系有没有搞反」一眼可见 —— 光看一个纯色块，
   * 上下颠倒和正常渲染长得一模一样。
   */
  private drawPlaceholder(bg: Node, content: LocalRect, assetKey: string, loading = false): void {
    if (this.bgSprite) this.bgSprite.spriteFrame = null;
    // 走占位图 = 没有真图在显示，别钉着一张已经用不上的
    this.displayedBackdropKey = null;
    this.clearNodes(bg, ['placeholder']);

    const holder = uiNode('placeholder', bg, content.w, content.h, 0.5, 0.5);
    const g = holder.addComponent(Graphics);

    g.fillColor = COLOR.placeholderBg;
    g.rect(-content.w / 2, -content.h / 2, content.w, content.h);
    g.fill();

    g.strokeColor = COLOR.placeholderEdge;
    g.lineWidth = 3;
    g.rect(-content.w / 2, -content.h / 2, content.w, content.h);
    g.stroke();

    // 四角各画一个 L 形标记：方向对不对看这个。
    // 光看一块纯色，上下颠倒在视觉上没有区别，而翻 y 恰好是这套换算里最容易错的一步。
    const arm = Math.min(content.w, content.h) * 0.06;
    g.strokeColor = COLOR.placeholderEdge;
    g.lineWidth = 8;
    const hw = content.w / 2;
    const hh = content.h / 2;
    // [角点 x, 角点 y, 指向图内的 x 方向, 指向图内的 y 方向]
    const corners: Array<[number, number, number, number]> = [
      [-hw, -hh, 1, 1],
      [hw, -hh, -1, 1],
      [-hw, hh, 1, -1],
      [hw, hh, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of corners) {
      g.moveTo(cx + dx * arm, cy);
      g.lineTo(cx, cy);
      g.lineTo(cx, cy + dy * arm);
    }
    g.stroke();

    addLabel(holder, 'placeholderHint', loading ? '图片加载中…' : '图片暂未加载，点击此处重试', 26, COLOR.placeholderText, 0.5, 0.5);
    if (!loading) holder.on(Node.EventType.TOUCH_END, () => {
      const state = this.runtime?.getState();
      if (state && state.assetKey === assetKey) this.renderView(state);
    });
  }

  /** 更新背景的最近使用顺序并淘汰旧项；保护实际显示的背景，不处理图标和特写。 */
  private touchBackdrop(assetKey: string): void {
    // 把「此刻精灵正在显示的那张」钉住 —— 新图还在异步解码时，显示的还是它
    const keep = this.displayedBackdropKey ? [this.displayedBackdropKey] : [];
    const { order, evicted } = touchRecent(this.backdropOrder, assetKey, BACKDROP_CACHE_LIMIT, keep);
    this.backdropOrder = order;
    this.discardedBackdrops.delete(assetKey);
    for (const stale of evicted) {
      this.discardedBackdrops.add(stale);
      this.dropCachedFrame(stale);
    }
  }

  /** 把一张图移出缓存并释放（真正释放排到下一帧，理由见 releaseFramesLater） */
  private dropCachedFrame(assetKey: string): void {
    if (!this.frameCache.has(assetKey)) return;
    const frame = this.frameCache.get(assetKey) ?? null;
    this.frameCache.delete(assetKey);
    if (frame) releaseFramesLater([frame]);
  }

  /** 卸载这一关时把加载过的图全放掉（见 onDestroy） */
  private releaseAllFrames(): void {
    const frames: SpriteFrame[] = [];
    for (const frame of this.frameCache.values()) {
      if (frame) frames.push(frame);
    }
    this.frameCache.clear();
    this.backdropOrder = [];
    this.discardedBackdrops.clear();
    releaseFramesLater(frames);
  }

  /**
   * 图片公共入口：背景、特写、道具图和叠图都从这里读取，命中缓存时立即回调。
   * 未命中则合并同一资源的等待回调 → loadLevelImage()；返回后交回各自的布局/展示方法。
   * 背景的淘汰与迟到释放由 touchBackdrop()/discardedBackdrops 配合管理，退出时统一释放。
   * 调用者仍须检查自己的请求或节点是否有效，图片返回不等于原来的场景仍在显示。
   */
  private loadFrame(assetKey: string, onDone: (frame: SpriteFrame | null) => void): void {
    if (this.disposed) return;
    const cached = this.frameCache.get(assetKey);
    if (cached !== undefined) {
      onDone(cached);
      return;
    }

    const waiting = this.frameLoads.get(assetKey);
    if (waiting) {
      waiting.push(onDone);
      return;
    }
    this.frameLoads.set(assetKey, [onDone]);

    const finish = (frame: SpriteFrame | null): void => {
      if (frame) frame.addRef();
      if (this.disposed) {
        if (frame) releaseFramesLater([frame]);
        return;
      }
      if (frame) this.frameCache.set(assetKey, frame);
      const callbacks = this.frameLoads.get(assetKey) ?? [];
      this.frameLoads.delete(assetKey);
      try {
        for (const callback of callbacks) callback(frame);
      } finally {
        // 淘汰发生在请求发出之后、返回之前时，不能重新把旧背景留在缓存里。
        if (this.discardedBackdrops.has(assetKey) && this.displayedBackdropKey !== assetKey) this.dropCachedFrame(assetKey);
      }
    };

    void loadLevelImage(assetKey).then(result => {
      if (result?.frame) { finish(result.frame); return; }
      const image = result?.image;
      if (!image) {
        if (!this.disposed) console.warn(`[LevelView] 图片暂不可用：${assetKey}`);
        finish(null);
        return;
      }
      image.addRef();
      if (this.disposed) {
        // 延至下一帧释放，其他并发请求有机会先取得自己的引用。
        setTimeout(() => image.decRef(), 0);
        return;
      }
      const wrapped = SpriteFrame.createWithImage(image);
      wrappedFrameSources.set(wrapped, image);
      finish(wrapped);
    });
  }

  /**
   * 只增删变化了的热点，不整层重建。
   * state:changed 在倒计时关卡里每秒都会来一次，每次重建一遍节点会白白抖一屏。
   */
  private syncHotspots(spots: HotspotRuntime[]): void {
    const layer = this.boardLayer;
    if (!layer) return;

    const alive = new Set<string>();

    for (const spot of spots) {
      alive.add(spot.nodeId);

      let node = this.hotspotNodes.get(spot.nodeId);
      if (!node) {
        node = this.createHotspotNode(spot);
        this.hotspotNodes.set(spot.nodeId, node);
      }

      let rect = mapRectIntoBox(spot.rect, this.originalSize, this.box);
      const dock = this.hotspotConfigs.get(spot.nodeId)?.rightDock;
      if (dock !== undefined) {
        const inset = this.insets();
        rect = {x:this.box.width - inset.right - 20 - 180, y:this.box.height * 0.58 - dock * 62, w:180, h:50};
      }
      const bottomSlot = this.hotspotConfigs.get(spot.nodeId)?.rightBottomSlot;
      if (bottomSlot !== undefined) {
        const inset = this.insets();
        rect = {x:this.box.width-inset.right-CORNER_MARGIN-132, y:cornerY(this.box.height,inset,bottomSlot)+this.box.height/2-CORNER_BUTTON_H/2, w:132, h:CORNER_BUTTON_H};
      }
      node.setPosition(rect.x, rect.y, 0);
      node.getComponent(UITransform)!.setContentSize(rect.w, rect.h);

      this.paintHotspot(node, spot);
    }

    for (const [nodeId, node] of this.hotspotNodes) {
      if (alive.has(nodeId)) continue;
      this.destroyNode(node);
      this.hotspotNodes.delete(nodeId);
    }
    // 屏幕固定按钮要始终位于后创建或重新进入时生成的场景矩形热点之上。
    for (const spot of spots) {
      const control = this.hotspotConfigs.get(spot.nodeId);
      if (control?.rightDock !== undefined || control?.rightBottomSlot !== undefined) {
        this.hotspotNodes.get(spot.nodeId)?.setSiblingIndex(layer.children.length - 1);
      }
    }
  }

  private createHotspotNode(spot: HotspotRuntime): Node {
    const layer = this.boardLayer!;
    const node = uiNode(`hs_${spot.nodeId}`, layer, 10, 10, 0, 0);

    // 热点的调试框挂在热点自己身上：这样它天然跟着热点走，不用另外同步一遍坐标
    const debug = uiNode('debug', node, 10, 10, 0, 0);
    debug.addComponent(Graphics);
    addLabel(debug, 'debugId', spot.nodeId, 18, COLOR.text, 0, 1);

    node.on(Node.EventType.TOUCH_END, () => this.onHotspotClick(spot.nodeId), this);
    return node;
  }

  private paintHotspot(node: Node, spot: HotspotRuntime): void {
    const ut = node.getComponent(UITransform)!;
    const w = ut.width;
    const h = ut.height;

    const debug = node.getChildByName('debug')!;
    // 没有真图时强制画出来：那种情况下热点是全隐形的，不画玩家就只能瞎点。
    // 有图时按 debugHotspots 走 —— 那是 A/B 量坐标用的开关，不受这里影响。
    const showBox = this.debugHotspots || !this.hasBackdrop;
    debug.active = showBox;

    // 点不动的热点在调试模式下也要画出来 —— 那种「配置里写了、界面上却没有」
    // 的节点正是 A/B 量坐标时最需要看见的
    if (showBox) {
      const idLabel = debug.getChildByName('debugId')!.getComponent(Label)!;
      const placeholderLabel = !this.hasBackdrop && !this.debugHotspots ? spot.placeholderLabel : undefined;
      idLabel.string = placeholderLabel || (spot.enabled ? spot.nodeId : `${spot.nodeId}（点不动）`);
      idLabel.color = spot.enabled ? COLOR.text : COLOR.textDim;
      debug.getComponent(UITransform)!.setContentSize(w, h);
      debug.setPosition(0, 0, 0);
      idLabel.node.setPosition(2, h - 2, 0);

      const g = debug.getComponent(Graphics)!;
      g.clear();
      g.fillColor = spot.done ? COLOR.hotspotDone : spot.enabled ? COLOR.hotspotOn : COLOR.hotspotOff;
      g.rect(0, 0, w, h);
      g.fill();
      g.strokeColor = spot.enabled ? COLOR.hotspotOn : COLOR.hotspotOff;
      g.lineWidth = 2;
      g.rect(0, 0, w, h);
      g.stroke();
    }

    const controlConfig = this.hotspotConfigs.get(spot.nodeId);
    // 已放置的卡片尚无正面素材时，仍保留位置固定、文字可读的卡槽。
    // 不能用卡背或其他卡片的插图替代。
    const cardId = controlConfig?.scene === 'cards'
      ? controlConfig.acceptedItems?.find(id => /^card_[0-9]{2}$/.test(id)) : undefined;
    if (cardId) {
      // 正反面共用同一个展示矩形；原图热点仍保留原来的点击范围。
      const displayRect = controlConfig?.revealOverlay?.rect;
      const display = displayRect ? mapRectIntoBox(displayRect, this.originalSize, this.box) : null;
      const cw = display?.w ?? w * 0.78, ch = display?.h ?? h * 0.78;
      const cardX = display ? display.x + cw / 2 - node.position.x : w / 2;
      const cardY = display ? display.y + ch / 2 - node.position.y : h / 2;
      let card = node.getChildByName('placedCard');
      if (spot.done && !card && !controlConfig?.revealOverlay) {
        card = uiNode('placedCard', node, cw, ch, 0.5, 0.5);
        card.setPosition(cardX, cardY, 0);
        const g = card.addComponent(Graphics);
        g.fillColor = new Color(245, 239, 220, 255); g.roundRect(-cw / 2, -ch / 2, cw, ch, 6); g.fill();
        g.strokeColor = new Color(154, 144, 119, 255); g.lineWidth = 2; g.roundRect(-cw / 2, -ch / 2, cw, ch, 6); g.stroke();
        const label = addLabel(card, 'title', `漫画卡 ${cardId.slice(-2)}\n已归位`, 22, new Color(67, 74, 61, 255), 0.5, 0.5);
        label.node.getComponent(UITransform)!.setContentSize(cw - 12, ch - 12); label.overflow = Label.Overflow.SHRINK;
      }
      if (card) card.active = spot.done && !this.cardBacksVisible;
      let back = node.getChildByName('cardBack');
      if (spot.done && this.cardBacksVisible && !back) {
        back = uiNode('cardBack', node, cw, ch, 0.5, 0.5); back.setPosition(cardX, cardY, 0);
        const g = back.addComponent(Graphics);
        g.fillColor = new Color(245, 239, 220, 255); g.roundRect(-cw/2,-ch/2,cw,ch,6);g.fill();
        g.strokeColor = new Color(142, 160, 113, 255);g.lineWidth=3;g.roundRect(-cw/2,-ch/2,cw,ch,6);g.stroke();
        const item = this.config?.items?.[cardId];
        if (item && typeof item !== 'string') {
          const letter = addLabel(back, 'letter', item.backText ?? '', Math.min(72,cw*0.6,ch*0.6), new Color(36,89,63,255), 0.5,0.5);
          letter.node.getComponent(UITransform)!.setContentSize(cw-12,ch-12);
          if (item.backIconKey) {
            const holder = back;
            this.loadFrame(item.backIconKey, frame => {
              if (!frame || !holder.isValid) return;
              const fit = fitContain(frame.originalSize,{width:cw,height:ch});
              const image=uiNode('backImage',holder,fit.w,fit.h,0.5,0.5);
              const sprite=image.addComponent(Sprite);sprite.sizeMode=Sprite.SizeMode.CUSTOM;sprite.spriteFrame=frame;
              letter.node.active=false;
            });
          }
        }
      }
      if (back) back.active = spot.done && this.cardBacksVisible;
    }
    const buttonText = controlConfig?.buttonLabel;
    if (buttonText) {
      if (controlConfig?.rightBottomSlot !== undefined) {
        let control = node.getChildByName('control');
        if (!control) {
          control = makeButton(node, 'control', buttonText, w, h, w / 2, h / 2,
            () => this.onHotspotClick(spot.nodeId));
          // 子按钮已经派发一次点击，不再冒泡到父热点重复执行。
          control.on(Node.EventType.TOUCH_END, (event: EventTouch) => { event.propagationStopped = true; });
        }
        const label = control.getChildByName('text')!.getComponent(Label)!;
        label.string = spot.done ? '已完成' : buttonText;
        label.fontSize = 24;
        setButtonFill(control, spot.enabled ? COLOR.button : COLOR.buttonAlt);
        node.active = true;
        return;
      }
      let control = node.getChildByName('control');
      if (!control) {
        control = uiNode('control', node, w, h, 0, 0); control.addComponent(Graphics);
        addLabel(control, 'title', '', 24, COLOR.text, 0.5, 0.5);
      }
      const cw = controlConfig?.buttonStyle === 'fill' || (controlConfig?.rightDock !== undefined || controlConfig?.rightBottomSlot !== undefined) ? w : Math.min(w, 160);
      const plaque = controlConfig?.buttonStyle === 'plaque';
      const ch = controlConfig?.buttonStyle === 'fill' || (controlConfig?.rightDock !== undefined || controlConfig?.rightBottomSlot !== undefined) ? h : Math.min(h, plaque ? 28 : 44);
      control.setPosition((w - cw) / 2, plaque ? 2 : (h - ch) / 2);
      control.getComponent(UITransform)!.setContentSize(cw, ch);
      const g = control.getComponent(Graphics)!; g.clear();
      g.fillColor = plaque ? new Color(79, 84, 71, 238) : spot.enabled ? COLOR.button : COLOR.buttonAlt;
      g.roundRect(0, 0, cw, ch, plaque ? 2 : 8); g.fill();
      if (plaque) { g.strokeColor = new Color(163, 168, 147, 255); g.lineWidth = 1; g.roundRect(0, 0, cw, ch, 2); g.stroke(); }
      const label = control.getChildByName('title')!.getComponent(Label)!;
      label.string = spot.nodeId === 'hs_a_backs' && this.cardBacksVisible ? '查看正面' : spot.done ? '已完成' : buttonText; label.overflow = Label.Overflow.SHRINK;
      label.fontSize = plaque ? 18 : 20;
      if (plaque) label.color = new Color(231, 230, 210, 255);
      label.node.getComponent(UITransform)!.setContentSize(Math.max(1, cw - 12), ch);
      label.node.setPosition(cw / 2, ch / 2);
    }
    node.active = true;
  }

  // ---------------------------------------------------------------- HUD

  /** HUD 按安全区边距布局，避开刘海、状态栏和底部手势区域。 */
  private insets(): SafeInsets {
    return safeInsets(this.box.width, this.box.height);
  }

  private refreshGuideTutorial(): void {
    const guide = this.guideTutorial;
    const display = this.guideTutorialView;
    const runtime = this.runtime;
    if (!guide || !display || !runtime) return;
    if (this.guideStory?.active) {
      display.hide();
      if (this.dialogNode && !this.dialogNode.active) this.showLine(this.guideStory.text);
      return;
    }
    const step = guide.step(runtime.getCurrentView());
    // 提前切视角或点空白不会跳过第一步；说明被收起后仍可点对话继续。
    if (this.autoHintsEnabled && guide.isOpening(runtime.getCurrentView()) && !this.dialogNode?.active && runtime.canInteract()
      && this.dialogNode && !this.detailPopup?.isOpen() && !this.hintHistory?.isOpen()) {
      runtime.say(this.config?.openingText ?? GUIDE_OPENING_INSTRUCTION);
    }
    // 查看特写或填写表单时让出画面；关闭后继续指向当前目标。
    const visible = this.autoHintsEnabled && runtime.canInteract() && !this.isAwaitingResult()
      && !this.detailPopup?.isOpen() && !this.formPanel?.node.active && !this.overlay?.active && !this.hintHistory?.isOpen();
    // 切换视角的图片尚未返回时，不把新视角的箭头画在旧背景上。
    const sceneReady = !this.bgNode || this.displayedSceneKey === this.sceneKeyOf(runtime.getState());
    const switchLabel = this.switchButton?.getChildByName('text')?.getComponent(Label);
    if (switchLabel) {
      switchLabel.isBold = visible && sceneReady && step.visible !== false && step.target === 'switch';
      switchLabel.color = switchLabel.isBold ? new Color(255, 235, 147) : COLOR.text;
    }
    if (!visible || !sceneReady || step.visible === false) { display.hide(); return; }
    let rect: LocalRect | null = null;
    if (step.target === 'dialog' && this.dialogNode?.active) {
      const node = this.dialogNode;
      const size = node.getComponent(UITransform)!;
      rect = { x: node.position.x - size.width / 2, y: node.position.y - size.height / 2,
        w: size.width, h: size.height };
    } else if ((step.target === 'switch' && this.switchButton?.active) || (step.target === 'hint' && this.hintButton?.active)) {
      const node = (step.target === 'switch' ? this.switchButton : this.hintButton)!;
      const size = node.getComponent(UITransform)!;
      rect = { x: node.position.x - size.width / 2, y: node.position.y - size.height / 2,
        w: size.width, h: size.height };
    } else if (step.target) {
      // 只允许当前视角真正可见的热点，不从跨视角总表取坐标。
      const spot = runtime.getState().hotspots.find((hotspot) => hotspot.nodeId === step.target);
      if (spot) {
        const mapped = mapRectIntoBox(spot.rect, this.originalSize, this.box);
        rect = { ...mapped, x: mapped.x - this.box.width / 2, y: mapped.y - this.box.height / 2 };
      }
      if (!rect) { display.hide(); return; }
    }
    display.render(step, rect, this.box, this.insets());
    // 指引属于场景层，背包按钮、展开面板和对话始终显示在它上方。
    for (const hud of [this.inventoryButton, this.inventoryPanel?.node, this.dialogNode]) {
      if (hud?.active) hud.setSiblingIndex(this.node.children.length - 1);
    }
  }

  /**
   * HUD 布局：左上计时与提示，右上切视角，底部对话框，右下重玩与退出。
   * 仅显示适用的计时和次数；对话框在有反馈时显示。
   */
  private buildHud(): void {
    const inset = this.insets();
    const w = this.box.width;
    const h = this.box.height;

    // 左上角竖着两行：**数字在上、提示按钮在下**（2026-10-07 试玩要求）。
    // 两者左边缘对齐（leftX），看起来是一列
    const leftX = -w / 2 + inset.left + CORNER_MARGIN;
    const topY = h / 2 - inset.top - CORNER_MARGIN;

    // 会变的数字（倒计时 / 剩余次数 / 冷却），无底色。没数字时整个隐藏（见 refreshHud）。
    // 用 (0, 0.5) 锚点：左边缘贴齐 leftX，往下长
    this.statusLabel = addLabel(this.node, 'status', '', 24, COLOR.text, 0, 0.5);
    this.statusLabel.node.setPosition(leftX, topY - STATUS_LINE_H / 2, 0);

    // 提示按钮：在数字下面一行（和右侧那列按钮同一套尺寸和边距）。
    // 固定摆在这个位置，不随「有没有数字」上下跳 —— 跳来跳去比留一行空白更烦人
    this.hintButton = makeButton(
      this.node,
      'hint',
      '提示',
      CORNER_COLUMN_W,
      CORNER_BUTTON_H,
      leftX + CORNER_COLUMN_W / 2,
      topY - STATUS_LINE_H - STATUS_GAP - CORNER_BUTTON_H / 2,
      () => this.onHintRelease(),
    );
    this.hintButton.on(Node.EventType.TOUCH_START, (event: EventTouch) => this.onHintPressStart(event), this);
    this.hintButton.on(Node.EventType.TOUCH_MOVE, (event: EventTouch) => {
      const point = event.getUILocation();
      if (this.hintPressOrigin && Math.hypot(point.x - this.hintPressOrigin.x, point.y - this.hintPressOrigin.y) > 14) {
        this.cancelHintPress();
      }
    }, this);
    this.hintButton.on(Node.EventType.TOUCH_CANCEL, () => this.cancelHintPress(), this);

    // 右上角：圆形「切换视角」。不写 A / B —— 那是内部标识，玩家从画面就能分辨视角
    this.switchButton = makeCircleButton(
      this.node,
      'switch',
      '切换视角',
      SWITCH_BUTTON_SIZE,
      w / 2 - inset.right - CORNER_MARGIN - SWITCH_BUTTON_SIZE / 2,
      h / 2 - inset.top - CORNER_MARGIN - SWITCH_BUTTON_SIZE / 2 - SWITCH_BUTTON_TOP_OFFSET,
      () => this.onSwitchViewClick(),
    );

    // 底部：对话框。宽度从屏幕宽里扣掉右边那列按钮的位置，再取个上限
    const dialogW = Math.min(
      w - 2 * (inset.left + CORNER_MARGIN + CORNER_COLUMN_W + 16), DIALOG_MAX_W,
    );
    // 立绘先创建、对话框后创建：人物位于画面两侧，文字面板始终显示在前面。
    this.dialoguePortraits = new DialoguePortraitView(this.node, dialoguePortraitLayout(this.box, inset),
      (key, done) => this.loadFrame(key, done));
    const dialogY = -h / 2 + inset.bottom + DIALOG_MARGIN_BOTTOM + DIALOG_H / 2;
    // 输入面板要摆在「屏幕顶 → 对话框顶」之间，这里记下上界给 layoutInputPanel 用
    this.dialogTopY = dialogY + DIALOG_H / 2;

    const dialog = uiNode('dialog', this.node, dialogW, DIALOG_H, 0.5, 0.5);
    dialog.setPosition(0, dialogY, 0);
    // **平时是藏着的**：只有点到东西、有反馈文字时才出现（见 setDialogText）
    dialog.active = false;
    this.dialogNode = dialog;
    const dg = dialog.addComponent(Graphics);
    dg.fillColor = COLOR.panelBg;
    dg.roundRect(-dialogW / 2, -DIALOG_H / 2, dialogW, DIALOG_H, 14);
    dg.fill();
    dg.strokeColor = COLOR.buttonEdge;
    dg.lineWidth = 2;
    dg.roundRect(-dialogW / 2, -DIALOG_H / 2, dialogW, DIALOG_H, 14);
    dg.stroke();

    // 文字置于遮罩视口中，通过移动 content 实现长内容滚动。
    const pad = 20;
    const viewW = dialogW - pad * 2;
    const viewH = DIALOG_H - pad * 2;

    this.dialogViewport = uiNode('viewport', dialog, viewW, viewH, 0.5, 0.5);
    const mask = this.dialogViewport.addComponent(Mask);
    mask.type = Mask.Type.GRAPHICS_RECT;

    // 内容节点锚点在**顶边**：文字从上往下长，往下拖就是看后面的
    this.dialogContent = uiNode('content', this.dialogViewport, viewW, viewH, 0.5, 1);
    this.dialogContent.setPosition(0, viewH / 2, 0);

    this.createDialogueLabel(viewW);

    this.dialogScrollHint = addLabel(dialog, 'scrollHint', '上下拖动查看更多', 16, COLOR.textDim, 1, 0.5);
    this.dialogScrollHint.lineHeight = 18;
    this.dialogScrollHint.node.setPosition(dialogW / 2 - pad, -DIALOG_H / 2 + pad / 2, 0);
    this.dialogScrollHint.node.getComponent(UITransform)!.setContentSize(240, 20);
    this.dialogScrollHint.horizontalAlign = Label.HorizontalAlign.RIGHT;
    this.dialogScrollHint.node.active = false;

    // 拖动滚动。**顺带挡掉盖住的热点** —— 对话框压着的地方不该还能点到东西
    dialog.on(
      Node.EventType.TOUCH_START,
      (event: EventTouch) => {
        this.dialogDragY = event.getUILocation().y; this.dialogDragDistance = 0;
      },
      this,
    );
    dialog.on(
      Node.EventType.TOUCH_MOVE,
      (event: EventTouch) => {
        if (this.dialogDragY === null) return;
        const y = event.getUILocation().y;
        this.dialogDragDistance += Math.abs(y - this.dialogDragY);
        this.scrollDialog(y - this.dialogDragY);
        this.dialogDragY = y;
      },
      this,
    );
    dialog.on(Node.EventType.TOUCH_END, (event: EventTouch) => this.endDialogDrag(event), this);
    dialog.on(Node.EventType.TOUCH_CANCEL, () => { this.dialogDragY = null; }, this);

    // 重玩占右下 slot 1，退出占 slot 0，共用 cornerY。
    // 双人重开由房主在房间中发起，关卡内仅提供退出。
    if (this.playMode !== 'duo') {
      makeButton(
        this.node,
        'restart',
        '重玩',
        132,
        CORNER_BUTTON_H,
        w / 2 - inset.right - CORNER_MARGIN - 66,
        cornerY(h, inset, 1),
        () => this.onRestartClick(),
      );
    }

    // 左下角：「返回」（第 2 关的左右岔路图用）。和「重玩」同一行高度、左右对称。
    // 显隐由 refreshHud 按 state.backSceneId 决定 —— 没有返回出口的场景不显示
    // 左下角：**背包**在第三格、「返回」在最底下那格。
    // 中间隔一格是**必须的** —— 背包是直径 84 的圆，占的竖直空间比方形按钮大，
    // 挤在相邻两格会和「返回」压上（试玩反馈「不要和背包按钮重叠」）
    this.inventoryButton = makeCircleButton(
      this.node,
      'inventory',
      '背包',
      BAG_BUTTON_SIZE,
      -w / 2 + inset.left + CORNER_MARGIN + BAG_BUTTON_SIZE / 2,
      cornerY(h, inset, 2),
      () => this.onInventoryClick(),
    );

    // 左下角第一格（最底下，和「退出」同一行）：**返回**。只有配了 backScene 的场景才出现
    this.backButton = makeButton(
      this.node,
      'back',
      '返回',
      132,
      CORNER_BUTTON_H,
      -w / 2 + inset.left + CORNER_MARGIN + 66,
      cornerY(h, inset, 0),
      () => this.onBackClick(),
    );
    this.backButton.active = false;

    // 输入面板（数字键盘 / 表单 / 道具列表）摆在「屏幕顶到对话框顶」这条空档的正中。
    // 不写死绝对坐标：面板一高（第 5 关那个 6 项表单）就会压到对话框上
    const inputY = (h / 2 + (dialogY + DIALOG_H / 2)) / 2;

    this.numberPad = new NumberPadView(
      this.node,
      (digits) => this.onNumberPadSubmit(digits),
      () => this.closeCodeGate(),
    );
    this.numberPad.node.setPosition(0, inputY, 0);
    this.numberPad.node.active = false;

    this.formPanel = new FormPanelView(
      this.node,
      (values) => this.onFormSubmit(values),
      () => this.flash('还有空没选。', COLOR.textDim),
    );
    this.formPanel.node.setPosition(0, inputY, 0);
    this.formPanel.node.active = false;

    // 道具选择面板也是按下才出现，而且平时不占位置
    this.usePanel = new UsePanelView(
      this.node,
      (itemId) => this.onUsePick(itemId),
      () => this.closeUsePanel(),
    );
    this.usePanel.node.setPosition(0, 0, 0);

    // 特写图弹窗。图片加载直接借用本文件的 loadFrame —— 缓存和
    // 「SpriteFrame 取不到就按 ImageAsset 再取一次」那套兜底都是现成的
    this.detailPopup = new DetailPopupView(this.modalHost??this.node, (key, onDone) => this.loadFrame(key, onDone));
    this.itemNotice = new ItemNoticeView(this.node);
    if (['L04', 'L06', 'L07'].indexOf(this.levelId) >= 0) {
      this.routePuzzle = new RoutePuzzleView(this.node, (key, done) => this.loadFrame(key, done),
        stage => { const ok = completeRoutePuzzle(this.getRouteStore(), stage); if (ok) this.sendRouteBook(true); return ok; },
        ()=>this.levelAudio?.play([{key:'C05'}]));
      makeButton(this.node, 'routeBook', '线路拼图', CORNER_COLUMN_W, CORNER_BUTTON_H,
        leftX + CORNER_COLUMN_W / 2, topY - STATUS_LINE_H - STATUS_GAP - CORNER_BUTTON_H * 1.5 - 10,
        () => this.openRoutePuzzle());
    }


    // 背包面板。默认关着；点左下角那颗圆钮才出来。
    // 位置在构造时定一次，高度和显隐每次刷新时按内容算（见 refreshInventoryPanel）
    this.inventoryPanel = new InventoryPanelView(
      this.node,
      (itemId) => {
        this.runtime?.selectItem(itemId);
      },
      // 图标复用本文件那套「取图 + 缓存」—— 和背景图、特写图同一份缓存
      (key, onDone) => this.loadFrame(key, onDone),
      // 双击背包里有图标的道具 → 放大看这张图。**复用特写图那个模态弹窗** ——
      // 它本来就是「点任意处关闭」的看图器，没必要再写一个
      (iconKey, crop) => this.detailPopup?.open(iconKey, undefined, crop),
    );
  }

  /** 切换背包显隐；关闭时保留道具选中状态。 */
  private getRouteStore(): KeyValueStore {
    if (!this.routeStore) this.routeStore = createKeyValueStore();
    return this.routeStore;
  }

  private rememberRouteFragment(itemId: string): void {
    if (ROUTE_FRAGMENTS.indexOf(itemId) >= 0) {
      const before = readRouteBook(this.getRouteStore()).fragments.length;
      collectRouteFragment(this.getRouteStore(), itemId);
      if (readRouteBook(this.getRouteStore()).fragments.length !== before) this.sendRouteBook(this.routePuzzle?.isOpen() ?? false);
    }
  }

  private sendRouteBook(active: boolean): void {
    if (this.playMode !== 'duo' || !this.routePuzzle) return;
    const book = readRouteBook(this.getRouteStore());
    this.sync?.send({type:'routeBook',viewId:this.initialView,fragments:book.fragments,assembled:book.assembled,active,collected:(this.runtime?.getReview().collectedItems ?? []).map(item=>item.itemId).filter(id=>ROUTE_FRAGMENTS.indexOf(id)>=0)});
  }

  private receiveLevelEvent(event: LevelSyncEvent): void {
    if (event.type !== 'routeBook') { this.runtime?.applyRemote(event); return; }
    if (event.viewId === this.initialView || !this.routePuzzle) return;
    mergeRouteBook(this.getRouteStore(),event);
    this.runtime?.shareRouteFragments(event.collected ?? []);
    if (this.initialView === 'B') {
      if (event.active) this.flash('搭档正在拼图，可打开线路拼图查看。', COLOR.textDim);
      if (this.routePuzzle.isOpen()) this.openRoutePuzzle(this.routeOnClose);
    }
  }

  private openRoutePuzzle(onClose?: () => void): void {
    this.detailPopup?.close();
    this.inventoryPanel?.close();
    const book = readRouteBook(this.getRouteStore());
    // 本关残片必须在本轮实际取得，历史收藏只用于补前序残片。
    const current = this.levelId === 'L04' ? 'route_fragment_1' : this.levelId === 'L06'
      ? 'route_fragment_2' : this.levelId === 'L07' ? 'route_fragment_3' : null;
    const inventory = this.runtime?.getInventory() ?? [];
    if (current && !inventory.some(item => item.itemId === current) && !(this.playMode === 'duo' && this.initialView === 'B' && book.fragments.indexOf(current) >= 0)) {
      book.fragments = []; book.assembled = 0;
    }
    if (this.levelId === 'L06') {
      book.fragments = book.fragments.filter(id => id !== 'route_fragment_3');
      book.assembled = Math.min(book.assembled, 2);
    }
    // 第六关负责拼合线路图①②；第七关继承该结果，只补入线路图③。
    if (this.levelId === 'L07' && ROUTE_FRAGMENTS.every(id=>book.fragments.indexOf(id)>=0)) {
      book.assembled = Math.max(2,book.assembled);
      mergeRouteBook(this.getRouteStore(),book);
    }
    this.routeOnClose = onClose;
    const readOnly = this.playMode === 'duo' && this.initialView === 'B';
    if (!readOnly) this.sendRouteBook(true);
    this.routePuzzle?.open(book, () => {
      if (!readOnly) this.sendRouteBook(false);
      this.routeOnClose = undefined;
      onClose?.();
    },readOnly);
  }

  private onInventoryClick(): void {
    if (this.guideStory?.active) return;
    const panel = this.inventoryPanel;
    if (!panel || this.isAwaitingResult()) return;
    if (panel.isOpen()) {
      panel.close();
      return;
    }
    // 背包和答题表单同时开着会叠在一起，开背包前先收表单
    this.closeLevelInput();
    panel.openPanel();
    this.refreshInventoryPanel();
  }

  /** 刷新背包并限制在提示按钮下方与背包按钮上方，超出高度时滚动。 */
  private refreshInventoryPanel(): void {
    const panel = this.inventoryPanel;
    const runtime = this.runtime;
    if (!panel || !panel.isOpen() || !runtime) return;

    const inset = this.insets();
    const w = this.box.width;
    const h = this.box.height;
    // 「提示」在左上角第二行；它下面才是背包能长到的地方
    const hintBottom = h / 2 - inset.top - CORNER_MARGIN - STATUS_LINE_H - STATUS_GAP - CORNER_BUTTON_H;
    const bagTop = cornerY(h, inset, 2) + BAG_BUTTON_SIZE / 2 + 8;
    const maxTotalH = Math.max(120, hintBottom - bagTop);

    const state = runtime.getState();
    // 先刷新拿到实际高度，再把底边对齐到背包按钮上面（面板锚点在中心）
    const items = state.inventory.map(item => {
      const card = this.config?.items?.[item.itemId];
      if (!this.cardBacksVisible || !card || typeof card === 'string' || !card.backText) return item;
      return {...item, iconKey:card.backIconKey, iconRect:undefined, faceText:card.backIconKey ? undefined : card.backText};
    });
    const panelH = panel.refresh(items, state.selectedItemId, maxTotalH);
    panel.node.setPosition(
      -w / 2 + inset.left + CORNER_MARGIN + INVENTORY_PANEL_W / 2,
      bagTop + panelH / 2,
      0,
    );
  }

  private refreshHud(state: LevelViewModel): void {
    // 左上角只放**会变、且玩家必须看到**的数字，没有就整条不显示。
    // 刻意不显示的三样：
    //   - 关卡名：进场时玩家看得见（结算层也会显示），常驻是噪音
    //   - 「不限时」：绝大多关都没有时限，写「不限时」等于占地方
    //   - 视角：画面本身就是两个视角的区别，写「视角 A」是把内部标识给玩家看
    const bits: string[] = [];
    if (state.timeLeftSec !== null) {
      const m = Math.floor(state.timeLeftSec / 60);
      const s = state.timeLeftSec % 60;
      bits.push(`⏱ ${m}:${s < 10 ? '0' : ''}${s}`);
    }
    // 剩余次数只对**有答案的关**有意义。操作通关的关没有可答错的提交，
    // 次数永远是满的 —— 显示出来只会让玩家以为「我还有几次能瞎点」
    if (this.config?.puzzle) bits.push(`剩余 ${state.attemptsLeft} 次`);
    // 冷却倒计时**和 puzzle 无关**：第 1 关的工具盒也会冷却（hotspot.wrongCooldownSec），
    // 那一关没有 puzzle —— 不单独拎出来，玩家被罚了却看不见还剩几秒
    if (state.cooldownLeftSec > 0) bits.push(`⏳ ${state.cooldownLeftSec}s`);

    if (this.statusLabel) {
      this.statusLabel.string = state.awaitingResult ? '正在确认结果' : bits.join('   ');
      this.statusLabel.node.active = state.awaitingResult || bits.length > 0;
    }

    if (this.hintButton) {
      const label = this.hintButton.getChildByName('text')!.getComponent(Label)!;
      label.string = state.hintsRemaining > 0 ? `提示 (${state.hintsRemaining})` : '提示已用完';
      this.hintButton.active = state.status === 'playing' && !state.awaitingResult;
    }

    // 「切换视角」四个字是固定的，不显示切到哪个视角（也就没有要刷的文案）
    if (this.switchButton) {
      this.switchButton.active = state.canSwitchView && state.status === 'playing';
    }

    // 「返回」只在当前场景配了 backScene 时出现（第 2 关的左右岔路图）
    if (this.backButton) {
      this.backButton.active = state.status === 'playing' && !state.awaitingResult && state.backSceneId !== null;
    }

    // 运行时说「没有当前这句话了」（重开、切视角）→ 把对话框收起来，
    // 屏幕上不留一个空框
    if (this.lineLabel && state.lastLine === null) {
      this.setDialogText('');
    }
    this.syncRelayReceipt(state);
  }

  /** 接棒后覆盖等待页中已过时的图片文字，不增加可点击按钮。 */
  private syncRelayReceipt(state: LevelViewModel): void {
    const key = 'relay-receipt';
    const show = state.levelId === 'L08' && state.currentView === 'A' && state.sceneId === 'waiting'
      && state.status === 'playing' && state.inventory.some(item => item.itemId === 'e_baton');
    let node = this.revealOverlayNodes.get(key);
    if (!show) {
      if (node) { this.destroyNode(node); this.revealOverlayNodes.delete(key); }
      return;
    }
    if (!this.boardLayer || this.displayedSceneKey !== this.sceneKeyOf(state)) return;
    const rect = mapRectIntoBox([767, 220, 279, 128], this.originalSize, this.box);
    if (!node) {
      node = uiNode(key, this.boardLayer, rect.w, rect.h, 0.5, 0.5);
      node.addComponent(Graphics); addLabel(node, 'receipt', '', 24, COLOR.text, 0.5, 0.5);
      this.revealOverlayNodes.set(key, node);
    }
    node.setPosition(rect.x + rect.w / 2, rect.y + rect.h / 2);
    node.getComponent(UITransform)!.setContentSize(rect.w, rect.h);
    const g = node.getComponent(Graphics)!; g.clear(); g.fillColor = new Color(24, 126, 181, 255);
    g.roundRect(-rect.w / 2, -rect.h / 2, rect.w, rect.h, 8); g.fill();
    const label = node.getChildByName('receipt')!.getComponent(Label)!;
    label.string = state.canSwitchView ? '已接收\n请切换视角\n在接收终端提交终点' : '已接收\n请搭档在接收终端\n提交终点';
    label.overflow = Label.Overflow.SHRINK; label.enableWrapText = true;
    label.node.getComponent(UITransform)!.setContentSize(Math.max(1, rect.w - 8), rect.h - 8);
  }

  /** 统一设置对话文字与显隐；空字符串隐藏对话框。 */
  private createDialogueLabel(width: number): void {
    const lineNode = uiNode('line', this.dialogContent!, width, 10, 0.5, 1);
    this.richDialogue = typeof RichText === 'function';
    if (this.richDialogue) {
      const rich = lineNode.addComponent(RichText);
      rich.maxWidth = width;
      rich.handleTouchEvent = false;
      rich.fontColor = COLOR.text;
      this.lineLabel = rich;
    } else {
      // 旧引擎缓存或裁剪配置漏项时仍可正常进关，不能让姓名加粗阻断场景加载。
      const plain = lineNode.addComponent(Label);
      plain.overflow = Label.Overflow.RESIZE_HEIGHT;
      plain.enableWrapText = true;
      plain.color = COLOR.text;
      this.lineLabel = plain;
      console.warn('[LevelView] 当前引擎缺少 RichText，已回退普通文字；请重新构建游戏。');
    }
    this.lineLabel.fontSize = DIALOG_FONT_SIZE;
    this.lineLabel.lineHeight = DIALOG_LINE_HEIGHT;
    this.lineLabel.horizontalAlign = Label.HorizontalAlign.LEFT;
  }

  private setDialogueColor(color: Color): void {
    if (!this.lineLabel) return;
    if (this.richDialogue) (this.lineLabel as RichText).fontColor = color;
    else (this.lineLabel as Label).color = color;
  }

  private setDialogText(text: string, color?: Color): void {
    if (!this.lineLabel) return;
    const arranged = layoutDialogueText(this.guideStory?.active ? this.guideStory.text : text);
    this.lineLabel.string = this.richDialogue ? formatDialogueText(arranged) : arranged;
    if (this.richDialogue && this.guideTutorial?.isOpening(this.runtime?.getCurrentView())) {
      const instruction = arranged.indexOf('建立两个时间端的连接') >= 0 ? '建立两个时间端的连接' : GUIDE_OPENING_INSTRUCTION;
      this.lineLabel.string = this.lineLabel.string.replace(instruction,
        `<color=#FFDF74><b>${instruction}</b></color>`);
    }
    if (color) this.setDialogueColor(color);
    if (this.dialogNode) this.dialogNode.active = arranged.length > 0;
    this.dialoguePortraits?.render(arranged, this.runtime?.getCurrentView() ?? this.initialView);
    this.resetDialogScroll(arranged);
  }

  /**
   * Label 的自动高度在渲染阶段更新，此处预估高度以立即重置滚动范围。
   * 按字号估算字符宽度，并额外预留半行，防止末行被裁切。
   */
  private estimateTextHeight(text: string, width: number, fontSize: number, lineHeight: number): number {
    const perLine = Math.max(1, Math.floor(width / fontSize));
    let lines = 0;
    for (const paragraph of text.split('\n')) {
      lines += Math.max(1, Math.ceil(paragraph.length / perLine));
    }
    return (lines + 0.5) * lineHeight;
  }

  /** 换了一句新的话：内容高度重算、滚动位置回到顶部 */
  private resetDialogScroll(text: string): void {
    const content = this.dialogContent;
    const viewport = this.dialogViewport;
    if (!content || !viewport) return;
    const viewUt = viewport.getComponent(UITransform)!;
    const contentUt = content.getComponent(UITransform)!;
    const height = Math.max(this.estimateTextHeight(
      text, viewUt.width, this.lineLabel?.fontSize ?? DIALOG_FONT_SIZE,
      this.lineLabel?.lineHeight ?? DIALOG_LINE_HEIGHT,
    ), this.lineLabel?.node?.getComponent(UITransform)?.height ?? 0);
    contentUt.setContentSize(viewUt.width, Math.max(viewUt.height, height));
    if (this.dialogScrollHint) {
      this.dialogScrollHint.string = this.guideStory?.active ? this.guideStory.progress : '上下拖动查看更多';
      this.dialogScrollHint.node.active = !!this.guideStory?.active || height > viewUt.height;
    }
    this.dialogScrollY = 0;
    content.setPosition(0, viewUt.height / 2, 0);
  }

  /** 按拖动量滚动内容。往上拖 = 看后面的，滚到两头就停住 */
  private scrollDialog(deltaY: number): void {
    const content = this.dialogContent;
    const viewport = this.dialogViewport;
    if (!content || !viewport) return;
    const viewH = viewport.getComponent(UITransform)!.height;
    const contentH = content.getComponent(UITransform)!.height;
    const max = Math.max(0, contentH - viewH);
    this.dialogScrollY = Math.min(max, Math.max(0, this.dialogScrollY + deltaY));
    content.setPosition(0, viewH / 2 + this.dialogScrollY, 0);
  }

  private endDialogDrag(event: EventTouch): void {
    if (this.dialogDragY === null) return;
    // 快速拖动在模拟器中可能只有起点和终点，最后一段位移也要计入滚动。
    const deltaY = event.getUILocation().y - this.dialogDragY;
    this.dialogDragY = null;
    if (this.guideStory?.active && this.dialogDragDistance + Math.abs(deltaY) < 8) {
      this.advanceGuideStory(); return;
    }
    if (this.autoHintsEnabled && this.guideTutorial?.isOpening(this.runtime?.getCurrentView())
      && this.dialogDragDistance + Math.abs(deltaY) < 8) {
      this.guideTutorial.finishOpening(this.runtime?.getCurrentView());
      this.runtime?.say('');
      this.refreshGuideTutorial();
      return;
    }
    if (this.dialogDragDistance + Math.abs(deltaY) < 8) {
      this.runtime?.say(''); return;
    }
    this.scrollDialog(deltaY);
  }

  private advanceGuideStory(): void {
    const story = this.guideStory;
    if (!story?.active) return;
    const completed = story.advance();
    if (completed === 'closing') {
      this.runtime?.say('');
      this.finishStartedAtMs = Date.now();
      this.notifyFinish();
    } else {
      this.runtime?.say(story.active ? story.text : this.config?.openingText ?? GUIDE_OPENING_INSTRUCTION);
      this.refreshGuideTutorial();
    }
  }

  private showLine(text: string): void {
    if (!this.lineLabel) return;
    // 颜色一起复位：上一次 flash 的红色可能还挂着定时器没到点，
    // 不复位的话紧接着读到的正常线索会以「报错红」显示
    this.setDialogText(text, COLOR.text);
  }

  private flash(text: string, color: Color): void {
    if (!this.lineLabel) return;
    // 和线索共用运行时状态，否则下一次倒计时刷新会按 lastLine=null 收起提示。
    if (this.runtime) this.runtime.say(text);
    else this.setDialogText(text);
    this.setDialogueColor(color);
    // 闪一下再回到常规色，否则「已提示的文字」会一直带着错误提示的红色
    this.scheduleOnce(() => {
      if (this.lineLabel) this.setDialogueColor(COLOR.text);
    }, 1.5);
  }

  private showFatal(message: string): void {
    const layer = uiNode('fatal', this.node, this.box.width, 300, 0.5, 0.5);
    const g = layer.addComponent(Graphics);
    g.fillColor = new Color(40, 0, 0, 220);
    g.rect(-this.box.width / 2, -150, this.box.width, 300);
    g.fill();
    addLabel(layer, 'msg', message, 24, COLOR.failed, 0.5, 0.5);
    this.overlay = layer;
  }

  /** 先停止动画、移出父节点，再销毁；避免帧末销毁前仍能查询到旧节点。 */
  private destroyNode(node: Node): void {
    if (!node.isValid) return;
    // Tween 的完成回调可能切场景，节点摘下时就要停止，不能等帧末销毁。
    Tween.stopAllByTarget(node);
    const opacity = node.getComponent(UIOpacity);
    if (opacity) Tween.stopAllByTarget(opacity);
    for (const child of node.children.slice()) this.destroyNode(child);
    node.removeFromParent();
    node.destroy();
  }

  private clearNodes(parent: Node, names: string[]): void {
    for (const name of names) {
      const child = parent.getChildByName(name);
      if (child) this.destroyNode(child);
    }
  }

  // ---------------------------------------------------------------- 交互

  private openFollowup(nodeId: string): void {
    const next = this.hotspotConfigs.get(nodeId)?.followupNode;
    if (next && this.runtime?.getState().hotspots.some(spot => spot.nodeId === next && spot.enabled && !spot.done)) {
      this.setDialogText('');
      this.onHotspotClick(next);
    }
  }

  /**
   * 流程⑤热点点击入口：由 syncHotspots() 创建的触摸节点转发到这里。
   * 先处理教学、连点彩蛋等特殊交互，再调用 LevelRuntime.click() 执行规则判断。
   * 结果为切场景时，状态事件会进入 applyState()；查看/拾取时接 openDetail()。
   * 待输入时打开数字、选项或关卡表单，确认后再调用运行时对应的使用/提交方法。
   * 操作通关由 level:success 事件接管收尾，这里不额外重复展示通关特写。
   */
  private onHotspotClick(nodeId: string): void {
    if (this.guideStory?.active) return;
    const runtime = this.runtime;
    if (!runtime?.canInteract()) return;
    if (this.guideTutorial && this.bgNode && this.displayedSceneKey !== this.sceneKeyOf(runtime.getState())) return;
    const config = this.hotspotConfigs.get(nodeId);
    if (nodeId === 'hs_a_backs' && runtime.getCurrentScene() === 'cards') {
      this.cardBacksVisible = !this.cardBacksVisible;
      this.closeLevelInput(); this.closeUsePanel(); this.setDialogText('');
      this.revealOverlayNodes.forEach((overlay,key) => {
        if (this.hotspotConfigs.get(key)?.scene === 'cards') overlay.active = !this.cardBacksVisible;
      });
      this.syncHotspots(runtime.getState().hotspots);
      this.refreshInventoryPanel();
      return;
    }
    if (this.cardBacksVisible && config?.scene === 'cards' && config.acceptedItems?.some(id=>/^card_[0-9]{2}$/.test(id)) && runtime.getState().hotspots.some(spot=>spot.nodeId===nodeId && spot.done)) return;
    if (config?.followupNode && config.gotoScene && runtime.getState().hotspots.some(spot => spot.nodeId === nodeId && spot.done)) {
      runtime.goToScene(config.gotoScene);
      this.openFollowup(nodeId);
      return;
    }
    if (config?.detailOnDoubleTap) {
      const now = Date.now();
      const double = this.lastDetailTapNode === nodeId && now - this.lastDetailTapAt <= 400;
      this.lastDetailTapNode = nodeId; this.lastDetailTapAt = now;
      if (double) { this.openDetail(nodeId, true); return; }
    }
    const doneKey = this.hotspotConfigs.get(nodeId)?.inspectDoneKey;
    if (doneKey && runtime.getState().hotspots.some(spot => spot.nodeId === nodeId && spot.done)) {
      const crop = this.hotspotConfigs.get(nodeId)?.detailRect;
      if (crop) this.detailPopup?.open(doneKey, undefined, crop);
      else this.detailPopup?.open(doneKey);
      return;
    }

    if (this.handleTapEgg(nodeId)) return;

    // 优先处理连续点击彩蛋，命中后不再派发热点操作。
    if (this.handleKnock(nodeId)) return;

    // 点任何热点都先把「不属于它」的输入面板收起来。
    // 不收的话会出现「密码键盘还开着、同时另一条线索的文字也出来了」——
    // 玩家分不清哪句是面板的、哪句是场景的。
    // 点回同一个装置时不收，这样输到一半再点它不会把已输的位数清掉。
    if (this.pendingCodeNodeId !== nodeId) this.closeCodeGate();
    if (this.pendingUseNodeId !== nodeId) this.closeUsePanel();
    if (this.levelInputNodeId !== nodeId) this.closeLevelInput();

    const result = runtime.click(nodeId);
    if (result.ok) {
      if(result.effect==='scene-changed')this.levelSound?.sceneEntered(nodeId,result.moved);

      this.guideTutorial?.recordHotspot(nodeId, runtime.getCurrentView());
      // 点到「使用类」装置 → 按它的输入方式弹面板。
      // 弹哪个由运行时给（useInput），界面不猜
      // 点面板类关卡的提交热点 → 弹出关卡自己的输入面板
      if (result.effect === 'form-ready') {
        this.pendingFormNodeId = nodeId; this.formPanel?.applySpec(result.spec);
        if (this.formPanel) this.layoutInputPanel(this.formPanel.node);
        this.refreshInputVisibility();
      }
      if (result.effect === 'input-ready') this.openLevelInput(result.nodeId);
      // 查看、拾取和使用成功后可展示特写；已通关时交由成功事件统一处理，避免重复展示。
      if (
        (result.effect === 'inspected' || result.effect === 'picked' || result.effect === 'used') &&
        runtime.getStatus() === 'playing'
      ) {
        this.openDetail(nodeId);
        if (result.effect === 'used' || result.effect === 'picked') this.openFollowup(nodeId);
      }
      // 将背包顺序作为本地与云端的同一候选答案上报；答题通关不在成功事件中重复上报。
      if (result.effect === 'submitted') {
        this.reportSubmit(runtime.getInventory().map((item) => item.itemId));
        return;
      }
      if (result.effect === 'use-ready') {
        if (result.useInput === 'code') this.openCodeGate(result.nodeId, result.digitCount, result.prompt);
        else this.openChoiceGate(result.nodeId, result.choices, result.prompt);
      }
      return;
    }

    // 点不动的原因要说出来。否则玩家只会觉得「点了没反应」，
    // 而这类反馈在真机上完全看不到，只能靠这里主动播报。
    switch (result.reason) {
      case 'missing-item':
        // 配置里配了 requireText 就用它 —— 那句话会说清「缺什么、要谁去做」，
        // 比通用的「还差点东西」有用得多（第 2 关：要的是同伴拼好的路线图）
        this.flash(result.text ?? '还差点东西，先去找找。', COLOR.textDim);
        break;
      case 'no-item-selected':
        // 走到道具门但背包里没选中东西。运行时已经把那台装置的 prompt（比如
        // 「用哪件东西把券勾出来？」）写进对话框了 —— 这里只兜个底
        if (!result.text) this.flash('先从背包里选一件东西。', COLOR.textDim);
        break;
      case 'rejected':
        // 选中的东西这台装置不收。运行时**已经念过 rejectText 了**
        // （「盖章装置不认这枚章」那种辨析全靠它），界面不重复、也不覆盖
        break;
      case 'not-visible':
        this.flash('这里现在点不到。', COLOR.textDim);
        break;
      case 'already-done':
        this.flash('这个已经拿走了。', COLOR.textDim);
        break;
      case 'cooldown': {
        // 冷却期间点击装置或提交时显示剩余等待时间，提供明确的操作反馈。
        // 这条现在既覆盖答题关答错，也覆盖密码门输错（第 1 关的工具盒）
        const left = runtime.getState().cooldownLeftSec;
        this.flash(`还在罚站，${left} 秒后才能再试。`, COLOR.failed);
        break;
      }
      default:
        break;
    }
  }

  private onHintClick(): void {
    if (this.guideStory?.active) return;
    // 提示会写进对话框，答题面板还开着会把它挡住 —— 先收起来
    this.closeLevelInput();
    const text = this.runtime?.requestHint();
    if (text) return;
    this.flash('提示已经用完了。', COLOR.textDim);
  }

  private onHintPressStart(event: EventTouch): void {
    if (this.guideStory?.active) return;
    this.hintPressStartedAt = this.runtime?.canInteract() ? Date.now() : null;
    this.hintPressOrigin = event.getUILocation();
    this.hintLongPressHandled = false;
  }

  private cancelHintPress(): void {
    this.hintPressStartedAt = null;
    this.hintPressOrigin = null;
    this.hintLongPressHandled = true;
  }

  private onHintRelease(): void {
    // 松手先于下一帧时也按实际时长识别，避免长按恰好被当成短按。
    const heldLong = this.hintPressStartedAt !== null && Date.now() - this.hintPressStartedAt >= 550;
    this.hintPressStartedAt = null;
    this.hintPressOrigin = null;
    if (heldLong && !this.hintLongPressHandled) this.openHintHistory();
    else if (!this.hintLongPressHandled) this.onHintClick();
    this.hintLongPressHandled = false;
  }

  private openHintHistory(): void {
    if (this.guideStory?.active) return;
    const runtime = this.runtime;
    if (!runtime?.canInteract()) return;
    this.closeLevelInput();
    this.closeUsePanel();
    this.closeCodeGate();
    this.hintHistory ??= new HintHistoryView(this.node);
    this.hintHistory.open(runtime.getState().hints, this.box.width, this.box.height);
    this.guideTutorial?.recordHintHistory(runtime.getCurrentView());
  }

  /** 场景内返回：读取 backScene 返回目标 → goToScene() → applyState()，不退出整关或消耗尝试次数。 */
  private onBackClick(): void {
    const runtime = this.runtime;
    const back = runtime?.getState().backSceneId;
    if (!runtime || !back) return;
    runtime.goToScene(back);
  }

  /** 单人切视角：转发给运行时 switchView()，再由状态事件关闭旧面板并切到另一视角的当前场景。 */
  private onSwitchViewClick(): void {
    if (this.guideStory?.active) return;
    const runtime = this.runtime;
    if (!runtime) return;
    const from = runtime.getCurrentView();
    const to = from === 'A' ? 'B' : 'A';
    if (runtime.switchView(to)) this.guideTutorial?.recordViewSwitch(from, to);
    this.refreshGuideTutorial();
  }

  /** 单人重玩：清理旧动画和输入 → runtime.reset() → applyState()；双人不显示此按钮，需回房间重新开局。 */
  private onRestartClick(): void {
    this.tapEggView?.clear();
    this.presentedScenes.clear();
    this.cardBacksVisible = false;
    this.levelAudio?.cancel();
    this.closeStampAnimation();
    this.levelAudio?.setTrain(false);
    this.levelSound?.reset();this.detailSounds.clear();this.pendingCardCues=[];
    this.guideStory?.start('opening');
    this.guideTutorial?.reset();
    this.cancelHintPress();
    this.hintHistory?.close();
    const runtime = this.runtime;
    if (!runtime) return;

    if (this.overlay) {
      this.destroyNode(this.overlay);
      this.overlay = null;
    }
    this.knockCounters.clear();
    this.itemNotice?.clear();
    this.clearRevealOverlays();
    if (this.finishTimer !== null) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.routePuzzle?.cancel();
    this.pendingSubmit = null;
    this.finishStartedAtMs = null;
    this.successReported = false;
    this.pendingFormNodeId = null;
    runtime.reset();
    this.renderedSceneKey = null; // 逼 applyState 重新走一遍背景图
    this.pendingCodeNodeId = null;
    this.levelInputNodeId = null;
    this.detailPopup?.close();
    this.lastInputKey = ''; // 逼 applyInputSpec 重新配一遍输入控件
    this.numberPad?.reset();
    this.formPanel?.reset();
    this.applyState(runtime.getState());
  }
}
