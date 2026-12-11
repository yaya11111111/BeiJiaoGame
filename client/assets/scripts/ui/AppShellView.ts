import {
  _decorator,
  assetManager,
  AudioClip,
  AudioSource,
  Color,
  Component,
  EditBox,
  EventMouse,
  EventTouch,
  Graphics,
  ImageAsset,
  Label,
  Mask,
  Node,
  ResolutionPolicy,
  resources,
  Sprite,
  SpriteFrame,
  Texture2D,
  UITransform,
  Vec3,
  view,
} from 'cc';
import { LEVEL_ORDER } from '../common/LevelConfig';
import {
  AppState,
  CollectionEntry,
  CampusGateView,
  completeMapAchievement,
  applyPlayerLibrary,
  applyPlayerStats,
  MapAnchor,
  MAP_NODES,
  MINI_PROGRAM_CONFIG,
  MapNodeView,
  completeLevelFromReview,
  createInitialAppState,
  formatTime,
  getMapNodes,
  getMapRegions,
  getCampusGates,
  getSelectedMapNode,
  leaveRoom,
  applyCloudLevelList,
  navigateTo,
  recordFailure,
  roomPresentationChanged,
  roomSnapshotToState,
  selectMapNode,
  selectMode,
  signinAsProfile,
  startSelectedLevel,
  toggleSetting,
  UserSettings,
} from './AppState';
import {
  buildFeedbackContext,
  buildFeedbackPayload,
  createFeedbackLocalId,
  FeedbackCategory,
  FEEDBACK_CATEGORIES,
  FeedbackContext,
  FeedbackReceipt,
  feedbackContextSummary,
  feedbackCategoryLabel,
  formatFeedbackTime,
  loadFeedbackHistory,
  pushFeedbackReceipt,
  saveFeedbackHistory,
  validateFeedbackContent,
} from './Feedback';
import {
  clearDuoSession,
  DuoSessionSnapshot,
  formatSessionElapsed,
  formatSessionSavedAt,
  isDuoSessionForRoom,
  loadDuoSession,
  saveDuoSession,
} from './DuoSession';
import { createKeyValueStore, KeyValueStore } from './LocalStore';
import {
  loadPlayerLibrary,
  libraryFromUnknown,
  mergePlayerLibraries,
  recordEggDiscovery,
  PlayerLibrary,
  savePlayerLibrary,
} from './PlayerLibrary';
import { buildLevelRecordRows, buildRecordsSummary, formatTotalTime } from './Records';
import {
  demoPartners,
  demoRanking,
  defaultRankingLevel,
  normalizePartners,
  normalizeRankingBoard,
  PartnerEntry,
  partnerBestTime,
  partnerSummary,
  rankLabel,
  RankingEntry,
  RankingMine,
  RankingMode,
  RankingTab,
  RANKING_LEVEL_IDS,
} from './Ranking';
import {
  CAMPUS_MAP,
  CAMPUS_MAP_REGIONS,
  CampusMapRegionSpec,
  coloredMapRegions,
  MapRect,
  mapNodePoint,
} from './MapLayout';
import { loadUiSettings, saveUiSettings } from './SettingsStore';
import { IntroVideoView, introVideoCache } from './IntroVideoView';
import { mountLevel, mountedLevelId } from '../level/LevelMountView';
import type { LevelReview } from '../level/LevelRuntime';
import {
  chooseAndUploadWechatImage,
  chooseCompressedWechatImage,
  uploadWechatCloudFile,
  initWechatCloud,
  resolveAvatarUrls,
  resolveWechatImageUrl,
  requireWechatPrivacy,
  previewWechatImage,
  wechatAvatarError,
} from './WechatCloud';
import { CloudApi, CloudError, type AdminFeedbackCategory, type AdminFeedbackItem, type AdminFeedbackStatus, type RoomSnapshot } from '../common/CloudApi';
import { createWechatCloudInvoker } from '../common/CloudInvoker';
import type { PlayMode } from '../common/LevelTypes';

const { ccclass } = _decorator;

// E 外层页面统一按横屏 16:9 基准绘制；微信小游戏实际显示尺寸变化时，
// 由 Canvas/UITransform 负责缩放，页面内部不切换为竖屏布局。
const W = 1280;
const H = 720;
const TOPBAR_H = 78;

interface MapFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface Rect extends Point {
  width: number;
  height: number;
}

type RoomExitDestination = 'mode' | 'home' | 'map' | 'levels' | 'collection' | 'records' | 'ranking' | 'partners' | 'settings';

/** 每关通关漫画卡（正面）在 levels bundle 里的资源 key；6—10 关美术尚未提供。 */
const COMIC_CARD_ASSETS: Record<string, string> = {
  L01: 'details/L01_card_2',
  L02: 'details/L02_card_2',
  L03: 'details/L03_card_2',
  L04: 'details/L04_card_2',
  L05: 'details/L05_card_2',
};

const MAP_EGG_STORE = 'bjg:map-achievements';
const MAP_EGG_TAP_TARGET = 3;

interface RotatedCampusPoints {
  southGate: Point;
  westGate: Point;
  eastGate: Point;
  northGate: Point;
  library: Point;
  siyuan: Point;
  fourthTeaching: Point;
  eighthTeaching: Point;
  lake: Point;
  forest: Point;
  eastBuilding: Point;
  northTeaching: Point;
  sports: Point;
  serviceCenter: Point;
  yifu: Point;
}

interface CampusBuildingSpec {
  anchor: MapAnchor;
  label: string;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  fill: Color;
  roof?: Color;
}

const C = {
  ink: new Color(31, 42, 51, 255),
  muted: new Color(111, 122, 131, 255),
  bg: new Color(244, 240, 231, 255),
  paper: new Color(255, 252, 246, 255),
  blue: new Color(127, 166, 181, 255),
  blueDeep: new Color(47, 93, 115, 255),
  mint: new Color(169, 205, 189, 255),
  coral: new Color(209, 121, 95, 255),
  yellow: new Color(217, 164, 65, 255),
  line: new Color(217, 208, 190, 255),
  lineSoft: new Color(232, 224, 208, 255),
  shadow: new Color(31, 42, 51, 20),
  topbar: new Color(255, 249, 238, 255),
  topbarText: new Color(31, 42, 51, 255),
  navMuted: new Color(119, 130, 136, 255),
  green: new Color(95, 147, 108, 255),
  locked: new Color(157, 163, 159, 255),
  white: Color.WHITE,
};

@ccclass('AppShellView')
export class AppShellView extends Component {
  private state: AppState = createInitialAppState();
  private root: Node | null = null;
  private placedBuildingRects: Rect[] = [];
  private placedLabelRects: Rect[] = [];
  private cloudApi: CloudApi | null = null;
  private cloudInitFailed = false;
  // （原来这里有个 cloudLevels 缓存 level.list 的结果，只给已删掉的
  //   persistCloudOperationCompletion 用，现在没人读了）
  private cloudRoom = false;
  private noticeText = '';
  private profileNoticeText = '';
  private roomCode = '';
  private roomStateSyncElapsed = 0;
  private roomStateRequestCode: string | null = null;
  private roomStateRequestGeneration = 0;
  private roomStateErrorText = '';
  // —— room.sync 聚合轮询（2026-11-13）——
  /** 事件游标。换房间归零，同一房间进出页面保留 */
  private syncSeq = 0;
  private syncSeqRoomCode: string | null = null;
  /** 当前轮询间隔（秒），由连续无变化轮数决定 */
  private syncIntervalSec = 1.2;
  private syncIdleRounds = 0;
  private roomStartLocalAt = 0;
  private activeRoomStartedLocalAt = 0;
  private handledRoomStartedAt = 0;
  private roomStartRequestPending = false;
  private roomLeaveRequestPending = false;
  private roomExitDestination: RoomExitDestination | null = null;
  private profileNameDraft = '';
  private profileAvatarSpriteFrame: SpriteFrame | null = null;
  private profileAvatarSource = '';
  private avatarFrames = new Map<string, SpriteFrame>();
  private avatarLoading = new Set<string>();
  private profileAvatarLoadStarted = false;
  private lastVisibleWidth = 0;
  private lastVisibleHeight = 0;
  private mapGrayFrame: SpriteFrame | null = null;
  private mapRegionFrames: Record<string, SpriteFrame> = {};
  private campusMapLoadStarted = false;
  /** 背景音乐：节点挂在 Canvas 下，进关卡时不会被外层隐藏 */
  private introVideo: IntroVideoView | null = null;
  private introActive = false;
  private bgmSource: AudioSource | null = null;
  private bgmClip: AudioClip | null = null;
  private sfxSource: AudioSource | null = null;
  private sfxClip: AudioClip | null = null;
  private sfxLoadStarted = false;
  private bgmLoadStarted = false;
  private mapZoom = 1;
  private mapPanX = 0;
  private mapPanY = 0;
  private mapTouchStart: Point | null = null;
  private mapPinchDistance = 0;
  private mapGestureMoved = false;
  private mapPanStart: Point | null = null;
  private mapLayer: Node | null = null;
  private lastMapFrame: MapFrame | null = null;
  private mapTapStartLocal: Point | null = null;
  private mapEggHotspot: { interactionId: string; fx: number; fy: number } | null = null;
  private mapEggHotspotTimer: ReturnType<typeof setInterval> | null = null;
  /** 地图彩蛋：点击次数 / 障碍物偏移 / 拖动状态 */
  private mapEggTaps: Record<string, number> = {};
  private mapEggTapAt: Record<string, number> = {};
  private mapEggOffsets: Record<string, Point> = {};
  private mapEggStage: Record<string, number> = {};
  private mapEggPuzzleOpen: string | null = null;
  private mapEggErrors: Record<string, number> = {};
  private mapEggLockedUntil: Record<string, number> = {};
  private mapEggDeadline = 0;
  private mapEggTimer: ReturnType<typeof setInterval> | null = null;
  private mapEggPuzzle: {
    id: string;
    type: 'sequence' | 'hold' | 'slider';
    entered: number[];
    sequence: number[];
    showUntil: number;
    holdStart: number;
    slider: number;
    target: number;
  } | null = null;

  /** 本地缓存：跨关收藏、双人进度、反馈回执都走它（微信存储 / 内存降级） */
  private store: KeyValueStore = createKeyValueStore();
  /** 微信切后台时暂停房间轮询，回前台再补一次快照 */
  private appHidden = false;
  private lifecycleHandlers: {
    onShow?: (res?: { query?: Record<string, string> }) => void;
    onHide?: () => void;
  } = {};

  private collectionTab: 'levels' | 'clues' | 'eggs' = 'levels';
  private librarySyncQueue: Promise<void> = Promise.resolve();
  private collectionScrollRow = 0;
  private collectionTouchStartY = 0;
  private comicCardFrames: Record<string, SpriteFrame> = {};
  private comicCardLoading: Record<string, boolean> = {};
  private gesturePage: 'collection' | 'records' | 'ranking' | 'partners' | null = null;

  private feedbackCategory: FeedbackCategory = 'bug';
  private feedbackContent = '';
  private feedbackScreenshotFileId = '';
  private feedbackScreenshotPreview = '';
  private feedbackScreenshotBusy = false;
  private feedbackStatus = '';
  private feedbackStatusKind: 'idle' | 'submitting' | 'success' | 'error' = 'idle';
  private feedbackHistory: FeedbackReceipt[] = [];
  /** 从哪个页面点进反馈页的，回退时用 */
  private feedbackEntryPage: 'settings' | 'result' | 'room' = 'settings';
  private feedbackGuideOpen = false;
  private feedbackStepIndex = 0;
  private feedbackStepFrames: Array<SpriteFrame | null> = [null, null, null];
  private feedbackStepLoading = false;
  private posterBusy = false;
  private posterNotice = '';
  private adminAccess = false;
  private adminAccessGeneration = 0;
  private adminStatusFilter: AdminFeedbackStatus | '' = '';
  private adminCategoryFilter: AdminFeedbackCategory | '' = '';
  private adminFeedbackItems: AdminFeedbackItem[] = [];
  private adminSelectedId = '';
  private adminBeforeStack: number[] = [0];
  private adminHasMore = false;
  private adminLoading = false;
  private adminRequestGeneration = 0;
  private adminError = '';

  private recordsLoading = false;
  private recordsLoaded = false;
  private recordsNotice = '';
  private recordsScrollIndex = 0;
  private recordsTouchStartY = 0;

  private rankingTab: RankingTab = 'solo';
  private rankingLevelId = 'L01';
  private rankingEntries: RankingEntry[] = [];
  private rankingMine: RankingMine | null = null;
  private rankingTotal = 0;
  private partnerEntries: PartnerEntry[] = [];
  private rankingLoading = false;
  private rankingNotice = '';
  private rankingScrollRow = 0;
  private rankingTouchStartY = 0;
  private rankingScrollStartRow = 0;
  private partnerPage = 0;
  private partnerTouchStartX = 0;
  private invitedPartnerId = '';
  private invitedUntil = 0;
  private offlinePartnerName = '';
  private inviteReturnToRoom = false;
  /** 搭档档案里建房后等待对方加入；加入成功后自动跳房间 */
  private waitingInviteCode: string | null = null;
  private waitingInviteName = '';
  private waitingInviteUntil = 0;

  /** 当前房间的本地保存进度（FR-15） */
  private duoSession: DuoSessionSnapshot | null = null;
  private duoResumeDismissed = false;
  /** 只有在房主点“开始/再玩”时才弹继续进度，不从中途退出回房间时立刻弹 */
  private resumePromptPending = false;
  /** 点「继续进度」后传给 enterLevel 的那份快照 */
  private pendingResume: DuoSessionSnapshot | null = null;
  /** 云端存档是否可用（room.sync / room.state 的 hasSave / saveComplete） */
  private cloudSaveAvailable = false;
  private cloudSaveComplete = false;
  private cloudSaveLoadCode: string | null = null;
  /** 最近一次 save.write 的 Promise：房主退出房间前要等它落库 */
  private cloudSaveWrite: Promise<void> = Promise.resolve();
  /** 通过分享卡片/邀请弹窗带进来的房间码 */
  private pendingInviteCode: string | null = null;
  private pendingInviteFrom = '';

  /** 模式选择页是否由地图上的具体关卡发起。 */
  private modeForSelectedLevel = false;

  onLoad(): void {
    // 保持 720 高度和文字的正常比例，超宽屏增加左右可视区域。
    // 页面背景会延伸到新增区域，顶部栏和主要内容不会再被裁掉。
    view.setDesignResolutionSize(W, H, ResolutionPolicy.FIXED_HEIGHT);
    const cloudReady = initWechatCloud();
    // wx.cloud may exist even when init() rejects the current AppID or env.
    // Do not expose a callFunction invoker in that state: login would otherwise
    // look like a dead button while the real failure stays in the console.
    this.cloudInitFailed = !cloudReady && !!createWechatCloudInvoker();
    const invoker = cloudReady ? createWechatCloudInvoker() : null;
    this.cloudApi = invoker ? new CloudApi(invoker) : null;
    // 本地数据先于首屏装回来：跨关收藏、上次双人进度、反馈回执都是「关掉还在」的。
    this.state = applyPlayerLibrary(this.state, loadPlayerLibrary(this.store));
    // 设置项是设备级偏好，重启后要保持（验收 OUT-21）。
    this.state = { ...this.state, settings: loadUiSettings(this.store) };
    this.state = this.restoreMapEggs(this.state);
    this.feedbackHistory = loadFeedbackHistory(this.store);
    this.registerAppLifecycle();
    this.captureInviteFromLaunch();
    this.loadCampusMapImage();
    this.configureWechatAudio();
    this.setupWechatShare();
    this.setupBackgroundMusic();
    void introVideoCache().preload().catch(() => {});
    this.ensureCanvas();
    this.root = this.makeNode('E-AppRoot', this.node, W, H, -W / 2, -H / 2);
    this.root.on(Node.EventType.TOUCH_START, this.onPageTouchStart, this, true);
    this.root.on(Node.EventType.TOUCH_MOVE, this.onPageTouchMove, this, true);
    this.root.on(Node.EventType.TOUCH_END, this.onPageTouchEnd, this, true);
    this.root.on(Node.EventType.TOUCH_CANCEL, this.onPageTouchEnd, this, true);
    this.root.on(Node.EventType.MOUSE_WHEEL, this.onPageMouseWheel, this);
    this.syncLayout();
    this.render();
  }

  onDestroy(): void {
    this.introVideo?.dispose();
    this.introVideo = null;
    this.invalidateRoomStateRequest();
    this.unregisterAppLifecycle();
    this.bgmSource?.stop();
    this.bgmSource = null;
    this.bgmClip = null;
    this.root = null;
  }

  update(dt: number): void {
    this.syncBackgroundMusic();
    // 邀请按钮 60 秒冷却结束后恢复
    if (this.invitedUntil > 0 && Date.now() >= this.invitedUntil) {
      this.invitedUntil = 0;
      this.invitedPartnerId = '';
      if (this.state.page === 'partners' || this.state.page === 'room') this.render();
    }
    if (this.waitingInviteCode && Date.now() >= this.waitingInviteUntil) {
      this.waitingInviteCode = null;
      this.waitingInviteName = '';
      this.noticeText = '邀请等待超时，可重新邀请。';
      this.render();
    }
    // 切到后台就停掉轮询和心跳：微信小游戏在后台没有渲染帧，继续发请求只会
    // 耗电、还可能在回来时一次涌入十几条快照。回前台时 onShow 会补一次。
    if (this.appHidden) return;
    // WeChat Android may report the correct landscape size on the second tick.
    // Re-checking here also handles simulator resize and device rotation.
    this.syncLayout();
    if (!this.cloudApi || !this.cloudRoom || !this.state.room) return;
    const code = this.state.room.inviteCode;
    this.roomStateSyncElapsed += dt;
    this.enterRoomWhenStartTimeArrives();
    if (
      (this.state.page === 'room' || this.state.page === 'result' || this.waitingInviteCode !== null)
      && this.roomStateSyncElapsed >= this.syncIntervalSec
      && this.roomStateRequestCode !== code
    ) {
      this.roomStateSyncElapsed = 0;
      this.roomStateRequestCode = code;
      void this.syncRoom(code, ++this.roomStateRequestGeneration);
    }
  }

  private async syncRoom(code: string, generation: number): Promise<void> {
    try {
      if (this.syncSeqRoomCode !== code) {
        this.syncSeqRoomCode = code;
        this.syncSeq = 0;
      }
      const page = await this.cloudApi!.syncRoom(code, this.syncSeq);
      if (generation !== this.roomStateRequestGeneration) return;
      if ((this.state.page !== 'room' && this.state.page !== 'result' && this.waitingInviteCode !== code) || this.state.room?.inviteCode !== code) return;

      // 房间页不消费事件：只推进游标，不追 hasMore（追页是关内 D 的事）。
      if (typeof page.lastSeq === 'number') this.syncSeq = page.lastSeq;
      if (page.room.status === 'closed') {
        this.closeRoomAndReturnHome();
        return;
      }

      const previousRoom = this.state.room;
      const clearedError = this.roomStateErrorText !== '' && this.noticeText === this.roomStateErrorText;
      if (clearedError) this.noticeText = '';
      this.roomStateErrorText = '';
      this.applyRoomSnapshot(page.room);
      if (clearedError && this.state.room && !roomPresentationChanged(previousRoom, this.state.room)) this.render();

      // 搭档档案里等的人进来了：直接跳房间。
      if (this.waitingInviteCode === code && this.state.room && this.state.room.playerCount >= 2) {
        this.waitingInviteCode = null;
        this.waitingInviteName = '';
        this.noticeText = '对方已加入，进入房间。';
        this.setState(navigateTo(this.state, 'room'));
        return;
      }
      const changed = (page.events?.length ?? 0) > 0 || roomPresentationChanged(previousRoom, this.state.room);
      this.syncIdleRounds = changed ? 0 : this.syncIdleRounds + 1;
      this.syncIntervalSec = this.syncIdleRounds >= 8 ? 5 : this.syncIdleRounds >= 4 ? 3 : 1.2;
    } catch (error) {
      if (generation !== this.roomStateRequestGeneration || (this.state.page !== 'room' && this.state.page !== 'result' && this.waitingInviteCode !== code) || this.state.room?.inviteCode !== code) return;
      const message = this.cloudErrorText(error, '房间状态同步失败。');
      if (message !== this.roomStateErrorText || this.noticeText !== message) {
        this.roomStateErrorText = message;
        this.noticeText = message;
        this.render();
      }
    } finally {
      if (generation === this.roomStateRequestGeneration) this.roomStateRequestCode = null;
    }
  }

  private ensureCanvas(): void {
    const ui = this.node.getComponent(UITransform) || this.node.addComponent(UITransform);
    const visible = view.getVisibleSize();
    ui.setContentSize(Math.max(1, visible.width), Math.max(1, visible.height));
  }

  private syncLayout(): void {
    if (!this.root) return;
    const visible = view.getVisibleSize();
    const width = Math.max(1, visible.width);
    const height = Math.max(1, visible.height);
    if (width === this.lastVisibleWidth && height === this.lastVisibleHeight) return;

    this.lastVisibleWidth = width;
    this.lastVisibleHeight = height;
    const canvasUi = this.node.getComponent(UITransform) || this.node.addComponent(UITransform);
    canvasUi.setContentSize(width, height);

    // 内容始终保持 1280x720，额外的横向空间只用于延伸页面背景。
    this.root.setScale(Vec3.ONE);
    this.root.setPosition(new Vec3(-W / 2, -H / 2, 0));
  }

  private render(): void {
    if (!this.root) return;
    this.mapLayer = null;
    for (const child of this.root.children.slice()) {
      child.removeFromParent();
      child.destroy();
    }
    const bleed = Math.max(0, (this.lastVisibleWidth - W) / 2);
    this.rect(this.root, W + bleed * 2, H, -bleed, 0, C.bg);
    this.drawPaperTexture(bleed);
    // 地图页需要让地图层位于页面背景之上、顶栏之下。
    // 其他页面保持原来的“顶栏 -> 页面内容”绘制顺序。
    if (this.state.page === 'map') {
      this.drawMap();
      this.drawTopbar();
    } else {
      this.drawTopbar();
      if (this.state.page === 'signin') this.drawSignin();
      if (this.state.page === 'home') this.drawHome();
      if (this.state.page === 'mode') this.drawModeSelect();
      if (this.state.page === 'room') this.drawRoom();
      if (this.state.page === 'levels') this.drawLevels();
      if (this.state.page === 'collection') this.drawCollection();
      if (this.state.page === 'records') this.drawRecords();
      if (this.state.page === 'ranking') this.drawRanking();
      if (this.state.page === 'partners') this.drawPartnersPage();
      if (this.state.page === 'settings') this.drawSettings();
      if (this.state.page === 'feedback') this.drawFeedback();
      if (this.state.page === 'admin-feedback') this.drawAdminFeedback();
      if (this.state.page === 'level-bridge') this.drawLevelBridge();
      if (this.state.page === 'result') this.drawResult();
      if (this.state.page === 'failed') this.drawFailure();
    }
    if (this.state.page === 'room' && this.roomExitDestination) this.drawRoomExitConfirmation();
    if (this.state.page === 'room' && !this.roomExitDestination && this.resumePromptPending && this.shouldShowDuoResume()) this.drawDuoResumePrompt();
    if (this.pendingInviteCode && this.state.profile && this.state.page !== 'room' && this.state.page !== 'level-bridge') {
      this.drawInvitePrompt();
    }
    if (this.offlinePartnerName) this.drawOfflineNotice();
    if (this.feedbackGuideOpen) this.drawFeedbackGuide();
  }

  private drawTopbar(): void {
    const bleed = Math.max(0, (this.lastVisibleWidth - W) / 2);
    this.rect(this.root!, W + bleed * 2, 4, -bleed, H - TOPBAR_H - 4, new Color(31, 42, 51, 16), new Color(0, 0, 0, 0));
    this.rect(this.root!, W + bleed * 2, TOPBAR_H, -bleed, H - TOPBAR_H, C.topbar, new Color(0, 0, 0, 0));
    this.rect(this.root!, W + bleed * 2, 1, -bleed, H - TOPBAR_H, C.lineSoft, new Color(0, 0, 0, 0));
    this.roundRect(this.root!, 40, 40, 42, H - 59, C.yellow, new Color(0, 0, 0, 0), 10);
    this.text('知', 62, H - 39, 24, C.ink, 36, 'CENTER', true);
    this.text('知行谜站', 94, H - 36, 17, C.topbarText, 150, 'LEFT', true);

    if (!this.state.profile) {
      this.text('北京交通大学 · 校园协作解谜', 226, H - 39, 14, C.navMuted, 260, 'LEFT');
      return;
    }

    this.topNav('首页', 300, 'home');
    this.topNav('校园地图', 395, 'map');
    this.topNav('关卡目录', 490, 'levels');
    this.topNav('成就图鉴', 585, 'collection');
    this.topNav('个人记录', 680, 'records');
    this.topNav('排行榜', 775, 'ranking');
    this.topNav('设置', 870, 'settings');
    this.circle(1150, H - 39, 18, C.blueDeep);
    this.text((this.state.profile.nickname || '我').slice(0, 1), 1150, H - 39, 18, C.white, 36, 'CENTER', true);
  }

  private topNav(title: string, x: number, page: 'home' | 'map' | 'levels' | 'collection' | 'records' | 'ranking' | 'partners' | 'settings'): void {
    const active = this.state.page === page;
    const width = page === 'home' || page === 'settings' ? 76 : 90;
    if (active) {
      this.roundRect(this.root!, width + 4, 30, x - (width + 4) / 2, H - 54, new Color(217, 164, 65, 38), new Color(0, 0, 0, 0), 9);
      this.roundRect(this.root!, width * 0.56, 3, x - width * 0.28, H - 56, C.blueDeep, new Color(0, 0, 0, 0), 2);
    }
    this.button(title, x, H - 39, width, 38, () => {
      if (this.cloudRoom && this.state.room) {
        if (this.state.page === 'room') this.confirmRoomExit(page);
        else void this.returnToRoom();
      } else if (page === 'records') {
        this.openRecords();
      } else if (page === 'partners') {
        this.openPartners();
      } else if (page === 'ranking') {
        this.openRanking();
      } else {
        this.setState(navigateTo(this.state, page));
      }
    }, new Color(0, 0, 0, 0), active ? C.topbarText : C.navMuted, false);
  }

  private drawSignin(): void {
    this.cardPanel(320, 210, 640, 350);
    this.text('知行谜站', 640, 420, 42, C.ink, 360, 'CENTER', true);
    this.button('微信登录', 640, 330, 220, 58, () => this.signIn(), C.blueDeep, C.white);
    if (this.noticeText) this.text(this.noticeText, 640, 275, 14, C.coral, 520, 'CENTER');
  }

  private drawHome(): void {
    this.roundRect(this.root!, 700, 400, 70, 186, C.shadow, new Color(0, 0, 0, 0), 24);
    this.roundRect(this.root!, 700, 400, 70, 190, new Color(61, 108, 126, 255), new Color(0, 0, 0, 0), 24);
    this.circle(730, 550, 112, new Color(255, 255, 255, 13));
    this.circle(678, 272, 146, new Color(255, 255, 255, 10));
    this.text('北京交通大学', 104, 550, 13, C.yellow, 220, 'LEFT', true);
    this.text('知行谜站，', 104, 496, 46, C.paper, 520, 'LEFT', true);
    this.text('说出另一半线索。', 104, 440, 46, C.yellow, 540, 'LEFT', true);
    this.road(104, 385, 620, 385, 1, new Color(255, 255, 255, 45));
    this.button('开始游戏  →', 224, 318, 220, 56, () => this.openModeSelect(false), C.yellow, C.ink, false);
    this.button('看看校园地图', 452, 318, 190, 56, () => this.browseMap(), C.paper, C.blueDeep, false);
    this.drawHomeJourneyCard(800, 190, 410, 400);
    this.featureCard('⌁', '校园地图', 90, 62, C.mint, () => this.browseMap());
    this.featureCard('◎', '单人 / 好友', 310, 62, C.yellow, () => this.openModeSelect(false));
    this.featureCard('▤', '成就图鉴', 530, 62, C.coral, () => this.setState(navigateTo(this.state, 'collection')));
    this.progressPanel(750, 58, 410, 104, () => this.setState(navigateTo(this.state, 'levels')));
  }

  private drawHomeJourneyCard(x: number, y: number, w: number, h: number): void {
    const next = this.currentPreviewNode();
    this.cardPanel(x, y, w, h, C.paper);
    this.text('第 ' + this.levelNumber(next.levelId) + ' 关', x + 26, y + h - 38, 13, C.muted, 150, 'LEFT', true);
    this.text(next.place, x + 26, y + h - 78, 26, C.ink, w - 52, 'LEFT', true);
    const frame = this.mapRegionFrames[next.levelId];
    if (frame) {
      const areaW = w - 48;
      const areaH = 220;
      const scale = Math.min(areaW / (frame.rect.width || 1), areaH / (frame.rect.height || 1));
      const imageW = (frame.rect.width || 1) * scale;
      const imageH = (frame.rect.height || 1) * scale;
      const centerX = x + 24 + areaW / 2;
      const centerY = y + 92 + areaH / 2;
      const image = this.makeNode('home-map-preview', this.root!, imageW, imageH, centerX, centerY);
      image.getComponent(UITransform)!.setAnchorPoint(0.5, 0.5);
      image.setPosition(centerX, centerY, 0);
      const sprite = image.addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      sprite.spriteFrame = frame;
    } else {
      this.drawLevelSketch(next.levelId, x + 24, y + 92, w - 48, 220);
    }
    this.button('打开校园地图  →', x + w / 2, y + 35, w - 52, 40, () => this.browseMap(), C.blueDeep, C.white, false);
  }

  private drawModeSelect(): void {
    this.pageHeading('选择游玩方式', '');
    this.modeCard('单人模式', '一台设备内切换 A / B 两个视角。', 185, 275, C.mint, () => this.choosePlayMode('solo'));
    this.modeCard('好友双人', '加入房间，各持一个视角协作寻找线索', 665, 275, C.yellow, () => this.choosePlayMode('duo'));
    this.button('返回', 98, 105, 110, 42, () => {
      this.setState(navigateTo(this.state, this.modeForSelectedLevel ? 'map' : 'home'));
    }, C.white, C.ink);
  }

  private drawRoom(): void {
    const room = this.state.room;
    this.button('‹', 72, 584, 42, 36, () => {
      if (room) this.confirmRoomExit('mode');
      else this.setState(navigateTo(this.state, 'mode'));
    }, C.white, C.ink);
    this.text('好友双人房间', 108, 594, 34, C.ink, 430, 'LEFT', true);

    const cardY = 96;
    const cardH = 412;
    this.cardPanel(78, cardY, 532, cardH, new Color(255, 252, 246, 255));
    this.text(room ? '房间已创建' : '还没有房间', 344, 430, 27, C.ink, 320, 'CENTER', true);
    this.button(room ? '房间已创建' : '创建房间', 344, 376, 184, 46, () => {
      if (!room) this.createRoom();
    }, room ? C.locked : C.blueDeep, C.white);
    this.road(112, 335, 576, 335, 2, new Color(224, 226, 226, 255));
    this.text('已有房间码？', 344, 302, 16, C.muted, 260, 'CENTER', true);
    this.roomCodeInput(344, 253, 300);
    this.button('加入房间', 344, 192, 300, 44, () => this.joinRoom(this.roomCode), C.white, C.ink);
    this.textButton('遇到问题？反馈一下', 344, 132, 260, 30, () => this.openFeedback('room'), C.muted);

    this.cardPanel(642, cardY, 560, cardH, new Color(255, 252, 246, 255));
    this.text('联机房间', 676, 466, 25, C.ink, 220, 'LEFT', true);
    this.text(room ? room.inviteCode : '------', 676, 428, 20, room ? C.blueDeep : C.muted, 140, 'LEFT', true);

    const players = room?.players || [];
    const host = players.filter((player) => player.viewId === 'A')[0];
    const guest = players.filter((player) => player.viewId === 'B')[0];
    this.drawRoomPlayerSlot(host, 672, 318, 500, 78, !!room?.isHost);
    this.drawRoomPlayerSlot(guest, 672, 228, 500, 78, !!room && !room.isHost, !!room && room.isHost);

    if (room) this.drawRoomLevelPicker(room, 684, 210);
    const roomReady = !!room && room.playerCount >= 2 && room.players.every((player) => player.online);
    const hostUnavailable = !!room && (!host || !host.online);
    const canStart = roomReady && !hostUnavailable && !!room?.isHost && room.startedAt <= 0 && !this.roomStartRequestPending;
    const finishedRound = !!room && room.status === 'playing' && room.startedAt === this.handledRoomStartedAt;
    const canReplay = roomReady && !hostUnavailable && !!room?.isHost && finishedRound && !this.roomStartRequestPending;
    const starting = !!room && room.status === 'playing' && room.startedAt > 0 && !finishedRound;
    const actionText = this.roomStartRequestPending
      ? '请稍候'
      : starting
        ? '即将开始'
        : canReplay
          ? '再玩本关'
        : canStart
          ? '开始游戏'
          : room?.isHost
            ? '等待好友'
            : '等待房主';
    this.button(actionText, 790, 126, 190, 44, () => {
      if (canStart) this.startRoomLevel();
      else if (canReplay && room) this.setRoomLevel(room.levelId, true);
    }, canStart || canReplay ? C.green : C.locked, C.white);
    this.button('离开房间', 1044, 126, 190, 44, () => {
      if (room) this.confirmRoomExit('mode');
    }, C.white, room ? C.ink : C.locked);
    if (this.noticeText) this.text(this.noticeText, 938, 541, 15, C.blueDeep, 500, 'CENTER', true);
  }

  private confirmRoomExit(destination: RoomExitDestination): void {
    if (this.roomLeaveRequestPending) return;
    this.roomExitDestination = destination;
    this.noticeText = '';
    this.render();
  }

  private drawRoomExitConfirmation(): void {
    const bleed = Math.max(0, (this.lastVisibleWidth - W) / 2);
    const overlay = this.rect(this.root!, W + bleed * 2, H, -bleed, 0, new Color(35, 43, 52, 155));
    overlay.on(Node.EventType.TOUCH_END, () => {}, this);
    this.cardPanel(402, 228, 476, 264, C.paper);
    this.text('确认退出房间？', 640, 426, 26, C.ink, 390, 'CENTER', true);
    this.text(this.state.room?.isHost ? '你是房主，退出后房间将解散。' : '退出后将离开当前双人房间。', 640, 365, 16, C.muted, 390, 'CENTER');
    this.button('取消', 534, 286, 170, 48, () => {
      if (this.roomLeaveRequestPending) return;
      this.roomExitDestination = null;
      this.render();
    }, C.white, C.ink);
    this.button(this.roomLeaveRequestPending ? '退出中' : '确认退出', 746, 286, 170, 48, () => {
      if (this.roomExitDestination) void this.leaveCurrentRoom(this.roomExitDestination);
    }, C.coral, C.white);
  }

  private drawRoomPlayerSlot(player: NonNullable<AppState['room']>['players'][number] | undefined, x: number, y: number, width: number, height: number, isSelf: boolean, inviteable = false): void {
    if (!player) {
      this.dashedRect(x, y, width, height, new Color(194, 202, 211, 255));
      if (inviteable) {
        this.button('邀请好友加入', x + width / 2, y + height / 2, 240, 46, () => this.shareRoomInviteFromRoom(), C.white, C.blueDeep);
        return;
      }
      this.text('+', x + width / 2, y + 54, 24, C.muted, 40, 'CENTER');
      this.text('等待好友加入...', x + width / 2, y + 25, 14, C.muted, width - 24, 'CENTER');
      return;
    }
    this.roundRect(this.root!, width, height, x, y, new Color(255, 252, 246, 245), C.lineSoft, 12);
    const avatarUrl = player.avatarUrl || (isSelf ? this.state.profile?.avatarUrl : '');
    this.drawAvatarCircle(x + 52, y + height / 2, 28, player.nickname, avatarUrl, player.online ? C.mint : C.locked);
    this.text(player.nickname, x + 96, y + 52, 17, C.ink, width - 108, 'LEFT', true);
    this.text(player.viewId === 'A' ? '房主' : isSelf ? '我' : player.online ? '已加入' : '离线', x + 96, y + 25, 13, player.online ? C.green : C.muted, width - 108, 'LEFT', true);
  }

  private drawRoomLevelPicker(room: AppState['room'], x: number, y: number): void {
    if (!room) return;
    const current = MAP_NODES.filter((node) => node.levelId === room.levelId)[0];
    this.text('本局关卡', x, y, 13, C.muted, 90, 'LEFT', true);
    this.text(current ? current.title : room.levelId, x + 88, y, 13, C.green, 170, 'LEFT', true);

    if (!room.isHost) {
      this.text('等待房主选择', x + 330, y, 13, C.muted, 170, 'LEFT');
      return;
    }

    room.playableLevelIds.forEach((levelId, index) => {
      const node = MAP_NODES.filter((item) => item.levelId === levelId)[0];
      if (!node) return;
      const col = index % 6;
      const row = Math.floor(index / 6);
      const buttonX = x + 282 + col * 34;
      const buttonY = y - row * 32;
      const active = levelId === room.levelId;
      if (active) {
        this.roundRect(this.root!, 30, 28, buttonX - 15, buttonY - 14, C.blueDeep, C.line, 9);
        this.text(String(this.levelNumber(levelId)), buttonX, buttonY, 13, C.white, 30, 'CENTER', true);
      } else {
        this.button(
          String(this.levelNumber(levelId)),
          buttonX,
          buttonY,
          30,
          28,
          () => this.setRoomLevel(levelId),
          C.paper,
          C.ink,
        );
      }
    });
  }

  private async setRoomLevel(levelId: string, restart = false): Promise<void> {
    const room = this.state.room;
    if (
      !room
      || !room.isHost
      || !this.cloudApi
      || !this.cloudRoom
      || this.roomStartRequestPending
      || (room.levelId === levelId && !restart)
    ) return;
    this.roomStartRequestPending = true;
    this.noticeText = '正在切换本局关卡...';
    this.render();
    try {
      const snapshot = await this.cloudApi.setRoomLevel(room.inviteCode, levelId);
      this.noticeText = restart ? '本关已准备好，请房主开始游戏。' : '';
      this.resetRoomStartSchedule();
      this.applyRoomSnapshot(snapshot);
    } catch (error) {
      this.noticeText = this.cloudErrorText(error, '切换关卡失败，请稍后重试。');
    } finally {
      this.roomStartRequestPending = false;
      this.render();
    }
  }

  private async startRoomLevel(skipResumePrompt = false): Promise<void> {
    const room = this.state.room;
    if (!room || !room.isHost || !this.cloudApi || !this.cloudRoom || this.roomStartRequestPending) return;
    if (!skipResumePrompt) {
      await this.ensureDuoResumeLoaded(room);
      if (this.shouldShowDuoResume()) {
        this.resumePromptPending = true;
        this.render();
        return;
      }
    }
    this.roomStartRequestPending = true;
    this.noticeText = '正在通知双方进入关卡...';
    this.render();
    try {
      const snapshot = await this.cloudApi.startRoom(room.inviteCode);
      this.roomStartRequestPending = false;
      this.noticeText = '';
      this.applyRoomSnapshot(snapshot);
    } catch (error) {
      this.roomStartRequestPending = false;
      this.noticeText = this.cloudErrorText(error, '开始游戏失败，请稍后重试。');
      this.render();
    }
  }

  private applyRoomSnapshot(snapshot: RoomSnapshot): void {
    if (snapshot.status === 'closed') {
      this.closeRoomAndReturnHome();
      return;
    }
    // room.sync / room.state 会多带 hasSave / saveComplete（API-W8-FINAL §3.3）
    const withSave = snapshot as RoomSnapshot & { hasSave?: boolean; saveComplete?: boolean };
    this.cloudSaveAvailable = withSave.hasSave === true;
    this.cloudSaveComplete = withSave.saveComplete === true;
    const room = roomSnapshotToState(snapshot, this.state.profile?.nickname || '我');
    this.prefetchAvatars(room.players.map((player) => player.avatarUrl));
    if (room.startedAt > 0 && room.startedAt !== this.handledRoomStartedAt) {
      this.roomStartLocalAt = Date.now() + Math.max(0, room.startedAt - room.serverNow);
    }
    // 房间页/结算页每次拿到快照都对齐一次本地保存进度：换个房间就自动换一份，
    // 房主重新开局（startedAt 变了）就自动失效。
    this.refreshDuoSession(room);
    if (!roomPresentationChanged(this.state.room, room)) {
      this.state = { ...this.state, room };
      return;
    }
    this.setState({ ...this.state, room });
  }

  private invalidateRoomStateRequest(): void {
    this.roomStateRequestGeneration += 1;
    this.roomStateRequestCode = null;
    this.roomStateErrorText = '';
  }

  private closeRoomAndReturnHome(): void {
    const code = this.state.room?.inviteCode;
    this.cloudRoom = false;
    this.invalidateRoomStateRequest();
    this.roomLeaveRequestPending = false;
    this.roomExitDestination = null;
    this.roomStateSyncElapsed = 0;
    this.syncSeqRoomCode = null;
    this.syncSeq = 0;
    this.syncIntervalSec = 1.2;
    this.syncIdleRounds = 0;
    this.cloudSaveAvailable = false;
    this.cloudSaveComplete = false;
    this.cloudSaveLoadCode = null;
    this.waitingInviteCode = null;
    this.waitingInviteName = '';
    this.waitingInviteUntil = 0;
    this.noticeText = '';
    this.resetRoomStartSchedule();
    if (code) clearDuoSession(this.store, code);
    this.duoSession = null;
    this.duoResumeDismissed = false;
    this.resumePromptPending = false;
    this.setState(navigateTo(leaveRoom(this.state), 'home'));
  }

  private enterRoomWhenStartTimeArrives(): void {
    const room = this.state.room;
    if (
      this.state.page !== 'room'
      || !room
      || room.status !== 'playing'
      || room.startedAt <= 0
      || room.startedAt === this.handledRoomStartedAt
      || this.roomStartLocalAt <= 0
      || Date.now() < this.roomStartLocalAt
    ) return;

    this.handledRoomStartedAt = room.startedAt;
    this.activeRoomStartedLocalAt = this.roomStartLocalAt;
    this.roomStartLocalAt = 0;
    this.enterRoomLevel();
  }

  private resetRoomStartSchedule(): void {
    this.roomStartLocalAt = 0;
    this.activeRoomStartedLocalAt = 0;
    this.handledRoomStartedAt = 0;
    this.roomStartRequestPending = false;
  }

  private drawMap(): void {
    // 地图页不再单独占一行标题，横屏内容区把空间尽量留给底图。
    this.drawCampusMap(20, 8, 1240, 628);
    this.ensureMapEggHotspot();
    this.drawMapZoomControls();
  }

  private drawMapZoomControls(): void {
    this.button('+', 1226, 576, 40, 40, () => this.changeMapZoom(0.25), C.paper, C.ink);
    this.button('−', 1226, 526, 40, 40, () => this.changeMapZoom(-0.25), C.paper, C.ink);
    if (this.mapZoom > 1) {
      this.button('1:1', 1226, 476, 40, 32, () => this.setMapZoom(1), C.paper, C.ink);
    }
  }

  private drawCampusMap(x: number, y: number, w: number, h: number): void {
    const pageRoot = this.root!;
    // 地图始终使用独立内容层，避免微信小游戏模拟器对页面根节点
    // 的裁剪和排序差异导致 Graphics/Sprite 内容被吞掉。
    const mapLayer = this.makeNode('campus-map-layer', pageRoot, W, H, 0, 0);
    mapLayer.setScale(new Vec3(this.mapZoom, this.mapZoom, 1));
    mapLayer.setPosition(new Vec3(
      (W - W * this.mapZoom) / 2 + this.mapPanX,
      (H - H * this.mapZoom) / 2 + this.mapPanY,
      0,
    ));
    this.mapLayer = mapLayer;
    this.root = mapLayer;

    this.roundRect(this.root!, w, h, x, y, new Color(223, 234, 208, 255), C.ink, 18);
    // 底图保持 1040:600，不再拉伸铺满整个内容区 —— 拉伸会让建筑和区域对不上。
    const frame = this.fitCampusMapFrame(x + 8, y + 8, w - 16, h - 16);
    const nodes = getMapNodes(this.state).filter((node) => node.visible !== false);
    const imageReady = !!this.mapGrayFrame;
    if (imageReady) {
      this.drawCampusMapImage(frame);
      // 先铺灰底，再把已解锁区域的彩色补丁盖回去（图一黑框 = 区域）。
      this.drawCampusMapRegions(frame, nodes);
    } else {
      // 底图还没加载完：只画占位底色，不画另一套手绘地图。
      this.roundRect(this.root!, frame.width, frame.height, frame.x, frame.y, new Color(184, 214, 146, 255), new Color(76, 102, 79, 255), 12);
    }
    if (imageReady) this.drawMapHighlightLabels(nodes, frame.x, frame.y, frame.width, frame.height);
    // GUIDE 是南门入口的第 0 关，必须和正式关卡一起画出来。
    nodes.forEach((node) => {
      const number = this.levelNumber(node.levelId);
      this.mapNode(node, number, frame.x, frame.y, frame.width, frame.height);
    });
    this.root = pageRoot;
    if (this.noticeText) this.text(this.noticeText, 640, 660, 13, C.coral, 700, 'CENTER');
    this.drawMapEggPuzzle();
  }

  /** 把地图按原图宽高比放进内容区，水平垂直居中 */
  private fitCampusMapFrame(x: number, y: number, w: number, h: number): MapFrame {
    let width = w;
    let height = w / CAMPUS_MAP.aspect;
    if (height > h) {
      height = h;
      width = h * CAMPUS_MAP.aspect;
    }
    return {
      x: x + (w - width) / 2,
      y: y + (h - height) / 2,
      width,
      height,
    };
  }

  private drawCampusMapRegions(frame: MapFrame, nodes: MapNodeView[]): void {
    const regions = coloredMapRegions(nodes);
    if (regions.length === 0) return;
    this.lastMapFrame = frame;
    regions.forEach((region) => {
      const rect = this.mapRectToFrame(frame, region.rect);
      const spriteFrame = this.mapRegionFrames[region.levelId];
      if (spriteFrame) this.drawMapRegionPatch(region, spriteFrame, rect);
    });
  }

  private mapRectToFrame(frame: MapFrame, rect: MapRect): Rect {
    return {
      x: frame.x + frame.width * rect.x,
      y: frame.y + frame.height * (1 - rect.y - rect.height),
      width: frame.width * rect.width,
      height: frame.height * rect.height,
    };
  }

  private drawMapRegionPatch(region: CampusMapRegionSpec, spriteFrame: SpriteFrame, rect: Rect): void {
    const node = this.makeNode('map-region-' + region.levelId, this.root!, rect.width, rect.height, rect.x, rect.y);
    const ui = node.getComponent(UITransform)!;
    ui.setAnchorPoint(0, 0);
    const sprite = node.addComponent(Sprite);
    sprite.sizeMode = Sprite.SizeMode.CUSTOM;
    sprite.spriteFrame = spriteFrame;
    ui.setContentSize(rect.width, rect.height);
  }

  private setMapZoom(value: number): void {
    this.mapZoom = Math.max(1, Math.min(3.5, value));
    if (this.mapZoom <= 1) {
      this.mapPanX = 0;
      this.mapPanY = 0;
    } else {
      this.clampMapPan();
    }
    this.render();
  }

  private changeMapZoom(delta: number): void {
    this.setMapZoom(this.mapZoom + delta);
  }

  private onPageMouseWheel(event: EventMouse): void {
    if (this.state.page !== 'map') return;
    const point = event.getUILocation();
    this.zoomMapAt(this.mapZoom + (event.getScrollY() > 0 ? 0.18 : -0.18), point.x, point.y);
  }

  private onPageTouchStart(event: EventTouch): void {
    // 第一次触摸是解除自动播放限制的时机；已经响起时这里是无操作。
    this.syncBackgroundMusic();
    if (!this.bgmClip) this.loadBackgroundMusic();
    const point = this.pageTouchPoint(event);
    const x = point.x;
    this.gesturePage = null;
    if (this.state.page === 'map' && point.y < H - TOPBAR_H && x >= 20 && x <= 1260) {
      this.onMapTouchStart(event);
    } else if (this.state.page === 'collection' && point.y >= 120 && point.y <= 530) {
      this.gesturePage = 'collection';
      this.collectionTouchStartY = point.y;
    } else if (this.state.page === 'records' && point.y >= 108 && point.y <= 335) {
      this.gesturePage = 'records';
      this.recordsTouchStartY = point.y;
    } else if (this.state.page === 'ranking' && point.y >= 180 && point.y <= 470) {
      this.gesturePage = 'ranking';
      this.rankingTouchStartY = point.y;
      this.rankingScrollStartRow = this.rankingScrollRow;
    } else if (this.state.page === 'partners' && point.y >= 160 && point.y <= 520) {
      this.gesturePage = 'partners';
      this.partnerTouchStartX = x;
    }
  }

  private onPageTouchMove(event: EventTouch): void {
    if (this.state.page === 'map') this.onMapTouchMove(event);
    if (this.gesturePage === 'ranking' && this.state.page === 'ranking') {
      const y = this.pageTouchPoint(event).y;
      const dy = this.rankingTouchStartY - y;
      if (Math.abs(dy) >= 6) {
        const maxScroll = Math.max(0, this.rankingEntries.length - 5);
        const target = Math.max(0, Math.min(maxScroll, this.rankingScrollStartRow + Math.round(dy / 46)));
        if (target !== this.rankingScrollRow) {
          this.rankingScrollRow = target;
          this.render();
        }
      }
    }
  }

  private onPageTouchEnd(event: EventTouch): void {
    // 有些机型在 touchstart 仍会拦截自动播放，松手时再补一次。
    this.syncBackgroundMusic();
    if (this.state.page === 'map') this.onMapTouchEnd();
    const gesture = this.gesturePage;
    this.gesturePage = null;
    if (!gesture) return;
    const point = this.pageTouchPoint(event);
    if (gesture === 'partners') {
      const dx = point.x - this.partnerTouchStartX;
      if (Math.abs(dx) < 50) return;
      const pageCount = Math.max(1, Math.ceil(this.partnerEntries.length / 4));
      this.partnerPage = Math.max(0, Math.min(pageCount - 1, this.partnerPage + (dx < 0 ? 1 : -1)));
      this.render();
      return;
    }
    if (gesture === 'ranking') return;
    const startY = gesture === 'collection'
      ? this.collectionTouchStartY
      : gesture === 'records'
        ? this.recordsTouchStartY
        : this.rankingTouchStartY;
    const distance = this.pageTouchPoint(event).y - startY;
    if (Math.abs(distance) < 24) return;
    if (gesture === 'collection') {
      const count = this.collectionTab === 'levels' ? Math.ceil(this.state.collection.length / 4)
        : this.collectionTab === 'clues' ? Math.ceil(this.comicCardLevels().length / 3)
          : getMapNodes(this.state).filter((node) => node.visible !== false).length;
      const maxScroll = Math.max(0, count - (this.collectionTab === 'eggs' ? 6 : this.collectionTab === 'levels' ? 3 : 2));
      const rowHeight = this.collectionTab === 'eggs' ? 66 : this.collectionTab === 'clues' ? 175 : 125;
      this.scrollCollection((distance > 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(distance) / rowHeight)), maxScroll);
    } else if (gesture === 'records') {
      const maxScroll = Math.max(0, buildLevelRecordRows(this.state).length - 5);
      this.scrollRecords((distance > 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(distance) / 44)), maxScroll);
    } else {
      const maxScroll = Math.max(0, this.rankingEntries.length - 5);
      this.scrollRanking((distance > 0 ? -1 : 1) * Math.max(1, Math.round(Math.abs(distance) / 40)), maxScroll);
    }
  }

  private pageTouchPoint(event: EventTouch): Point {
    const point = event.getUILocation();
    const local = this.root!.getComponent(UITransform)!.convertToNodeSpaceAR(new Vec3(point.x, point.y, 0));
    return { x: local.x, y: local.y };
  }

  private onMapTouchStart(event: EventTouch): void {
    const touches = event.getAllTouches();
    if (touches.length > 1) {
      const a = touches[0].getUILocation();
      const b = touches[1].getUILocation();
      this.mapPinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      this.mapTouchStart = null;
      this.mapTapStartLocal = null;
      this.mapGestureMoved = true;
      return;
    }
    const point = event.getUILocation();
    this.mapTouchStart = { x: point.x, y: point.y };
    this.mapTapStartLocal = this.pageTouchPoint(event);
    this.mapPanStart = { x: this.mapPanX, y: this.mapPanY };
    this.mapGestureMoved = false;
  }

  private onMapTouchMove(event: EventTouch): void {
    const touches = event.getAllTouches();
    if (touches.length > 1) {
      const a = touches[0].getUILocation();
      const b = touches[1].getUILocation();
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.mapPinchDistance > 0) this.zoomMapAt(this.mapZoom * distance / this.mapPinchDistance, (a.x + b.x) / 2, (a.y + b.y) / 2);
      this.mapPinchDistance = distance;
      this.mapTouchStart = null;
      this.mapGestureMoved = true;
      return;
    }
    const point = event.getUILocation();
    if (this.mapTouchStart && Math.hypot(point.x - this.mapTouchStart.x, point.y - this.mapTouchStart.y) > 10) this.mapGestureMoved = true;
    if (!this.mapTouchStart || !this.mapPanStart || this.mapZoom <= 1) return;
    this.mapPanX = this.mapPanStart.x + point.x - this.mapTouchStart.x;
    this.mapPanY = this.mapPanStart.y + point.y - this.mapTouchStart.y;
    this.clampMapPan();
    if (this.mapLayer) {
      this.mapLayer.setPosition(new Vec3(
        (W - W * this.mapZoom) / 2 + this.mapPanX,
        (H - H * this.mapZoom) / 2 + this.mapPanY,
        0,
      ));
    }
  }

  private onMapTouchEnd(): void {
    if (!this.mapGestureMoved && this.mapTapStartLocal) this.checkMapEggHotspot(this.mapTapStartLocal);
    this.mapTapStartLocal = null;
    this.mapTouchStart = null;
    this.mapPanStart = null;
    this.mapPinchDistance = 0;
  }

  private zoomMapAt(value: number, screenX: number, screenY: number): void {
    const zoom = Math.max(1, Math.min(3.5, value));
    if (zoom === this.mapZoom) return;
    const ratio = zoom / this.mapZoom;
    const focusX = screenX - (view.getVisibleSize().width - W) / 2 - W / 2;
    const focusY = screenY - H / 2;
    this.mapPanX = (this.mapPanX - focusX) * ratio + focusX;
    this.mapPanY = (this.mapPanY - focusY) * ratio + focusY;
    this.mapZoom = zoom;
    this.clampMapPan();
    if (this.mapLayer) {
      this.mapLayer.setScale(new Vec3(zoom, zoom, 1));
      this.mapLayer.setPosition(new Vec3((W - W * zoom) / 2 + this.mapPanX, (H - H * zoom) / 2 + this.mapPanY, 0));
    }
  }

  private clampMapPan(): void {
    const maxX = Math.max(0, (W * this.mapZoom - W) / 2);
    const maxY = Math.max(0, (H * this.mapZoom - H) / 2);
    this.mapPanX = Math.max(-maxX, Math.min(maxX, this.mapPanX));
    this.mapPanY = Math.max(-maxY, Math.min(maxY, this.mapPanY));
  }

  private loadCampusMapImage(): void {
    if (this.campusMapLoadStarted) return;
    this.campusMapLoadStarted = true;
    const renderIfVisible = (): void => {
      if (this.state.page === 'map' || this.state.page === 'home') this.render();
    };
    let patchesLoaded = 0;
    const totalPatches = CAMPUS_MAP_REGIONS.length;
    this.loadCampusSpriteFrame(CAMPUS_MAP.grayAsset, (spriteFrame) => {
      if (!spriteFrame) {
        console.error('[AppShellView] 新校园地图灰底加载失败：' + CAMPUS_MAP.grayAsset);
        return;
      }
      this.mapGrayFrame = spriteFrame;
      renderIfVisible();
    });
    CAMPUS_MAP_REGIONS.forEach((region) => {
      this.loadCampusSpriteFrame(region.patchAsset, (spriteFrame) => {
        if (spriteFrame) this.mapRegionFrames[region.levelId] = spriteFrame;
        else console.warn('[AppShellView] 地图区域补丁加载失败：' + region.patchAsset);
        patchesLoaded += 1;
        if (patchesLoaded === totalPatches) renderIfVisible();
      });
    });
  }

  private loadCampusSpriteFrame(assetPath: string, onDone: (frame: SpriteFrame | null) => void): void {
    resources.load(assetPath, SpriteFrame, null, (err, spriteFrame) => {
      if (!err && spriteFrame) {
        onDone(spriteFrame);
        return;
      }
      // Cocos 的图片子资源在不同构建设置下可能需要显式访问 `spriteFrame` 子路径。
      resources.load(assetPath + '/spriteFrame', SpriteFrame, null, (frameErr, subFrame) => {
        if (!frameErr && subFrame) {
          onDone(subFrame);
          return;
        }
        // 某些微信小游戏构建会保留 ImageAsset，但不保留同名 SpriteFrame 子资源。
        resources.load(assetPath, ImageAsset, null, (imageErr, image) => {
          if (!imageErr && image) {
            onDone(SpriteFrame.createWithImage(image));
          } else {
            console.warn('[AppShellView] 底图/补丁资源加载失败。', assetPath, err, frameErr, imageErr);
            onDone(null);
          }
        });
      });
    });
  }

  private drawCampusMapImage(frame: MapFrame): void {
    const parent = this.root!;
    this.roundRect(parent, frame.width, frame.height, frame.x, frame.y, new Color(184, 214, 146, 255), new Color(76, 102, 79, 255), 12);
    // 不使用 Mask：小游戏端对无 stencil 图形的 Mask 兼容性不稳定。
    const imageNode = this.makeNode('campus-map-gray', parent, frame.width, frame.height, frame.x, frame.y);
    const imageUi = imageNode.getComponent(UITransform)!;
    imageUi.setAnchorPoint(0, 0);
    const sprite = imageNode.addComponent(Sprite);
    sprite.sizeMode = Sprite.SizeMode.CUSTOM;
    sprite.spriteFrame = this.mapGrayFrame;
    imageUi.setContentSize(frame.width, frame.height);
    this.outlineRect(parent, frame.width, frame.height, frame.x, frame.y, new Color(41, 51, 68, 210), 3);
  }


  private drawMapHighlightLabels(nodes: MapNodeView[], x: number, y: number, w: number, h: number): void {
    // 新底图本身信息很密：只在「选中的关卡」上挂名称气泡，避免 11 个标签把地图盖住。
    const selectedId = this.state.selectedNodeId;
    if (!selectedId) return;
    nodes.filter((node) => node.nodeId === selectedId).forEach((node) => {
      const point = this.nodePosition(node, x, y, w, h);
      const active = node.state !== 'locked';
      const title = this.mapPlaceLabel(node.levelId, node.place);
      const labelW = Math.max(116, Math.min(260, title.length * 14 + 22));
      const labelX = Math.max(x + labelW / 2, Math.min(x + w - labelW / 2, point.x));
      const labelY = Math.min(y + h - 18, point.y + 34);
      const fill = active ? new Color(255, 250, 240, 238) : new Color(205, 208, 205, 150);
      const stroke = active ? C.coral : new Color(103, 111, 113, 150);
      this.roundRect(this.root!, labelW, 26, labelX - labelW / 2, labelY - 13, fill, stroke, 7);
      this.text(title, labelX, labelY, 13, active ? C.ink : new Color(71, 78, 80, 165), labelW - 10, 'CENTER', true);
    });
  }

  private mapPlaceLabel(_levelId: string, fallback: string): string {
    // 地图上的地点名直接使用关卡目录里的 node.place，避免两套名字对不上。
    return fallback;
  }

  private drawMapRegions(x: number, y: number, w: number, h: number): void {
    getMapRegions(this.state).forEach((region) => {
      const rect = this.relativeRect(
        { x, y, width: w, height: h },
        region.anchor,
        region.widthCells,
        region.heightCells,
        region.offsetX,
        region.offsetY,
      );
      const regionX = rect.x;
      const regionY = rect.y;
      const regionW = rect.width;
      const regionH = rect.height;
      if (region.state === 'locked') {
        this.drawFogRegion(regionX, regionY, regionW, regionH, region.order);
      } else {
        const border = region.state === 'completed'
          ? new Color(217, 154, 79, 155)
          : new Color(242, 147, 120, 150);
        this.outlineRect(this.root!, regionW, regionH, regionX, regionY, border, 2);
        this.regionTag(region.title, regionX, regionY + regionH - 20, regionW);
        this.mapInteractionPoint(region, regionX, regionY, regionW, regionH);
      }
    });
  }

  private drawLevelRoute(nodes: MapNodeView[], x: number, y: number, w: number, h: number): void {
    const frame: MapFrame = { x, y, width: w, height: h };
    const points = nodes.map((node) => this.nodePosition(node, x, y, w, h));
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      const color = nodes[i].state === 'locked'
        ? new Color(92, 99, 102, 112)
        : C.coral;
      const path = this.levelRoutePath(i - 1, a, b, frame);
      for (let j = 1; j < path.length; j += 1) {
        // Keep every dashed segment inside the painted campus frame. This is
        // intentionally stricter than clamping the level nodes themselves:
        // route waypoints must never leak into the outer page background.
        const start = this.clampPointToFrame(path[j - 1], frame, 24);
        const end = this.clampPointToFrame(path[j], frame, 24);
        if (Math.abs(start.x - end.x) > 1 || Math.abs(start.y - end.y) > 1) {
          this.dashedLine(start.x, start.y, end.x, end.y, color);
        }
      }
    }
  }

  private levelRoutePath(index: number, start: Point, end: Point, frame: MapFrame): Point[] {
    const campus = this.rotatedCampusPoints(frame);
    const center = campus.library;
    const southRoad = campus.southGate;
    const northRoad = campus.northGate;
    const westRoad = campus.westGate;
    const eastRoad = campus.eastGate;

    switch (index) {
      case 0:
        return [start, { x: start.x, y: end.y }, end];
      case 1:
        return [start, southRoad, { x: eastRoad.x, y: southRoad.y }, { x: eastRoad.x, y: end.y }, end];
      case 2:
        return [start, { x: eastRoad.x, y: start.y }, { x: eastRoad.x, y: center.y }, { x: center.x, y: center.y }, end];
      case 3:
        return [start, { x: center.x, y: northRoad.y - frame.height * 0.28 }, { x: eastRoad.x, y: northRoad.y - frame.height * 0.28 }, end];
      case 4:
        return [start, { x: eastRoad.x, y: start.y }, { x: westRoad.x, y: start.y }, { x: westRoad.x, y: end.y }, end];
      case 5:
        return [start, { x: westRoad.x, y: start.y }, { x: westRoad.x, y: end.y }, end];
      case 6:
        return [start, { x: westRoad.x, y: start.y }, { x: eastRoad.x, y: start.y }, { x: eastRoad.x, y: end.y }, end];
      case 7:
        return [start, { x: eastRoad.x, y: southRoad.y }, { x: westRoad.x, y: southRoad.y }, { x: westRoad.x, y: end.y }, end];
      default:
        return [start, { x: start.x, y: end.y }, end];
    }
  }

  private drawFogRegion(x: number, y: number, width: number, height: number, seed: number): void {
    // A soft fog bank keeps the map readable while making locked areas feel undiscovered.
    this.rect(this.root!, width, height, x, y, new Color(92, 101, 105, 12));

    const patterns = [
      [
        [0.16, 0.68, 0.27, 0.28], [0.39, 0.78, 0.31, 0.24], [0.66, 0.68, 0.32, 0.3],
        [0.86, 0.48, 0.25, 0.26], [0.58, 0.38, 0.35, 0.24], [0.27, 0.32, 0.3, 0.25],
      ],
      [
        [0.12, 0.42, 0.28, 0.25], [0.32, 0.66, 0.34, 0.3], [0.62, 0.76, 0.33, 0.25],
        [0.84, 0.58, 0.3, 0.3], [0.7, 0.28, 0.34, 0.22], [0.27, 0.22, 0.3, 0.24],
      ],
      [
        [0.2, 0.78, 0.34, 0.25], [0.48, 0.58, 0.34, 0.3], [0.78, 0.76, 0.3, 0.28],
        [0.82, 0.38, 0.34, 0.25], [0.52, 0.22, 0.3, 0.22], [0.18, 0.3, 0.25, 0.2],
      ],
    ];
    const pattern = patterns[(seed - 1) % patterns.length];

    pattern.forEach((item, index) => {
      const cx = x + width * item[0];
      const cy = y + height * item[1];
      const rx = width * item[2] / 2;
      const ry = height * item[3] / 2;
      this.ellipse(cx + 3, cy - 2, rx, ry, new Color(116, 123, 125, 24), new Color(0, 0, 0, 0));
      this.ellipse(cx, cy, rx, ry, new Color(224, 227, 224, index % 2 === 0 ? 62 : 50), new Color(0, 0, 0, 0));
    });

    const wisps = [
      [0.18, 0.58, 0.38, 0.08],
      [0.51, 0.48, 0.45, 0.09],
      [0.78, 0.32, 0.31, 0.07],
    ];
    wisps.forEach((wisp, index) => {
      this.ellipse(
        x + width * wisp[0],
        y + height * wisp[1],
        width * wisp[2] / 2,
        height * wisp[3] / 2,
        new Color(242, 243, 239, index === 1 ? 34 : 26),
        new Color(0, 0, 0, 0),
      );
    });
  }

  private placeRelativeTo(frame: MapFrame, anchor: MapAnchor, offsetX = 0, offsetY = 0): Point {
    const cellWidth = frame.width / 3;
    const cellHeight = frame.height / 3;
    const columns: Record<MapAnchor, number> = {
      southWest: 0, south: 1, southEast: 2,
      west: 0, center: 1, east: 2,
      northWest: 0, north: 1, northEast: 2,
    };
    const rows: Record<MapAnchor, number> = {
      southWest: 0, south: 0, southEast: 0,
      west: 1, center: 1, east: 1,
      northWest: 2, north: 2, northEast: 2,
    };
    return {
      x: frame.x + cellWidth * (columns[anchor] + 0.5) + offsetX,
      y: frame.y + cellHeight * (rows[anchor] + 0.5) + offsetY,
    };
  }

  private relativeRect(
    frame: MapFrame,
    anchor: MapAnchor,
    widthCells: number,
    heightCells: number,
    offsetX = 0,
    offsetY = 0,
  ): Rect {
    const center = this.placeRelativeTo(frame, anchor, offsetX, offsetY);
    const cellWidth = frame.width / 3;
    const cellHeight = frame.height / 3;
    return {
      x: center.x - cellWidth * widthCells / 2,
      y: center.y - cellHeight * heightCells / 2,
      width: cellWidth * widthCells,
      height: cellHeight * heightCells,
    };
  }

  private nodePosition(node: MapNodeView, x: number, y: number, w: number, h: number): Point {
    // 新地图：点位来自图一红框中心（`MapLayout` 里维护），不再用旧地图的
    // 地标表 —— 换底图后旧百分比会把圆标画到别的建筑上。
    const point = mapNodePoint(node.levelId);
    if (point) {
      return this.clampPointToFrame({
        x: x + w * point.x,
        y: y + h * (1 - point.y),
      }, { x, y, width: w, height: h }, 34);
    }
    const landmark = this.landmarkPointForLevel(node.levelId, { x, y, width: w, height: h });
    if (landmark) return this.clampPointToFrame(landmark, { x, y, width: w, height: h }, 28);
    return this.clampPointToFrame(this.placeRelativeTo(
      { x, y, width: w, height: h },
      node.anchor,
      node.offsetX,
      node.offsetY,
    ), { x, y, width: w, height: h }, 28);
  }

  private levelNumber(levelId: string): number {
    return Math.max(0, LEVEL_ORDER.indexOf(levelId));
  }

  /**
   * The official map is read with the south gate as the origin. These points
   * are shared by the landmark drawings and the level markers so a marker
   * cannot drift away when a background building is reflowed.
   */
  private landmarkPointForLevel(levelId: string, frame: MapFrame): Point | null {
    const imagePoint = (nx: number, topY: number): Point => ({
      x: frame.x + frame.width * nx,
      y: frame.y + frame.height * (1 - topY),
    });
    const points: Record<string, Point> = {
      GUIDE: imagePoint(0.4476306034, 0.8893898436),
      L01: imagePoint(0.4189553207, 0.7376361839),
      L02: imagePoint(0.3690091628, 0.5992236025),
      L03: imagePoint(0.3948573049, 0.4958309321),
      L04: imagePoint(0.6317986163, 0.3857678751),
      L05: imagePoint(0.7158050784, 0.7459742434),
      L06: imagePoint(0.1449919225, 0.2707019519),
      L07: imagePoint(0.8558158320, 0.5325186686),
      L08: imagePoint(0.5413301187, 0.2340142917),
      L09: imagePoint(0.1460689366, 0.6108968553),
      L10: imagePoint(0.3216209103, 0.7192923919),
    };
    return points[levelId] || null;
  }

  private rotatedCampusPoints(frame: MapFrame): RotatedCampusPoints {
    const { x, y, width, height } = frame;
    // 图三红圈是“关卡点位”，图二黑线是“区域边界”，两者故意分开维护。
    // topY 使用底图图片坐标（从上往下），再转换为 Cocos 的 y 坐标。
    const imagePoint = (nx: number, topY: number): Point => ({
      x: x + width * nx,
      y: y + height * (1 - topY),
    });
    return {
      // 图三：1 在西北运动场。
      sports: imagePoint(0.145, 0.305),
      // 图三：2 是南门向北的林荫路点。
      siyuan: imagePoint(0.385, 0.655),
      // 图三：3 位于中心偏西的思源楼/主教学建筑点。
      library: imagePoint(0.435, 0.535),
      fourthTeaching: imagePoint(0.315, 0.49),
      // 图三：4 位于图书馆东北侧的明湖及餐厅一带。
      lake: imagePoint(0.625, 0.425),
      // 图三：5 位于南门北侧的中央小树林。
      forest: imagePoint(0.475, 0.785),
      // 图三：6 是南门入口。
      southGate: imagePoint(0.465, 0.915),
      // 图三：7 在校园东侧中部建筑群。
      eastBuilding: imagePoint(0.825, 0.535),
      // 图三：8 在西南侧学生活动服务中心。
      serviceCenter: imagePoint(0.175, 0.635),
      // 图三：9 在东南侧建筑群。
      yifu: imagePoint(0.735, 0.755),
      // 图三：10 在北侧中央的第八教学楼。
      eighthTeaching: imagePoint(0.535, 0.235),
      northTeaching: imagePoint(0.535, 0.235),
      eastGate: imagePoint(0.955, 0.535),
      westGate: imagePoint(0.055, 0.535),
      northGate: imagePoint(0.31, 0.06),
    };
  }

  private clampPointToFrame(point: Point, frame: MapFrame, padding: number): Point {
    return {
      x: Math.max(frame.x + padding, Math.min(frame.x + frame.width - padding, point.x)),
      y: Math.max(frame.y + padding, Math.min(frame.y + frame.height - padding, point.y)),
    };
  }

  private regionTag(title: string, x: number, y: number, width: number): void {
    const tagWidth = Math.min(width - 12, Math.max(92, title.length * 14 + 20));
    this.roundRect(this.root!, tagWidth, 22, x + (width - tagWidth) / 2, y, new Color(255, 250, 240, 190), new Color(255, 255, 255, 0), 5);
    this.text(title, x + width / 2, y + 11, 12, C.ink, tagWidth - 8, 'CENTER', true);
  }

  private restoreMapEggs(state: AppState): AppState {
    try {
      const raw = this.store.read(MAP_EGG_STORE);
      if (!raw) return state;
      const ids = JSON.parse(raw) as unknown;
      if (!Array.isArray(ids)) return state;
      return ids.reduce((next, id) => typeof id === 'string' ? completeMapAchievement(next, id) : next, state);
    } catch (error) {
      return state;
    }
  }

  /** 云端图鉴里的地图彩蛋（存为 eggs）恢复成 collection 解锁状态。 */
  private restoreMapEggsFromLibrary(state: AppState): AppState {
    return state.library.eggs.reduce((next, egg) => {
      const known = next.collection.some((entry) => entry.id === egg.eggId);
      return known ? completeMapAchievement(next, egg.eggId) : next;
    }, state);
  }

  /** 把本机已经触发过的地图彩蛋补传云端，老用户换设备也能恢复。 */
  private syncLocalMapEggsToCloud(): void {
    if (!this.cloudApi || this.state.completedAchievementIds.length === 0) return;
    const byLevel = new Map<string, Array<{ eggId: string; title: string }>>();
    for (const id of this.state.completedAchievementIds) {
      const region = getMapRegions(this.state).filter((item) => item.interactionId === id)[0];
      const entry = this.state.collection.filter((item) => item.id === id)[0];
      if (!region || !entry) continue;
      const list = byLevel.get(region.levelId) || [];
      list.push({ eggId: id, title: entry.title });
      byLevel.set(region.levelId, list);
    }
    byLevel.forEach((eggs, levelId) => {
      void this.cloudApi!.call('library.add', { levelId, clues: [], eggs })
        .catch((error) => console.warn('[AppShellView] 地图彩蛋补传失败', levelId, error));
    });
  }

  private persistMapEggs(): void {
    try {
      this.store.write(MAP_EGG_STORE, JSON.stringify(this.state.completedAchievementIds));
    } catch (error) {
      // 本地缓存失败不影响本次游戏。
    }
  }

  private mapEggKind(interactionId: string): 'tap' | 'drag' {
    let hash = 0;
    for (let i = 0; i < interactionId.length; i += 1) hash = (hash + interactionId.charCodeAt(i)) % 7;
    return hash % 2 === 0 ? 'tap' : 'drag';
  }

  private collectMapEgg(interactionId: string): void {
    const entry = this.state.collection.filter((item) => item.id === interactionId)[0];
    this.state = completeMapAchievement(this.state, interactionId);
    this.persistMapEggs();
    this.mapEggTaps[interactionId] = 0;
    this.mapEggStage[interactionId] = 0;
    delete this.mapEggErrors[interactionId];
    delete this.mapEggLockedUntil[interactionId];
    const region = getMapRegions(this.state).filter((item) => item.interactionId === interactionId)[0];
    if (this.cloudApi && region) {
      void this.cloudApi.call('library.add', {
        levelId: region.levelId,
        clues: [],
        eggs: [{ eggId: interactionId, title: entry ? entry.title : interactionId }],
      }).catch((error) => console.warn('[AppShellView] 地图彩蛋同步失败', error));
    }
    this.noticeText = '发现地图彩蛋：' + (entry ? entry.title : interactionId);
    this.render();
  }

  private tapMapEgg(interactionId: string): void {
    const now = Date.now();
    if (now - (this.mapEggTapAt[interactionId] || 0) > 1500) this.mapEggTaps[interactionId] = 0;
    this.mapEggTapAt[interactionId] = now;
    const taps = (this.mapEggTaps[interactionId] || 0) + 1;
    if (taps >= MAP_EGG_TAP_TARGET) {
      this.mapEggStage[interactionId] = 1;
      this.openMapEggPuzzle(interactionId);
      return;
    }
    this.mapEggTaps[interactionId] = taps;
    this.noticeText = '再点 ' + (MAP_EGG_TAP_TARGET - taps) + ' 次试试';
    this.render();
  }

  private mapEggHash(interactionId: string): number {
    let hash = 0;
    for (let i = 0; i < interactionId.length; i += 1) hash = (hash * 31 + interactionId.charCodeAt(i)) % 997;
    return hash;
  }

  private ensureMapEggHotspot(): void {
    if (!this.mapEggHotspotTimer) {
      this.mapEggHotspotTimer = setInterval(() => {
        if (this.state.page === 'map') this.refreshMapEggHotspot();
      }, 12000);
    }
    if (!this.mapEggHotspot) this.refreshMapEggHotspot();
  }

  /** 每次只在一个已解锁区域里随机藏一个不可见热区，过一段时间换地方。 */
  private refreshMapEggHotspot(): void {
    const nodes = getMapNodes(this.state);
    const candidates = coloredMapRegions(nodes).filter((region) => {
      const view = getMapRegions(this.state).filter((item) => item.levelId === region.levelId)[0];
      if (!view || view.achievementFound) return false;
      const prerequisite = this.mapEggPrerequisite(view.interactionId);
      return !prerequisite || this.state.completedAchievementIds.indexOf(prerequisite) >= 0;
    });
    if (candidates.length === 0) {
      this.mapEggHotspot = null;
      return;
    }
    let region = candidates[Math.floor(Math.random() * candidates.length)];
    const currentId = this.mapEggHotspot?.interactionId || '';
    if (candidates.length > 1 && currentId) {
      for (let i = 0; i < 5; i += 1) {
        const pickedView = getMapRegions(this.state).filter((item) => item.levelId === region.levelId)[0];
        if (pickedView && pickedView.interactionId !== currentId) break;
        region = candidates[Math.floor(Math.random() * candidates.length)];
      }
    }
    const view = getMapRegions(this.state).filter((item) => item.levelId === region.levelId)[0];
    if (!view) return;
    this.mapEggHotspot = {
      interactionId: view.interactionId,
      fx: 0.25 + Math.random() * 0.5,
      fy: 0.25 + Math.random() * 0.5,
    };
  }

  private checkMapEggHotspot(point: Point): void {
    const hotspot = this.mapEggHotspot;
    const frame = this.lastMapFrame;
    const layer = this.mapLayer;
    if (!hotspot || !frame || !layer) return;
    const scale = layer.scale.x || 1;
    const pos = layer.position;
    const mapX = (point.x - pos.x) / scale;
    const mapY = (point.y - pos.y) / scale;
    const targetX = frame.x + frame.width * hotspot.fx;
    const targetY = frame.y + frame.height * hotspot.fy;
    if (Math.hypot(mapX - targetX, mapY - targetY) <= 56 / scale) {
      const interactionId = hotspot.interactionId;
      this.mapEggHotspot = null;
      this.mapEggStage[interactionId] = 1;
      this.openMapEggPuzzle(interactionId);
      this.refreshMapEggHotspot();
    }
  }

  private mapEggTitle(interactionId: string): string {
    const entry = this.state.collection.filter((item) => item.id === interactionId)[0];
    return entry ? entry.title : interactionId;
  }

  private mapEggLockSeconds(interactionId: string): number {
    return Math.max(0, Math.ceil(((this.mapEggLockedUntil[interactionId] || 0) - Date.now()) / 1000));
  }

  private mapEggPrerequisite(interactionId: string): string | null {
    const regions = getMapRegions(this.state).filter((region) => region.state !== 'locked');
    const index = regions.findIndex((region) => region.interactionId === interactionId);
    // 隔一个区域设一道前置线索：index 1 需要 0，index 3 需要 2……
    if (index <= 0 || index % 2 === 0) return null;
    return regions[index - 1].interactionId;
  }

  private closeMapEggPuzzle(message = ''): void {
    if (this.mapEggTimer) clearInterval(this.mapEggTimer);
    this.mapEggTimer = null;
    this.mapEggPuzzleOpen = null;
    this.mapEggPuzzle = null;
    this.noticeText = message;
    this.render();
  }

  private startMapEggTimer(interactionId: string): void {
    if (this.mapEggTimer) clearInterval(this.mapEggTimer);
    this.mapEggDeadline = Date.now() + 20000;
    this.mapEggTimer = setInterval(() => {
      if (this.mapEggPuzzleOpen !== interactionId) {
        if (this.mapEggTimer) clearInterval(this.mapEggTimer);
        this.mapEggTimer = null;
        return;
      }
      if (Date.now() >= this.mapEggDeadline) {
        this.failMapEgg(interactionId, '机关超时，重新来一次', true);
        return;
      }
      // 长按/拖动时不能整页重绘，否则手指下的节点会被替换；只让顺序题刷新倒计时。
      if (this.mapEggPuzzle?.type === 'sequence') this.render();
    }, 1000);
  }

  private failMapEgg(interactionId: string, message: string, closePuzzle: boolean): void {
    const next = (this.mapEggErrors[interactionId] || 0) + 1;
    if (next >= 3) {
      this.mapEggErrors[interactionId] = 0;
      this.mapEggLockedUntil[interactionId] = Date.now() + 30000;
      this.closeMapEggPuzzle('连续失误 3 次，机关锁定 30 秒');
      setTimeout(() => {
        if (this.state.page === 'map') this.render();
      }, 30000);
      return;
    }
    this.mapEggErrors[interactionId] = next;
    if (closePuzzle) this.closeMapEggPuzzle(message + '（失误 ' + next + '/3）');
    else {
      this.noticeText = message + '（失误 ' + next + '/3）';
      this.render();
    }
  }

  private openMapEggPuzzle(interactionId: string): void {
    const lockSeconds = this.mapEggLockSeconds(interactionId);
    if (lockSeconds > 0) {
      this.noticeText = '机关锁定中，还需 ' + lockSeconds + ' 秒';
      this.render();
      return;
    }
    const prerequisite = this.mapEggPrerequisite(interactionId);
    if (prerequisite && this.state.completedAchievementIds.indexOf(prerequisite) < 0) {
      this.noticeText = '需要先解开「' + this.mapEggTitle(prerequisite) + '」的地图机关';
      this.render();
      return;
    }
    const hash = this.mapEggHash(interactionId);
    const type = (['sequence', 'hold', 'slider'] as const)[hash % 3];
    const sequence = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1]][hash % 4];
    this.mapEggPuzzleOpen = interactionId;
    this.mapEggPuzzle = {
      id: interactionId,
      type,
      entered: [],
      sequence,
      showUntil: Date.now() + 1400,
      holdStart: 0,
      slider: 0,
      target: 0.2 + (hash % 5) * 0.12,
    };
    this.noticeText = '';
    this.startMapEggTimer(interactionId);
    this.render();
    setTimeout(() => {
      if (this.mapEggPuzzleOpen === interactionId && this.mapEggPuzzle?.type === 'sequence') this.render();
    }, 1450);
  }

  private completeMapEggPuzzle(): void {
    const puzzle = this.mapEggPuzzle;
    if (!puzzle) return;
    const id = puzzle.id;
    this.mapEggPuzzleOpen = null;
    this.mapEggPuzzle = null;
    this.collectMapEgg(id);
  }

  private tapMapEggSequence(index: number): void {
    const puzzle = this.mapEggPuzzle;
    if (!puzzle || puzzle.type !== 'sequence' || Date.now() < puzzle.showUntil) return;
    const expected = puzzle.sequence[puzzle.entered.length];
    if (index !== expected) {
      puzzle.entered = [];
      puzzle.showUntil = Date.now() + 800;
      this.failMapEgg(puzzle.id, '顺序错了，看清再点', false);
      return;
    }
    puzzle.entered.push(index);
    if (puzzle.entered.length >= puzzle.sequence.length) {
      this.completeMapEggPuzzle();
      return;
    }
    this.render();
  }

  private drawMapEggPuzzle(): void {
    const puzzle = this.mapEggPuzzle;
    if (!puzzle || !this.mapEggPuzzleOpen) return;
    const entry = this.state.collection.filter((item) => item.id === puzzle.id)[0];
    const bleed = Math.max(0, (this.lastVisibleWidth - W) / 2);
    const overlay = this.rect(this.root!, W + bleed * 2, H, -bleed, 0, new Color(35, 43, 52, 165));
    overlay.on(Node.EventType.TOUCH_END, () => {}, this);
    this.cardPanel(350, 140, 580, 440, C.paper);
    this.text('校园异象', 640, 530, 27, C.ink, 420, 'CENTER', true);
    this.text((entry ? entry.title : '未知区域') + ' · 地图彩蛋', 640, 492, 15, C.muted, 500, 'CENTER');
    const leftSec = Math.max(0, Math.ceil((this.mapEggDeadline - Date.now()) / 1000));
    this.text('剩余 ' + leftSec + ' 秒', 640, 462, 14, leftSec <= 5 ? C.coral : C.muted, 300, 'CENTER', true);
    this.button('×', 900, 530, 42, 42, () => {
      this.mapEggPuzzleOpen = null;
      this.mapEggPuzzle = null;
      this.noticeText = '';
      this.render();
    }, C.white, C.ink);

    if (puzzle.type === 'sequence') {
      const symbols = ['★', '●', '▲'];
      const show = Date.now() < puzzle.showUntil;
      this.text(show ? '记住顺序' : '按刚才的顺序点击', 640, 445, 17, C.ink, 420, 'CENTER', true);
      this.text(show
        ? puzzle.sequence.map((i) => symbols[i]).join('  →  ')
        : '顺序已隐藏，点错会重置', 640, 410, 15, C.muted, 420, 'CENTER');
      symbols.forEach((symbol, index) => {
        const x = 500 + index * 140;
        this.button(symbol, x, 330, 84, 84, () => this.tapMapEggSequence(index), show ? new Color(210, 210, 205, 255) : C.blueDeep, C.white);
      });
      this.text('已点 ' + puzzle.entered.length + ' / ' + puzzle.sequence.length, 640, 250, 14, C.muted, 300, 'CENTER');
      return;
    }

    if (puzzle.type === 'hold') {
      this.text('按住下面的按钮 1.5 秒', 640, 445, 17, C.ink, 420, 'CENTER', true);
      this.text('松手太早会重新计时', 640, 410, 14, C.muted, 420, 'CENTER');
      const pad = this.roundRect(this.root!, 300, 66, 490, 320, C.mint, C.ink, 14);
      this.text('按住不放', 640, 353, 19, C.ink, 260, 'CENTER', true);
      pad.on(Node.EventType.TOUCH_START, () => {
        if (this.mapEggPuzzle) this.mapEggPuzzle.holdStart = Date.now();
      }, this);
      pad.on(Node.EventType.TOUCH_END, () => {
        const current = this.mapEggPuzzle;
        if (!current || !current.holdStart) return;
        const held = Date.now() - current.holdStart;
        current.holdStart = 0;
        if (held >= 1500) this.completeMapEggPuzzle();
        else this.failMapEgg(current.id, '按住时间不够，再试一次', false);
      }, this);
      pad.on(Node.EventType.TOUCH_CANCEL, () => {
        if (this.mapEggPuzzle) this.mapEggPuzzle.holdStart = 0;
      }, this);
      return;
    }

    this.text('把滑块拖到发光缺口', 640, 445, 17, C.ink, 420, 'CENTER', true);
    this.text('松手时对准即可', 640, 410, 14, C.muted, 420, 'CENTER');
    this.roundRect(this.root!, 420, 14, 430, 360, new Color(226, 222, 212, 255), C.ink, 7);
    const targetX = 430 + puzzle.target * 420;
    this.roundRect(this.root!, 46, 22, targetX, 356, new Color(255, 214, 120, 230), C.coral, 6);
    const knobX = 430 + puzzle.slider * 420;
    const knob = this.roundRect(this.root!, 34, 34, knobX, 350, C.blueDeep, C.white, 8);
    let startX = 0;
    let base = puzzle.slider;
    knob.on(Node.EventType.TOUCH_START, (event: EventTouch) => {
      event.propagationStopped = true;
      startX = event.getUILocation().x;
      base = this.mapEggPuzzle?.slider || 0;
    }, this);
    knob.on(Node.EventType.TOUCH_MOVE, (event: EventTouch) => {
      event.propagationStopped = true;
      const current = this.mapEggPuzzle;
      if (!current || !startX) return;
      const dx = event.getUILocation().x - startX;
      current.slider = Math.max(0, Math.min(1, base + dx / 420));
      knob.setPosition(430 + current.slider * 420, 350, 0);
    }, this);
    knob.on(Node.EventType.TOUCH_END, () => {
      const current = this.mapEggPuzzle;
      if (!current) return;
      if (Math.abs(current.slider - current.target) <= 0.06) this.completeMapEggPuzzle();
      else {
        current.slider = 0;
        this.failMapEgg(current.id, '没对准，缺口会重新发光', false);
      }
    }, this);
  }

  private mapInteractionPoint(
    region: { interactionId: string; state: string; achievementFound: boolean },
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    // 放在区域左下角，避开关卡编号圆标（圆标在区域中心，窄区域也不会被盖住）
    const pointX = x + Math.min(18, w * 0.4);
    const pointY = y + Math.min(18, h * 0.4);
    if (region.achievementFound) {
      this.circle(pointX, pointY, 10, C.coral, C.ink);
      this.circle(pointX + 7, pointY - 8, 4, C.green, C.ink);
      this.text('★', pointX + 16, pointY + 1, 15, C.yellow, 22, 'CENTER', true);
      return;
    }
    if ((this.mapEggStage[region.interactionId] || 0) >= 1) {
      this.circle(pointX, pointY, 12, new Color(255, 244, 196, 240), C.coral);
      this.circle(pointX, pointY, 5, C.coral);
      const lock = this.mapEggLockSeconds(region.interactionId);
      this.text(lock > 0 ? '锁 ' + lock + 's' : '异象', pointX, pointY - 26, 10, C.coral, 70, 'CENTER', true);
      this.button('', pointX, pointY, 44, 44, () => this.openMapEggPuzzle(region.interactionId), new Color(0, 0, 0, 0), C.white, false);
      return;
    }
    if (this.mapEggKind(region.interactionId) === 'tap') {
      const taps = this.mapEggTaps[region.interactionId] || 0;
      this.circle(pointX, pointY, 10, new Color(255, 250, 240, 235), C.coral);
      this.circle(pointX, pointY, 3, C.coral);
      for (let i = 0; i < MAP_EGG_TAP_TARGET; i += 1) {
        this.circle(pointX - 14 + i * 8, pointY - 18, 2.5, i < taps ? C.coral : new Color(180, 180, 180, 200));
      }
      this.text(taps > 0 ? '再点 ' + (MAP_EGG_TAP_TARGET - taps) : '点击', pointX, pointY - 34, 10, C.coral, 80, 'CENTER', true);
      this.button('', pointX, pointY, 42, 42, () => this.tapMapEgg(region.interactionId), new Color(0, 0, 0, 0), C.white, false);
      return;
    }
    // 拖动障碍物：拖开 36px 才算发现
    const offset = this.mapEggOffsets[region.interactionId] || { x: 0, y: 0 };
    const node = this.roundRect(
      this.root!,
      34,
      26,
      pointX - 17 + offset.x,
      pointY - 13 + offset.y,
      new Color(150, 145, 135, 235),
      C.ink,
      5,
    );
    let start: Point | null = null;
    let base = { x: offset.x, y: offset.y };
    node.on(Node.EventType.TOUCH_START, (event: EventTouch) => {
      event.propagationStopped = true;
      const p = event.getUILocation();
      start = { x: p.x, y: p.y };
      base = { x: offset.x, y: offset.y };
    }, this);
    node.on(Node.EventType.TOUCH_MOVE, (event: EventTouch) => {
      event.propagationStopped = true;
      if (!start) return;
      const p = event.getUILocation();
      const next = { x: base.x + p.x - start.x, y: base.y + p.y - start.y };
      this.mapEggOffsets[region.interactionId] = next;
      node.setPosition(pointX - 17 + next.x, pointY - 13 + next.y, 0);
    }, this);
    node.on(Node.EventType.TOUCH_END, (event: EventTouch) => {
      event.propagationStopped = true;
      if (!start) return;
      const p = event.getUILocation();
      const moved = Math.hypot(p.x - start.x, p.y - start.y);
      start = null;
      if (moved >= 36) {
        this.mapEggStage[region.interactionId] = 1;
        this.openMapEggPuzzle(region.interactionId);
      } else {
        this.mapEggOffsets[region.interactionId] = { x: 0, y: 0 };
        this.render();
      }
    }, this);
    node.on(Node.EventType.TOUCH_CANCEL, () => {
      start = null;
      this.mapEggOffsets[region.interactionId] = { x: 0, y: 0 };
      this.render();
    }, this);
    this.text('拖动障碍', pointX, pointY - 30, 10, C.coral, 80, 'CENTER', true);
  }

  private relativeCampusBase(x: number, y: number, w: number, h: number): void {
    this.placedBuildingRects = [];
    this.placedLabelRects = [];
    const frame: MapFrame = { x, y, width: w, height: h };
    const cellWidth = w / 3;
    const cellHeight = h / 3;
    const campus = this.rotatedCampusPoints(frame);
    const { westGate, eastGate, southGate, northGate } = campus;
    // Cocos UI coordinates grow upward. The requested geographic orientation
    // is therefore represented by explicit gate points rather than by assuming
    // that a larger y value means "south".
    const southAxis = southGate;
    const libraryPoint = campus.library;
    const westTeachingPoint = campus.fourthTeaching;
    const eastTeachingPoint = campus.siyuan;
    const eighthTeachingPoint = campus.eighthTeaching;
    const lakePoint = campus.lake;
    const sportsPoint = campus.sports;
    const servicePoint = campus.serviceCenter;
    const yifuPoint = campus.yifu;

    // 校园边界：保持原来的浅绿手绘纸张风格，但明确上北下南、左西右东。
    this.polygon([
      [x + cellWidth * 0.12, y + cellHeight * 0.18],
      [x + cellWidth * 0.32, y + cellHeight * 0.05],
      [x + cellWidth * 2.7, y + cellHeight * 0.05],
      [x + cellWidth * 2.9, y + cellHeight * 0.18],
      [x + cellWidth * 2.9, y + cellHeight * 2.78],
      [x + cellWidth * 2.68, y + cellHeight * 2.94],
      [x + cellWidth * 0.3, y + cellHeight * 2.94],
      [x + cellWidth * 0.12, y + cellHeight * 2.78],
    ], new Color(185, 214, 157, 255), new Color(76, 102, 79, 255), 4);

    // 外环路：把南门、北门、西门、东门串成一圈。
    this.smallRoad(x + cellWidth * 0.28, y + cellHeight * 0.15, x + cellWidth * 2.72, y + cellHeight * 0.15);
    this.smallRoad(x + cellWidth * 0.28, y + cellHeight * 2.85, x + cellWidth * 2.72, y + cellHeight * 2.85);
    this.smallRoad(x + cellWidth * 0.16, y + cellHeight * 0.28, x + cellWidth * 0.16, y + cellHeight * 2.72);
    this.smallRoad(x + cellWidth * 2.84, y + cellHeight * 0.28, x + cellWidth * 2.84, y + cellHeight * 2.72);

    // 两条主干道：南北直通，东西横穿图书馆南侧。
    this.mapRoad(southGate.x, southGate.y, northGate.x, northGate.y, 25);
    this.mapRoad(westGate.x, westGate.y, eastGate.x, eastGate.y, 25);
    // Secondary paths remain part of the campus fabric and are intentionally
    // narrower and slightly darker than the two main roads.
    this.smallRoad(x + cellWidth * 0.18, y + cellHeight * 0.34, x + cellWidth * 0.82, y + cellHeight * 0.34);
    this.smallRoad(x + cellWidth * 0.28, y + cellHeight * 0.62, x + cellWidth * 0.5, y + cellHeight * 0.62);
    this.smallRoad(x + cellWidth * 1.42, y + cellHeight * 0.46, x + cellWidth * 2.62, y + cellHeight * 0.46);
    this.smallRoad(x + cellWidth * 1.9, y + cellHeight * 0.22, x + cellWidth * 1.9, y + cellHeight * 1.72);
    this.smallRoad(x + cellWidth * 2.22, y + cellHeight * 1.22, x + cellWidth * 2.78, y + cellHeight * 1.22);

    // 西北：西操场。西侧看台用浅色短条强调。
    const sportsWidth = cellWidth * 0.72;
    const sportsHeight = cellHeight * 0.46;
    this.sportsField(
      sportsPoint.x - sportsWidth / 2,
      sportsPoint.y - sportsHeight / 2,
      sportsWidth,
      sportsHeight,
    );
    for (let i = 0; i < 4; i += 1) {
      this.rect(this.root!, cellWidth * 0.05, cellHeight * 0.06, x + cellWidth * 0.38, y + cellHeight * (2.18 + i * 0.1), new Color(210, 213, 206, 255), C.ink);
    }

    // 中心：图书馆和南侧喷泉广场。
    this.landmarkBuilding(frame, libraryPoint, 0.58, 0.34, new Color(199, 210, 216, 255), '图书馆');
    const fountain = { x: libraryPoint.x, y: libraryPoint.y - cellHeight * 0.38 };
    this.circle(fountain.x, fountain.y, cellHeight * 0.12, new Color(239, 231, 211, 230), new Color(128, 119, 101, 122));
    this.circle(fountain.x, fountain.y, cellHeight * 0.045, new Color(143, 208, 213, 255), new Color(95, 141, 145, 255));

    // 南部：思源楼在主干道东侧，四教在主干道西侧。
    this.landmarkBuilding(frame, eastTeachingPoint, 0.42, 0.28, new Color(210, 213, 206, 255), '思源楼');
    this.steps(eastTeachingPoint.x - cellWidth * 0.22, eastTeachingPoint.y - cellHeight * 0.18, cellWidth * 0.2);
    this.landmarkBuilding(frame, westTeachingPoint, 0.5, 0.3, new Color(217, 130, 117, 255), '四教');

    // 东北：明湖与湖畔餐厅。
    this.lake(lakePoint.x, lakePoint.y, cellWidth * 0.48, cellHeight * 0.46);
    const restaurantPoint = { x: lakePoint.x + 10, y: lakePoint.y - 58 };
    this.landmarkBuilding(frame, restaurantPoint, 0.3, 0.22, C.yellow, '明湖餐厅');
    this.umbrella(restaurantPoint.x + cellWidth * 0.17, restaurantPoint.y + cellHeight * 0.05);

    // 东侧：第八教学楼紧挨东西主干道，门前放小火车模型。
    this.landmarkBuilding(frame, eighthTeachingPoint, 0.42, 0.2, new Color(210, 213, 206, 255), '八教');
    const train = eighthTeachingPoint;
    this.train(train.x - cellWidth * 0.12, train.y, cellWidth * 0.24);

    // 西南：学生活动服务中心和社团帐篷。
    this.landmarkBuilding(frame, servicePoint, 0.5, 0.32, C.yellow, '学生活动中心');
    this.triangle(x + cellWidth * 0.48, y + cellHeight * 0.76, x + cellWidth * 0.53, y + cellHeight * 0.92, x + cellWidth * 0.58, y + cellHeight * 0.76, C.coral);
    this.triangle(x + cellWidth * 0.61, y + cellHeight * 0.76, x + cellWidth * 0.66, y + cellHeight * 0.92, x + cellWidth * 0.71, y + cellHeight * 0.76, C.blue);

    // 东南：逸夫楼和迎新主展区舞台。
    this.landmarkBuilding(frame, yifuPoint, 0.46, 0.28, new Color(181, 90, 75, 255), '逸夫楼');
    this.rect(this.root!, cellWidth * 0.34, cellHeight * 0.1, x + cellWidth * 2.2, y + cellHeight * 0.82, C.coral, C.ink);
    this.triangle(x + cellWidth * 2.13, y + cellHeight * 0.92, x + cellWidth * 2.37, y + cellHeight * 1.05, x + cellWidth * 2.61, y + cellHeight * 0.92, C.yellow);

    // Official main-campus labels: small named blocks fill in the surrounding
    // campus fabric without replacing the larger landmark drawings above.
    this.drawNamedCampusBuildings(frame);

    // 南门在最下方中央，拱门和小树林是第一关的核心识别物。
    this.southGateArch(southGate.x - cellWidth * 0.27, y + cellHeight * 0.02, cellWidth * 0.54, cellHeight * 0.34);
    const groveX = southGate.x - 118;
    this.southGateGrove(groveX, southGate.y + 16, 150, 88);
    this.drawCampusGates(frame);

    this.mapLabel('西操场', sportsPoint.x, sportsPoint.y + sportsHeight * 0.58);
    this.mapLabel('明湖', lakePoint.x, lakePoint.y + 58);
    this.mapLabel('南门小树林', groveX + 75, southGate.y + 112);
  }

  private landmarkBuilding(
    frame: MapFrame,
    center: Point,
    widthCells: number,
    heightCells: number,
    fill: Color,
    label: string,
  ): void {
    const cellWidth = frame.width / 3;
    const cellHeight = frame.height / 3;
    const requestedRect = this.fitRectInsideFrame({
      x: center.x - cellWidth * widthCells / 2,
      y: center.y - cellHeight * heightCells / 2,
      width: cellWidth * widthCells,
      height: cellHeight * heightCells,
    }, frame, 5);
    // Core landmarks are the reference geometry. Never move them to satisfy
    // a background-building collision; the background layer must yield.
    const rect = requestedRect;
    this.placedBuildingRects.push(rect);
    this.rect(this.root!, rect.width, rect.height, rect.x, rect.y, fill, C.ink);
    this.rect(this.root!, rect.width * 0.82, rect.height * 0.16, rect.x + rect.width * 0.09, rect.y + rect.height * 0.2, new Color(255, 250, 240, 105));
    const windowCount = Math.max(2, Math.floor(rect.width / 18));
    for (let i = 0; i < windowCount; i += 1) {
      this.rect(
        this.root!,
        Math.max(4, rect.width * 0.07),
        Math.max(3, rect.height * 0.12),
        rect.x + rect.width * (0.12 + i * 0.76 / Math.max(1, windowCount - 1)),
        rect.y + rect.height * 0.46,
        new Color(143, 208, 213, 190),
        new Color(95, 141, 145, 130),
      );
    }
    this.rect(this.root!, rect.width * 0.12, rect.height * 0.22, rect.x + rect.width * 0.44, rect.y, C.paper, C.ink);
    this.drawBuildingLabel(frame, label, rect);
  }

  private drawNamedCampusBuildings(frame: MapFrame): void {
    const mutedRoof = new Color(255, 250, 240, 120);
    const redRoof = new Color(181, 90, 75, 210);
    const blueRoof = new Color(143, 174, 191, 220);
    const specs: CampusBuildingSpec[] = [
      // 只保留官方主校区中能帮助识别方位的教学楼、办公楼和实验设施。
      // 核心地标已经先绘制并固定，背景建筑不允许覆盖核心区域。
      { anchor: 'northWest', label: '第五教学楼', width: 0.42, height: 0.16, offsetX: -0.42, offsetY: -0.1, fill: new Color(217, 130, 117, 255), roof: redRoof },
      { anchor: 'northWest', label: '第七教学楼', width: 0.38, height: 0.15, offsetX: 0.38, offsetY: -0.1, fill: new Color(217, 130, 117, 255), roof: redRoof },
      { anchor: 'north', label: '第一教学楼', width: 0.42, height: 0.16, offsetX: -0.35, offsetY: 0.06, fill: new Color(217, 130, 117, 255), roof: redRoof },
      { anchor: 'north', label: '第九教学楼', width: 0.36, height: 0.14, offsetX: 0.54, offsetY: 0.34, fill: new Color(217, 130, 117, 255), roof: redRoof },
      { anchor: 'northEast', label: '运输设备教学馆', width: 0.38, height: 0.14, offsetX: 0.34, offsetY: -0.05, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'northEast', label: '机械工程楼', width: 0.4, height: 0.15, offsetX: -0.44, offsetY: -0.42, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'northEast', label: '工程训练楼', width: 0.34, height: 0.14, offsetX: 0.86, offsetY: -0.18, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'northEast', label: '6号办公楼', width: 0.3, height: 0.13, offsetX: 0.72, offsetY: -0.62, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'northEast', label: '12号办公楼', width: 0.3, height: 0.13, offsetX: 0.9, offsetY: -0.42, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'west', label: '思源西楼', width: 0.36, height: 0.15, offsetX: -0.05, offsetY: 0.02, fill: new Color(199, 210, 216, 255), roof: blueRoof },
      { anchor: 'west', label: '信息中心', width: 0.34, height: 0.14, offsetX: -0.52, offsetY: -0.55, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'west', label: '修缮服务中心', width: 0.38, height: 0.14, offsetX: 0.42, offsetY: -0.88, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'southWest', label: '建筑与艺术楼', width: 0.38, height: 0.15, offsetX: 0.08, offsetY: 0.16, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'southWest', label: '天佑会堂', width: 0.36, height: 0.15, offsetX: -0.5, offsetY: -0.48, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'southWest', label: '后勤集团', width: 0.34, height: 0.13, offsetX: -0.68, offsetY: -0.76, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'east', label: '科学会堂', width: 0.34, height: 0.15, offsetX: 0.64, offsetY: -0.22, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'east', label: '电气工程楼', width: 0.36, height: 0.15, offsetX: 0.46, offsetY: 0.66, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'east', label: '工程结构实验室', width: 0.4, height: 0.14, offsetX: 0.9, offsetY: 0.42, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'east', label: '热力站', width: 0.24, height: 0.12, offsetX: 0.96, offsetY: -0.36, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'east', label: '向阳办公区', width: 0.34, height: 0.14, offsetX: 0.92, offsetY: -0.78, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'northWest', label: '光波楼', width: 0.3, height: 0.13, offsetX: -0.82, offsetY: -0.58, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
      { anchor: 'northWest', label: '隧道中心', width: 0.3, height: 0.13, offsetX: -0.42, offsetY: -0.76, fill: new Color(210, 213, 206, 255), roof: mutedRoof },
    ];

    specs.forEach((spec) => this.detailedBuilding(frame, spec));

    // Named open-air facilities from the official campus map.
    this.basketballCourt(frame, '图书馆东侧篮球场', 'northEast', -0.42, -0.92);
    this.basketballCourt(frame, '天佑南侧篮球场', 'southWest', 0.42, -0.82);
    this.basketballCourt(frame, '东运动场', 'northEast', 0.72, 0.62);
    this.basketballCourt(frame, '西运动场看台', 'northWest', -0.18, 0.05);
  }

  private basketballCourt(frame: MapFrame, label: string, anchor: MapAnchor, offsetX: number, offsetY: number): void {
    const cellWidth = frame.width / 3;
    const cellHeight = frame.height / 3;
    const rect = this.fitRectInsideFrame(
      this.relativeRect(frame, anchor, 0.28, 0.18, offsetX * cellWidth, offsetY * cellHeight),
      frame,
      4,
    );
    this.rect(this.root!, rect.width, rect.height, rect.x, rect.y, new Color(143, 208, 213, 220), C.ink);
    this.rect(this.root!, rect.width * 0.46, rect.height * 0.8, rect.x + rect.width * 0.27, rect.y + rect.height * 0.1, new Color(255, 250, 240, 120), C.ink);
    this.mapLabelInFrame(frame, label, rect.x + rect.width / 2, rect.y + rect.height + 6);
  }

  private detailedBuilding(frame: MapFrame, spec: CampusBuildingSpec): void {
    const cellWidth = frame.width / 3;
    const cellHeight = frame.height / 3;
    const safeFrame: MapFrame = {
      x: frame.x + 48,
      y: frame.y + 48,
      width: frame.width - 96,
      height: frame.height - 96,
    };
    const requestedRect = this.fitRectInsideFrame(this.relativeRect(
      frame,
      spec.anchor,
      spec.width,
      spec.height,
      spec.offsetX * cellWidth,
      spec.offsetY * cellHeight,
    ), safeFrame, 5);
    const rect = this.resolveBuildingRect(requestedRect, safeFrame);
    if (!rect) return;
    this.placedBuildingRects.push(rect);
    const roof = spec.roof || new Color(255, 250, 240, 100);
    this.rect(this.root!, rect.width, rect.height, rect.x, rect.y, new Color(41, 51, 68, 38));
    this.rect(this.root!, rect.width, rect.height, rect.x, rect.y + 3, spec.fill, C.ink);
    this.rect(this.root!, rect.width * 0.92, rect.height * 0.18, rect.x + rect.width * 0.04, rect.y + rect.height * 0.08, roof, new Color(76, 82, 83, 120));
    const windowCount = Math.max(2, Math.floor(rect.width / 18));
    for (let i = 0; i < windowCount; i += 1) {
      this.rect(
        this.root!,
        Math.max(4, rect.width * 0.07),
        Math.max(3, rect.height * 0.12),
        rect.x + rect.width * (0.12 + i * 0.76 / Math.max(1, windowCount - 1)),
        rect.y + rect.height * 0.46,
        new Color(143, 208, 213, 190),
        new Color(95, 141, 145, 130),
      );
    }
    this.rect(this.root!, rect.width * 0.12, rect.height * 0.22, rect.x + rect.width * 0.44, rect.y, C.paper, C.ink);
    this.drawBuildingLabel(frame, spec.label, rect);
  }

  private fitRectInsideFrame(rect: Rect, frame: MapFrame, padding: number): Rect {
    const width = Math.min(rect.width, frame.width - padding * 2);
    const height = Math.min(rect.height, frame.height - padding * 2);
    return {
      width,
      height,
      x: Math.max(frame.x + padding, Math.min(rect.x, frame.x + frame.width - padding - width)),
      y: Math.max(frame.y + padding, Math.min(rect.y, frame.y + frame.height - padding - height)),
    };
  }

  private mapLabelInFrame(frame: MapFrame, text: string, x: number, y: number): void {
    const estimatedWidth = Math.max(78, Math.min(180, text.length * 13 + 24));
    const clampedX = Math.max(frame.x + estimatedWidth / 2 + 4, Math.min(frame.x + frame.width - estimatedWidth / 2 - 4, x));
    const clampedY = Math.max(frame.y + 14, Math.min(frame.y + frame.height - 14, y));
    this.mapLabel(text, clampedX, clampedY);
  }

  private relativeBuilding(
    frame: MapFrame,
    anchor: MapAnchor,
    widthCells: number,
    heightCells: number,
    fill: Color,
    label: string,
    offsetX = 0,
    offsetY = 0,
  ): void {
    const requestedRect = this.fitRectInsideFrame(
      this.relativeRect(frame, anchor, widthCells, heightCells, offsetX, offsetY),
      frame,
      5,
    );
    const rect = this.resolveBuildingRect(requestedRect, frame);
    if (!rect) return;
    this.placedBuildingRects.push(rect);
    this.rect(this.root!, rect.width, rect.height, rect.x, rect.y, fill, C.ink);
    this.rect(this.root!, rect.width * 0.82, rect.height * 0.16, rect.x + rect.width * 0.09, rect.y + rect.height * 0.2, new Color(255, 250, 240, 105));
    this.drawBuildingLabel(frame, label, rect);
  }

  private resolveBuildingRect(requested: Rect, frame: MapFrame): Rect | null {
    const gap = 35;
    const candidates: Rect[] = [];
    for (let step = 0; step <= 4; step += 1) {
      const distance = step * (requested.width + gap);
      candidates.push(
        { ...requested, y: requested.y - distance },
        { ...requested, y: requested.y + distance },
        { ...requested, x: requested.x - distance },
        { ...requested, x: requested.x + distance },
        { ...requested, x: requested.x - distance, y: requested.y - distance },
        { ...requested, x: requested.x + distance, y: requested.y + distance },
      );
    }
    const valid = candidates
      .map((candidate) => this.fitRectInsideFrame(candidate, frame, 5))
      .find((candidate) => this.placedBuildingRects.every((placed) => !this.rectsOverlap(candidate, placed, gap)));
    if (valid) return valid;

    // A smaller fallback is allowed for low-priority buildings; if it still
    // collides, omit that building instead of breaking the 35px spacing rule.
    const compact = this.fitRectInsideFrame({
      x: requested.x,
      y: requested.y,
      width: requested.width * 0.72,
      height: requested.height * 0.72,
    }, frame, 5);
    return this.placedBuildingRects.every((placed) => !this.rectsOverlap(compact, placed, gap))
      ? compact
      : null;
  }

  private rectsOverlap(a: Rect, b: Rect, gap: number): boolean {
    return !(
      a.x + a.width + gap <= b.x
      || b.x + b.width + gap <= a.x
      || a.y + a.height + gap <= b.y
      || b.y + b.height + gap <= a.y
    );
  }

  private drawBuildingLabel(frame: MapFrame, text: string, building: Rect): void {
    const labelWidth = Math.max(54, Math.min(150, text.length * 10 + 18));
    const above = {
      x: building.x + building.width / 2 - labelWidth / 2,
      y: building.y + building.height + 8,
      width: labelWidth,
      height: 18,
    };
    const below = {
      x: building.x + building.width / 2 - labelWidth / 2,
      y: building.y - 26,
      width: labelWidth,
      height: 18,
    };
    const aboveFits = this.labelFits(above, frame) && this.placedLabelRects.every((label) => !this.rectsOverlap(above, label, 4));
    const label = aboveFits ? above : below;
    const safeLabel = this.fitRectInsideFrame(label, frame, 3);
    this.placedLabelRects.push(safeLabel);
    this.roundRect(this.root!, safeLabel.width, safeLabel.height, safeLabel.x, safeLabel.y, new Color(255, 250, 240, 198), new Color(255, 255, 255, 0), 4);
    this.text(text, safeLabel.x + safeLabel.width / 2, safeLabel.y + safeLabel.height / 2, 10, C.ink, safeLabel.width - 6, 'CENTER', true);
  }

  private labelFits(label: Rect, frame: MapFrame): boolean {
    return label.x >= frame.x && label.y >= frame.y
      && label.x + label.width <= frame.x + frame.width
      && label.y + label.height <= frame.y + frame.height;
  }

  private drawCampusGates(frame: MapFrame): void {
    const gates = getCampusGates(this.state);
    gates.forEach((gate) => {
      const point = this.gatePosition(frame, gate.gateId);
      const color = gate.unlocked ? C.coral : new Color(128, 135, 135, 102);
      if (gate.gateId === 'south') {
        this.circle(point.x, point.y, 15, color, new Color(C.ink.r, C.ink.g, C.ink.b, gate.unlocked ? 255 : 102));
        return;
      }
      this.roundRect(this.root!, 56, 26, point.x - 28, point.y - 13, new Color(255, 250, 240, 210), color, 6);
      this.text(gate.unlocked ? gate.title : '灰雾 · ' + gate.title, point.x, point.y, 12, gate.unlocked ? C.ink : C.locked, 50, 'CENTER', true);
    });
  }

  private gatePosition(frame: MapFrame, gate: CampusGateView['gateId']): Point {
    const campus = this.rotatedCampusPoints(frame);
    if (gate === 'south') return campus.southGate;
    if (gate === 'west') return campus.westGate;
    if (gate === 'east') return campus.eastGate;
    return campus.northGate;
  }

  private sportsField(x: number, y: number, width: number, height: number): void {
    this.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, C.coral, C.ink);
    this.ellipse(x + width / 2, y + height / 2, width * 0.38, height * 0.31, new Color(121, 185, 121, 255), C.paper);
    this.rect(this.root!, width * 0.48, 3, x + width * 0.26, y + height / 2 - 2, C.paper);
  }

  private lake(x: number, y: number, width: number, height: number): void {
    this.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, C.paper, C.paper);
    this.ellipse(x + width / 2, y + height / 2, width * 0.44, height * 0.4, new Color(143, 208, 213, 255), new Color(95, 141, 145, 255));
    this.wave(x + width * 0.18, y + height * 0.56, x + width * 0.8, y + height * 0.56);
    this.arcBridge(x + width * 0.73, y + height * 0.6, x + width * 0.94, y + height * 0.6);
  }

  private mapRoad(x1: number, y1: number, x2: number, y2: number, width: number): void {
    this.road(x1, y1, x2, y2, width + 8, new Color(106, 119, 105, 180));
    this.road(x1, y1, x2, y2, width, new Color(246, 241, 228, 245));
    this.road(x1, y1, x2, y2, Math.max(2, width * 0.08), new Color(207, 198, 174, 210));
  }

  private smallRoad(x1: number, y1: number, x2: number, y2: number): void {
    this.road(x1, y1, x2, y2, 18, new Color(166, 157, 139, 135));
    this.road(x1, y1, x2, y2, 12, new Color(232, 224, 208, 245));
    this.road(x1, y1, x2, y2, 2, new Color(196, 185, 163, 170));
  }

  private nodeInspector(x: number, y: number, w: number, h: number): void {
    const selected = getSelectedMapNode(this.state) || getMapNodes(this.state).filter((node) => node.visible !== false)[0];
    this.cardPanel(x, y, w, h);
    this.text(selected.title, x + 26, y + h - 55, 28, C.ink, w - 52, 'LEFT', true);
    this.text(selected.place, x + 26, y + h - 96, 19, C.muted, w - 52, 'LEFT');
    this.text('章节：' + selected.chapter, x + 26, y + h - 140, 18, C.ink, w - 52, 'LEFT');
    this.text('状态：' + this.stateText(selected), x + 26, y + h - 175, 18, this.stateColor(selected), w - 52, 'LEFT', true);
    this.text('最好用时：' + formatTime(selected.bestTimeSec), x + 26, y + h - 210, 18, C.ink, w - 52, 'LEFT');
    this.text(
      selected.hiddenTotal > 0
        ? '彩蛋收集：' + selected.hiddenFound + '/' + selected.hiddenTotal
        : '彩蛋收集：本关暂未配置',
      x + 26,
      y + h - 245,
      18,
      C.ink,
      w - 52,
      'LEFT',
    );
    this.text(selected.state === 'locked' ? selected.unlockText : '点击进入即挂载 D 的关卡，通关后自动回到结算页。', x + 26, y + 132, 16, C.muted, w - 52, 'LEFT');
    this.button(selected.state === 'locked' ? '未解锁' : '进入当前关卡', x + w / 2, y + 58, 210, 50, () => this.enterLevel(), selected.state === 'locked' ? C.locked : C.blueDeep, C.white);
  }

  /**
   * 从地图进关卡。
   *
   * 真正的挂载交给 D 的 `LevelMountView`：关卡节点建在 Canvas 上盖住这一层，
   * 这一层先被整个藏起来、拆关卡时自动恢复 —— 所以**退出就是回地图**，
   * 不用另外切页面（进关卡前后 `state.page` 一直是 `map`）。
   *
   * 只有通关才解锁地图。单人失败进入复盘页，双人失败回原房间。
   */
  private enterLevel(skipIntro = false): void {
    if (this.introActive) return;
    // 没选中的话退回地图上第一个能玩的节点，和 nodeInspector 当年的兜底一致。
    // 不这么写的话「没选中 → 静默 return」—— 点了没反应，最难查的那种。
    const nodes = getMapNodes(this.state).filter((node) => node.visible !== false);
    const selected = getSelectedMapNode(this.state)
      ?? nodes.filter((node) => node.state !== 'locked')[0]
      ?? null;
    if (!selected || selected.state === 'locked') return;
    if (this.state.mode === 'duo' && this.state.room && selected.levelId !== this.state.room.levelId) {
      const roomNode = MAP_NODES.filter((node) => node.levelId === this.state.room!.levelId)[0];
      this.noticeText = '双人房间当前选择的是' + (roomNode ? roomNode.title + ' · ' + roomNode.place : this.state.room.levelId) + '。';
      if (roomNode) this.state = selectMapNode(this.state, roomNode.nodeId);
      this.render();
      return;
    }

    const resume = this.pendingResume && this.pendingResume.levelId === selected.levelId
      ? this.pendingResume
      : null;

    if (selected.levelId === 'GUIDE' && !skipIntro) {
      this.introActive = true;
      this.syncBackgroundMusic();
      this.introVideo = new IntroVideoView(this.node, () => {
        this.introVideo = null;
        this.introActive = false;
        if (!this.isValid) return;
        this.enterLevel(true);
      });
      return;
    }

    this.reportLevelEvent('level:enter', selected.levelId);
    const ok = mountLevel({
      levelId: selected.levelId,
      autoHintsEnabled: this.state.settings.tutorialEnabled,
      // 双人使用房间分配的视角、统一开局时间和轮次标识。
      playMode: this.state.mode === 'duo' ? 'duo' : 'solo',
      roomCode: this.state.mode === 'duo' ? this.state.room?.inviteCode : undefined,
      runId: this.state.mode === 'duo' ? String(this.state.room?.startedAt ?? 0) : undefined,
      // 恢复进度时用保存下来的视角；否则用服务端分给这个玩家的视角。
      initialView: resume ? resume.viewId : (this.state.mode === 'duo' ? (this.state.room?.myViewId || 'A') : 'A'),
      startedAtMs: this.state.mode === 'duo' ? this.activeRoomStartedLocalAt : undefined,
      resume: resume ? { elapsedSec: resume.elapsedSec, progress: resume.progress } : undefined,
      knownEggIds: this.state.library.eggs
        .filter((egg) => egg.levelId === selected.levelId && !egg.eggId.startsWith(selected.levelId + ':'))
        .map((egg) => egg.eggId),
      onEggFound: (egg) => {
        const library = recordEggDiscovery(this.state.library, egg, Date.now());
        if (library === this.state.library) return;
        this.state = applyPlayerLibrary(this.state, library);
        this.persistLibrary(library);
        this.syncLibraryLevel(egg.levelId, library);
      },
      // 挂载期间把外层整层藏起来：两层 UI 同屏时 E 的按钮只是被盖住、没被挡住，
      // 关卡里的点击会顺手把地图上的按钮也点掉
      hideWhileMounted: this.root,
      onComplete: (review) => {
        this.reportLevelEvent('level:finish', review.levelId, { elapsedSec: review.elapsedSec });
        this.vibrateShort('medium');
        const next = completeLevelFromReview(this.state, review, Date.now());
        this.persistLibrary(next.library);
        this.syncLibraryLevel(review.levelId, next.library, review.eggs?.total);
        // 这一关已经通关，之前留的「保存进度」不再需要
        this.clearDuoSessionForRoom();
        this.setState(next);
      },
      onExit: (review) => {
        // **埋点的口径自己判**：只有「还没打完就退出」才算中途退出；
        // 结算页上那颗「退出」是「知道了」的意思，不该报。
        // （挂载层现在无条件回调，见 LevelMountView.onExit 的注释）
        if (review.status === 'playing') {
          this.reportLevelEvent('level:exit', review.levelId);
          // 双人中途退出：留一份本地进度，回房间页后可以接着玩（FR-15）。
          this.saveDuoSessionFromReview(review);
        }
        if (review.status === 'failed') {
          this.vibrateShort('heavy');
          // 失败不解锁地图；单人复盘，双人结束本轮并回房间。
          // `failureReason` 还没进 `LevelReview` 的声明，先按可选字段接住。
          const failure = review;
          this.state = recordFailure(
            this.state,
            review.levelId,
            review.elapsedSec,
            failure.failureReason || '',
            review.collectedItems.map((item) => item.name),
          );
          this.clearDuoSessionForRoom();
          if (this.state.mode === 'duo' && this.state.room) {
            this.handledRoomStartedAt = this.state.room.startedAt;
            this.roomStartLocalAt = 0;
            this.noticeText = this.failureReasonText(failure.failureReason || '') + '，本局已结束，请房主重新开局。';
            this.state = navigateTo(this.state, 'room');
          }
          this.render();
          return;
        }
        // **双人：中途退出要回房间页，不是地图页。**
        // `enterRoomLevel()` 在挂关卡之前先把 `state.page` 切成了 `'map'`，
        // 所以关卡一拆、外层露出来的就是地图 —— 玩家退出后还得自己绕回房间。
        // 这里复用结算页那颗「返回房间」的同一套（含「房间已关就回首页」的兜底）。
        //
        // 单人**保持原样**：单人本来就是从地图进来的，退回地图才是对的。
        //
        // 时序没问题：`exitLevel` 是先调 onExit、再同步 `unmountLevel()`，
        // 所以这里异步取快照的时候关卡已经拆干净了。
        if (this.state.mode === 'duo' && this.state.room) {
          // **先同步切到房间页，再去取快照 —— 顺序不能反。**
          // `enterRoomLevel()` 在挂关卡之前把页面切成了 `'map'`，而紧接着
          // `unmountLevel()` 是**同步**发生的：不先切页的话，外层会先露出**地图**，
          // 等快照请求回来才跳到房间页，中间闪那一下很难看。
          this.state = navigateTo(this.state, 'room');
          this.render();
          // 再取一次快照把房间页填实（`returnToRoom` 自己也会 navigate，重复无害）
          void this.returnToRoom();
        }
      },
    });

    this.pendingResume = null;
    // 只有拿不到 Canvas 才会走到这儿 —— 退回桥接页说清楚，别静默什么都不发生
    if (!ok) this.setState(startSelectedLevel(this.state));
  }

  private reportLevelEvent(type: 'level:enter' | 'level:exit' | 'level:finish', levelId: string, extra?: Record<string, unknown>): void {
    if (!this.cloudApi) return;
    this.cloudApi.report(type, levelId, {
      mode: this.state.mode || 'solo',
      roomCode: this.state.room?.inviteCode || '',
      ...(extra || {}),
    }).catch((error) => {
      console.warn('[AppShellView] 关卡埋点失败', error);
    });
  }

  // ------------------------------------------------------------ 本地数据 / 双人进度

  /** 跨关收藏变了就落盘；写失败只在控制台记一条，不影响页面继续用 */
  private persistLibrary(library: PlayerLibrary): void {
    savePlayerLibrary(this.store, library);
  }

  private syncLibraryLevel(levelId: string, library: PlayerLibrary, eggTotal?: number): void {
    const api = this.cloudApi;
    if (!api) return;
    const clues = library.clues.filter((item) => item.levelId === levelId)
      .map((item) => ({ itemId: item.itemId, name: item.name }));
    const eggs = library.eggs.filter((item) => item.levelId === levelId)
      .map((item) => ({ eggId: item.eggId, title: item.title }));
    this.librarySyncQueue = this.librarySyncQueue.then(async () => {
      await api.call('library.add', {
        levelId,
        clues,
        eggs,
        ...(eggTotal !== undefined ? { eggTotal } : {}),
      });
    }).catch((error) => console.warn('[AppShellView] 图鉴同步失败', levelId, error));
  }

  /** 房间快照更新时对齐本地/云端进度：换房 / 换关 / 房主重开都会让旧快照失效 */
  private refreshDuoSession(room: NonNullable<AppState['room']>): void {
    const stored = loadDuoSession(this.store, room.inviteCode);
    this.duoSession = isDuoSessionForRoom(stored, room) ? stored : null;
    if (!this.duoSession) this.duoResumeDismissed = false;
    // 本机没有存档、但服务端说有：跨设备/重装后从 save.load 取自己那一半进度。
    if (!this.duoSession && this.cloudSaveAvailable && room.status !== 'playing') {
      void this.loadCloudDuoSession(room);
    }
  }

  /** 双人中途退出时保存局内快照与用时：先本机，再尽力同步到 save.write。 */
  private saveDuoSessionFromReview(review: LevelReview): void {
    const room = this.state.room;
    if (!room || !this.cloudRoom || this.state.mode !== 'duo') return;
    const saved = saveDuoSession(this.store, {
      roomCode: room.inviteCode,
      levelId: review.levelId,
      viewId: room.myViewId || 'A',
      elapsedSec: review.elapsedSec,
      roomStartedAt: room.startedAt,
      progress: review.progress,
    });
    if (!saved) return;
    this.duoSession = saved;
    this.duoResumeDismissed = false;
    this.resumePromptPending = false;
    this.cloudSaveWrite = this.writeCloudDuoSession(room, saved);
  }

  private async writeCloudDuoSession(
    room: NonNullable<AppState['room']>,
    session: DuoSessionSnapshot,
  ): Promise<void> {
    if (!this.cloudApi) return;
    try {
      const result = await this.cloudApi.call<{ savedAt?: number; complete?: boolean }>('save.write', {
        code: room.inviteCode,
        levelId: session.levelId,
        progress: session.progress,
        elapsedSec: session.elapsedSec,
      });
      this.cloudSaveAvailable = true;
      this.cloudSaveComplete = result?.complete === true;
      this.cloudSaveLoadCode = room.inviteCode;
    } catch (error) {
      // 云端存档失败不影响本机继续；下次退出会再写一次。
      console.warn('[AppShellView] 双人存档上传失败', error);
    }
  }

  private async loadCloudDuoSession(room: NonNullable<AppState['room']>): Promise<void> {
    if (!this.cloudApi || this.cloudSaveLoadCode === room.inviteCode) return;
    this.cloudSaveLoadCode = room.inviteCode;
    try {
      const data = await this.cloudApi.call<{
        found?: boolean;
        complete?: boolean;
        elapsedSec?: number;
        savedAt?: number;
        mine?: unknown;
      }>('save.load', { code: room.inviteCode, levelId: room.levelId });
      if (!data?.found || this.state.room?.inviteCode !== room.inviteCode || this.state.room?.levelId !== room.levelId) return;
      const saved = saveDuoSession(this.store, {
        roomCode: room.inviteCode,
        levelId: room.levelId,
        viewId: room.myViewId || 'A',
        elapsedSec: typeof data.elapsedSec === 'number' ? data.elapsedSec : 0,
        roomStartedAt: room.startedAt,
        savedAt: typeof data.savedAt === 'number' ? data.savedAt : Date.now(),
        progress: data.mine as DuoSessionSnapshot['progress'],
      });
      if (!saved) return;
      this.duoSession = saved;
      this.duoResumeDismissed = false;
      if (data.complete === false) {
        this.noticeText = '存档不完整，两人重新进一次关卡再退出即可补齐。';
      }
      this.render();
    } catch (error) {
      this.cloudSaveLoadCode = null;
      console.warn('[AppShellView] 双人存档读取失败', error);
    }
  }

  private clearDuoSessionForRoom(): void {
    const code = this.state.room?.inviteCode;
    if (code) clearDuoSession(this.store, code);
    this.duoSession = null;
    this.duoResumeDismissed = false;
  }

  /** 房主点开始前主动读一次云端存档；云快照的 hasSave 可能还没同步到。 */
  private async ensureDuoResumeLoaded(room: NonNullable<AppState['room']>): Promise<void> {
    if (this.duoSession) return;
    this.cloudSaveLoadCode = null;
    await this.loadCloudDuoSession(room);
  }

  private shouldShowDuoResume(): boolean {
    const room = this.state.room;
    if (!room || !this.cloudRoom || this.state.mode !== 'duo') return false;
    if (this.duoResumeDismissed) return false;
    return isDuoSessionForRoom(this.duoSession, room);
  }

  private drawDuoResumePrompt(): void {
    const session = this.duoSession;
    if (!session) return;
    const bleed = Math.max(0, (this.lastVisibleWidth - W) / 2);
    const overlay = this.rect(this.root!, W + bleed * 2, H, -bleed, 0, new Color(35, 43, 52, 155));
    overlay.on(Node.EventType.TOUCH_END, () => {}, this);
    this.cardPanel(376, 214, 528, 292, C.paper);
    this.text('继续上次的双人进度？', 640, 456, 26, C.ink, 440, 'CENTER', true);
    const node = MAP_NODES.filter((item) => item.levelId === session.levelId)[0];
    this.text(node ? node.title + ' · ' + node.place : session.levelId, 640, 406, 19, C.ink, 440, 'CENTER', true);
    this.text(
      '已用时 ' + formatSessionElapsed(session.elapsedSec) + ' · 视角 ' + session.viewId,
      640,
      372,
      16,
      C.muted,
      440,
      'CENTER',
    );
    this.text('保存于 ' + formatSessionSavedAt(session.savedAt) + '，继续后从上次用时接着计时。', 640, 340, 14, C.muted, 460, 'CENTER');
    this.button('重新开始', 520, 268, 180, 48, () => { void this.restartDuoRound(); }, C.white, C.ink);
    this.button('继续进度', 760, 268, 180, 48, () => { void this.continueDuoRound(); }, C.blueDeep, C.white);
  }

  private async continueDuoRound(): Promise<void> {
    const session = this.duoSession;
    if (!session || !this.state.room) return;
    this.resumePromptPending = false;
    this.duoResumeDismissed = true;
    this.pendingResume = session;
    await this.startRoomLevel(true);
  }

  private async restartDuoRound(): Promise<void> {
    this.resumePromptPending = false;
    await this.discardDuoSession();
    this.pendingResume = null;
    await this.startRoomLevel(true);
  }

  private resumeDuoSession(): void {
    const session = this.duoSession;
    if (!session || !this.state.room) return;
    const node = MAP_NODES.filter((item) => item.levelId === session.levelId)[0];
    this.duoResumeDismissed = true;
    this.pendingResume = session;
    this.state = navigateTo({
      ...this.state,
      mode: 'duo',
      selectedNodeId: node ? node.nodeId : this.state.selectedNodeId,
    }, 'map');
    this.render();
    this.enterLevel();
  }

  private async discardDuoSession(): Promise<void> {
    const code = this.state.room?.inviteCode;
    const levelId = this.state.room?.levelId;
    this.clearDuoSessionForRoom();
    this.duoResumeDismissed = true;
    if (this.cloudApi && code && levelId) {
      try {
        await this.cloudApi.call('save.clear', { code, levelId });
      } catch (error) {
        console.warn('[AppShellView] 清除云端存档失败', error);
      }
    }
    this.noticeText = '已重新开始，本局退出后会重新保存进度。';
    this.render();
  }

  // ------------------------------------------------------------ 微信前后台

  // ------------------------------------------------------------ 背景音乐

  private configureWechatAudio(): void {
    // iOS 静音键默认会连小游戏音乐一起静音；显式允许外放，避免“扫码后没声音”。
    const wxApi = (globalThis as {
      wx?: { setInnerAudioOption?: (options: { obeyMuteSwitch?: boolean; mixWithOther?: boolean }) => void };
    }).wx;
    try {
      wxApi?.setInnerAudioOption?.({ obeyMuteSwitch: false, mixWithOther: true });
    } catch (error) {
      console.warn('[AppShellView] 设置微信音频选项失败', error);
    }
  }

  private setupWechatShare(): void {
    // 不显式打开分享菜单，胶囊里的“转发/分享”会是灰色不可用。
    const wxApi = (globalThis as {
      wx?: {
        showShareMenu?: (options: { withShareTicket?: boolean; menus?: Array<'shareAppMessage' | 'shareTimeline'> }) => void;
        onShareAppMessage?: (callback: () => { title: string; query?: string; imageUrl?: string }) => void;
      };
    }).wx;
    try {
      wxApi?.showShareMenu?.({ withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] });
      wxApi?.onShareAppMessage?.(() => ({
        title: '知行谜站：把另一半线索说出来',
        query: 'from=menu',
      }));
    } catch (error) {
      console.warn('[AppShellView] 初始化微信分享菜单失败', error);
    }
  }

  private setupBackgroundMusic(): void {
    if (this.bgmSource) return;
    // 音乐节点留在 Canvas，由 syncBackgroundMusic 在关卡挂载期间暂停。
    const node = new Node('E-BGM');
    this.node.addChild(node);
    const source = node.addComponent(AudioSource);
    source.loop = true;
    source.playOnAwake = false;
    // 背景音乐压到 50%，给关卡音效留空间
    source.volume = 0.5;
    this.bgmSource = source;
    this.loadBackgroundMusic();

    // 操作音效单独一个 AudioSource，和 BGM 的开关互不影响
    const sfxNode = new Node('E-SFX');
    this.node.addChild(sfxNode);
    const sfx = sfxNode.addComponent(AudioSource);
    sfx.loop = false;
    sfx.playOnAwake = false;
    sfx.volume = 0.6;
    this.sfxSource = sfx;
    this.loadTapSound();
  }

  private loadTapSound(): void {
    if (this.sfxLoadStarted) return;
    this.sfxLoadStarted = true;
    resources.load('audio/sfx-click', AudioClip, (error, clip) => {
      if (error || !clip) {
        console.warn('[AppShellView] 操作音效加载失败', error);
        return;
      }
      this.sfxClip = clip;
    });
  }

  private playTapSound(): void {
    if (!this.state.settings.sfxEnabled || !this.sfxSource || !this.sfxClip) return;
    try {
      this.sfxSource.playOneShot(this.sfxClip, 1);
    } catch (error) {
      // 首次触摸前播放被拦截是正常现象，不打断点击。
    }
  }

  private vibrateShort(type: 'light' | 'medium' | 'heavy' = 'light'): void {
    const wxApi = (globalThis as unknown as { wx?: { vibrateShort?: (options: { type: string }) => void } }).wx;
    if (!wxApi || typeof wxApi.vibrateShort !== 'function') return;
    try {
      wxApi.vibrateShort({ type });
    } catch (error) {
      // 部分机型/系统关闭震动，忽略即可。
    }
  }

  private loadBackgroundMusic(): void {
    if (this.bgmLoadStarted) return;
    this.bgmLoadStarted = true;
    resources.load('audio/bgm-campus', AudioClip, (error, clip) => {
      if (error || !clip) {
        console.warn('[AppShellView] 背景音乐加载失败', error);
        // 资源还没导入/下载失败时允许下次触摸重试，不能一次失败就永久静音。
        this.bgmLoadStarted = false;
        return;
      }
      this.bgmClip = clip;
      if (this.bgmSource) this.bgmSource.clip = clip;
      this.syncBackgroundMusic();
    });
  }

  /**
   * 按「设置开关 + 前后台」对齐播放状态。
   *
   * 首次自动播放可能被浏览器/小游戏的自动播放策略拦截，`onPageTouchStart`
   * 会在玩家第一次触摸时再调一次，不额外做「是否已解锁」的状态机。
   */
  private syncBackgroundMusic(): void {
    const source = this.bgmSource;
    if (!source || !this.bgmClip) return;
    const shouldPlay = this.state.settings.bgmEnabled && !this.appHidden && !this.introActive && mountedLevelId() === null;
    const playing = source.state === AudioSource.AudioState.PLAYING;
    if (shouldPlay && !playing) {
      try {
        source.play();
      } catch (error) {
        console.warn('[AppShellView] 背景音乐播放被拦截', error);
      }
    } else if (!shouldPlay && playing) {
      source.pause();
    }
  }

  private captureInviteFromLaunch(): void {
    const wxApi = (globalThis as unknown as {
      wx?: { getLaunchOptionsSync?: () => { query?: Record<string, string> } };
    }).wx;
    try {
      const query = wxApi?.getLaunchOptionsSync?.().query;
      if (query?.roomCode) this.captureInvite(String(query.roomCode), String(query.inviter || ''));
    } catch (error) {
      // 非微信环境没有启动参数，忽略。
    }
  }

  private captureInvite(rawCode: string, from = ''): void {
    const code = rawCode.trim().toUpperCase();
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code)) return;
    if (this.state.page === 'room' || this.state.page === 'level-bridge') return;
    let fromName = from;
    try {
      fromName = decodeURIComponent(from);
    } catch (error) {
      fromName = from;
    }
    // 开发者工具会复用上一次分享的启动参数；自己发的邀请不再弹给自己。
    if (fromName && this.state.profile && fromName === this.state.profile.nickname) return;
    this.pendingInviteCode = code;
    this.pendingInviteFrom = fromName;
    this.render();
  }

  private drawInvitePrompt(): void {
    const code = this.pendingInviteCode;
    if (!code) return;
    if (this.pendingInviteFrom && this.state.profile && this.pendingInviteFrom === this.state.profile.nickname) {
      this.pendingInviteCode = null;
      this.pendingInviteFrom = '';
      return;
    }
    if (this.state.room && this.state.room.isHost && this.state.room.inviteCode === code) {
      this.pendingInviteCode = null;
      this.pendingInviteFrom = '';
      return;
    }
    this.rect(this.root!, W + 240, H, -120, 0, new Color(35, 43, 52, 155));
    this.cardPanel(390, 220, 500, 280, C.paper);
    this.text('收到房间邀请', 640, 455, 26, C.ink, 420, 'CENTER', true);
    this.text(this.pendingInviteFrom ? this.pendingInviteFrom + ' 邀请你一起玩《知行谜站》' : '搭档邀请你一起玩《知行谜站》', 640, 410, 16, C.muted, 460, 'CENTER');
    this.text('房间码  ' + code, 640, 365, 22, C.blueDeep, 420, 'CENTER', true);
    this.button('拒绝', 520, 275, 170, 48, () => {
      this.pendingInviteCode = null;
      this.render();
    }, C.white, C.ink);
    this.button('接受邀请', 760, 275, 180, 48, () => { void this.acceptInvite(code); }, C.blueDeep, C.white);
  }

  private async acceptInvite(code: string): Promise<void> {
    this.pendingInviteCode = null;
    this.state = { ...this.state, mode: 'duo', page: 'room' };
    this.roomCode = code;
    this.render();
    await this.joinRoom(code);
  }

  private drawOfflineNotice(): void {
    if (!this.offlinePartnerName) return;
    this.rect(this.root!, W + 240, H, -120, 0, new Color(35, 43, 52, 155));
    this.cardPanel(400, 250, 480, 220, C.paper);
    this.text('对方不在线', 640, 410, 26, C.ink, 400, 'CENTER', true);
    this.text(this.offlinePartnerName + ' 当前不在线，稍后再试。', 640, 360, 16, C.muted, 420, 'CENTER');
    this.button('知道了', 640, 285, 160, 44, () => {
      this.offlinePartnerName = '';
      this.render();
    }, C.blueDeep, C.white);
  }

  private registerAppLifecycle(): void {
    const runtime = (globalThis as {
      wx?: {
        onShow?: (callback: (res?: { query?: Record<string, string> }) => void) => void;
        onHide?: (callback: () => void) => void;
        offShow?: (callback: () => void) => void;
        offHide?: (callback: () => void) => void;
      };
    }).wx;
    if (!runtime?.onShow || !runtime?.onHide) return;
    this.lifecycleHandlers.onShow = (res) => {
      if (res?.query?.roomCode) this.captureInvite(String(res.query.roomCode), String(res.query.inviter || ''));
      if (!this.appHidden) return;
      this.appHidden = false;
      this.syncBackgroundMusic();
      // 回前台立刻补一次房间快照：后台期间对面的加入 / 退出 / 开局都会错过。
      this.roomStateSyncElapsed = 999;
      this.syncIntervalSec = 1.2;
      if (this.cloudRoom && this.state.room && (this.state.page === 'room' || this.state.page === 'result')) {
        this.roomStateRequestCode = null;
      }
    };
    this.lifecycleHandlers.onHide = () => {
      this.appHidden = true;
      this.syncBackgroundMusic();
    };
    runtime.onShow(this.lifecycleHandlers.onShow);
    runtime.onHide(this.lifecycleHandlers.onHide);
  }

  private unregisterAppLifecycle(): void {
    const runtime = (globalThis as {
      wx?: { offShow?: (callback: () => void) => void; offHide?: (callback: () => void) => void };
    }).wx;
    if (this.lifecycleHandlers.onShow) runtime?.offShow?.(this.lifecycleHandlers.onShow);
    if (this.lifecycleHandlers.onHide) runtime?.offHide?.(this.lifecycleHandlers.onHide);
    this.lifecycleHandlers = {};
  }

  /**
   * 这里原来有个 persistCloudOperationCompletion()，做两件事，两件都是错的：
   *
   * 1. `cloud.submit({levelId, elapsedMs})` —— **和 D 重复**。操作通关的关
   *    D 的 LevelView 已经报了，而且报得更全（还带背包）。一次通关会写两条记录。
   * 2. 拉 `level.list` 再 `applyCloudLevelList()` 覆盖本地进度 —— 这是**活 bug**：
   *    它会把 unlockedProgress 整个换成服务端的，而服务端的种子如果落后
   *    （现在就是这样：缺 L07~L09，且 unlocks 是旧节点 id，认不出的会被过滤掉），
   *    刚解锁的节点会当场消失，地图看起来像「通关了但没解锁」。
   *
   * 而这件事本身也是多余的：`completeLevel()` 用的 `review.unlockedNodeIds`
   * 和服务端 `unlocks` 同源（都来自关卡配置），本地应用一次就够了。
   * 服务端 → 本地的同步放在登录时做（`signIn` 里那次 `applyCloudLevelList`），那才是对的地方。
   */

  private drawLevels(): void {
    this.pageHeading('关卡目录', '');
    const nodes = getMapNodes(this.state).filter((node) => node.visible !== false);
    nodes.forEach((node, index) => {
      const number = this.levelNumber(node.levelId);
      const col = index % 5;
      const row = Math.floor(index / 5);
      const x = 72 + col * 238;
      const y = 410 - row * 135;
      this.cardPanel(x, y, 205, 104);
      this.roundRect(this.root!, 42, 42, x + 18, y + 44, this.stateColor(node), C.ink, 12);
      this.text(String(number), x + 39, y + 65, 17, C.white, 42, 'CENTER', true);
      // 卡片里已经有编号圆标，正文只放地名，字号放大到 18；长地名自动收缩。
      this.text(node.place, x + 72, y + 66, 18, C.ink, 122, 'LEFT', true);
      const record = node.bestTimeSec === undefined ? '最好用时 --:--' : '最好用时 ' + formatTime(node.bestTimeSec);
      this.text(this.stateText(node) + ' · ' + record, x + 72, y + 35, 12, C.muted, 122, 'LEFT');
      this.button('', x + 102.5, y + 52, 205, 104, () => this.openLevelFromDirectory(node.nodeId), new Color(0, 0, 0, 0), C.white, false);
    });
  }

  private openLevelFromDirectory(nodeId: string): void {
    const next = selectMapNode(this.state, nodeId);
    const selected = getSelectedMapNode(next);
    if (!selected || selected.state === 'locked') {
      this.setState(next);
      return;
    }
    this.setState(navigateTo(next, 'map'));
  }

  private enterRoomLevel(): void {
    const roomLevelId = this.state.room?.levelId;
    const roomNode = roomLevelId
      ? MAP_NODES.filter((node) => node.levelId === roomLevelId)[0]
      : null;
    this.state = navigateTo({
      ...this.state,
      selectedNodeId: roomNode ? roomNode.nodeId : this.state.selectedNodeId,
    }, 'map');
    this.render();
    this.enterLevel();
  }

  private drawCollection(): void {
    this.pageHeading('成就图鉴', '');
    this.collectionTabBar();
    if (this.collectionTab === 'levels') this.drawCollectionLevels();
    else if (this.collectionTab === 'clues') this.drawCollectionClues();
    else this.drawCollectionEggs();
  }

  private collectionTabBar(): void {
    const tabs: Array<{ id: 'levels' | 'clues' | 'eggs'; label: string }> = [
      { id: 'levels', label: '地图彩蛋' },
      { id: 'clues', label: '线索记录' },
      { id: 'eggs', label: '关卡彩蛋' },
    ];
    this.roundRect(this.root!, 400, 42, 810, 571, new Color(255, 252, 246, 210), C.lineSoft, 12);
    tabs.forEach((tab, index) => {
      const x = 880 + index * 135;
      const active = this.collectionTab === tab.id;
      this.button(tab.label, x, 592, 120, 36, () => {
        this.collectionTab = tab.id;
        this.collectionScrollRow = 0;
        this.render();
      }, active ? C.blueDeep : new Color(0, 0, 0, 0), active ? C.white : C.ink, false);
    });
  }

  private drawCollectionLevels(): void {
    const columns = 4;
    const visibleRows = 3;
    const entries = this.state.collection;
    const maxScroll = Math.max(0, Math.ceil(entries.length / columns) - visibleRows);
    this.collectionScrollRow = Math.min(this.collectionScrollRow, maxScroll);
    entries.slice(this.collectionScrollRow * columns, (this.collectionScrollRow + visibleRows) * columns)
      .forEach((entry, index) => this.collectionCard(entry, index));
  }

  private comicCardLevels(): string[] {
    return this.state.completedLevelIds.filter((levelId) => levelId !== 'GUIDE');
  }

  private loadComicCard(levelId: string): void {
    const key = COMIC_CARD_ASSETS[levelId];
    if (!key || this.comicCardFrames[levelId] || this.comicCardLoading[levelId]) return;
    this.comicCardLoading[levelId] = true;
    const onBundle = (bundle: any): void => {
      if (!bundle) {
        this.comicCardLoading[levelId] = false;
        return;
      }
      const keys = [key, key + '/spriteFrame'];
      const tryLoad = (index: number): void => {
        if (index >= keys.length) {
          this.comicCardLoading[levelId] = false;
          return;
        }
        bundle.load(keys[index], SpriteFrame, (error: unknown, frame: SpriteFrame) => {
          if (error || !frame) {
            tryLoad(index + 1);
            return;
          }
          this.comicCardLoading[levelId] = false;
          this.comicCardFrames[levelId] = frame;
          if (this.state.page === 'collection' && this.collectionTab === 'clues') this.render();
        });
      };
      tryLoad(0);
    };
    const loaded = assetManager.getBundle('levels');
    if (loaded) onBundle(loaded);
    else assetManager.loadBundle('levels', (error: unknown, bundle: any) => onBundle(error ? null : bundle));
  }

  private drawCollectionClues(): void {
    // 线索记录展示每关的“通关漫画卡”，不再列工具道具。
    const levels = this.comicCardLevels();
    if (levels.length === 0) {
      this.cardPanel(320, 250, 640, 200, new Color(250, 250, 247, 255));
      this.text('还没有收集到漫画卡片', 640, 368, 24, C.ink, 500, 'CENTER', true);
      this.text('通关后会获得本关的漫画卡片，之后会一直留在这里。', 640, 322, 16, C.muted, 560, 'CENTER');
      return;
    }
    const columns = 3;
    const visibleRows = 2;
    const maxScroll = Math.max(0, Math.ceil(levels.length / columns) - visibleRows);
    this.collectionScrollRow = Math.min(this.collectionScrollRow, maxScroll);
    levels.slice(this.collectionScrollRow * columns, (this.collectionScrollRow + visibleRows) * columns).forEach((levelId, index) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const x = 60 + col * 380;
      const y = 400 - row * 175;
      this.cardPanel(x, y, 360, 160);
      const frame = this.comicCardFrames[levelId];
      if (frame) {
        const image = this.makeNode('comic-card-image', this.root!, 130, 95, x + 14, y + 34);
        const sprite = image.addComponent(Sprite);
        sprite.sizeMode = Sprite.SizeMode.CUSTOM;
        sprite.spriteFrame = frame;
      } else {
        this.loadComicCard(levelId);
        this.roundRect(this.root!, 130, 95, x + 14, y + 34, new Color(232, 238, 230, 255), C.line, 10);
        this.text(COMIC_CARD_ASSETS[levelId] ? '漫画卡片' : '漫画制作中', x + 79, y + 81, 15, C.muted, 126, 'CENTER');
      }
      const node = MAP_NODES.filter((item) => item.levelId === levelId)[0];
      this.text(node ? node.title + ' · ' + node.place : levelId, x + 158, y + 122, 18, C.ink, 188, 'LEFT', true);
      this.text('通关漫画', x + 158, y + 92, 14, C.muted, 188, 'LEFT');
      const levelClue = this.state.library.clues.filter((clue) => clue.levelId === levelId)[0];
      this.text(levelClue ? this.shortDate(levelClue.collectedAt) + ' 收集' : '已收集', x + 158, y + 63, 13, C.muted, 188, 'LEFT');
    });
  }

  private drawCollectionEggs(): void {
    const extraWidth = Math.max(0, (this.lastVisibleWidth - W) / 2);
    const nodes = getMapNodes(this.state).filter((node) => node.visible !== false);
    const discovered = this.state.library.eggs;
    const configured = nodes.filter((node) => node.hiddenTotal > 0);
    if (configured.length === 0 && discovered.length === 0) {
      this.cardPanel(320, 250, 640, 200, new Color(250, 250, 247, 255));
      this.text('本关彩蛋还在制作中', 640, 368, 24, C.ink, 500, 'CENTER', true);
      this.text('关卡配置好彩蛋后，发现记录会出现在这里。', 640, 322, 16, C.muted, 560, 'CENTER');
      return;
    }
    const visibleRows = 6;
    const maxScroll = Math.max(0, nodes.length - visibleRows);
    this.collectionScrollRow = Math.min(this.collectionScrollRow, maxScroll);
    nodes.slice(this.collectionScrollRow, this.collectionScrollRow + visibleRows).forEach((node, index) => {
      const y = 485 - index * 66;
      const found = node.hiddenFound;
      const total = node.hiddenTotal;
      this.text(node.title + ' · ' + node.place, 105, y, 26, C.ink, 445, 'LEFT', true);
      this.text(
        total > 0 ? '彩蛋 ' + found + ' / ' + total : found > 0 ? '已发现 ' + found : '本关暂未配置',
        585 + extraWidth * 0.35,
        y,
        24,
        total > 0 && found >= total ? C.green : C.muted,
        230,
        'LEFT',
      );
      const titles = discovered.filter((egg) => egg.levelId === node.levelId).map((egg) => egg.title);
      this.text(titles.length > 0 ? titles.join('、') : '—', 875 + extraWidth * 0.9, y, 24, titles.length > 0 ? C.ink : C.muted, 280, 'LEFT');
      this.road(105, y - 28, 1160 + extraWidth, y - 28, 1, new Color(228, 229, 225, 255));
    });
  }

  private scrollCollection(delta: number, maxScroll: number): void {
    const next = Math.max(0, Math.min(maxScroll, this.collectionScrollRow + delta));
    if (next === this.collectionScrollRow) return;
    this.collectionScrollRow = next;
    this.render();
  }

  private shortDate(timestamp: number): string {
    const date = new Date(timestamp);
    const pad = (value: number): string => (value < 10 ? '0' : '') + value;
    return pad(date.getMonth() + 1) + '/' + pad(date.getDate());
  }

  private drawRecords(): void {
    this.pageHeading('个人记录', '每一关的通关状态、最好用时和图鉴收集情况');
    const summary = buildRecordsSummary(this.state);
    const cards: Array<{ label: string; value: string; color: Color }> = [
      { label: '已通关', value: summary.cleared + ' / ' + summary.total, color: C.mint },
      {
        label: '平均最好成绩',
        value: summary.averageBestSec === null ? '--:--' : formatTime(summary.averageBestSec),
        color: C.yellow,
      },
      {
        label: '最快一关',
        value: summary.bestSec === undefined ? '--:--' : formatTime(summary.bestSec),
        color: C.blue,
      },
      {
        label: '图鉴收藏',
        value: summary.comicCardCount + ' 张漫画卡 · ' + summary.eggCount + ' 彩蛋',
        color: C.coral,
      },
    ];

    // 左侧总览，右侧明细；不再把四张统计卡横着铺满。
    this.cardPanel(70, 100, 280, 430, new Color(255, 252, 246, 245));
    this.text('本机档案', 98, 492, 13, C.muted, 160, 'LEFT', true);
    cards.forEach((card, index) => {
      const y = 430 - index * 92;
      this.roundRect(this.root!, 6, 44, 98, y - 22, card.color, new Color(0, 0, 0, 0), 3);
      this.text(card.label, 118, y + 12, 13, C.muted, 190, 'LEFT', true);
      this.text(card.value, 118, y - 12, 22, C.ink, 200, 'LEFT', true);
    });

    this.cardPanel(380, 100, 830, 430, new Color(255, 252, 246, 235));
    this.text('关卡明细', 410, 480, 19, C.ink, 300, 'LEFT', true);
    this.road(408, 462, 1182, 462, 1, C.lineSoft);

    this.text('关卡', 410, 438, 14, C.muted, 100, 'LEFT', true);
    this.text('地点', 540, 438, 14, C.muted, 260, 'LEFT', true);
    this.text('状态', 840, 438, 14, C.muted, 100, 'LEFT', true);
    this.text('最好用时', 1000, 438, 14, C.muted, 100, 'LEFT', true);
    this.text('彩蛋', 1110, 438, 14, C.muted, 80, 'LEFT', true);

    const rows = buildLevelRecordRows(this.state);
    const visibleRows = 5;
    const maxScroll = Math.max(0, rows.length - visibleRows);
    this.recordsScrollIndex = Math.min(this.recordsScrollIndex, maxScroll);
    rows.slice(this.recordsScrollIndex, this.recordsScrollIndex + visibleRows).forEach((row, index) => {
      const y = 404 - index * 50;
      if (index % 2 === 1) {
        this.roundRect(this.root!, 790, 38, 404, y - 19, new Color(255, 255, 255, 95), new Color(0, 0, 0, 0), 8);
      }
      this.text(row.title, 410, y, 18, C.ink, 110, 'LEFT', true);
      this.text(row.place, 540, y, 17, C.ink, 280, 'LEFT');
      this.text(this.stateTextFromState(row.state), 840, y, 16, this.stateColorFromState(row.state), 100, 'LEFT', true);
      this.text(row.bestText, 1000, y, 16, row.bestSec === undefined ? C.muted : C.ink, 100, 'LEFT');
      this.text(
        row.state === 'completed' && this.state.library.eggTotals[row.levelId] > 0
          ? this.state.library.eggs.filter((egg) => egg.levelId === row.levelId).length + ' / ' + this.state.library.eggTotals[row.levelId]
          : '—',
        1110,
        y,
        16,
        C.muted,
        80,
        'LEFT',
      );
    });

    this.button('搭档档案', 790, 592, 130, 40, () => this.openPartners(), C.white, C.ink);
    this.button('打开成就图鉴', 960, 592, 160, 40, () => {
      this.collectionTab = 'levels';
      this.setState(navigateTo(this.state, 'collection'));
    }, C.white, C.ink);
    this.button('返回首页', 1150, 592, 120, 40, () => this.setState(navigateTo(this.state, 'home')), C.blueDeep, C.white);
  }

  private scrollRecords(delta: number, maxScroll: number): void {
    const next = Math.max(0, Math.min(maxScroll, this.recordsScrollIndex + delta));
    if (next === this.recordsScrollIndex) return;
    this.recordsScrollIndex = next;
    this.render();
  }

  private scrollRanking(delta: number, maxScroll: number): void {
    const next = Math.max(0, Math.min(maxScroll, this.rankingScrollRow + delta));
    if (next === this.rankingScrollRow) return;
    this.rankingScrollRow = next;
    this.render();
  }

  private async loadRecordsStats(): Promise<void> {
    if (this.recordsLoaded || this.recordsLoading) return;
    if (!this.cloudApi) {
      this.recordsLoaded = true;
      this.recordsNotice = '';
      return;
    }
    this.recordsLoading = true;
    this.recordsNotice = '正在同步服务端记录...';
    if (this.state.page === 'records') this.render();
    try {
      const profile = await this.cloudApi.profile();
      this.state = applyPlayerStats(this.state, {
        clearedCount: profile.clearedCount,
        totalTimeMs: profile.totalTimeMs,
      });
      this.recordsLoaded = true;
      this.recordsNotice = '';
    } catch (error) {
      // 统计拉不到不是致命问题：页面继续显示本机记录，只提示一下。
      this.recordsNotice = '服务端记录同步失败，以下为本机记录。';
      console.warn('[AppShellView] 个人统计同步失败', error);
    } finally {
      this.recordsLoading = false;
      if (this.state.page === 'records') this.render();
    }
  }

  /** 关卡目录/记录页共用的状态色。MapNodeView 的版本需要节点对象，这里只要状态。 */
  private stateColorFromState(state: 'locked' | 'unlocked' | 'completed'): Color {
    if (state === 'completed') return C.green;
    if (state === 'unlocked') return C.blueDeep;
    return C.locked;
  }

  private stateTextFromState(state: 'locked' | 'unlocked' | 'completed'): string {
    if (state === 'completed') return '已通关';
    if (state === 'unlocked') return '可挑战';
    return '未解锁';
  }

  // ------------------------------------------------------------ 排行榜 / 搭档档案

  private openRanking(): void {
    const levelId = defaultRankingLevel(this.state);
    this.rankingLevelId = levelId;
    this.rankingTab = 'solo';
    this.rankingScrollRow = 0;
    this.rankingEntries = [];
    this.rankingMine = null;
    this.rankingTotal = 0;
    this.rankingNotice = '';
    this.rankingLoading = true;
    this.setState(navigateTo(this.state, 'ranking'));
    void this.loadRanking(levelId, true);
  }

  private shareRoomInviteFromRoom(): void {
    const code = this.state.room?.inviteCode || '';
    if (!code) return;
    const shared = this.shareRoomInvite(code, '好友');
    this.noticeText = shared
      ? '邀请已发出，等好友点开卡片加入。'
      : '房间码 ' + code + '，当前环境不能分享，请手动发给好友。';
    this.render();
  }

  private openPartnerInviteForRoom(): void {
    this.inviteReturnToRoom = true;
    this.openPartners();
  }

  private openPartners(): void {
    this.partnerEntries = [];
    this.rankingNotice = '';
    this.rankingLoading = true;
    this.setState(navigateTo(this.state, 'partners'));
    void this.loadPartners(true);
  }

  private async loadRanking(levelId: string, preloading = false): Promise<void> {
    if (this.rankingLoading && !preloading) return;
    const mode: RankingMode = this.rankingTab === 'duo' ? 'duo' : 'solo';
    this.rankingLoading = true;
    this.rankingNotice = '';
    try {
      if (!this.cloudApi) throw new Error('offline');
      const data = await this.cloudApi.call<unknown>('rank.level', { levelId, mode, limit: 50 });
      const board = normalizeRankingBoard(data);
      this.rankingEntries = board.list;
      this.rankingMine = board.mine;
      this.rankingTotal = board.total;
      const avatarIds: Array<string | undefined> = [];
      for (const entry of board.list) {
        avatarIds.push(entry.avatarUrl);
        for (const player of entry.players) avatarIds.push(player.avatarUrl);
      }
      this.prefetchAvatars(avatarIds);
    } catch (error) {
      const board = demoRanking(levelId, mode);
      this.rankingEntries = board.list;
      this.rankingMine = null;
      this.rankingTotal = board.total;
      this.rankingNotice = '排行榜接口调用失败，当前为示例数据';
    } finally {
      this.rankingLoading = false;
      if (this.state.page === 'ranking') this.render();
    }
  }

  private async loadPartners(preloading = false): Promise<void> {
    if (this.rankingLoading && !preloading) return;
    this.rankingLoading = true;
    this.rankingNotice = '';
    try {
      if (!this.cloudApi) throw new Error('offline');
      const data = await this.cloudApi.call<unknown>('partner.list', { limit: 20 });
      const partners = normalizePartners(data);
      this.partnerEntries = partners;
      this.prefetchAvatars(partners.map((partner) => partner.avatarUrl));
    } catch (error) {
      this.partnerEntries = demoPartners();
      this.rankingNotice = '搭档档案接口调用失败，当前为示例数据';
    } finally {
      this.rankingLoading = false;
      if (this.state.page === 'partners' || this.state.page === 'ranking') this.render();
    }
  }

  private drawRanking(): void {
    this.pageHeading('排行榜', '按关卡查看单人 / 双人最好成绩');
    const node = MAP_NODES.filter((item) => item.levelId === this.rankingLevelId)[0];
    const modeLabel = this.rankingTab === 'duo' ? '双人' : '单人';

    // 左侧筛选栏
    this.cardPanel(70, 100, 280, 430, new Color(255, 252, 246, 245));
    const modes: Array<{ id: RankingTab; label: string }> = [
      { id: 'solo', label: '单人' },
      { id: 'duo', label: '双人' },
    ];
    modes.forEach((mode, index) => {
      const x = 170 + index * 100;
      const active = this.rankingTab === mode.id;
      this.button(mode.label, x, 480, 92, 34, () => {
        this.rankingTab = mode.id;
        this.rankingScrollRow = 0;
        this.rankingEntries = [];
        this.rankingMine = null;
        this.rankingTotal = 0;
        this.rankingLoading = true;
        void this.loadRanking(this.rankingLevelId, true);
        this.render();
      }, active ? C.blueDeep : C.paper, active ? C.white : C.ink);
    });

    RANKING_LEVEL_IDS.forEach((levelId, index) => {
      const y = 410 - index * 30;
      const levelNode = MAP_NODES.filter((item) => item.levelId === levelId)[0];
      const active = this.rankingLevelId === levelId;
      if (active) {
        this.roundRect(this.root!, 236, 30, 98, y - 15, C.blueDeep, new Color(0, 0, 0, 0), 8);
      }
      this.text(levelNode ? levelNode.title.replace('第 ', '').replace(' 关', '') : levelId, 118, y, 14, active ? C.white : C.muted, 30, 'CENTER', true);
      this.text(levelNode ? levelNode.place : levelId, 140, y, 14, active ? C.white : C.ink, 170, 'LEFT', true);
      this.button('', 216, y, 236, 30, () => {
        this.rankingLevelId = levelId;
        this.rankingScrollRow = 0;
        this.rankingEntries = [];
        this.rankingMine = null;
        this.rankingTotal = 0;
        this.rankingLoading = true;
        void this.loadRanking(levelId, true);
        this.render();
      }, new Color(0, 0, 0, 0), C.white, false);
    });

    // 右侧榜单
    this.cardPanel(380, 100, 830, 430, new Color(255, 252, 246, 235));
    this.text(node ? node.title + ' · ' + node.place : this.rankingLevelId, 410, 480, 19, C.ink, 520, 'LEFT', true);
    this.text(
      modeLabel + '榜 · ' + (this.rankingMine ? '第 ' + this.rankingMine.rank + ' 名 / ' + this.rankingTotal + ' 人' : '共 ' + this.rankingTotal + ' 人'),
      1010,
      480,
      13,
      C.muted,
      170,
      'LEFT',
    );
    this.road(408, 462, 1182, 462, 1, C.lineSoft);

    this.text('名次', 420, 438, 14, C.muted, 80, 'LEFT', true);
    this.text('玩家', 500, 438, 14, C.muted, 380, 'LEFT', true);
    this.text('用时', 1030, 438, 14, C.muted, 100, 'LEFT', true);

    if (this.rankingLoading && this.rankingEntries.length === 0) {
      this.text('正在加载榜单...', 795, 300, 18, C.muted, 500, 'CENTER');
      return;
    }
    if (this.rankingEntries.length === 0) {
      this.text('这一关还没有排行数据', 795, 320, 20, C.ink, 500, 'CENTER', true);
      this.text('通关后成绩会出现在这里。', 795, 286, 14, C.muted, 500, 'CENTER');
      return;
    }

    const visibleRows = 5;
    const maxScroll = Math.max(0, this.rankingEntries.length - visibleRows);
    this.rankingScrollRow = Math.min(this.rankingScrollRow, maxScroll);
    this.rankingEntries
      .slice(this.rankingScrollRow, this.rankingScrollRow + visibleRows)
      .forEach((entry, index) => {
        const y = 404 - index * 50;
        if (index % 2 === 1) {
          this.roundRect(this.root!, 790, 38, 404, y - 19, new Color(255, 255, 255, 95), new Color(0, 0, 0, 0), 8);
        }
        if (entry.isMe) {
          this.roundRect(this.root!, 790, 38, 404, y - 19, new Color(255, 244, 214, 210), new Color(0, 0, 0, 0), 10);
        }
        const medalColor = entry.rank === 1 ? C.yellow : entry.rank === 2 ? C.mint : entry.rank === 3 ? C.coral : new Color(236, 238, 241, 255);
        this.circle(430, y, 15, medalColor, C.line);
        this.text(rankLabel(entry.rank), 430, y, 14, C.ink, 30, 'CENTER', true);
        const firstPlayer = entry.players[0];
        this.drawAvatarCircle(486, y, 14, firstPlayer?.nickname || entry.nickname || '友', firstPlayer?.avatarUrl || entry.avatarUrl, new Color(232, 238, 230, 255));
        const names = entry.players.length > 0 ? entry.players.map((player) => player.nickname) : [entry.nickname];
        const isMe = entry.players.some((player) => player.isMe) || entry.isMe;
        this.text(names.join(' / ') + (isMe ? '（我）' : ''), 512, y, 18, isMe ? C.blueDeep : C.ink, 470, 'LEFT', true);
        this.text(formatTime(entry.timeSec), 1030, y, 17, C.ink, 110, 'LEFT');
      });

    this.textButton('刷新榜单', 1150, 70, 120, 32, () => {
      void this.loadRanking(this.rankingLevelId);
    }, C.blueDeep);
    if (this.rankingNotice) this.text(this.rankingNotice, 410, 70, 12, C.coral, 700, 'LEFT');
  }

  private drawPartnersPage(): void {
    this.pageHeading('搭档档案', '');
    this.drawPartnerArchive();
    if (this.rankingLoading) this.text('正在加载...', 70, 118, 13, C.muted, 300, 'LEFT');
    else if (this.rankingNotice) this.text(this.rankingNotice, 70, 118, 13, C.coral, 760, 'LEFT');
    this.textButton('刷新档案', 1160, 96, 130, 34, () => {
      void this.loadPartners();
    }, C.blueDeep);
  }

  private rankingTabBar(): void {
    const tabs: Array<{ id: RankingTab; label: string }> = [
      { id: 'solo', label: '单人榜' },
      { id: 'duo', label: '双人榜' },
    ];
    // 分段控件底板，让单/双人切换看起来是一组，而不是两个散按钮。
    this.roundRect(this.root!, 252, 42, 838, 571, new Color(255, 250, 240, 210), C.lineSoft, 12);
    tabs.forEach((tab, index) => {
      const x = 900 + index * 130;
      const active = this.rankingTab === tab.id;
      this.textButton(tab.label, x, 592, 116, 38, () => {
        this.rankingTab = tab.id;
        this.rankingScrollRow = 0;
        this.rankingEntries = [];
        this.rankingMine = null;
        this.rankingTotal = 0;
        this.rankingLoading = true;
        void this.loadRanking(this.rankingLevelId, true);
        this.render();
      }, active ? C.blueDeep : C.muted, new Color(0, 0, 0, 0));
      if (active) this.rect(this.root!, 92, 3, x - 42, 568, C.blueDeep);
    });
  }

  private drawRankingLevels(): void {
    RANKING_LEVEL_IDS.forEach((levelId, index) => {
      const x = 96 + index * 104;
      const node = MAP_NODES.filter((item) => item.levelId === levelId)[0];
      const active = this.rankingLevelId === levelId;
      this.button(
        node ? node.title.replace('第 ', '').replace(' 关', '') : levelId,
        x,
        500,
        84,
        32,
        () => {
          this.rankingLevelId = levelId;
          this.rankingScrollRow = 0;
          this.rankingEntries = [];
          this.rankingMine = null;
          this.rankingTotal = 0;
          this.rankingLoading = true;
          void this.loadRanking(levelId, true);
          this.render();
        },
        active ? C.blueDeep : C.white,
        active ? C.white : C.ink,
      );
    });
    const node = MAP_NODES.filter((item) => item.levelId === this.rankingLevelId)[0];
    const modeLabel = this.rankingTab === 'duo' ? '双人' : '单人';
    // 当前关卡做成一条上下文栏，而不是悬在关卡按钮下面的孤立小字。
    this.roundRect(this.root!, 1084, 34, 96, 449, new Color(255, 252, 246, 215), C.lineSoft, 10);
    this.text(
      node ? node.title + ' · ' + node.place : this.rankingLevelId,
      116,
      466,
      16,
      C.ink,
      720,
      'LEFT',
      true,
    );
    this.text(modeLabel + '榜 · 共 ' + this.rankingTotal + ' 人', 980, 466, 13, C.muted, 180, 'LEFT');

    this.roundRect(this.root!, 1084, 30, 96, 409, new Color(255, 252, 246, 170), new Color(0, 0, 0, 0), 8);
    this.text('名次', 116, 424, 16, C.muted, 80, 'LEFT', true);
    this.text('玩家', 200, 424, 16, C.muted, 420, 'LEFT', true);
    this.text('用时', 760, 424, 16, C.muted, 120, 'LEFT', true);
    this.road(96, 396, 1180, 396, 1, new Color(226, 222, 212, 255));

    if (this.rankingLoading && this.rankingEntries.length === 0) {
      this.cardPanel(340, 190, 600, 160, new Color(250, 250, 247, 255));
      this.text('正在加载榜单...', 640, 270, 20, C.muted, 520, 'CENTER');
      return;
    }
    if (this.rankingEntries.length === 0) {
      this.cardPanel(340, 190, 600, 160, new Color(250, 250, 247, 255));
      this.text('这一关还没有排行数据', 640, 292, 22, C.ink, 520, 'CENTER', true);
      this.text('通关后成绩会出现在这里。', 640, 254, 15, C.muted, 520, 'CENTER');
      return;
    }

    // 和「关卡彩蛋」一样按行滚动：最多显示 6 行，上下拖动翻看
    const visibleRows = 5;
    const rowHeight = 52;
    const maxScroll = Math.max(0, this.rankingEntries.length - visibleRows);
    this.rankingScrollRow = Math.min(this.rankingScrollRow, maxScroll);
    this.rankingEntries
      .slice(this.rankingScrollRow, this.rankingScrollRow + visibleRows)
      .forEach((entry, index) => {
        const y = 362 - index * 50;
        if (index % 2 === 1) {
          this.roundRect(this.root!, 1084, 38, 96, y - 19, new Color(255, 255, 255, 95), new Color(0, 0, 0, 0), 8);
        }
        if (entry.isMe) {
          this.roundRect(this.root!, 1084, 38, 96, y - 19, new Color(255, 244, 214, 210), new Color(0, 0, 0, 0), 10);
        }
        const medalColor = entry.rank === 1 ? C.yellow : entry.rank === 2 ? C.mint : entry.rank === 3 ? C.coral : new Color(236, 238, 241, 255);
        this.circle(120, y, 16, medalColor, C.line);
        this.text(rankLabel(entry.rank), 120, y, 15, C.ink, 32, 'CENTER', true);
        const firstPlayer = entry.players[0];
        this.circle(190, y, 15, new Color(232, 238, 230, 255), C.line);
        this.text(((firstPlayer?.nickname || entry.nickname || '友')).slice(0, 1), 190, y, 14, C.ink, 30, 'CENTER', true);
        // 服务端按队伍返回 players：单人 1 项、双人 2 项；isMe 逐项判断，不用昵称比对。
        const names = entry.players.length > 0 ? entry.players.map((player) => player.nickname) : [entry.nickname];
        const isMe = entry.players.some((player) => player.isMe) || entry.isMe;
        this.text(names.join(' / ') + (isMe ? '（我）' : ''), 220, y, 20, isMe ? C.blueDeep : C.ink, 500, 'LEFT', true);
        this.text(formatTime(entry.timeSec), 760, y, 19, C.ink, 120, 'LEFT');
      });

    if (this.rankingMine) {
      this.text(
        '我的名次：第 ' + this.rankingMine.rank + ' 名 / 共 ' + this.rankingTotal + ' 人',
        96,
        120,
        14,
        C.blueDeep,
        620,
        'LEFT',
        true,
      );
    } else {
      this.text('暂无成绩，通关后自动上榜。', 96, 120, 14, C.muted, 500, 'LEFT');
    }
  }

  private drawPartnerArchive(): void {
    if (this.rankingLoading && this.partnerEntries.length === 0) {
      this.cardPanel(340, 240, 600, 170, new Color(250, 250, 247, 255));
      this.text('正在加载搭档档案...', 640, 330, 20, C.muted, 520, 'CENTER');
      return;
    }
    if (this.partnerEntries.length === 0) {
      this.cardPanel(340, 240, 600, 170, new Color(250, 250, 247, 255));
      this.text('还没有搭档记录', 640, 350, 22, C.ink, 520, 'CENTER', true);
      this.text('和好友一起通关后，这里会出现合作记录。', 640, 310, 15, C.muted, 520, 'CENTER');
      return;
    }
    const pageCount = Math.max(1, Math.ceil(this.partnerEntries.length / 4));
    this.partnerPage = Math.max(0, Math.min(pageCount - 1, this.partnerPage));
    this.partnerEntries.slice(this.partnerPage * 4, this.partnerPage * 4 + 4).forEach((partner, index) => {
      const y = 466 - index * 78;
      this.roundRect(this.root!, 1084, 66, 96, y - 33, new Color(252, 252, 249, 255), new Color(232, 232, 226, 255), 12);
      this.drawAvatarCircle(134, y + 6, 24, partner.nickname, partner.avatarUrl, C.mint);
      this.text(partner.nickname, 176, y + 14, 20, C.ink, 230, 'LEFT', true);
      this.text(partnerSummary(partner), 176, y - 14, 15, C.muted, 620, 'LEFT');
      const best = partnerBestTime(partner);
      this.text(best ? '合作最佳 ' + best : '', 800, y - 14, 14, C.muted, 200, 'LEFT');
      const invited = this.invitedPartnerId === partner.partnerId && Date.now() < this.invitedUntil;
      this.button(invited ? '已邀请' : '邀请', 1110, y, 100, 38, () => {
        if (!invited) void this.invitePartner(partner);
      }, invited ? C.locked : C.blueDeep, C.white);
    });
    if (pageCount > 1) {
      this.button('上一页', 470, 150, 110, 36, () => {
        this.partnerPage = Math.max(0, this.partnerPage - 1);
        this.render();
      }, C.white, C.ink);
      this.text('第 ' + (this.partnerPage + 1) + ' / ' + pageCount + ' 页', 640, 150, 15, C.muted, 180, 'CENTER');
      this.button('下一页', 810, 150, 110, 36, () => {
        this.partnerPage = Math.min(pageCount - 1, this.partnerPage + 1);
        this.render();
      }, C.white, C.ink);
    }
  }

  private async invitePartner(partner: PartnerEntry): Promise<void> {
    if (this.invitedPartnerId === partner.partnerId && Date.now() < this.invitedUntil) return;
    let code = this.state.room?.inviteCode || '';
    if (!code) {
      const created = await this.createRoomForInvite();
      if (!created) return;
      code = created;
    }
    this.invitedPartnerId = partner.partnerId;
    this.invitedUntil = Date.now() + 60000;
    this.waitingInviteCode = code;
    this.waitingInviteName = partner.nickname;
    this.waitingInviteUntil = Date.now() + 120000;
    const shared = this.shareRoomInvite(code, partner.nickname);
    this.roomStateSyncElapsed = 999;
    this.roomStateRequestCode = null;
    const backToRoom = this.inviteReturnToRoom;
    this.inviteReturnToRoom = false;
    if (backToRoom) {
      this.noticeText = shared
        ? '邀请已发出，等待 ' + partner.nickname + ' 加入房间。'
        : '房间码 ' + code + '，当前环境不能自动分享，请把房间码发给搭档。';
      this.setState(navigateTo(this.state, 'room'));
    } else {
      this.noticeText = shared
        ? '邀请已发给 ' + partner.nickname + '，对方加入后自动进入房间。'
        : '房间码 ' + code + '，当前环境不能自动分享，请把房间码发给搭档。';
      this.render();
    }
  }

  /** 搭档档案里建房：只建房间，不跳房间页，等对方加入后再跳。 */
  private async createRoomForInvite(): Promise<string | null> {
    if (!this.cloudApi) {
      this.noticeText = '请先完成微信登录，再创建云房间。';
      this.render();
      return null;
    }
    try {
      const selected = getSelectedMapNode(this.state);
      const created = await this.cloudApi.createRoom(selected && selected.state !== 'locked' ? selected.levelId : 'GUIDE');
      this.cloudRoom = true;
      this.invalidateRoomStateRequest();
      this.resetRoomStartSchedule();
      this.state = { ...this.state, mode: 'duo' };
      this.applyRoomSnapshot(created);
      return created.code;
    } catch (error) {
      this.noticeText = this.cloudErrorText(error, '创建房间失败，请稍后重试。');
      this.render();
      return null;
    }
  }

  private shareRoomInvite(code: string, nickname: string): boolean {
    const wxApi = (globalThis as unknown as {
      wx?: {
        shareAppMessage?: (options: { title?: string; query?: string }) => void;
        getSystemInfoSync?: () => { platform?: string };
      };
    }).wx;
    if (!wxApi?.shareAppMessage) return false;
    try {
      // 开发者工具 / PC 微信不支持小游戏分享面板；直接提示房间码，真机再拉起分享。
      const platform = wxApi.getSystemInfoSync?.().platform;
      if (platform !== 'android' && platform !== 'ios') return false;
      wxApi.shareAppMessage({
        title: nickname + '，一起玩《知行谜站》！房间码 ' + code,
        query: 'roomCode=' + code + '&inviter=' + encodeURIComponent(this.state.profile?.nickname || '好友'),
      });
      return true;
    } catch (error) {
      console.warn('[AppShellView] 分享邀请失败', error);
      return false;
    }
  }

  private drawSettings(): void {
    this.pageHeading('设置', '');
    const profileX = 72;
    const profileY = 112;
    const profileW = 490;
    const profileH = 432;
    const settingsX = 594;
    const settingsY = 112;
    const settingsW = 614;
    const settingsH = 432;
    const profile = this.state.profile;
    this.cardPanel(profileX, profileY, profileW, profileH, new Color(255, 252, 246, 255));
    this.text('个人资料', profileX + 32, profileY + profileH - 42, 22, C.ink, 180, 'LEFT', true);
    const avatarX = profileX + 86;
    const avatarY = profileY + profileH - 142;
    this.drawAvatarCircle(avatarX, avatarY, 48, profile?.nickname || '我', profile?.avatarUrl, C.yellow);
    this.drawCameraBadge(avatarX - 34, avatarY - 34);
    this.button('', avatarX, avatarY, 112, 112, () => {
      this.chooseProfileAvatar();
    }, new Color(0, 0, 0, 0), C.white, false);
    this.text(profile?.nickname || '微信用户', profileX + 162, avatarY, 24, C.ink, 250, 'LEFT', true);
    this.profileNameInput(profileX + 180, profileY + 202, 280);
    this.button('保存昵称', profileX + profileW - 68, profileY + 202, 116, 42, () => this.saveProfile(), C.blueDeep, C.white);
    if (this.profileNoticeText) this.text(this.profileNoticeText, profileX + 32, profileY + 148, 13, C.blueDeep, 420, 'LEFT');
    // 「退出账户」挪到卡片右上角，把底部让给记录 / 反馈两个入口。
    this.textButton('退出账户', profileX + profileW - 70, profileY + profileH - 42, 112, 30, () => this.signOut(), C.coral, new Color(255, 240, 237, 255));
    this.button('个人记录', profileX + 132, profileY + 78, 186, 44, () => this.openRecords(), C.white, C.ink);
    this.button('意见反馈', profileX + 336, profileY + 78, 186, 44, () => this.openFeedback('settings'), C.blueDeep, C.white);
    if (this.adminAccess) {
      this.textButton('管理反馈 →', profileX + profileW / 2, profileY + 30, 210, 36, () => this.openAdminFeedback(), C.blueDeep);
    }

    this.cardPanel(settingsX, settingsY, settingsW, settingsH, new Color(255, 255, 255, 255));
    this.text('系统设置', settingsX + 32, settingsY + settingsH - 42, 22, C.ink, 180, 'LEFT', true);
    this.settingRow('背景音乐', this.state.settings.bgmEnabled, settingsX + 26, settingsY + 266);
    this.settingRow('操作音效', this.state.settings.sfxEnabled, settingsX + 26, settingsY + 154);
    this.settingRow('新手提示', this.state.settings.tutorialEnabled, settingsX + 26, settingsY + 42);
  }

  // ------------------------------------------------------------ 意见反馈（FR-14）

  private openRecords(): void {
    this.setState(navigateTo(this.state, 'records'));
    void this.loadRecordsStats();
  }

  private openFeedback(from: 'settings' | 'result' | 'room'): void {
    this.feedbackEntryPage = from;
    this.feedbackGuideOpen = true;
    this.feedbackStepIndex = 0;
    this.loadFeedbackStepFrames();
    this.render();
  }

  private loadFeedbackStepFrames(): void {
    if (this.feedbackStepLoading) return;
    this.feedbackStepLoading = true;
    for (let index = 0; index < 3; index += 1) {
      const path = 'images/feedback_step_' + (index + 1);
      resources.load(path, SpriteFrame, (error, frame) => {
        if (!error && frame) {
          this.feedbackStepFrames[index] = frame;
          if (this.feedbackGuideOpen) this.render();
          return;
        }
        resources.load(path + '/spriteFrame', SpriteFrame, (subError, subFrame) => {
          if (!subError && subFrame) {
            this.feedbackStepFrames[index] = subFrame;
            if (this.feedbackGuideOpen) this.render();
            return;
          }
          resources.load(path, ImageAsset, (imageError, image) => {
            if (imageError || !image) {
              console.warn('[AppShellView] 反馈步骤图加载失败', path, error, subError, imageError);
              return;
            }
            const texture = new Texture2D();
            texture.image = image;
            const frame = new SpriteFrame();
            frame.texture = texture;
            this.feedbackStepFrames[index] = frame;
            if (this.feedbackGuideOpen) this.render();
          });
        });
      });
    }
  }

  private drawFeedbackGuide(): void {
    const bleed = Math.max(0, (this.lastVisibleWidth - W) / 2);
    const overlay = this.rect(this.root!, W + bleed * 2, H, -bleed, 0, new Color(31, 42, 51, 155));
    overlay.on(Node.EventType.TOUCH_END, () => {}, this);
    this.cardPanel(250, 90, 780, 540, C.paper);
    this.text('意见反馈', 640, 586, 26, C.ink, 420, 'CENTER', true);
    this.text((this.feedbackStepIndex + 1) + ' / 3', 640, 552, 13, C.muted, 100, 'CENTER');

    const frame = this.feedbackStepFrames[this.feedbackStepIndex];
    if (frame) {
      const areaW = 640;
      const areaH = 330;
      const sourceW = frame.rect.width || 1;
      const sourceH = frame.rect.height || 1;
      const scale = Math.min(areaW / sourceW, areaH / sourceH);
      const width = sourceW * scale;
      const height = sourceH * scale;
      const image = this.makeNode('feedback-step-image', this.root!, width, height, 640, 350);
      const ui = image.getComponent(UITransform)!;
      ui.setAnchorPoint(0.5, 0.5);
      image.setPosition(640, 350, 0);
      const sprite = image.addComponent(Sprite);
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      sprite.spriteFrame = frame;
    } else {
      this.text('图片加载中…', 640, 350, 17, C.muted, 300, 'CENTER');
    }

    this.button('‹', 300, 350, 46, 46, () => {
      if (this.feedbackStepIndex > 0) {
        this.feedbackStepIndex -= 1;
        this.render();
      }
    }, this.feedbackStepIndex > 0 ? C.blueDeep : C.locked, C.white);
    this.button('›', 980, 350, 46, 46, () => {
      if (this.feedbackStepIndex < 2) {
        this.feedbackStepIndex += 1;
        this.render();
      }
    }, this.feedbackStepIndex < 2 ? C.blueDeep : C.locked, C.white);

    for (let index = 0; index < 3; index += 1) {
      this.circle(610 + index * 30, 165, 5, index === this.feedbackStepIndex ? C.blueDeep : C.locked);
    }
    this.button('关闭', 640, 120, 150, 40, () => {
      this.feedbackGuideOpen = false;
      this.render();
    }, C.blueDeep, C.white);
  }

  private async checkAdminAccess(): Promise<void> {
    const generation = ++this.adminAccessGeneration;
    try {
      const result = await this.cloudApi!.adminWhoami();
      if (generation !== this.adminAccessGeneration || !this.state.profile) return;
      this.adminAccess = result.isAdmin === true;
      if (this.state.page === 'settings') this.render();
    } catch (error) {
      if (generation !== this.adminAccessGeneration) return;
      this.adminAccess = false;
      console.warn('[AppShellView] 管理员身份检查失败', error);
    }
  }

  private openAdminFeedback(): void {
    if (!this.adminAccess || !this.cloudApi) return;
    this.adminStatusFilter = '';
    this.adminCategoryFilter = '';
    this.adminBeforeStack = [0];
    this.adminSelectedId = '';
    this.adminFeedbackItems = [];
    this.adminHasMore = false;
    this.adminError = '';
    this.setState(navigateTo(this.state, 'admin-feedback'));
    void this.loadAdminFeedback();
  }

  private async loadAdminFeedback(): Promise<void> {
    if (!this.adminAccess || !this.cloudApi || this.adminLoading) return;
    const generation = ++this.adminRequestGeneration;
    this.adminLoading = true;
    this.adminError = '';
    this.render();
    try {
      const before = this.adminBeforeStack[this.adminBeforeStack.length - 1];
      const result = await this.cloudApi.listAdminFeedback({
        status: this.adminStatusFilter || undefined,
        category: this.adminCategoryFilter || undefined,
        before: before || undefined,
        limit: 4,
      });
      if (generation !== this.adminRequestGeneration || this.state.page !== 'admin-feedback') return;
      this.adminFeedbackItems = result.list;
      this.adminHasMore = result.hasMore;
      this.adminNextBefore = result.nextBefore;
      if (!result.list.some((item) => item.feedbackId === this.adminSelectedId)) {
        this.adminSelectedId = result.list[0]?.feedbackId || '';
      }
    } catch (error) {
      if (generation !== this.adminRequestGeneration) return;
      if (error instanceof CloudError && error.code === 1002) {
        this.adminAccess = false;
        this.adminFeedbackItems = [];
        this.setState(navigateTo(this.state, 'settings'));
        this.profileNoticeText = '管理员权限已失效。';
      } else {
        this.adminError = this.cloudErrorText(error, '反馈加载失败，请重试。');
      }
    } finally {
      if (generation === this.adminRequestGeneration) {
        this.adminLoading = false;
        this.render();
      }
    }
  }

  private adminNextBefore = 0;

  private changeAdminFilter(status: AdminFeedbackStatus | '', category: AdminFeedbackCategory | ''): void {
    if (this.adminStatusFilter === status && this.adminCategoryFilter === category) return;
    this.adminStatusFilter = status;
    this.adminCategoryFilter = category;
    this.adminBeforeStack = [0];
    this.adminFeedbackItems = [];
    this.adminSelectedId = '';
    this.adminHasMore = false;
    void this.loadAdminFeedback();
  }

  private adminPage(delta: number): void {
    if (this.adminLoading) return;
    if (delta > 0) {
      if (!this.adminHasMore || !this.adminNextBefore) return;
      this.adminBeforeStack.push(this.adminNextBefore);
    } else if (this.adminBeforeStack.length > 1) {
      this.adminBeforeStack.pop();
    } else return;
    this.adminSelectedId = '';
    void this.loadAdminFeedback();
  }

  private drawAdminFeedback(): void {
    this.pageHeading('反馈管理', '');
    this.button('返回设置', 1140, 592, 130, 40, () => this.setState(navigateTo(this.state, 'settings')), C.white, C.ink);
    this.cardPanel(70, 112, 536, 432, new Color(255, 252, 246, 255));
    this.cardPanel(626, 112, 584, 432, C.white);
    const statuses: Array<{ value: AdminFeedbackStatus | ''; label: string }> = [
      { value: '', label: '全部' }, { value: 'open', label: '待处理' },
      { value: 'triaged', label: '处理中' }, { value: 'fixed', label: '已修复' }, { value: 'closed', label: '已关闭' },
    ];
    statuses.forEach((option, index) => {
      const selected = this.adminStatusFilter === option.value;
      this.button(option.label, 126 + index * 102, 505, 92, 34,
        () => this.changeAdminFilter(option.value, this.adminCategoryFilter),
        selected ? C.blueDeep : C.white, selected ? C.white : C.ink);
    });
    const categories: Array<{ value: AdminFeedbackCategory | ''; label: string }> = [
      { value: '', label: '全部类型' }, ...FEEDBACK_CATEGORIES.map((item) => ({ value: item.id, label: item.label })),
    ];
    categories.forEach((option, index) => {
      const selected = this.adminCategoryFilter === option.value;
      this.button(option.label, 126 + index * 102, 458, 92, 34,
        () => this.changeAdminFilter(this.adminStatusFilter, option.value),
        selected ? C.blueDeep : C.white, selected ? C.white : C.ink);
    });
    this.road(94, 428, 582, 428, 1, C.line);
    if (this.adminLoading) this.text('正在加载反馈…', 98, 392, 18, C.muted, 460, 'LEFT');
    else if (this.adminError) {
      this.text(this.shortMessage(this.adminError, 36), 98, 382, 17, C.coral, 460, 'LEFT');
      this.button('重试', 154, 324, 112, 38, () => { void this.loadAdminFeedback(); }, C.blueDeep, C.white);
    } else if (this.adminFeedbackItems.length === 0) {
      this.text('没有符合条件的反馈', 98, 382, 18, C.muted, 460, 'LEFT');
    } else {
      this.adminFeedbackItems.forEach((item, index) => {
        const y = 383 - index * 64;
        const selected = this.adminSelectedId === item.feedbackId;
        this.roundRect(this.root!, 486, 56, 94, y - 35, selected ? new Color(231, 239, 250, 255) : C.white, C.line, 7);
        this.text(this.shortMessage(item.content, 24), 110, y, 17, C.ink, 340, 'LEFT', true);
        this.text(formatFeedbackTime(item.createdAt) + ' · ' + feedbackCategoryLabel(item.category), 110, y - 23, 13, C.muted, 350, 'LEFT');
        this.text(this.adminStatusLabel(item.status), 480, y - 8, 14, selected ? C.blueDeep : C.muted, 88, 'CENTER', true);
        this.button('', 337, y - 8, 486, 56, () => { this.adminSelectedId = item.feedbackId; this.render(); }, new Color(0, 0, 0, 0), C.white, false);
      });
    }
    this.button('上一页', 180, 142, 120, 36, () => this.adminPage(-1), this.adminBeforeStack.length > 1 ? C.white : new Color(235, 237, 240, 255), C.ink);
    this.text(String(this.adminBeforeStack.length), 338, 142, 17, C.muted, 50, 'CENTER');
    this.button('下一页', 496, 142, 120, 36, () => this.adminPage(1), this.adminHasMore ? C.white : new Color(235, 237, 240, 255), C.ink);

    const item = this.adminFeedbackItems.find((entry) => entry.feedbackId === this.adminSelectedId);
    if (!item) {
      this.text('选择左侧反馈查看详情', 672, 360, 20, C.muted, 480, 'CENTER');
      return;
    }
    this.text(feedbackCategoryLabel(item.category), 656, 494, 22, C.ink, 250, 'LEFT', true);
    this.text(this.adminStatusLabel(item.status), 1110, 494, 17, C.blueDeep, 72, 'CENTER', true);
    this.text(formatFeedbackTime(item.createdAt), 656, 454, 16, C.muted, 520, 'LEFT');
    this.road(652, 428, 1182, 428, 1, C.line);
    const contentNode = this.makeNode('admin-feedback-content', this.root!, 520, 160, 654, 254);
    const contentLabel = contentNode.addComponent(Label);
    contentLabel.string = item.content;
    contentLabel.fontSize = 18;
    contentLabel.lineHeight = 27;
    contentLabel.color = C.ink;
    contentLabel.horizontalAlign = Label.HorizontalAlign.LEFT;
    contentLabel.verticalAlign = Label.VerticalAlign.TOP;
    contentLabel.enableWrapText = true;
    contentLabel.overflow = Label.Overflow.CLAMP;
    this.text('提交者 ' + this.shortMessage(item.openid, 25), 656, 232, 14, C.muted, 520, 'LEFT');
    this.text('房间 ' + (item.roomCode || '—') + '  ·  ' + (item.mode || '未指定模式') + (item.viewId ? ' / ' + item.viewId : ''), 656, 203, 14, C.muted, 520, 'LEFT');
    if (item.screenshotFileId) {
      this.button('查看截图', 735, 151, 156, 40, () => { void this.previewAdminScreenshot(item.screenshotFileId); }, C.blueDeep, C.white);
    }
    this.text('处理状态请在云开发控制台更新', 905, 151, 14, C.muted, 270, 'LEFT');
    if (this.adminError) this.text(this.shortMessage(this.adminError, 40), 656, 119, 13, C.coral, 520, 'LEFT');
  }

  private adminStatusLabel(status: AdminFeedbackStatus): string {
    return status === 'open' ? '待处理' : status === 'triaged' ? '处理中' : status === 'fixed' ? '已修复' : '已关闭';
  }

  private async previewAdminScreenshot(fileId: string): Promise<void> {
    try {
      await previewWechatImage(fileId);
    } catch (error) {
      this.adminError = this.cloudErrorText(error, '截图无法预览。');
      this.render();
    }
  }

  /** 反馈自动附带的上下文：关卡 / 模式 / 视角 / 来源页都从当前状态取 */
  private currentFeedbackContext(): FeedbackContext {
    const fromResult = this.feedbackEntryPage === 'result' && this.state.lastResult;
    const room = this.state.room;
    const levelId = (fromResult ? this.state.lastResult!.levelId : '')
      || room?.levelId
      || this.state.lastResult?.levelId
      || getSelectedMapNode(this.state)?.levelId
      || '';
    const node = MAP_NODES.filter((item) => item.levelId === levelId)[0];
    return buildFeedbackContext({
      levelId,
      levelTitle: node ? node.title + ' · ' + node.place : '',
      mode: this.state.mode,
      viewId: this.state.mode === 'duo' && room ? (room.myViewId || 'A') : null,
      page: this.feedbackEntryPage,
      roomCode: room?.inviteCode || '',
    });
  }

  private drawFeedback(): void {
    this.pageHeading('意见反馈', '');
    this.button('返回', 1180, 592, 120, 40, () => {
      this.setState(navigateTo(this.state, this.feedbackEntryPage));
    }, C.white, C.ink);

    const leftX = 70;
    const leftY = 120;
    const leftW = 700;
    const leftH = 430;
    const rightX = 800;
    const rightY = 120;
    const rightW = 410;
    const rightH = 430;
    // 左：类型 + 描述 + 截图
    this.cardPanel(leftX, leftY, leftW, leftH, new Color(255, 252, 246, 255));
    this.text('问题类型', leftX + 28, 506, 15, C.muted, 120, 'LEFT', true);
    FEEDBACK_CATEGORIES.forEach((option, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      const active = this.feedbackCategory === option.id;
      this.button(
        option.label,
        leftX + 100 + col * 170,
        466 - row * 50,
        152,
        40,
        () => {
          this.feedbackCategory = option.id;
          this.render();
        },
        active ? C.blueDeep : C.white,
        active ? C.white : C.ink,
      );
    });
    this.text('具体情况', leftX + 28, 344, 15, C.muted, 120, 'LEFT', true);
    this.feedbackContentInput(leftX + 28, 186, 644, 142);

    this.button(
      this.feedbackScreenshotBusy ? '正在上传…' : this.feedbackScreenshotFileId ? '重新选择' : '添加截图',
      leftX + 100,
      150,
      160,
      38,
      () => { void this.attachFeedbackScreenshot(); },
      C.white,
      C.ink,
    );
    if (this.feedbackScreenshotFileId) {
      this.text('已附加截图 ✓', leftX + 200, 150, 14, C.green, 160, 'LEFT', true);
      this.textButton('移除', leftX + 360, 150, 60, 30, () => {
        this.feedbackScreenshotFileId = '';
        this.feedbackScreenshotPreview = '';
        this.feedbackStatus = '';
        this.feedbackStatusKind = 'idle';
        this.render();
      }, C.coral);
    } else {
      this.text(
        '可选，最多一张',
        leftX + 200,
        150,
        13,
        C.muted,
        240,
        'LEFT',
      );
    }

    // 右：提交状态与最近记录
    this.cardPanel(rightX, rightY, rightW, rightH, new Color(255, 255, 255, 255));
    this.button(
      this.feedbackStatusKind === 'submitting' ? '正在提交…' : '提交反馈',
      rightX + rightW / 2,
      446,
      240,
      50,
      () => { void this.submitFeedback(); },
      this.feedbackStatusKind === 'submitting' ? C.locked : C.blueDeep,
      C.white,
    );
    if (this.feedbackStatus) {
      const color = this.feedbackStatusKind === 'error' ? C.coral : this.feedbackStatusKind === 'success' ? C.green : C.muted;
      this.text(this.feedbackStatus, rightX + 28, 392, 16, color, rightW - 56, 'LEFT');
    }

    this.road(rightX + 28, 356, rightX + rightW - 28, 356, 1, new Color(228, 229, 225, 255));
    this.text('最近提交', rightX + 28, 322, 17, C.ink, 140, 'LEFT', true);
    if (this.feedbackHistory.length === 0) {
      this.text('最近还没有提交反馈', rightX + 28, 280, 15, C.muted, rightW - 56, 'LEFT');
    } else {
      this.feedbackHistory.slice(0, 3).forEach((receipt, index) => {
        const y = 280 - index * 36;
        const statusText = receipt.status === 'submitted' ? '已提交' : '失败';
        const line = formatFeedbackTime(receipt.submittedAt) + ' · ' + feedbackCategoryLabel(receipt.category) + ' · ' + statusText;
        this.text(line, rightX + 28, y, 15, receipt.status === 'submitted' ? C.muted : C.coral, rightW - 56, 'LEFT');
      });
    }
  }

  private feedbackContentInput(x: number, y: number, width: number, height: number): void {
    const node = this.roundRect(this.root!, width, height, x, y, C.white, C.line, 10);
    const graphics = node.getComponent(Graphics)!;
    const redrawBorder = (color: Color, lineWidth: number): void => {
      graphics.clear();
      graphics.fillColor = C.white;
      graphics.roundRect(0, 0, width, height, 10);
      graphics.fill();
      graphics.strokeColor = color;
      graphics.lineWidth = lineWidth;
      graphics.roundRect(0, 0, width, height, 10);
      graphics.stroke();
    };
    const edit = node.addComponent(EditBox);
    edit.string = this.feedbackContent;
    edit.placeholder = '例如：第 3 关点了通知板没有反应，退出重进后好了。';
    edit.maxLength = 300;
    // ANY = 允许换行，微信端的原生输入框会按多行显示。
    edit.inputMode = EditBox.InputMode.ANY;
    if (edit.textLabel) {
      edit.textLabel.fontSize = 16;
      edit.textLabel.color = C.ink;
      this.layoutEditBoxLabel(edit.textLabel, width - 12, height);
    }
    if (edit.placeholderLabel) {
      edit.placeholderLabel.fontSize = 14;
      edit.placeholderLabel.color = C.muted;
      this.layoutEditBoxLabel(edit.placeholderLabel, width - 12, height);
    }
    edit.node.on('text-changed', () => {
      this.feedbackContent = edit.string;
    });
    edit.node.on('editing-did-began', () => redrawBorder(C.blueDeep, 3));
    edit.node.on('editing-did-ended', () => {
      this.feedbackContent = edit.string;
      redrawBorder(C.line, 2);
    });
  }

  private async attachFeedbackScreenshot(): Promise<void> {
    if (this.feedbackScreenshotBusy) return;
    this.feedbackScreenshotBusy = true;
    this.feedbackStatus = '';
    this.feedbackStatusKind = 'idle';
    this.render();
    try {
      const image = await chooseAndUploadWechatImage('feedback');
      this.feedbackScreenshotFileId = image.fileID;
      this.feedbackScreenshotPreview = image.previewUrl;
      this.feedbackStatus = '截图已附加，提交时会一起带上。';
      this.feedbackStatusKind = 'success';
    } catch (error) {
      this.feedbackStatus = this.shortMessage(
        error instanceof Error ? error.message : '截图上传失败，可先不带截图提交。',
        34,
      );
      this.feedbackStatusKind = 'error';
      console.warn('[AppShellView] 反馈截图上传失败', error);
    } finally {
      this.feedbackScreenshotBusy = false;
      this.render();
    }
  }

  private async submitFeedback(): Promise<void> {
    if (this.feedbackStatusKind === 'submitting') return;
    const contentError = validateFeedbackContent(this.feedbackContent);
    if (contentError) {
      this.feedbackStatus = contentError;
      this.feedbackStatusKind = 'error';
      this.render();
      return;
    }
    if (!this.cloudApi) {
      this.feedbackStatus = this.cloudInitFailed
        ? '云开发初始化失败，暂时提交不了反馈。'
        : '请在微信小游戏中提交反馈。';
      this.feedbackStatusKind = 'error';
      this.render();
      return;
    }

    const context = this.currentFeedbackContext();
    const submittedAt = Date.now();
    const payload = buildFeedbackPayload({
      category: this.feedbackCategory,
      content: this.feedbackContent,
      screenshotFileId: this.feedbackScreenshotFileId,
      context,
      submittedAt,
    });
    this.feedbackStatusKind = 'submitting';
    this.feedbackStatus = '正在提交...';
    this.render();
    try {
      await this.cloudApi.call('feedback.submit', { ...payload });
      this.recordFeedbackReceipt(payload, submittedAt, 'submitted', '已提交，感谢你的反馈！');
      this.feedbackContent = '';
      this.feedbackScreenshotFileId = '';
      this.feedbackScreenshotPreview = '';
      this.feedbackStatus = '已提交，感谢你的反馈！';
      this.feedbackStatusKind = 'success';
    } catch (error) {
      const message = this.cloudErrorText(error, '提交失败，请稍后重试。');
      this.recordFeedbackReceipt(payload, submittedAt, 'failed', message);
      // 失败不清空草稿：网络抖一下不该让玩家重新写一遍。
      this.feedbackStatus = '提交失败：' + this.shortMessage(message);
      this.feedbackStatusKind = 'error';
      console.warn('[AppShellView] 反馈提交失败', error);
    } finally {
      this.render();
    }
  }

  /** 状态行只有一行，长错误信息截断显示，完整内容留给回执和控制台 */
  private shortMessage(message: string, max = 30): string {
    const clean = message.replace(/\s+/g, ' ').trim();
    return clean.length > max ? clean.slice(0, max) + '…' : clean;
  }

  private recordFeedbackReceipt(
    payload: ReturnType<typeof buildFeedbackPayload>,
    submittedAt: number,
    status: 'submitted' | 'failed',
    message: string,
  ): void {
    const receipt: FeedbackReceipt = {
      localId: createFeedbackLocalId(submittedAt),
      category: payload.category,
      content: payload.content,
      screenshotAttached: payload.screenshotFileId !== '',
      submittedAt,
      status,
      message,
    };
    this.feedbackHistory = pushFeedbackReceipt(this.feedbackHistory, receipt);
    saveFeedbackHistory(this.store, this.feedbackHistory);
  }

  /**
   * 关卡没挂上时的兜底页。
   *
   * 正常路径根本走不到这里 —— `enterLevel()` 会直接挂 D 的关卡。只有场景里
   * 找不到 Canvas 节点时才落回来，说清楚缺什么。
   *
   * 这里原来放着「模拟通关并解锁下一站」的按钮（写死 286 秒），已删掉：
   * 真正的通关走 `mountLevel` 的 onComplete。
   */
  private drawLevelBridge(): void {
    const selected = getSelectedMapNode(this.state) || getMapNodes(this.state)[1];
    this.cardPanel(300, 175, 680, 330);
    this.text('关卡没能打开', 640, 430, 36, C.ink, 440, 'CENTER', true);
    this.text(selected.levelId + ' · ' + selected.place, 640, 380, 22, C.muted, 460, 'CENTER');
    this.text('场景里找不到 Canvas 节点，D 的 LevelMountView 没能挂载。', 640, 335, 18, C.muted, 620, 'CENTER');
    this.text('请确认默认场景还在、且 AppShellView 挂在 Canvas 上。', 640, 305, 18, C.muted, 620, 'CENTER');
    this.button('返回地图', 640, 235, 150, 46, () => this.startPlaying(navigateTo(this.state, 'map')), C.blueDeep, C.white);
  }

  private drawResult(): void {
    const result = this.state.lastResult;
    const node = result
      ? MAP_NODES.filter((item) => item.levelId === result.levelId)[0]
      : null;
    const nextNode = result
      ? MAP_NODES.filter((item) => result.unlockedNodeIds.indexOf(item.nodeId) >= 0)[0]
      : null;
    const bestTime = result ? this.state.bestTimes[result.levelId] : undefined;

    this.cardPanel(245, 118, 790, 435);
    this.text('通关结算', 640, 500, 38, C.green, 360, 'CENTER', true);
    this.text(node ? node.title + '：' + node.place : '本关', 640, 452, 24, C.ink, 650, 'CENTER', true);
    this.text('本次用时  ' + formatTime(result?.elapsedSec), 430, 395, 20, C.ink, 300, 'LEFT');
    this.text('最好用时  ' + formatTime(bestTime), 850, 395, 20, C.ink, 300, 'LEFT');

    const items = result?.collectedItems || [];
    this.text(
      items.length ? '收集线索：' + items.join('、') : '收集线索：本关没有额外线索',
      640,
      342,
      17,
      C.muted,
      650,
      'CENTER',
    );
    const eggs = result?.eggs;
    if (eggs && eggs.total > 0) {
      this.text(
        '本关彩蛋 ' + eggs.found + ' / ' + eggs.total + (eggs.titles.length > 0 ? '：' + eggs.titles.join('、') : '：还没有发现'),
        640,
        316,
        16,
        eggs.found >= eggs.total ? C.green : C.muted,
        650,
        'CENTER',
      );
    }
    this.text(
      nextNode ? '已解锁：' + nextNode.title + ' · ' + nextNode.place : '已完成当前章节，可回到地图继续探索。',
      640,
      292,
      17,
      C.green,
      650,
      'CENTER',
      true,
    );
    this.text('关卡进度已记录。', 640, 252, 15, C.muted, 500, 'CENTER');
    // 双人结算只回房间；单人回地图时继续保持游玩状态。
    if (this.state.room && this.cloudRoom) {
      this.button('返回房间', 640, 185, 210, 52, () => this.returnToRoom(), C.blueDeep, C.white);
    } else {
      this.button('回到地图', 535, 185, 190, 52, () => this.startPlaying(navigateTo(this.state, 'map')), C.blueDeep, C.white);
      this.button('查看图鉴', 745, 185, 190, 52, () => this.setState(navigateTo(this.state, 'collection')), C.white, C.ink);
    }
    this.textButton('保存纪念截图', 850, 96, 220, 34, () => {
      void this.saveResultPoster();
    }, C.blueDeep);
    this.textButton('遇到问题？反馈一下', 1140, 96, 200, 34, () => this.openFeedback('result'), C.muted);
    if (this.posterNotice) this.text(this.posterNotice, 850, 148, 12, C.muted, 420, 'CENTER');
  }

  /**
   * 通关纪念截图：把当前结算页画布导出成图片并保存到手机相册。
   *
   * 小游戏里拿不到 DOM，直接用微信给小游戏 Canvas 的 `toTempFilePath`；
   * 保存失败会给出可读提示（尤其是相册权限被拒的情况）。
   */
  private async saveResultPoster(): Promise<void> {
    if (this.posterBusy) return;
    const wxApi = (globalThis as unknown as { wx?: any }).wx;
    const canvas = (globalThis as unknown as { canvas?: any; GameGlobal?: { canvas?: any } }).canvas
      || (globalThis as unknown as { GameGlobal?: { canvas?: any } }).GameGlobal?.canvas;
    if (!wxApi || typeof wxApi.saveImageToPhotosAlbum !== 'function') {
      this.posterNotice = '当前环境不支持保存到相册';
      this.render();
      return;
    }
    this.posterBusy = true;
    this.posterNotice = '正在生成截图...';
    this.render();
    try {
      await requireWechatPrivacy();
      if (!canvas || typeof canvas.toTempFilePath !== 'function') {
        throw new Error('当前微信版本不支持画布导出');
      }
      const filePath = await new Promise<string>((resolve, reject) => {
        canvas.toTempFilePath({
          x: 0,
          y: 0,
          width: canvas.width,
          height: canvas.height,
          destWidth: canvas.width,
          destHeight: canvas.height,
          fileType: 'png',
          quality: 1,
          success: (res: { tempFilePath?: string }) => {
            if (res && res.tempFilePath) resolve(res.tempFilePath);
            else reject(new Error('截图没有返回文件路径'));
          },
          fail: (err: { errMsg?: string }) => reject(new Error(err?.errMsg || '生成截图失败')),
        });
      });
      await new Promise<void>((resolve, reject) => {
        wxApi.saveImageToPhotosAlbum({
          filePath,
          success: () => resolve(),
          fail: (err: { errMsg?: string }) => {
            const message = String(err?.errMsg || '');
            if (/auth|authorize|permission/i.test(message)) {
              reject(new Error('需要相册权限，请在设置里允许“保存到相册”'));
            } else {
              reject(new Error('保存到相册失败：' + message));
            }
          },
        });
      });
      this.posterNotice = '已保存到手机相册';
    } catch (error) {
      this.posterNotice = error instanceof Error ? error.message : '保存截图失败';
    } finally {
      this.posterBusy = false;
      if (this.state.page === 'result') this.render();
    }
  }

  /**
   * 失败结算（US07：一局结束——通关、失败或超时——都要看到结果与复盘）。
   *
   * 单人失败后由挂载层进入这里，不写通关进度。双人失败直接回房间。
   */
  private drawFailure(): void {
    const failure = this.state.lastFailure;
    const node = failure
      ? MAP_NODES.filter((item) => item.levelId === failure.levelId)[0]
      : null;
    const duoRoom = this.state.room && this.cloudRoom;

    this.cardPanel(245, 118, 790, 435);
    this.text('挑战失败', 640, 500, 38, C.coral, 360, 'CENTER', true);
    this.text(node ? node.title + '：' + node.place : '本关', 640, 452, 24, C.ink, 650, 'CENTER', true);
    this.text('本次用时  ' + formatTime(failure?.elapsedSec), 430, 398, 20, C.ink, 300, 'LEFT');
    this.text('结果  ' + this.failureReasonText(failure?.reason || ''), 850, 398, 18, C.coral, 320, 'LEFT', true);

    const items = failure?.collectedItems || [];
    this.text(
      items.length ? '已收集线索：' + items.join('、') : '已收集线索：本关没有额外线索',
      640,
      344,
      17,
      C.muted,
      650,
      'CENTER',
    );
    this.text(
      '失败不会影响已经解锁的关卡，也不会记录最好用时。',
      640,
      292,
      16,
      C.muted,
      650,
      'CENTER',
    );

    if (duoRoom) {
      this.button('返回房间', 560, 200, 200, 52, () => this.returnToRoom(), C.blueDeep, C.white);
      this.button('回到地图', 790, 200, 180, 52, () => this.startPlaying(navigateTo(this.state, 'map')), C.white, C.ink);
    } else {
      this.button('再来一次', 470, 200, 180, 52, () => this.retryFailedLevel(), C.blueDeep, C.white);
      this.button('回到地图', 670, 200, 170, 52, () => this.startPlaying(navigateTo(this.state, 'map')), C.white, C.ink);
      this.button('查看图鉴', 860, 200, 170, 52, () => this.setState(navigateTo(this.state, 'collection')), C.white, C.ink);
    }
    this.textButton('遇到问题？反馈一下', 1140, 96, 200, 34, () => this.openFeedback('result'), C.muted);
  }

  private failureReasonText(reason: string): string {
    if (reason === 'timeout') return '时间到';
    if (reason === 'attempts-exhausted') return '提交次数用完';
    return '没能完成';
  }

  private retryFailedLevel(): void {
    const failure = this.state.lastFailure;
    if (!failure) return;
    const node = MAP_NODES.filter((item) => item.levelId === failure.levelId)[0];
    if (!node) return;
    this.state = navigateTo({ ...this.state, selectedNodeId: node.nodeId }, 'map');
    this.render();
    this.enterLevel();
  }

  private async returnToRoom(): Promise<void> {
    const code = this.state.room?.inviteCode;
    if (!code || !this.cloudApi || !this.cloudRoom) return;
    try {
      const snapshot = await this.cloudApi.getRoomState(code);
      if (this.state.room?.inviteCode !== code) return;
      if (snapshot.status === 'closed') {
        this.closeRoomAndReturnHome();
        return;
      }
      this.noticeText = '';
      this.setState(navigateTo(this.state, 'room'));
      this.applyRoomSnapshot(snapshot);
    } catch (error) {
      if (error instanceof CloudError && (error.code === 2001 || error.code === 2003 || error.code === 2004)) {
        this.closeRoomAndReturnHome();
        return;
      }
      this.noticeText = this.cloudErrorText(error, '返回房间失败，请稍后重试。');
      this.render();
    }
  }

  private async signIn(): Promise<void> {
    if (!this.cloudApi) {
      this.noticeText = this.cloudInitFailed
        ? `云开发初始化失败，请检查 AppID ${MINI_PROGRAM_CONFIG.appId} 与环境 ID ${MINI_PROGRAM_CONFIG.cloudEnv}。`
        : '请在微信小游戏中登录。';
      this.render();
      return;
    }

    this.noticeText = '正在同步微信账号...';
    this.render();
    try {
      const profile = await this.cloudApi.login();
      const levelList = await this.cloudApi.list();
      let next = signinAsProfile(this.state, profile);
      // 服务端 → 本地的进度同步就在这儿做一次，是它的正确位置
      next = applyCloudLevelList(next, levelList.list);
      this.noticeText = '';
      this.setState(next);
      void this.checkAdminAccess();
      void this.loadCloudLibrary();
    } catch (error) {
      this.noticeText = this.cloudErrorText(error, '微信登录失败，请稍后重试。');
      this.render();
    }
  }

  private async loadCloudLibrary(): Promise<void> {
    if (!this.cloudApi) return;
    try {
      const remote = await this.cloudApi.call<PlayerLibrary>('library.get');
      if (!this.state.profile) return;
      const library = mergePlayerLibraries(this.state.library, libraryFromUnknown(remote));
      this.state = applyPlayerLibrary(this.state, library);
      this.state = this.restoreMapEggsFromLibrary(this.state);
      this.syncLocalMapEggsToCloud();
      this.persistLibrary(library);
      if (this.state.page === 'collection' || this.state.page === 'map') this.render();
    } catch (error) {
      console.warn('[AppShellView] 图鉴同步失败', error);
    }
  }

  private async createRoom(): Promise<void> {
    if (!this.cloudApi) {
      this.noticeText = '请先完成微信登录，再创建云房间。';
      this.render();
      return;
    }

    this.noticeText = '正在创建房间...';
    this.render();
    try {
      const selected = getSelectedMapNode(this.state);
      const created = await this.cloudApi.createRoom(selected && selected.state !== 'locked' ? selected.levelId : 'GUIDE');
      this.cloudRoom = true;
      this.invalidateRoomStateRequest();
      this.noticeText = '';
      this.resetRoomStartSchedule();
      this.state = { ...this.state, mode: 'duo', page: 'room' };
      this.applyRoomSnapshot(created);
    } catch (error) {
      this.noticeText = this.cloudErrorText(error, '创建房间失败，请稍后重试。');
      this.render();
    }
  }

  private async joinRoom(code: string): Promise<void> {
    const normalized = code.trim().toUpperCase();
    if (!this.cloudApi) {
      this.noticeText = '请先完成微信登录，再加入云房间。';
      this.render();
      return;
    }
    if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(normalized)) {
      this.noticeText = '房间码是 6 位大写字母或数字（不含 0、O、1、I）。';
      this.render();
      return;
    }

    this.noticeText = '正在加入房间...';
    this.render();
    try {
      const snapshot = await this.cloudApi.joinRoom(normalized);
      this.cloudRoom = true;
      this.invalidateRoomStateRequest();
      this.noticeText = '';
      this.resetRoomStartSchedule();
      this.state = { ...this.state, mode: 'duo', page: 'room' };
      this.applyRoomSnapshot(snapshot);
    } catch (error) {
      this.noticeText = this.cloudErrorText(error, '加入房间失败，请检查房间码。');
      this.render();
    }
  }

  private async leaveCurrentRoom(destination: RoomExitDestination = 'mode'): Promise<void> {
    if (this.roomLeaveRequestPending) return;
    const code = this.state.room?.inviteCode;
    this.roomLeaveRequestPending = true;
    this.render();
    if (this.cloudApi && this.cloudRoom && code) {
      // API-W8-FINAL §4：房主先 save.write 成功，再 room.leave。
      await this.cloudSaveWrite;
      try {
        await this.cloudApi.leaveRoom(code);
      } catch (error) {
        if (!(error instanceof CloudError && (error.code === 2001 || error.code === 2003 || error.code === 2004))) {
          this.roomLeaveRequestPending = false;
          this.roomExitDestination = null;
          this.noticeText = this.cloudErrorText(error, '退出房间失败，请稍后重试。');
          this.render();
          return;
        }
      }
    }
    if (code && this.state.room?.inviteCode !== code) {
      this.roomLeaveRequestPending = false;
      return;
    }
    this.cloudRoom = false;
    this.invalidateRoomStateRequest();
    this.roomLeaveRequestPending = false;
    this.roomExitDestination = null;
    this.roomStateSyncElapsed = 0;
    this.syncSeqRoomCode = null;
    this.syncIntervalSec = 1.2;
    this.syncIdleRounds = 0;
    this.cloudSaveAvailable = false;
    this.cloudSaveComplete = false;
    this.cloudSaveLoadCode = null;
    this.waitingInviteCode = null;
    this.waitingInviteName = '';
    this.waitingInviteUntil = 0;
    this.noticeText = '';
    this.resetRoomStartSchedule();
    // 人已经离开这个房间了，本地保存进度没有意义 —— 不然下次加入同码房间会误提示。
    if (code) clearDuoSession(this.store, code);
    this.duoSession = null;
    this.duoResumeDismissed = false;
    this.resumePromptPending = false;
    this.setState(navigateTo(leaveRoom(this.state), destination));
    if (destination === 'records') void this.loadRecordsStats();
  }

  private cloudErrorText(error: unknown, fallback: string): string {
    if (error instanceof CloudError) {
      if (error.code === 2001) return '房间不存在，请检查房间码。';
      if (error.code === 2002) return '房间已满，请换一个房间。';
      if (error.code === 2003 || error.code === 2004) return '房间已关闭，请返回重新开始。';
      if (error.code === 2005) return '只有房主可以执行此操作。';
    if (error.code === 3002) return '内容未通过审核，换一个试试。';
    if (error.code === 3005) return '这个昵称已经被别人用了，换一个吧。';
    if (error.code === 5001) return '审核服务开小差了，稍后再试。';
      if (error.code === 1001) return '微信身份失效，请重新进入小游戏。';
      return error.message.replace(/^\[云函数 \d+\] /, '');
    }
    return fallback;
  }

  private roomCodeInput(x: number, y: number, width = 150): void {
    const node = this.roundRect(this.root!, width, 42, x - width / 2, y - 21, C.white, C.line, 8);
    const graphics = node.getComponent(Graphics)!;
    const redrawBorder = (color: Color, lineWidth: number): void => {
      graphics.clear();
      graphics.fillColor = C.white;
      graphics.roundRect(0, 0, width, 42, 8);
      graphics.fill();
      graphics.strokeColor = color;
      graphics.lineWidth = lineWidth;
      graphics.roundRect(0, 0, width, 42, 8);
      graphics.stroke();
    };
    const edit = node.addComponent(EditBox);
    edit.string = this.roomCode;
    edit.placeholder = '输入 6 位房间码';
    // 字号要设在自己的两个 Label 上 —— Cocos 3.8 的 EditBox 没有 fontSize 这个属性
    // （写 edit.fontSize 是 TS2339，typecheck:view 会红；运行时也只是静默无效）
    if (edit.textLabel) {
      edit.textLabel.fontSize = 15;
      edit.textLabel.color = C.ink;
      this.layoutEditBoxLabel(edit.textLabel, width, 42);
    }
    if (edit.placeholderLabel) {
      edit.placeholderLabel.fontSize = 15;
      edit.placeholderLabel.color = C.muted;
      this.layoutEditBoxLabel(edit.placeholderLabel, width, 42);
    }
    edit.maxLength = 6;
    edit.node.on('editing-did-began', () => redrawBorder(C.blueDeep, 3));
    edit.node.on('editing-did-ended', () => {
      this.roomCode = edit.string.trim().toUpperCase();
      redrawBorder(C.line, 2);
    });
  }

  private async copyRoomCode(code: string): Promise<void> {
    try {
      await requireWechatPrivacy();
    } catch {
      // 隐私拒绝时仍然允许手动记录房间码。
    }
    const runtime = (globalThis as {
      wx?: {
        setClipboardData?: (options: { data: string; success?: () => void; fail?: (error: unknown) => void }) => void;
        showModal?: (options: { title: string; content: string; showCancel?: boolean }) => void;
      };
    }).wx;
    if (runtime?.setClipboardData) {
      try {
        runtime.setClipboardData({
          data: code,
          success: () => this.showRoomCopyResult(true),
          fail: () => { void this.copyRoomCodeInBrowser(code); },
        });
        return;
      } catch {
        // 开发者工具里可能无法调用，继续尝试浏览器剪贴板。
      }
    }
    await this.copyRoomCodeInBrowser(code);
  }

  private showRoomCopyResult(copied: boolean): void {
    this.noticeText = copied ? '房间码已复制，可直接发给好友。' : '复制失败，请手动记录房间码。';
    if (!copied) {
      const wxApi = (globalThis as {
        wx?: { showModal?: (options: { title: string; content: string; showCancel?: boolean }) => void };
      }).wx;
      const code = this.state.room?.inviteCode || '';
      if (code) wxApi?.showModal?.({ title: '房间码', content: code, showCancel: false });
    }
    if (this.state.page === 'room') this.render();
  }

  private async copyRoomCodeInBrowser(code: string): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(code);
        this.showRoomCopyResult(true);
        return;
      } catch (_) {
        // 非安全上下文或权限拒绝时，再试兼容浏览器的复制方式。
      }
    }
    if (typeof document !== 'undefined' && document.body) {
      const input = document.createElement('textarea');
      try {
        input.value = code;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        const copied = document.execCommand('copy');
        this.showRoomCopyResult(copied);
        return;
      } catch (_) {
        // 页面会提示手动复制。
      } finally {
        input.remove();
      }
    }
    this.showRoomCopyResult(false);
  }

  private profileNameInput(x: number, y: number, width = 250): void {
    const height = 42;
    const node = this.roundRect(this.root!, width, height, x - width / 2, y - height / 2, C.white, C.line, 8);
    const graphics = node.getComponent(Graphics)!;
    const redrawBorder = (color: Color, lineWidth: number): void => {
      graphics.clear();
      graphics.fillColor = C.white;
      graphics.roundRect(0, 0, width, height, 8);
      graphics.fill();
      graphics.strokeColor = color;
      graphics.lineWidth = lineWidth;
      graphics.roundRect(0, 0, width, height, 8);
      graphics.stroke();
    };
    const edit = node.addComponent(EditBox);
    edit.string = this.profileNameDraft;
    edit.placeholder = '昵称';
    edit.maxLength = 16;
    if (edit.textLabel) {
      edit.textLabel.fontSize = 15;
      edit.textLabel.color = C.ink;
      this.layoutEditBoxLabel(edit.textLabel, width, height);
    }
    if (edit.placeholderLabel) {
      edit.placeholderLabel.fontSize = 15;
      edit.placeholderLabel.color = C.muted;
      this.layoutEditBoxLabel(edit.placeholderLabel, width, height);
    }
    edit.node.on('editing-did-began', () => redrawBorder(C.blueDeep, 3));
    edit.node.on('editing-did-ended', () => {
      this.profileNameDraft = edit.string.trim();
      redrawBorder(C.line, 2);
    });
  }

  private layoutEditBoxLabel(label: Label, width: number, height: number): void {
    const labelTransform = label.node.getComponent(UITransform) || label.node.addComponent(UITransform);
    labelTransform.setContentSize(width - 24, height);
    labelTransform.setAnchorPoint(0.5, 0.5);
    label.node.setPosition(new Vec3(width / 2, height / 2, 0));
    label.horizontalAlign = Label.HorizontalAlign.LEFT;
    label.verticalAlign = Label.VerticalAlign.CENTER;
    label.overflow = Label.Overflow.SHRINK;
  }

  private async saveProfile(): Promise<void> {
    const nickname = this.profileNameDraft.trim();
    if (!nickname || !this.state.profile) return;
    if (!this.cloudApi) {
      this.profileNoticeText = '请在微信小游戏中修改账号资料。';
      this.render();
      return;
    }
    try {
      this.profileNoticeText = '正在保存昵称...';
      this.render();
      const result = await this.cloudApi.updateProfile(nickname, this.state.profile.avatarUrl);
      this.profileNameDraft = '';
      this.profileNoticeText = '昵称已保存。';
      this.setState({
        ...this.state,
        profile: { ...this.state.profile, nickname: result.nickname },
      });
    } catch (error) {
      if (error instanceof CloudError && error.code === 3002) {
        this.profileNoticeText = '昵称未通过内容审核，换一个试试。';
        this.render();
        return;
      }
      if (error instanceof CloudError && error.code === 5001) {
        this.profileNoticeText = '审核服务开小差了，稍后再试。';
        this.render();
        return;
      }
      if (error instanceof CloudError && error.code === 3005) {
        this.profileNoticeText = '这个昵称已经被别人用了，换一个吧。';
        this.render();
        return;
      }
      if (error instanceof CloudError && error.code === 5000 && error.message.indexOf('auth.updateProfile') >= 0) {
        this.profileNoticeText = '保存昵称超时了，请稍后重试。';
        this.render();
        return;
      }
      this.profileNoticeText = this.cloudErrorText(error, '昵称保存失败，请稍后重试。');
      this.render();
    }
  }

  private async chooseProfileAvatar(): Promise<void> {
    if (!this.cloudApi || !this.state.profile) {
      this.profileNoticeText = '请先登录微信账号。';
      this.render();
      return;
    }

    let auditedFileID = '';
    try {
      this.profileNoticeText = '正在选择并压缩图片...';
      this.render();
      const picked = await chooseCompressedWechatImage();
      this.profileNoticeText = '正在上传到隔离区...';
      this.render();
      const ticket = await this.cloudApi.call<{ ticketId: string; cloudPath: string }>('media.prepareUpload', { purpose: 'avatar' });
      const uploadedFileId = await uploadWechatCloudFile(ticket.cloudPath, picked.filePath);
      this.profileNoticeText = '正在进行头像安全审核...';
      this.render();
      const audited = await this.cloudApi.call<{ fileID: string }>('media.auditImage', {
        ticketId: ticket.ticketId,
        fileID: uploadedFileId,
      });
      auditedFileID = audited.fileID;
      this.profileAvatarSource = picked.previewUrl;
    } catch (error) {
      if (error instanceof CloudError && error.code === 3002) {
        this.profileNoticeText = '这张图片未通过安全审核，请换一张。';
      } else if (error instanceof CloudError && error.code === 3003) {
        this.profileNoticeText = '这张图片格式不支持或太大（需 1MB 以内），请换一张。';
      } else if (error instanceof CloudError && error.code === 3004) {
        this.profileNoticeText = '图片审核失效了，请重新选一次。';
      } else if (error instanceof CloudError && error.code === 5001) {
        this.profileNoticeText = '审核服务开小差了，稍后再试。';
      } else {
        this.profileNoticeText = error instanceof Error ? error.message : '头像处理失败，请重试。';
      }
      console.warn('[AppShellView] 头像上传失败', error);
      this.render();
      return;
    }

    try {
      const result = await this.cloudApi.updateProfile(this.state.profile.nickname, auditedFileID);
      this.profileAvatarSource = await resolveWechatImageUrl(auditedFileID).catch(() => this.profileAvatarSource);
      this.profileAvatarSpriteFrame = null;
      this.profileAvatarLoadStarted = false;
      this.profileNoticeText = '头像已通过审核并保存。';
      this.setState({
        ...this.state,
        profile: { ...this.state.profile, avatarUrl: result.avatarUrl || auditedFileID },
      });
    } catch (error) {
      if (error instanceof CloudError && error.code === 3002) {
        this.profileNoticeText = '头像已通过审核，但当前昵称未通过审核，请先改昵称再保存。';
      } else if (error instanceof CloudError && error.code === 3005) {
        this.profileNoticeText = '这个昵称已经被别人用了，换一个再保存。';
      } else if (error instanceof CloudError && error.code === 5001) {
        this.profileNoticeText = '审核服务开小差了，稍后再试。';
      } else {
        this.profileNoticeText = this.cloudErrorText(error, '保存头像失败，请稍后重试。');
      }
      this.render();
    }
  }

  private async signOut(): Promise<void> {
    ++this.adminAccessGeneration;
    ++this.adminRequestGeneration;
    this.adminAccess = false;
    this.adminFeedbackItems = [];
    this.adminSelectedId = '';
    this.adminBeforeStack = [0];
    this.adminHasMore = false;
    this.adminLoading = false;
    const code = this.state.room?.inviteCode;
    if (this.cloudApi && this.cloudRoom && code) {
      try {
        await this.cloudApi.leaveRoom(code);
      } catch (error) {
        console.warn('[AppShellView] 退出账号时离开房间失败', error);
      }
    }
    this.cloudRoom = false;
    this.invalidateRoomStateRequest();
    this.roomStateSyncElapsed = 0;
    this.syncSeqRoomCode = null;
    this.syncIntervalSec = 1.2;
    this.syncIdleRounds = 0;
    this.resetRoomStartSchedule();
    this.profileNameDraft = '';
    this.profileAvatarSpriteFrame = null;
    this.profileAvatarSource = '';
    this.profileAvatarLoadStarted = false;
    this.noticeText = '';
    this.profileNoticeText = '';
    // 退出账号只清账号态；跨关收藏和本机设置重新登录还要接着用。
    const signedOut = createInitialAppState();
    this.state = applyPlayerLibrary(
      { ...signedOut, settings: this.state.settings },
      loadPlayerLibrary(this.store),
    );
    this.render();
  }

  private contentTitle(eyebrow: string, titleA: string, titleB: string): void {
    this.text(eyebrow, 90, 565, 14, C.blueDeep, 420, 'LEFT', true);
    this.text(titleA, 90, 508, 46, C.ink, 560, 'LEFT', true);
    this.text(titleB, 90, 452, 46, C.blueDeep, 560, 'LEFT', true);
  }

  private pageHeading(title: string, _body: string): void {
    // 页头只保留标题和一条分隔线，不再堆说明性小字。
    this.roundRect(this.root!, 5, 46, 70, 567, C.yellow, new Color(0, 0, 0, 0), 3);
    this.text(title, 88, 590, 34, C.ink, 620, 'LEFT', true);
    this.road(70, 531, 1210, 531, 1, C.lineSoft);
  }

  private levelSketchCard(x: number, y: number, w: number, h: number): void {
    const node = this.currentPreviewNode();
    this.roundRect(this.root!, w, h, x, y, new Color(255, 252, 246, 245), C.lineSoft, 22);
    this.text(node.title + ' · ' + node.place, x + 30, y + h - 40, 18, C.ink, w - 60, 'LEFT', true);
    this.drawLevelSketch(node.levelId, x + 24, y + 30, w - 48, h - 92);
  }

  private currentPreviewNode(): MapNodeView {
    const nodes = getMapNodes(this.state).filter((node) => node.visible !== false);
    return nodes.filter((node) => node.state === 'unlocked').slice(-1)[0]
      || nodes.filter((node) => node.state === 'completed').slice(-1)[0]
      || nodes[0];
  }

  private drawLevelSketch(levelId: string, x: number, y: number, w: number, h: number): void {
    this.ellipse(x + w * 0.48, y + h * 0.24, w * 0.45, h * 0.18, new Color(142, 196, 173, 255), C.ink);
    if (levelId === 'L02') {
      this.road(x + w * 0.12, y + h * 0.36, x + w * 0.86, y + h * 0.36, 26);
      this.road(x + w * 0.28, y + h * 0.16, x + w * 0.42, y + h * 0.7, 18);
      this.road(x + w * 0.42, y + h * 0.7, x + w * 0.78, y + h * 0.58, 18);
      this.rect(this.root!, w * 0.13, h * 0.24, x + w * 0.14, y + h * 0.42, C.yellow, C.ink);
      this.rect(this.root!, w * 0.15, h * 0.18, x + w * 0.67, y + h * 0.46, new Color(199, 210, 216, 255), C.ink);
      this.signpost(x + w * 0.5, y + h * 0.66, '思源楼');
      this.text('封路绕行', x + w * 0.24, y + h * 0.08, 14, C.ink, 120, 'CENTER', true);
    } else if (levelId === 'L03') {
      this.rect(this.root!, w * 0.3, h * 0.32, x + w * 0.34, y + h * 0.35, new Color(210, 213, 206, 255), C.ink);
      this.steps(x + w * 0.37, y + h * 0.3, w * 0.24);
      this.noticeBoard(x + w * 0.12, y + h * 0.44, '通知 A');
      this.noticeBoard(x + w * 0.67, y + h * 0.43, '通知 B');
      this.text('找出有效集合安排', x + w * 0.5, y + h * 0.1, 14, C.ink, 180, 'CENTER', true);
    } else if (levelId === 'L04') {
      this.rect(this.root!, w * 0.38, h * 0.32, x + w * 0.3, y + h * 0.38, new Color(199, 210, 216, 255), C.ink);
      this.circle(x + w * 0.49, y + h * 0.33, h * 0.08, new Color(239, 231, 211, 230), new Color(128, 119, 101, 122));
      this.rect(this.root!, w * 0.14, h * 0.06, x + w * 0.42, y + h * 0.57, C.paper, C.ink);
      this.text('图书馆半页提示', x + w * 0.5, y + h * 0.13, 14, C.ink, 180, 'CENTER', true);
    } else if (levelId === 'L05') {
      this.ellipse(x + w * 0.65, y + h * 0.58, w * 0.17, h * 0.12, new Color(143, 208, 213, 255), new Color(95, 141, 145, 255));
      this.rect(this.root!, w * 0.24, h * 0.22, x + w * 0.18, y + h * 0.36, C.yellow, C.ink);
      this.umbrella(x + w * 0.58, y + h * 0.28);
      this.text('明湖餐厅套餐牌', x + w * 0.34, y + h * 0.14, 14, C.ink, 180, 'CENTER', true);
    } else if (levelId === 'L06') {
      this.ellipse(x + w * 0.46, y + h * 0.5, w * 0.32, h * 0.19, C.coral, C.ink);
      this.ellipse(x + w * 0.46, y + h * 0.5, w * 0.24, h * 0.13, new Color(121, 185, 121, 255), C.paper);
      this.road(x + w * 0.24, y + h * 0.2, x + w * 0.72, y + h * 0.74, 5);
      this.text('接力顺序', x + w * 0.5, y + h * 0.12, 16, C.ink, 150, 'CENTER', true);
    } else if (levelId === 'L07') {
      this.rect(this.root!, w * 0.22, h * 0.25, x + w * 0.22, y + h * 0.34, C.coral, C.ink);
      this.rect(this.root!, w * 0.22, h * 0.25, x + w * 0.5, y + h * 0.34, C.coral, C.ink);
      this.noticeBoard(x + w * 0.2, y + h * 0.66, '校史');
      this.noticeBoard(x + w * 0.52, y + h * 0.66, '排序');
      this.text('校史展板重排', x + w * 0.5, y + h * 0.12, 14, C.ink, 180, 'CENTER', true);
    } else if (levelId === 'L08') {
      this.rect(this.root!, w * 0.34, h * 0.28, x + w * 0.18, y + h * 0.42, new Color(210, 213, 206, 255), C.ink);
      this.train(x + w * 0.24, y + h * 0.28, w * 0.5);
      this.text('列车模型车厢顺序', x + w * 0.5, y + h * 0.12, 14, C.ink, 190, 'CENTER', true);
    } else if (levelId === 'L09') {
      this.rect(this.root!, w * 0.28, h * 0.28, x + w * 0.18, y + h * 0.34, C.yellow, C.ink);
      this.noticeBoard(x + w * 0.55, y + h * 0.45, '任务单');
      this.noticeBoard(x + w * 0.68, y + h * 0.28, '记录');
      this.text('两份任务记录对照', x + w * 0.5, y + h * 0.12, 14, C.ink, 190, 'CENTER', true);
    } else if (levelId === 'L10') {
      this.rect(this.root!, w * 0.42, h * 0.28, x + w * 0.3, y + h * 0.34, new Color(181, 90, 75, 255), C.ink);
      this.triangle(x + w * 0.28, y + h * 0.62, x + w * 0.51, y + h * 0.76, x + w * 0.74, y + h * 0.62, C.yellow);
      for (let i = 0; i < 5; i += 1) {
        this.rect(this.root!, w * 0.055, h * 0.08, x + w * (0.34 + i * 0.065), y + h * 0.42, C.paper, C.ink);
      }
      this.text('迎新主展区', x + w * 0.5, y + h * 0.12, 14, C.ink, 180, 'CENTER', true);
    } else {
      this.triangle(x + w * 0.28, y + h * 0.42, x + w * 0.46, y + h * 0.72, x + w * 0.64, y + h * 0.42, C.coral);
      this.rect(this.root!, w * 0.32, h * 0.22, x + w * 0.3, y + h * 0.2, C.yellow, C.ink);
      this.grove(x + w * 0.55, y + h * 0.18, w * 0.22, h * 0.2);
      this.text('南门入口', x + w * 0.5, y + h * 0.08, 14, C.ink, 140, 'CENTER', true);
    }
  }

  private signpost(x: number, y: number, text: string): void {
    this.road(x, y - 34, x, y, 4);
    this.roundRect(this.root!, 88, 28, x - 44, y, C.paper, C.ink, 6);
    this.text(text, x, y + 14, 13, C.ink, 80, 'CENTER', true);
  }

  private noticeBoard(x: number, y: number, text: string): void {
    this.roundRect(this.root!, 84, 58, x, y, C.paper, C.ink, 8);
    this.road(x + 12, y + 40, x + 72, y + 40, 2);
    this.road(x + 12, y + 28, x + 66, y + 28, 2);
    this.text(text, x + 42, y + 13, 12, C.ink, 78, 'CENTER', true);
  }

  private featureCard(icon: string, title: string, x: number, y: number, color: Color, onClick: () => void): void {
    this.cardPanel(x, y, 200, 95);
    this.roundRect(this.root!, 200, 7, x, y + 88, color, new Color(0, 0, 0, 0), 3);
    this.roundRect(this.root!, 42, 42, x + 22, y + 28, color, C.ink, 12);
    this.text(icon, x + 43, y + 49, 24, C.ink, 42, 'CENTER', true);
    this.text(title, x + 82, y + 49, 19, C.ink, 98, 'LEFT', true);
    // The card is a visual panel, so it needs a transparent hit target above it.
    // Without this node the three homepage cards look like buttons but have no
    // TOUCH_END listener.
    this.button('', x + 100, y + 47.5, 200, 95, onClick, new Color(0, 0, 0, 0), C.white, false);
  }

  private progressPanel(x: number, y: number, w: number, h: number, onClick: () => void): void {
    const completed = getMapNodes(this.state).filter((node) => node.state === 'completed').length;
    const unlocked = getMapNodes(this.state).filter((node) => node.state !== 'locked').length;
    this.cardPanel(x, y, w, h);
    this.washiTape(x + (w - 72) / 2, y + h - 13, 72, C.blue);
    this.text('地图进度', x + 24, y + 76, 20, C.ink, 160, 'LEFT', true);
    this.text('已开放 ' + unlocked + '/' + MAP_NODES.length + ' · 已通关 ' + completed + '/' + MAP_NODES.length, x + 24, y + 40, 16, C.muted, 250, 'LEFT');
    this.button('', x + w / 2, y + h / 2, w, h, onClick, new Color(0, 0, 0, 0), C.white, false);
  }

  private modeCard(title: string, body: string, x: number, y: number, color: Color, onClick: () => void): void {
    this.cardPanel(x, y, 360, 210);
    this.roundRect(this.root!, 58, 58, x + 26, y + 126, color, C.ink, 16);
    this.text(title, x + 100, y + 160, 30, C.ink, 210, 'LEFT', true);
    this.text(body, x + 24, y + 92, 17, C.muted, 312, 'LEFT');
    this.button('选择', x + 278, y + 42, 116, 42, onClick, C.blueDeep, C.white);
  }

  private collectionCard(entry: CollectionEntry, index: number): void {
    const col = index % 4;
    const row = Math.floor(index / 4);
    const x = 80 + col * 270;
    const y = 385 - row * 125;
    const fill = entry.unlocked ? C.paper : new Color(228, 229, 225, 255);
    this.cardPanel(x, y, 250, 112, fill);
    this.roundRect(this.root!, 250, 6, x, y + 106, entry.unlocked ? C.yellow : new Color(200, 200, 194, 180), new Color(0, 0, 0, 0), 3);
    this.roundRect(this.root!, 56, 56, x + 18, y + 28, entry.unlocked ? C.mint : C.locked, C.ink, 12);
    this.text(entry.unlocked ? '✓' : '?', x + 46, y + 56, 26, C.white, 56, 'CENTER', true);
    this.text(entry.unlocked ? entry.title : '未解锁', x + 88, y + 72, 16, entry.unlocked ? C.ink : C.locked, 145, 'LEFT', true);
    this.text(entry.unlocked ? (entry.description || '') : '', x + 88, y + 42, 10, C.muted, 145, 'LEFT');
  }

  private prefetchAvatars(fileIDs: Array<string | undefined>): void {
    const ids = Array.from(new Set(fileIDs.filter((id): id is string => !!id && id.startsWith('cloud://') && !this.avatarFrames.has(id) && !this.avatarLoading.has(id))));
    if (ids.length === 0) return;
    for (const id of ids) this.avatarLoading.add(id);
    void resolveAvatarUrls(ids).then((urls) => {
      for (const id of ids) {
        const url = urls[id];
        if (!url) {
          this.avatarLoading.delete(id);
          continue;
        }
        assetManager.loadRemote<ImageAsset>(url, (error, image) => {
          this.avatarLoading.delete(id);
          if (error || !image) return;
          this.avatarFrames.set(id, SpriteFrame.createWithImage(image));
          if (this.state.page === 'room' || this.state.page === 'ranking' || this.state.page === 'partners' || this.state.page === 'settings') this.render();
        });
      }
    });
  }

  private drawAvatarCircle(x: number, y: number, radius: number, nickname: string, avatarUrl: string | undefined, fill: Color): void {
    this.circle(x, y, radius + 2, C.paper, C.line);
    const frame = avatarUrl ? this.avatarFrames.get(avatarUrl) : undefined;
    if (frame) {
      const holder = this.makeNode('avatar-mask', this.root!, radius * 2, radius * 2, x - radius, y - radius);
      const mask = holder.addComponent(Mask);
      mask.type = Mask.Type.GRAPHICS_ELLIPSE;
      mask.segments = 48;
      const imageNode = this.makeNode('avatar-image', holder, radius * 2, radius * 2, 0, 0);
      const sprite = imageNode.addComponent(Sprite);
      sprite.spriteFrame = frame;
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      imageNode.getComponent(UITransform)!.setContentSize(radius * 2, radius * 2);
      return;
    }
    this.circle(x, y, radius, fill, C.line);
    this.text((nickname || '友').slice(0, 1), x, y, Math.round(radius * 0.7), C.ink, radius * 2, 'CENTER', true);
    if (avatarUrl) this.prefetchAvatars([avatarUrl]);
  }

  private drawProfileAvatar(x: number, y: number, radius: number, nickname: string, avatarUrl?: string): void {
    this.circle(x, y, radius + 3, C.paper, C.line);
    if (avatarUrl && this.profileAvatarSpriteFrame) {
      const holder = this.makeNode('profile-avatar-mask', this.root!, radius * 2, radius * 2, x - radius, y - radius);
      const mask = holder.addComponent(Mask);
      mask.type = Mask.Type.GRAPHICS_ELLIPSE;
      mask.segments = 64;
      const imageNode = this.makeNode('profile-avatar-image', holder, radius * 2, radius * 2, 0, 0);
      const sprite = imageNode.addComponent(Sprite);
      sprite.spriteFrame = this.profileAvatarSpriteFrame;
      sprite.sizeMode = Sprite.SizeMode.CUSTOM;
      imageNode.getComponent(UITransform)!.setContentSize(radius * 2, radius * 2);
      return;
    }

    this.circle(x, y, radius, C.yellow);
    this.text(nickname.slice(0, 1) || '我', x, y, 26, C.ink, radius * 2, 'CENTER', true);
    if (!avatarUrl || this.profileAvatarLoadStarted) return;
    this.profileAvatarLoadStarted = true;
    resolveWechatImageUrl(avatarUrl)
      .then((resolvedUrl) => {
        this.profileAvatarSource = resolvedUrl;
        assetManager.loadRemote<ImageAsset>(resolvedUrl, (error, image) => {
          if (error || !image || this.profileAvatarSource !== resolvedUrl) {
            this.profileAvatarLoadStarted = false;
            return;
          }
          this.profileAvatarSpriteFrame = SpriteFrame.createWithImage(image);
          this.profileAvatarLoadStarted = false;
          if (this.state.page === 'settings') this.render();
        });
      })
      .catch(() => {
        this.profileAvatarLoadStarted = false;
      });
  }

  private drawCameraBadge(x: number, y: number): void {
    this.circle(x, y, 15, C.white, new Color(207, 212, 218, 255));
    const node = this.makeNode('camera-badge', this.root!, 22, 18, x - 11, y - 9);
    const graphics = node.addComponent(Graphics);
    graphics.fillColor = new Color(68, 75, 86, 255);
    graphics.roundRect(2, 4, 18, 12, 3);
    graphics.fill();
    graphics.rect(7, 15, 8, 2);
    graphics.fill();
    graphics.fillColor = C.white;
    graphics.circle(11, 10, 3.5);
    graphics.fill();
  }

  private settingRow(title: string, enabled: boolean, x: number, y: number): void {
    const key = title === '背景音乐'
      ? 'bgmEnabled'
      : title === '操作音效'
        ? 'sfxEnabled'
        : 'tutorialEnabled';
    const rowW = 562;
    const rowH = 76;
    this.roundRect(this.root!, rowW, rowH, x, y, new Color(247, 249, 252, 255), new Color(229, 233, 238, 255), 12);
    this.text(title, x + 22, y + rowH / 2, 17, C.ink, 220, 'LEFT', true);
    const toggleX = x + rowW - 62;
    const toggleY = y + rowH / 2;
    const track = enabled ? C.blueDeep : new Color(196, 202, 210, 255);
    this.roundRect(this.root!, 54, 30, toggleX - 27, toggleY - 15, track, new Color(0, 0, 0, 0), 15);
    this.circle(toggleX + (enabled ? 12 : -12), toggleY, 11, C.white, new Color(220, 225, 231, 255));
    this.button('', toggleX, toggleY, 72, 46, () => this.toggleUiSetting(key), new Color(0, 0, 0, 0), C.white, false);
  }

  /** 设置项即时生效，并写入本地缓存（验收 OUT-21：重启后保持） */
  private toggleUiSetting(key: keyof UserSettings): void {
    const next = toggleSetting(this.state, key);
    saveUiSettings(this.store, next.settings);
    this.setState(next);
    this.syncBackgroundMusic();
  }

  private backButton(page: 'home' | 'mode'): void {
    this.backButtonAt(page, 98, 105);
  }

  private backButtonAt(page: 'home' | 'mode', x: number, y: number): void {
    this.button('返回', x, y, 110, 42, () => this.setState(navigateTo(this.state, page)), C.white, C.ink);
  }

  private setState(state: AppState): void {
    this.state = state;
    this.render();
  }

  private startPlaying(next: AppState): void {
    this.setState(next);
  }

  private browseMap(): void {
    this.setState(navigateTo(this.state, 'map'));
  }

  private openModeSelect(forSelectedLevel: boolean): void {
    this.modeForSelectedLevel = forSelectedLevel;
    this.setState(navigateTo(this.state, 'mode'));
  }

  private openModeForNode(nodeId: string): void {
    const next = selectMapNode(this.state, nodeId);
    const selected = getSelectedMapNode(next);
    if (!selected || selected.state === 'locked') return;
    // 从首页已经选过“单人”再进地图：点关卡直接进，不再弹一次单/双人。
    if (this.state.mode === 'solo') {
      this.setState(next);
      this.enterLevel();
      return;
    }
    this.modeForSelectedLevel = true;
    this.setState(navigateTo(next, 'mode'));
  }

  private choosePlayMode(mode: PlayMode): void {
    const next = selectMode(this.state, mode);
    if (mode === 'duo') {
      this.setState(next);
      return;
    }
    this.setState(next);
    if (this.modeForSelectedLevel) this.enterLevel();
  }

  private stateText(node: MapNodeView): string {
    if (node.state === 'completed') return '已通关';
    if (node.state === 'unlocked') return '当前 / 可进入';
    return '未解锁';
  }

  private stateColor(node: MapNodeView): Color {
    if (node.state === 'completed') return C.yellow;
    if (node.state === 'unlocked') return C.coral;
    return C.locked;
  }

  private mapNode(node: MapNodeView, number: number, mapX: number, mapY: number, mapW: number, mapH: number): void {
    const point = this.nodePosition(node, mapX, mapY, mapW, mapH);
    const x = point.x;
    const y = point.y;
    if (this.mapGrayFrame) {
      const markerColor = node.state === 'locked'
        ? new Color(74, 82, 84, 145)
        : C.coral;
      const markerFill = node.state === 'locked'
        ? new Color(214, 216, 211, 148)
        : new Color(255, 250, 240, 232);
      this.circle(x, y, 27, markerFill, markerColor);
      this.circle(x, y, 20, markerColor, new Color(255, 255, 255, node.state === 'locked' ? 120 : 255));
      this.text(String(number), x, y, 19, node.state === 'locked' ? new Color(238, 240, 236, 170) : C.white, 40, 'CENTER', true);
      this.button('', x, y, 62, 62, () => {
        if (!this.mapGestureMoved && node.state !== 'locked') this.openModeForNode(node.nodeId);
      }, new Color(0, 0, 0, 0), C.white, false);
      return;
    }
    if (this.state.selectedNodeId === node.nodeId) {
      this.circle(x, y, 29, new Color(255, 250, 240, 190), C.coral);
    }
    this.circle(x + 4, y - 4, 21, new Color(41, 51, 68, 55));
    this.circle(x, y, 21, this.stateColor(node), C.ink);
    this.text(String(number), x, y, 21, C.ink, 42, 'CENTER', true);
    this.button('', x, y, 56, 56, () => {
      if (!this.mapGestureMoved && node.state !== 'locked') this.openModeForNode(node.nodeId);
    }, new Color(0, 0, 0, 0), C.white, false);
  }

  private mapLabel(text: string, x: number, y: number): void {
    this.roundRect(this.root!, 90, 22, x - 45, y - 11, new Color(255, 255, 255, 190), new Color(255, 255, 255, 0), 4);
    this.text(text, x, y, 12, C.ink, 86, 'CENTER', true);
  }

  private polygon(points: number[][], fill: Color, stroke: Color, lineWidth: number): void {
    const node = this.makeNode('polygon', this.root!, W, H, 0, 0);
    const g = node.addComponent(Graphics);
    g.fillColor = fill;
    g.strokeColor = stroke;
    g.lineWidth = lineWidth;
    g.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i += 1) {
      g.lineTo(points[i][0], points[i][1]);
    }
    g.close();
    g.fill();
    g.stroke();
  }

  private wave(x1: number, y: number, x2: number, _y2: number): void {
    const node = this.makeNode('wave', this.root!, W, H, 0, 0);
    const g = node.addComponent(Graphics);
    g.strokeColor = new Color(95, 141, 145, 255);
    g.lineWidth = 3;
    const mid = (x1 + x2) / 2;
    g.moveTo(x1, y);
    g.bezierCurveTo(x1 + 24, y + 12, mid - 8, y - 12, mid + 18, y);
    g.bezierCurveTo(mid + 42, y + 12, x2 - 22, y - 12, x2, y);
    g.stroke();
  }

  private arcBridge(x1: number, y: number, x2: number, _y2: number): void {
    const node = this.makeNode('bridge', this.root!, W, H, 0, 0);
    const g = node.addComponent(Graphics);
    g.strokeColor = new Color(139, 128, 112, 255);
    g.lineWidth = 6;
    g.moveTo(x1, y);
    g.bezierCurveTo(x1 + 18, y + 24, x2 - 18, y + 24, x2, y);
    g.stroke();
  }

  private train(x: number, y: number, width: number): void {
    this.rect(this.root!, width * 0.28, 15, x, y, C.coral, C.ink);
    this.rect(this.root!, width * 0.34, 15, x + width * 0.33, y, C.yellow, C.ink);
    this.rect(this.root!, width * 0.24, 15, x + width * 0.72, y, new Color(143, 208, 213, 255), C.ink);
    this.circle(x + width * 0.12, y - 5, 4, C.ink);
    this.circle(x + width * 0.5, y - 5, 4, C.ink);
    this.circle(x + width * 0.83, y - 5, 4, C.ink);
  }

  private umbrella(x: number, y: number): void {
    this.triangle(x - 18, y, x, y + 28, x + 18, y, C.coral);
    this.road(x, y, x, y - 22, 3);
    this.circle(x + 40, y, 7, C.yellow, C.ink);
  }

  private steps(x: number, y: number, width: number): void {
    for (let i = 0; i < 5; i += 1) {
      this.road(x + i * 8, y - i * 7, x + width - i * 8, y - i * 7, 3);
    }
  }

  private gate(x: number, y: number, w: number, h: number): void {
    const cx = x + w * 0.47;
    const baseY = y + h * 0.08;
    const gateW = w * 0.24;
    const gateH = h * 0.22;
    this.ellipse(cx, baseY + gateH * 0.92, gateW * 0.58, gateH * 0.17, new Color(239, 231, 211, 230), new Color(128, 119, 101, 122));
    this.rect(this.root!, gateW * 0.18, gateH * 0.62, cx - gateW * 0.48, baseY + gateH * 0.13, new Color(217, 173, 86, 255), C.ink);
    this.rect(this.root!, gateW * 0.18, gateH * 0.62, cx + gateW * 0.3, baseY + gateH * 0.13, new Color(217, 173, 86, 255), C.ink);
    this.triangle(cx - gateW * 0.6, baseY + gateH * 0.72, cx, baseY + gateH * 1.12, cx + gateW * 0.6, baseY + gateH * 0.72, C.coral);
    this.rect(this.root!, gateW * 0.83, gateH * 0.16, cx - gateW * 0.415, baseY + gateH * 0.57, C.yellow, C.ink);
    this.rect(this.root!, gateW * 0.48, gateH * 0.32, cx - gateW * 0.24, baseY + gateH * 0.16, C.paper, C.ink);
    this.text('南门', cx, baseY + gateH * 0.69, 14, C.ink, gateW * 0.7, 'CENTER', true);
  }

  private southGateArch(x: number, y: number, width: number, height: number): void {
    const center = x + width / 2;
    this.ellipse(center, y + height * 0.8, width * 0.48, height * 0.18, new Color(239, 231, 211, 230), new Color(128, 119, 101, 122));
    this.rect(this.root!, width * 0.15, height * 0.64, x + width * 0.03, y + height * 0.18, new Color(217, 173, 86, 255), C.ink);
    this.rect(this.root!, width * 0.15, height * 0.64, x + width * 0.82, y + height * 0.18, new Color(217, 173, 86, 255), C.ink);
    this.triangle(center - width * 0.53, y + height * 0.73, center, y + height * 1.08, center + width * 0.53, y + height * 0.73, C.coral);
    this.rect(this.root!, width * 0.8, height * 0.14, x + width * 0.1, y + height * 0.58, C.yellow, C.ink);
    this.rect(this.root!, width * 0.46, height * 0.32, x + width * 0.27, y + height * 0.17, C.paper, C.ink);
    this.text('南门', center, y + height * 0.69, 15, C.ink, width * 0.64, 'CENTER', true);
  }

  private southGateGrove(x: number, y: number, w: number, h: number): void {
    const trees = [
      [0.08, 0.22, 18], [0.2, 0.48, 22], [0.32, 0.18, 16], [0.42, 0.58, 24],
      [0.55, 0.28, 20], [0.68, 0.58, 23], [0.8, 0.2, 17], [0.92, 0.45, 21],
      [0.28, 0.82, 17], [0.58, 0.86, 18], [0.78, 0.82, 16],
    ];
    trees.forEach((tree, index) => {
      const color = index % 3 === 0 ? new Color(65, 111, 75, 255) : new Color(83, 135, 84, 255);
      this.circle(x + w * tree[0], y + h * tree[1], tree[2], color, new Color(52, 88, 61, 255));
      this.circle(x + w * tree[0] - 4, y + h * tree[1] + 4, tree[2] * 0.58, new Color(109, 159, 96, 210));
    });
    this.ellipse(x + w * 0.5, y + h * 0.53, w * 0.46, h * 0.17, new Color(76, 112, 73, 75), new Color(52, 88, 61, 120));
  }

  private grove(x: number, y: number, w: number, h: number): void {
    const spots = [
      [0.12, 0.25], [0.34, 0.38], [0.55, 0.22], [0.76, 0.42],
      [0.22, 0.68], [0.5, 0.72], [0.82, 0.72], [0.68, 0.12],
    ];
    spots.forEach((spot, index) => {
      this.circle(x + w * spot[0], y + h * spot[1], index % 2 === 0 ? 14 : 16, new Color(74, 124, 89, 255), new Color(55, 96, 70, 255));
    });
    this.rect(this.root!, w * 0.28, 6, x + w * 0.18, y + h * 0.02, new Color(143, 118, 94, 255), new Color(101, 77, 61, 255));
    this.rect(this.root!, w * 0.28, 6, x + w * 0.58, y, new Color(143, 118, 94, 255), new Color(101, 77, 61, 255));
  }

  private treeRows(x: number, y: number, w: number, h: number): void {
    for (let i = 0; i < 7; i += 1) {
      const yy = y + h * (0.18 + i * 0.09);
      this.circle(x + w * 0.46, yy, 8, new Color(93, 147, 97, 255), new Color(55, 96, 70, 255));
      this.circle(x + w * 0.54, yy, 8, new Color(93, 147, 97, 255), new Color(55, 96, 70, 255));
    }
  }

  private makeNode(name: string, parent: Node, width: number, height: number, x: number, y: number): Node {
    const node = new Node(name);
    parent.addChild(node);
    const ui = node.addComponent(UITransform);
    ui.setContentSize(width, height);
    ui.setAnchorPoint(0, 0);
    node.setPosition(new Vec3(x, y, 0));
    return node;
  }

  private washiTape(x: number, y: number, width: number, color: Color): void {
    this.roundRect(this.root!, width, 13, x, y, new Color(color.r, color.g, color.b, 150), new Color(0, 0, 0, 0), 3);
  }

  /** 很淡的纸张点阵，让整页不再像纯色 PPT 背景。 */
  private drawPaperTexture(bleed: number): void {
    const node = this.makeNode('paper-texture', this.root!, W + bleed * 2, H, -bleed, 0);
    const g = node.addComponent(Graphics);
    g.fillColor = new Color(31, 42, 51, 10);
    for (let y = 24; y < H; y += 56) {
      for (let x = 24 + ((y / 56) % 2) * 28; x < W; x += 56) {
        g.circle(x, y, 1.2);
      }
    }
    g.fill();
  }

  private cardPanel(x: number, y: number, width: number, height: number, fill: Color = new Color(255, 250, 240, 230)): void {
    // 极浅的投影 + 更轻的描边，让卡片从背景里浮起来，但不改变原来的暖色风格。
    this.roundRect(this.root!, width, height, x, y - 4, C.shadow, new Color(0, 0, 0, 0), 18);
    this.roundRect(this.root!, width, height, x, y, fill, C.lineSoft, 18);
  }

  private rect(parent: Node, width: number, height: number, x: number, y: number, fill: Color, stroke?: Color): Node {
    const node = this.makeNode('rect', parent, width, height, x, y);
    const g = node.addComponent(Graphics);
    g.fillColor = fill;
    g.rect(0, 0, width, height);
    g.fill();
    if (stroke) {
      g.strokeColor = stroke;
      g.lineWidth = 2;
      g.rect(0, 0, width, height);
      g.stroke();
    }
    return node;
  }

  private outlineRect(parent: Node, width: number, height: number, x: number, y: number, stroke: Color, lineWidth: number): Node {
    const node = this.makeNode('outline-rect', parent, width, height, x, y);
    const g = node.addComponent(Graphics);
    g.strokeColor = stroke;
    g.lineWidth = lineWidth;
    g.rect(0, 0, width, height);
    g.stroke();
    return node;
  }

  private roundRect(parent: Node, width: number, height: number, x: number, y: number, fill: Color, stroke: Color, radius: number): Node {
    const node = this.makeNode('round-rect', parent, width, height, x, y);
    const g = node.addComponent(Graphics);
    g.fillColor = fill;
    g.roundRect(0, 0, width, height, radius);
    g.fill();
    if (stroke.a > 0) {
      g.strokeColor = stroke;
      g.lineWidth = 2;
      g.roundRect(0, 0, width, height, radius);
      g.stroke();
    }
    return node;
  }

  private text(text: string, x: number, y: number, size: number, color: Color, width: number, align: 'LEFT' | 'CENTER', bold = false): Node {
    const node = this.makeNode('text', this.root!, width, size + 12, x, y);
    const ui = node.getComponent(UITransform)!;
    ui.setAnchorPoint(align === 'CENTER' ? 0.5 : 0, 0.5);
    const label = node.addComponent(Label);
    label.string = text;
    label.fontSize = size;
    label.lineHeight = size + 8;
    label.color = color;
    label.horizontalAlign = align === 'CENTER' ? Label.HorizontalAlign.CENTER : Label.HorizontalAlign.LEFT;
    label.verticalAlign = Label.VerticalAlign.CENTER;
    label.isBold = bold;
    label.overflow = Label.Overflow.SHRINK;
    return node;
  }

  private button(text: string, x: number, y: number, width: number, height: number, onClick: () => void, fill: Color, textColor: Color, border = true): Node {
    const node = this.roundRect(this.root!, width, height, x - width / 2, y - height / 2, fill, border ? C.lineSoft : new Color(0, 0, 0, 0), Math.min(12, height / 3));
    node.name = 'button-' + text;
    if (text.length > 0) {
      const labelNode = this.makeNode('button-label', node, width, height, 0, 0);
      const label = labelNode.addComponent(Label);
      label.string = text;
      label.fontSize = Math.min(21, height - 18);
      label.lineHeight = label.fontSize + 6;
      label.color = textColor;
      label.horizontalAlign = Label.HorizontalAlign.CENTER;
      label.verticalAlign = Label.VerticalAlign.CENTER;
      label.isBold = true;
      label.overflow = Label.Overflow.SHRINK;
    }
    const graphics = node.getComponent(Graphics)!;
    const radius = Math.min(12, height / 3);
    const drawFill = (color: Color): void => {
      graphics.clear();
      graphics.fillColor = color;
      graphics.roundRect(0, 0, width, height, radius);
      graphics.fill();
      if (border) {
        graphics.strokeColor = C.lineSoft;
        graphics.lineWidth = 2;
        graphics.roundRect(0, 0, width, height, radius);
        graphics.stroke();
      }
    };
    const pressedFill = new Color(
      Math.max(0, fill.r - 12),
      Math.max(0, fill.g - 12),
      Math.max(0, fill.b - 12),
      fill.a,
    );
    node.on(Node.EventType.TOUCH_START, () => drawFill(pressedFill), this);
    node.on(Node.EventType.TOUCH_END, () => {
      drawFill(fill);
      this.playTapSound();
      onClick();
    }, this);
    node.on(Node.EventType.TOUCH_CANCEL, () => drawFill(fill), this);
    return node;
  }

  private textButton(
    text: string,
    x: number,
    y: number,
    width: number,
    height: number,
    onClick: () => void,
    textColor: Color,
    activeFill: Color = new Color(0, 0, 0, 0),
  ): Node {
    const node = this.roundRect(this.root!, width, height, x - width / 2, y - height / 2, new Color(0, 0, 0, 0), new Color(0, 0, 0, 0), 8);
    node.name = 'text-button-' + text;
    const labelNode = this.makeNode('text-button-label', node, width, height, 0, 0);
    const label = labelNode.addComponent(Label);
    label.string = text;
    label.fontSize = Math.min(16, height - 12);
    label.lineHeight = label.fontSize + 5;
    label.color = textColor;
    label.horizontalAlign = Label.HorizontalAlign.CENTER;
    label.verticalAlign = Label.VerticalAlign.CENTER;
    label.isBold = true;
    label.overflow = Label.Overflow.SHRINK;
    const graphics = node.getComponent(Graphics)!;
    const setFill = (fill: Color): void => {
      graphics.clear();
      graphics.fillColor = fill;
      graphics.roundRect(0, 0, width, height, 8);
      graphics.fill();
    };
    node.on(Node.EventType.TOUCH_START, () => setFill(activeFill), this);
    node.on(Node.EventType.TOUCH_END, () => {
      setFill(new Color(0, 0, 0, 0));
      this.playTapSound();
      onClick();
    }, this);
    node.on(Node.EventType.TOUCH_CANCEL, () => setFill(new Color(0, 0, 0, 0)), this);
    return node;
  }

  private circle(x: number, y: number, radius: number, fill: Color, stroke?: Color): void {
    const node = this.makeNode('circle', this.root!, radius * 2, radius * 2, x - radius, y - radius);
    const g = node.addComponent(Graphics);
    g.fillColor = fill;
    g.circle(radius, radius, radius);
    g.fill();
    if (stroke) {
      g.strokeColor = stroke;
      g.lineWidth = 3;
      g.circle(radius, radius, radius);
      g.stroke();
    }
  }

  private ellipse(x: number, y: number, rx: number, ry: number, fill: Color, stroke: Color): void {
    const node = this.makeNode('ellipse', this.root!, rx * 2, ry * 2, x - rx, y - ry);
    const g = node.addComponent(Graphics);
    g.fillColor = fill;
    g.strokeColor = stroke;
    g.lineWidth = 3;
    g.ellipse(rx, ry, rx, ry);
    g.fill();
    g.stroke();
  }

  private triangle(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, fill: Color): void {
    const node = this.makeNode('triangle', this.root!, W, H, 0, 0);
    const g = node.addComponent(Graphics);
    g.fillColor = fill;
    g.strokeColor = C.ink;
    g.lineWidth = 2;
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.lineTo(x3, y3);
    g.close();
    g.fill();
    g.stroke();
  }

  private road(x1: number, y1: number, x2: number, y2: number, width: number, color: Color = C.paper): void {
    const node = this.makeNode('road', this.root!, W, H, 0, 0);
    const g = node.addComponent(Graphics);
    g.strokeColor = color;
    g.lineWidth = width;
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
  }

  private dashedLine(x1: number, y1: number, x2: number, y2: number, color: Color): void {
    const node = this.makeNode('dashed-line', this.root!, W, H, 0, 0);
    const g = node.addComponent(Graphics);
    g.strokeColor = color;
    g.lineWidth = 4;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.sqrt(dx * dx + dy * dy);
    const dash = 12;
    const gap = 9;
    let distance = 0;
    while (distance < length) {
      const start = distance / length;
      const end = Math.min(distance + dash, length) / length;
      g.moveTo(x1 + dx * start, y1 + dy * start);
      g.lineTo(x1 + dx * end, y1 + dy * end);
      distance += dash + gap;
    }
    g.stroke();
  }

  private dashedRect(x: number, y: number, width: number, height: number, color: Color): void {
    this.roundRect(this.root!, width, height, x, y, new Color(248, 249, 250, 255), new Color(0, 0, 0, 0), 12);
    this.dashedLine(x + 12, y, x + width - 12, y, color);
    this.dashedLine(x + 12, y + height, x + width - 12, y + height, color);
    this.dashedLine(x, y + 12, x, y + height - 12, color);
    this.dashedLine(x + width, y + 12, x + width, y + height - 12, color);
  }
}
