/**
 * 关卡适配层 —— 把 LevelRuntime 的状态画到 Cocos 节点上。
 *
 * 这是关卡模块里唯一 import 'cc' 的文件，所以文件名必须以 View.ts 结尾：
 * tests/tsconfig.json 靠一条 `exclude: **\/*View.ts` 把它挡在单测的类型检查之外，
 * 否则 Node 解析不到 'cc'，npm run typecheck 会直接报 TS2307 挂掉。
 * 它的类型检查走单独的 tests/tsconfig.view.json（npm run typecheck:view）。
 *
 * 分工边界：
 *   LevelRuntime 只算不画（能在 Node 里跑单测），本文件只画不算。
 *   任何需要判断胜负、扣次数、累计用时的逻辑都不许写在这里 —— 写在这里就等于
 *   绕过了单测覆盖，而且是真机上才暴露。
 *
 * 坐标口径见 common/Coord.ts：配置里的 rect 是原图左上原点，本文件负责换算。
 * 热点的换算用 mapRectIntoBox，一次性把 contain 留边也加进去。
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
  LevelEvents,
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

/**
 * A/B 出图之前用的兜底原图尺寸。
 *
 * 真实关卡里这个值取自 SpriteFrame.originalSize，所以美术按什么比例出图都行；
 * 但占位阶段没有图，热点又必须有东西可依，就先钉一个基准跑通交互。
 * 1280x720 与 9/22 推荐的画布基准一致，A/B 之后按这个比例出图不会返工。
 */
const FALLBACK_ORIGINAL_SIZE: Size = { width: 1280, height: 720 };
/** 通关后漫画卡正反面各停多久（秒）。配置的 `finishCard.holdSec` 可以覆盖 */
const DEFAULT_FINISH_CARD_HOLD_SEC = 1.2;
/** 成功后局部揭示的默认淡入时长（秒）。配置的 `revealOverlay.fadeSec` 可以覆盖 */
const DEFAULT_REVEAL_FADE_SEC = 0.5;

/**
 * 背景图最多同时在缓存里留几张，多出来的释放掉。
 *
 * **为什么要管这个**：解码后的图占的内存是 `宽 × 高 × 4 字节` —— 一张
 * 1536×864 的背景就是 **5.1MB**，第 2 关一个视角有 7 张（3 个岔路 × 左右 +
 * 终点），走一遍全留着就是 **36MB**，两个视角加特写能到 60MB+。而微信小游戏
 * 可用内存就 200~300MB 量级 —— 实测真机直接「运行内存不够」被杀掉（黑屏、
 * 闪退）。**注意这跟文件体积无关，压 JPEG 一个字节都不省。**
 *
 * 留 3 张是因为：A↔B 来回切、以及「走进岔路再退回来」命中的都是最近一两张，
 * 这两种操作必须即时。只有连走 4 个不同画面才会丢最老的那张，丢的那张再进去
 * 时重新解码一次（几十毫秒，玩家几乎看不出来）。
 *
 * **只对背景这么干** —— 道具图标、特写图走别的 key，不参与淘汰，免得把背包里
 * 正显示着的图标释放掉。
 */
const BACKDROP_CACHE_LIMIT = 3;
/** 手工包装的 SpriteFrame 没有导入依赖记录，需要单独释放生成的纹理。 */
const wrappedFrameSources = new WeakMap<SpriteFrame, ImageAsset>();

/**
 * 下一帧再释放图片。
 *
 * `destroy()` 是**帧末才生效**的：在 `onDestroy` 里立刻释放，当帧精灵可能还
 * 引用着它。推到下一帧（`setTimeout(0)`）让节点先真正销毁掉再放。
 * 释放失败只记日志 —— 清理内存不该把游戏弄崩。
 */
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

/**
 * 底部对话框的尺寸。
 *
 * 正文保持固定字号和行距，约显示四行；长内容上下拖动阅读，不缩小字号。
 * 宽度给右侧的重玩、退出按钮留位，超过视口时显示拖动提示。
 */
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
 * 左上角那一列：第一行是「会变的数字」（倒计时 / 剩余次数），第二行才是提示按钮。
 * 这两个数决定两行之间的间距 —— 数字那行按 22 号字量，留一点余量给「⏱ 2:59」这种长串。
 */
const STATUS_LINE_H = 32;
const STATUS_GAP = 6;

/** 右上角那个圆形「切换视角」按钮的直径 */
const SWITCH_BUTTON_SIZE = 96;
/** 与微信右上角胶囊轻微重叠，保持角落布局紧凑。 */
const SWITCH_BUTTON_TOP_OFFSET = 40;

/** 左下角那个圆形「背包」按钮的直径。比切视角小一点 —— 它更靠边角 */
const BAG_BUTTON_SIZE = 84;

@ccclass('LevelView')
export class LevelView extends Component {
  private trainView: TrainView | null = null;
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

  /**
   * 把每个热点的 rect 画成半透明框并标出 nodeId，A/B 量坐标时打开。
   *
   * **没有美术图时会自动打开**（见 hasBackdrop）：那种情况下热点是全隐形的，
   * 不画出来玩家只能瞎点。图进了 resources/ 就自动恢复成这个开关说了算。
   */
  @property({ tooltip: '把每个热点的 rect 画成半透明框并标出 nodeId，A/B 量坐标时打开' })
  debugHotspots = false;

  /** duo 模式下视角由服务端指派，客户端不能切；原型阶段先只跑单人 */
  playMode: PlayMode = 'solo';
  initialView: ViewId = 'A';
  roomCode = '';
  runId = '';
  /** 双人模式的统一服务端开局时间。 */
  startedAtMs = 0;
  autoHintsEnabled = true;

  /**
   * 从云端存档恢复（C 的 `save.load`）：用时 + 局内快照。
   *
   * **和 `startedAtMs` 二选一，这个优先** —— `startedAtMs` 是从「保存时的
   * elapsedSec」反推出来的，会把退出到回来的那段时间也算进去；存档接口给的是
   * 确定的已用秒数，恢复必须直接用它。E 接入 `save.load` 后传这个。
   */
  resume: { elapsedSec: number; progress?: LevelProgressSnapshot } | null = null;

  /**
   * 之前已经发现过的彩蛋 id（E 的图鉴）。只影响 `review.eggs.found` 的累计数，
   * 新一局的场景表现独立初始化。
   */
  knownEggIds: string[] = [];

  /**
   * 发现一枚彩蛋的瞬间（不等通关）。外层接成 `library.add` 就能做到
   * 「中途退出也不丢发现记录」。
   */
  onEggFound: ((egg: EggFound) => void) | null = null;

  /**
   * 关卡有结果时回调一次（通关和失败都会调），参数就是 `getReview()`。
   *
   * 给外层（E 的地图页）接结算用 —— 外面拿它点亮地图节点、切结算页。
   * **失败也会来这一趟**，调用方自己看 `review.status` 分辨。
   *
   * 为什么是属性而不是 Emitter：Emitter 得两边共享同一个实例，而 runtime 是
   * LevelView 自己建的，外层拿不到。挂载方本来就是运行时才决定的，属性最直接。
   *
   * 注意：这个回调是在 runtime 的事件派发**当中**被调用的（见 notifyFinish），
   * 里面不要就地销毁关卡节点 —— 派发还没结束，销毁要排到下一帧（LevelMountView 就是这么做的）。
   */
  onFinish: ((review: LevelReview) => void) | null = null;
  onScore: ((review: LevelReview) => void) | null = null;
  private pendingSubmit: Promise<void> | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  private finishStartedAtMs: number | null = null;
  /**
   * 本局是否已经上报过「操作通关」。
   *
   * 双人两端都会报（见 `onLevelSuccess`），这一端只报一次就够；
   * 单人「重开」是一局新的，由 `onRestartClick()` 复位。
   */
  private successReported = false;

  /**
   * **队友中途退出了关卡**（他在双人关卡里点「退出」并确认了）。
   *
   * 挂载方接成「提示一句 + 一起回房间页」。**只在自己还在玩的时候才会回调** ——
   * 已经通关/失败的不该被对面拆关卡顺手拽走（那条走结算）。
   */
  onPeerLeft: (() => void) | null = null;

  /**
   * 告诉队友「我退出这一关了」。**必须在拆关卡之前调**（拆了 sync 就没了）。
   *
   * 只有「还没打完就退出」才通知 —— 通关之后拆关卡也走这条路，但那不该把
   * 还在结算页的队友拽回来。
   */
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
  /** 对话框里带遮罩的视口 + 可拖动的内容节点，两者配合做「长说明上下滑」 */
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
   * 左下角的「返回」。**只在当前场景配了 backScene 时才出现**（第 2 关的左右岔路图）。
   * 位置是界面定的固定按钮 —— 不占原图坐标，A/B 不用为它量位置。
   */
  private backButton: Node | null = null;
  /** 左下角那个圆形「背包」按钮。点它开/关背包面板 */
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
  /**
   * nodeId → 特写图的资源 key。
   *
   * 在 mount 时一次收好：`applyState` 每秒都可能来，不该每次都去两个视角的
   * hotspot 数组里翻一遍。
   */
  private detailKeys = new Map<string, string>();
  /**
   * 本关的「完结图」—— 操作通关热点（`completes: true`）或答题通关的提交热点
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
  /** 挑的是背包里的道具，还是现场摆着的几个选项 —— 决定挑完调哪个方法 */
  private pendingUseKind: 'item' | 'choice' = 'item';
  /** 正在输密码的那台装置。一关可以有多个密码门，所以记的是「哪一台」而不是「是不是在输密码」 */
  private pendingCodeNodeId: string | null = null;
  /**
   * 打开「关卡自己的输入面板」的那个热点。
   *
   * 面板**默认关着** —— 常驻会挡住大半个场景（第 5 关那个 6 项表单尤其明显），
   * 玩家看不清该点哪儿。点这个热点才弹出来。null 表示没开。
   */
  private levelInputNodeId: string | null = null;
  private pendingFormNodeId: string | null = null;
  /** 上次从运行时拿到的输入规格，refreshInputVisibility 要用 */
  private currentSpec: InputSpec | null = null;

  /**
   * 上次配给数字键盘的输入规格。
   *
   * 必须记下来：state:changed 每秒都可能来（倒计时、答错惩罚），
   * 每次都无脑 applySpec 会把玩家刚输的数字清空 —— 输到一半全没了。
   * 只在规格真的变了（换关、重开）时才重新配置。
   */
  private lastInputKey = '';

  /**
   * 这一关加载过的图。失败不写入缓存，恢复网络后重开特写、切视角或点击背景可重新加载。
   *
   * ⚠️ **它占的是解码后的内存**（宽×高×4），不是文件体积。所以背景那一类要走
   * `touchBackdrop` 淘汰（见 BACKDROP_CACHE_LIMIT），卸载时整个清掉
   * （见 onDestroy）—— 不清的话玩几关就会把微信小游戏的内存顶爆。
   */
  private frameCache = new Map<string, SpriteFrame | null>();
  private frameLoads = new Map<string, Array<(frame: SpriteFrame | null) => void>>();
  private disposed = false;
  /** 最近用过的背景 key，最新的在末尾。超上限就从前面释放（见 BACKDROP_CACHE_LIMIT） */
  private backdropOrder: string[] = [];
  /**
   * **精灵此刻真正在显示的那张背景**。
   *
   * 换画面是异步的（新图还在解码时，`bgSprite` 显示的还是上一张），所以连着
   * 快切几次的话，那一张可能已经被挤出上限了。淘汰时必须把它钉住 ——
   * 放掉正在显示的图 = 精灵引用一张不存在的纹理 = 崩。
   */
  private displayedBackdropKey: string | null = null;

  /**
   * 已经画出来的「视角:场景」，用来判断背景要不要重画。
   *
   * 记的是**场景**而不是视角：第 2 关的 A 视角有 7 张图，视角没变、场景变了
   * 一样得换背景。单场景视角的场景段是空串，等价于以前的「记视角」。
   */
  private renderedSceneKey: string | null = null;
  /** 背景实际完成切换的场景；与正在请求的 renderedSceneKey 分开记录。 */
  private displayedSceneKey: string | null = null;

  /**
   * 当前视角有没有真的美术图。
   *
   * 没有图时热点是**完全隐形**的（只挂透明命中框，什么都不画）—— 玩家看到一块
   * 占位底色、不知道该点哪儿，看起来就是「关卡坏了」。所以这种时候无论如何都把
   * 调试框画上（见 paintHotspot）。A/B 的图进了 resources/ 之后自动消失，
   * 不用谁记得回来改开关。
   */
  private hasBackdrop = false;

  /**
   * 云接口。**在浏览器预览 / 离线时是 null** —— 那种情况下游戏照样能玩，
   * 只是不落库。云开发要 E 的 `wx.cloud.init` 跑过才可用。
   *
   * 严格说这类 IO 该单独一层（适配层只该画）；暂时放这里是因为它已经在管
   * `resources.load` 这类外部世界的事。要做双人实时同步时再抽出去。
   */
  private cloud: CloudApi | null = null;

  /**
   * 双人同步。**只有 `playMode === 'duo'` 且拿到房间码时才建**，其余情况是 null。
   *
   * 单人模式下它一直是 null —— 运行时照常发 `sync:out`，没人订阅，等于空转，
   * 行为和加同步之前完全一样（老关卡、单机调试都不受影响）。
   */
  private sync: LevelSync | null = null;

  start(): void {
    this.levelAudio = new LevelAudioView(this.node, () => this.sfxEnabled);
    void this.levelAudio.prepare('C01');void this.levelAudio.prepare('C02');void this.levelAudio.prepare('C05');
    this.buildShell();
    const invoker = createWechatCloudInvoker();
    this.cloud = invoker ? new CloudApi(invoker) : null;
    this.loadConfig();
  }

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
    const train = this.runtime?.getTrainModel();
    if (train && this.runtime) this.trainView?.render(train, this.runtime.getCurrentView(), this.runtime.canInteract());
    if (this.itemNotice?.remainingSec()) this.itemNotice.update(dt, this.box.width, this.box.height, this.insets());
    this.refreshGuideTutorial();
  }

  onDestroy(): void {
    // 异步资源回调可能晚于节点析构返回；此后不能再访问已被 Cocos 清空的字段。
    this.disposed = true;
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
    // 「运行内存不够」被系统杀掉（黑屏 / 闪退）。见 BACKDROP_CACHE_LIMIT 的注释。
    this.releaseAllFrames();
  }

  /**
   * 当前这一关的结算回顾（`LevelRuntime.getReview()` 的转发）。
   * 配置还没加载完时返回 null —— 外层（LevelMountView）拿它处理「中途退出」。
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
    // 不把热点挂在背景节点下面，是为了让热点位置只依赖「屏幕」这一个参考系：
    // 背景换图、留边变化都不会连带把热点带偏。
    this.boardLayer = uiNode('board', this.node, this.box.width, this.box.height, 0, 0);
    this.boardLayer.setPosition(-this.box.width / 2, -this.box.height / 2, 0);

    // 铺一层「点空白」的接听层，**必须是 board 的第一个子节点**（热点是后面才建的，
    // 所以永远盖在它上面）。
    //
    // 作用是：点在没有热点的地方 → 把对话框收起来。不收的话，上一句反馈（比如
    // 「磁吸杆吸住磁扣…」）会一直挂在屏幕上，玩家点了别处也散不掉。
    //
    // 为什么这样不会误伤热点：Cocos 的触摸只派发给**最上面那个注册了监听的节点**，
    // 热点盖在上面就轮不到这一层。HUD（提示/重玩/切视角/对话框）和输入面板都是
    // 后建的兄弟节点，也都在它上面。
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
      this.runtime.on('level:success', ({ source }) => this.onLevelSuccess(source)),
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

  private onLevelSuccess(source: LevelEvents['level:success']['source']): void {
    if(this.runtime?.getCurrentView()===this.finishSoundView())this.levelSound?.success();
    this.flash('通了！', COLOR.success);
    const closingStory = this.guideStory?.start('closing') ?? false;
    if (closingStory) this.runtime?.say(this.guideStory!.text);
    else if (this.levelId !== 'L07' || !this.routePuzzle) this.presentFinishMedia();
    // 答题关在提交答案时已上报。
    //
    // 操作通关**两端都要上报**（2026-11-22 按 E 的真机反馈改）。以前只让「实际完成
    // 操作的一端」报，理由是一份结算就够；但恢复进度后如果对面先完成，本机是
    // `source === 'remote'`、一条都报不出去 —— 只要对面那条请求没落到服务端
    // （超时 / 断网 / 切后台），这一局的 cleared、双人榜和搭档档案就全空了。
    //
    // 重复提交不会双写：C 的 `claimRun` 按 `room.startedAt` 抢首结算权，
    // 后到的那条只做幂等返回。两端的 `elapsedSec` 也一致 —— 远端 result 里带着
    // 通关那一端的用时，`applyRemoteResult` 会先把它写进本地再 `succeed()`。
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
    // 通关收尾画面。**要在这里弹，不能在点击那支弹**：双人时对面是收到
    // result 事件后自己 succeed 的，那条路不经过 onHotspotClick，
    // 只有这里单人和双人才都会走到。
    //
    // 顺序：场景完结图（finishHoldSec）→ 卡片正面 → 卡片背面。
    // 每一步都有自己的停留时间，总时长与 `finishTotalHoldSec()` 必须一致 ——
    // 挂载层按那个数决定什么时候拆关卡。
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
      // 换了画面：把上一个画面的对话框收起来。那句话是**那边**看到的反馈，
      // 换过来还挂在屏幕上，玩家会以为新画面也有这条线索。
      // **只清换画面这一支** —— 「结束后」那支不能清，结算前的「通了！」flash
      // 就是在那之后写进对话框的，一起清会把它抹掉。
      // 但「动画淡完再切」那一支运行时**保留**了 lastLine（那句话说的就是新场景，
      // 第 3 关紫外线），这里不能再把它清掉。
      if (viewChanged && !state.lastLine) this.setDialogText('');
    }

    this.applyInputSpec(state);
    // 库存/选中变了就把背包面板重画一遍（面板关着时它自己会跳过）
    this.refreshInventoryPanel();

    if (state.train) {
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

  /**
   * 把一次提交报给服务端。
   *
   * **失败只记日志，绝不拦玩家** —— 离线、没 init、云函数挂了，游戏都得能玩完。
   * 服务的判定是"落库"和"防改包"的事，不是"能不能玩"的事。
   */
  private reportSubmit(answer?: CloudAnswer): void {
    const runtime = this.runtime;
    // 失败后可能仍有输入回调到达，不能再向服务端提交答案或上报通关。
    if (!runtime || runtime.getStatus() === 'failed') return;
    const generation = runtime.getRunGeneration();
    this.fireAndForget(() => {
      const pending = this.cloud?.submit({
        levelId: this.levelId,
        ...(answer === undefined ? {} : { answer }),
        // 服务端拿不到背包，配了 requiredItems 的关要客户端如实上报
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

  /** 发一个不阻塞游玩的请求：失败了记一条日志就完 */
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

  /**
   * 把输入面板摆进「屏幕顶 → 对话框顶」这块空档，**放不下就整体缩一点**。
   *
   * 为什么不能只居中：设计分辨率是 Cocos 默认的 960×640，对话框占了底下 170，
   * 剩下的空间装不下所有面板 —— 第 5 关那个 6 项表单有 508 高，比空档还高，
   * 居中的结果就是**上面顶出屏幕、下面压住对话框**。
   *
   * 缩放而不是改面板内部尺寸：面板的高度是它自己的布局算出来的（按钮行数 × 行高），
   * 在关卡层改不了；整体缩一下最简单，也不会让面板内部的排版走样。
   * 缩到 0.7 左右按钮还有 40 多像素高，点得动。
   */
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

  /**
   * 输入面板的显隐统一在这里决定。
   *
   * **默认全关着**：面板常驻会挡住大半个场景，玩家看不清该点哪儿。
   * 密码门优先 —— 它开着的时候，关卡自己的面板让位。
   */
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
        // 罚站期间提交（键盘还没关）—— 明说还剩几秒，不然玩家以为键盘坏了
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
   * 位数由运行时给（`digitCount`）—— 界面拿不到 code 本身，也不该拿。
   */
  private openCodeGate(nodeId: string, digitCount: number, prompt: string): void {
    this.closeUsePanel();
    this.pendingCodeNodeId = nodeId;
    this.numberPad?.applySpec({ kind: 'numberpad', digitCount, fields: [] }, true);
    // **必须自己刷一次可见性。**
    //
    // 光设 pendingCodeNodeId 不够：键盘节点是在 buildHud 里被置成 active=false 的，
    // 只有 refreshInputVisibility 会把它点亮。而这条路不会再等来一次 state:changed ——
    // 运行时的 click() 处理 use 热点时是提前 return 的（只报「可以输入了」，不广播状态），
    // tick() 又只在**显示的秒数变化**时才广播，可现在 10 关一个倒计时都没有。
    // 少了这一行，点密码门就是永远弹不出键盘。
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
    this.pendingUseKind = 'choice';
    this.usePanel?.open(prompt || '选哪个？', choices.map((choice) => ({ text: choice, key: choice })));
    if (this.usePanel) this.layoutInputPanel(this.usePanel.node);
  }

  private onUsePick(value: string): void {
    const runtime = this.runtime;
    const nodeId = this.pendingUseNodeId;
    const kind = this.pendingUseKind;
    this.closeUsePanel();
    if (!runtime || !nodeId) return;

    // 挑错时运行时已经把 rejectText 写进 lastLine 了，这里不再补一句。
    // 只有它不吭声的几种情况才需要界面出声
    const result = kind === 'choice' ? runtime.useChoice(nodeId, value) : runtime.useItem(nodeId, value);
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

  /**
   * 弹某个热点的特写图。
   *
   * 两处触发（见 LevelTypes 里 detailKey 的注释）：
   * - `inspect` 点击时 —— 在 onHotspotClick 里
   * - `use` **操作成功后** —— 在 onUsePick / 密码门那支里
   * 所以这个方法只负责「有就弹」，不管时机。没配就什么都不做。
   */
  private openDetail(nodeId: string, force = false): void {
    if (nodeId === 'hs_a_fragment_02' && this.routePuzzle) {
      this.openRoutePuzzle();
      return;
    }
    const hotspot = this.hotspotConfigs.get(nodeId);
    if (hotspot?.detailOnDoubleTap && !force) return;
    // 盖章这类「有动作」的特写走专门的表现，不再直接弹静态图
    if (hotspot?.stampAnimation) {
      // 本地成功时 hotspot:used 已经先播了，这里只兜底，别重播
      if (!this.stampAnimNode) this.playStampAnimation(hotspot.stampAnimation);
      return;
    }
    const key = this.detailKeys.get(nodeId);
    if (key) {
      this.detailPopup?.open(key,hotspot?.detailAnimation,hotspot?.detailRect,()=>{const play=this.detailSounds.get(nodeId);this.detailSounds.delete(nodeId);play?.();this.levelSound?.inspect(nodeId);});
    }
  }

  /**
   * 盖章动画：印章从上方压下来 → 停一下 → 回弹，**盖完再弹出已盖章的领奖券**，
   * 不会停在盖章结束那一帧。
   *
   * 两种舞台：
   * - 不配 `stageKey`：直接盖在**当前场景**上（第 1 关就是桌上的领奖券）；
   * - 配了 `stageKey`：把那张特写铺在屏幕中间当舞台。
   *
   * 这是第一版，用现成的 `L01_blue`（背包印章图标）和 `L01_ticket_v2`（已盖章券），
   * 不依赖 B 新交素材。
   */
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

  /**
   * 某个 use 热点操作成功。**本地和远端都走这里** —— 双人时对面做的操作
   * 也要在这边播一次，否则只有动手的人看得到动画。
   *
   * 只播一次：`revealOverlayNodes` 按 nodeId 去重，限时关卡的 `state:changed`
   * 每秒来一次也不会重播。
   */
  private onHotspotUsed(event: HotspotUsedEvent): void {
    if(event.viewId!==this.runtime?.getCurrentView())return;
    const animatingStamp=event.viewId===this.runtime?.getCurrentView()&&!!this.hotspotConfigs.get(event.nodeId)?.stampAnimation;
    const soundHotspot=this.hotspotConfigs.get(event.nodeId);
    const generation=this.runtime?.getRunGeneration();
    const playSound=()=>{if(this.runtime?.getCurrentView()===event.viewId&&this.runtime?.getRunGeneration()===generation)this.levelSound?.used(event.nodeId,event.produced,this.runtime?.getInventory().map(item=>item.itemId)??[],animatingStamp);};
    if(soundHotspot?.detailKey&&!soundHotspot.completes&&!soundHotspot.stampAnimation&&!soundHotspot.detailOnDoubleTap
      &&event.viewId===this.runtime?.getCurrentView()&&(!soundHotspot.scene||soundHotspot.scene===this.runtime?.getCurrentScene())&&this.runtime?.getStatus()==='playing')this.detailSounds.set(event.nodeId,playSound);
    else playSound();
    // 双人时对面视角的操作也会同步过来；那台装置不在我这张图上，不该在我这里播
    if (event.viewId !== this.runtime?.getCurrentView()) return;
    const hotspot = this.hotspotConfigs.get(event.nodeId);
    if (hotspot?.scene && hotspot.scene !== this.runtime?.getCurrentScene()) return;
    // 盖章动画：本地和远端都在这里播；本地点完还会走一次 openDetail，那里会去重
    if (hotspot?.stampAnimation && !this.stampAnimNode) {
      this.playStampAnimation(hotspot.stampAnimation);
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
          // 淡入期间玩家切了视角的话，这次切换已经过期（别把另一个视角也切走）
          if (this.runtime === runtime && runtime?.getCurrentView() === event.viewId
            && (!hotspot?.scene || runtime.getCurrentScene() === hotspot.scene)) {
            runtime?.goToScene(targetScene, true, false);
          }
        }
      : undefined);
  }

  /**
   * 按状态把「已经完成的揭示」补齐。
   *
   * 两个用途：① 进关卡 / 读档 / 切回场景时，已完成的区域直接清晰显示，**不重播**；
   * ② 万一成功事件漏了，这里也能补上（去重过，不会和事件那支重复）。
   *
   * `animate=false` 就是「直接显示最终画面」。
   */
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

  /**
   * 按状态把「已经发现的彩蛋叠图」补齐。
   *
   * 点灯这类效果发现后要一直亮着：换场景再回来、读档恢复都直接显示最终态，
   * 不重播淡入。
   */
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

  /**
   * 连点彩蛋（GUIDE 窗户）。返回 true = 这次点击已经被彩蛋吃掉，不要再走运行时热点。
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

  /**
   * 场景叠图通用实现。两种 `rect` 用法见 `RevealOverlayConfig.mode`：
   * - `patch`：素材是整张场景图，Mask 只露 rect 一块（第 2 关新地图）
   * - `sprite`：素材是局部小图，直接摆进 rect（第 2 关路灯）
   * 不给 rect 就是整屏叠图。
   */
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
        // 图没到也别把玩家卡在这一帧：直接走完「淡完后要做的事」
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
        // A revealed form continues the same interaction without another scene click.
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

  private renderView(state: LevelViewModel): void {
    const config = this.config;
    if (!config) return;
    if (config.mechanic === 'campusTrain' && state.train) {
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

    // 背景图由运行时按「当前场景」算好放在 state.assetKey 里，界面不自己去翻配置
    const assetKey = state.assetKey;
    const sceneKey = this.sceneKeyOf(state);

    // 先把它记成「最近用过的背景」，顺手把更老的释放掉（内存，见 BACKDROP_CACHE_LIMIT）
    this.touchBackdrop(assetKey);

    if (!this.bgSprite?.spriteFrame && this.bgNode) {
      this.drawPlaceholder(this.bgNode, fitContain(this.originalSize, this.box), assetKey, true);
    }
    this.loadFrame(assetKey, (frame) => {
      // 换图是异步的。加载期间玩家又换了一次画面（切视角或走岔路）的话，
      // 这次回调已经过期 —— 照画下去会把背景换成上一张图。
      // 缓存命中时不会发生（同步回调），只在第一次加载某张图时才会露出来
      if (this.renderedSceneKey !== sceneKey) return;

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

  /**
   * 把这张背景记成「最近用过的」，超出上限的旧背景立刻释放。
   *
   * **只对背景调用** —— 道具图标和特写图走的是别的 key，不参与淘汰，
   * 免得把背包里正显示着的图标放掉。当前这张永远在 `backdropOrder` 末尾，
   * 所以不可能被淘汰到。
   */
  private touchBackdrop(assetKey: string): void {
    // 把「此刻精灵正在显示的那张」钉住 —— 新图还在异步解码时，显示的还是它
    const keep = this.displayedBackdropKey ? [this.displayedBackdropKey] : [];
    const { order, evicted } = touchRecent(this.backdropOrder, assetKey, BACKDROP_CACHE_LIMIT, keep);
    this.backdropOrder = order;
    for (const stale of evicted) this.dropCachedFrame(stale);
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
    releaseFramesLater(frames);
  }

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
      for (const callback of callbacks) callback(frame);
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
    // Screen controls must remain above scene rectangles created later or on re-entry.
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
    // A placed card without delivered front art still has a stable, readable slot.
    // Do not substitute its back or another card's illustration.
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

  /**
   * 屏幕安全区（刘海 / 状态栏 / home 指示条）。
   *
   * HUD 一律按它往里让 —— 横屏手机上，贴着屏幕最上沿的控件会压在状态栏里看不见、
   * 最下沿的会跟 home 指示条抢，这是「关卡不适配」的主要来源。
   */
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
   * 界面骨架。
   *
   * 布局是「一框 + 四角」，没有横贯屏幕的栏：
   *
   * ```
   * ┌──────────────────────────────────────┐
   * │ ⏱ 1:23                     ╭───╮    │ ← 左上第一行：会变的数字（无底色）
   * │ 提示                        │切换│    │ ← 左上第二行：提示按钮
   * │                            │视角│    │ ← 右上：圆形切视角
   * │            （场景图）                  │
   * │                                      │
   * │   ╭──────────────────────────╮       │
   * │   │  磁吸杆吸住磁扣，海报翻起来…  │       │ ← 底部：对话框
   * │   ╰──────────────────────────╯ 重玩   │ ← 右下：重玩在「退出」上面
   * │                                 退出   │
   * └──────────────────────────────────────┘
   * ```
   *
   * 左上角是**上下两行**（2026-10-07 试玩要求）：数字在上、提示在下。
   * 原来是并排的（数字挤在提示右边），倒计时一上线，玩家第一眼该看到的就是剩余时间，
   * 所以把它提到最上面一行、提示往下让。
   *
   * **对话框平时是藏着的**，只有点到东西（有反馈文字）才出现 —— 见 setDialogText。
   *
   * 原来那条顶部灰栏删掉了：它把「关卡名 / 倒计时 / 剩余次数 / 视角」全挤在一条上，
   * 而其中一半是没有意义的 —— 10 关没有一个配了倒计时，而「剩余 N 次」对
   * **操作通关**的关更是误导（那种关没有可答错的提交，次数永远是满的）。
   * 现在只把**真会变、且玩家必须看到**的两个数留在左上角：限时关的倒计时、
   * 有答案的关的剩余次数。视角不显示 —— 玩家看画面就知道自己在哪个视角。
   */
  private buildHud(): void {
    const inset = this.insets();
    const w = this.box.width;
    const h = this.box.height;

    // 左上角竖着两行：**数字在上、提示按钮在下**（2026-10-07 试玩要求）。
    // 两者左边缘对齐（leftX），看起来是一列
    const leftX = -w / 2 + inset.left + CORNER_MARGIN;
    const topY = h / 2 - inset.top - CORNER_MARGIN;

    // 会变的数字（倒计时 / 剩余次数 / 罚站），无底色。没数字时整个隐藏（见 refreshHud）。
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

    // 反馈文字放在一个**带遮罩的视口**里，可以上下拖 —— 说明太长就滑着看。
    //
    // 结构：dialog（圆角面板）→ viewport（Mask 裁切）→ content（拖它就是在滚）→ 文字。
    //
    // 为什么手写拖动、不用 ScrollView：ScrollView 对节点结构有要求（view / content
    // 的名字和层级），从代码里搭就得赌它的内部约定，而我没法在这里验。
    // 这点滚动自己写只要十几行，行为完全可控。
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

    // 右下角：「重玩」。**要在「退出」上面** —— 退出是挂载层放的（同一套角落算法，
    // 它占 slot 0，这里占 slot 1），两个文件用同一个 cornerY 算，位置才对得上。
    //
    // **双人不出这颗按钮**（2026-10-14 定）：双人的「重开」要两个人一起从头来，
    // 意味着同步重置道具/场景/计时，再给流水划一条新的轮次边界 —— 牵扯太多，
    // 而「退出回房间页、由房主重新开局」本来就是一条稳的路。所以双人关卡里
    // **唯一的出口就是挂载层那颗「退出」**（它接成回房间页）。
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

  /**
   * 开/关背包面板。
   *
   * 收起时**不清选中态** —— 玩家可能是想「先关掉面板看看场景，再决定要不要用」。
   * 选中了什么，面板里会高亮那格，再打开一眼就看得到。
   */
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
    // L06 owns assembling ①②. L07 inherits that base and only adds ③.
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

  /**
   * 按当前库存重画背包面板，并把它摆在左下角、**不顶到「提示」按钮**。
   *
   * 上限是算出来的：从「提示按钮的下沿」到底部那颗背包圆钮的上沿，
   * 中间能放下多少。格子比这还多就变成可滑动的（见 InventoryPanelView）。
   */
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
    // 罚站倒计时**和 puzzle 无关**：第 1 关的工具盒也会罚站（hotspot.wrongCooldownSec），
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
  }

  /**
   * 往对话框写一句话；空串把整个对话框收起来。
   *
   * **对话框只在点到东西之后才出现** —— 玩家什么都没点的时候，屏幕上不该挂着一个空框。
   * 所以所有写文字的地方（运行时推来的 line:shown、界面的 flash）都走这里，
   * 由它统一决定显隐。
   */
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
   * 估一段文字排完有多高。
   *
   * **为什么要估、不让 Label 自己算**：`Overflow.RESIZE_HEIGHT` 是**渲染时**才更新
   * 节点高度的 —— 设完 `string` 当场读到的还是旧值，而滚动范围必须立刻知道（不然
   * 换一句新的话，上一次的滚动位置还在，玩家会看到半截空白）。
   *
   * 估法：汉字按「一个字宽 = 一个字号」算，显式换行也算一行，最后**多估半行** ——
   * 底部多留一点空白无害，少估了最后一行会被遮罩裁掉。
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
    if ((this.levelId === 'GUIDE' || this.levelId === 'L08' || this.levelId === 'L09') && this.dialogDragDistance + Math.abs(deltaY) < 8) {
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

  /**
   * 销毁节点必须先 removeFromParent 再 destroy。
   *
   * destroy() 是帧末才真正生效的，只调它的话节点在当帧仍然是父节点的子节点，
   * getChildByName 照样查得到 —— 紧接着用同名建新节点，就会叠出第二个，
   * 而且之后查到的永远是那个正在死的旧节点。
   */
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

    // 连点彩蛋先吃掉点击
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
      // inspect 热点：文字已经由运行时的 showLine 写进线索栏了，
      // 界面这边只负责把特写图弹出来（配了才弹）。
      // pickup 也一样 —— 第 2 关的碎片点一下既进背包、也弹放大的碎片图。
      // used 是同一条路：道具门用成功后也弹（海报翻开那种）
      // 这一击把本关打完了的话就别在这儿弹 —— 完结图由 level:success 那支统一弹
      // （见那里的注释），这里再弹一次就是同一张图 load 两遍。
      // 判据是「点完之后还在玩」：status 一变就说明这一击出结果了
      if (
        (result.effect === 'inspected' || result.effect === 'picked' || result.effect === 'used') &&
        runtime.getStatus() === 'playing'
      ) {
        this.openDetail(nodeId);
        if (result.effect === 'used' || result.effect === 'picked') this.openFollowup(nodeId);
      }
      // 点提交热点**直接判**的关（puzzle.input 不写 / 'none'）：答案就是背包顺序。
      // 这条路以前没上报 —— 本地判了、服务端不知道，通关记录和次数都不会落库。
      // 必须把**同一份候选**报上去（运行时本地判题用的就是它），
      // 服务端判题要求 answer 必填，不传直接回 400。
      // 成功那一支不会重复报：level:success 里那句有 `!puzzle` 守卫。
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
        // 惩罚期里点装置/提交，要说清还要等多久 —— 只说「点不动」玩家会以为坏了。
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

  /**
   * 左下角「返回」：回到当前场景配的 backScene。
   *
   * 走的是运行时的 `goToScene`（和点岔路同一套），所以「返回」本身不会留下
   * 任何痕迹 —— 不消耗道具、不计次数、状态机不知道玩家是点哪条路来的。
   */
  private onBackClick(): void {
    const runtime = this.runtime;
    const back = runtime?.getState().backSceneId;
    if (!runtime || !back) return;
    runtime.goToScene(back);
  }

  private onSwitchViewClick(): void {
    if (this.guideStory?.active) return;
    const runtime = this.runtime;
    if (!runtime) return;
    const from = runtime.getCurrentView();
    const to = from === 'A' ? 'B' : 'A';
    if (runtime.switchView(to)) this.guideTutorial?.recordViewSwitch(from, to);
    this.refreshGuideTutorial();
  }

  /**
   * 「重开」。**单人专用** —— 双人不出角上这颗、也不出失败层那颗（理由见 buildShell）。
   *
   * 单人就一份状态，本机 reset 就行。
   *
   * （历史：2026-10-12 双人曾走 `onLeaveLevel` 退出去回房间页；2026-10-14 改成
   * 双人干脆不出重玩按钮、只留退出，这条出口就整个删掉了。）
   */
  private onRestartClick(): void {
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
