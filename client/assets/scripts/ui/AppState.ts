import type { AuthLoginResult, LevelEntry, RoomSnapshot } from '../common/CloudApi';
import { nextLevelId } from '../common/LevelConfig';
import type { LevelReview } from '../level/LevelRuntime';
import type { EggSummary, PlayerLibrary } from './PlayerLibrary';
import { countDiscoveredEggs, eggTotalForLevel, emptyLibrary, mergeCollectedClues, mergeEggDiscoveries } from './PlayerLibrary';

export type PageId =
  | 'signin'
  | 'home'
  | 'mode'
  | 'room'
  | 'map'
  | 'levels'
  | 'collection'
  | 'records'
  | 'ranking'
  | 'partners'
  | 'settings'
  | 'feedback'
  | 'admin-feedback'
  | 'level-bridge'
  | 'result'
  | 'failed';

export type PlayMode = 'solo' | 'duo';

export type MapNodeState = 'locked' | 'unlocked' | 'completed';
export type CampusGateId = 'south' | 'west' | 'east' | 'north';

export type MapAnchor =
  | 'southWest'
  | 'south'
  | 'southEast'
  | 'west'
  | 'center'
  | 'east'
  | 'northWest'
  | 'north'
  | 'northEast';

export interface MapRegionDefinition {
  regionId: string;
  nodeId: string;
  levelId: string;
  title: string;
  /** 地图彩蛋收录后展示的北交大特色说明 */
  description?: string;
  interactionId: string;
  order: number;
  anchor: MapAnchor;
  widthCells: number;
  heightCells: number;
  offsetX?: number;
  offsetY?: number;
}

export interface MapRegionView extends MapRegionDefinition {
  state: MapNodeState;
  achievementFound: boolean;
}

export interface CampusGateView {
  gateId: CampusGateId;
  title: string;
  unlocked: boolean;
}

export interface MiniProgramConfig {
  appId: string;
  cloudEnv: string;
}

export interface PlayerProfile {
  playerId: string;
  nickname: string;
  avatarUrl?: string;
}

export interface RoomPlayerState {
  nickname: string;
  avatarUrl?: string;
  viewId: 'A' | 'B';
  online: boolean;
}

export interface RoomState {
  roomId: string;
  inviteCode: string;
  ownerId: string;
  playerCount: number;
  readyCount: number;
  levelId: string;
  status: 'waiting' | 'playing' | 'closed';
  myViewId: 'A' | 'B' | null;
  isHost: boolean;
  startedAt: number;
  serverNow: number;
  playableLevelIds: string[];
  players: RoomPlayerState[];
}

export interface MapNodeDefinition {
  nodeId: string;
  levelId: string;
  title: string;
  place: string;
  chapter: string;
  unlockText: string;
  visible?: boolean;
  anchor: MapAnchor;
  offsetX?: number;
  offsetY?: number;
}

export interface MapNodeView extends MapNodeDefinition {
  state: MapNodeState;
  bestTimeSec?: number;
  hiddenFound: number;
  hiddenTotal: number;
}

export interface CollectionEntry {
  id: string;
  title: string;
  /** 北交大特色说明，收录后显示 */
  description?: string;
  sourceRegionId: string;
  unlocked: boolean;
}

export interface UserSettings {
  bgmEnabled: boolean;
  sfxEnabled: boolean;
  /** 是否显示外层页面的新手提示。 */
  tutorialEnabled: boolean;
  /** 保留给后续小游戏触感反馈接入，暂不由 E 页面使用。 */
  vibrationEnabled: boolean;
}

export interface LevelResultSummary {
  levelId: string;
  elapsedSec: number;
  collectedItems: string[];
  unlockedNodeIds: string[];
  /**
   * 本关彩蛋结果。D 的关卡配置还没有彩蛋字段，`LevelReview` 上也还没这一项；
   * 等 D 补上后由 `enterLevel` 透传进来，结算页与图鉴直接显示。
   */
  eggs?: EggSummary;
}

/** `auth.profile` 里的统计口径，个人记录页用来和本地成绩对照 */
export interface PlayerStats {
  clearedCount: number;
  totalTimeMs: number;
}

/**
 * 失败结算（D 的 `LevelReview.status === 'failed'`）。
 *
 * 失败**不记通关进度**，只留一份复盘数据给结算页：结果、用时、失败原因、
 * 沿途已经拿到的线索。D 的失败层留在关卡里让玩家选择「再来一次 / 退出」，
 * 玩家退出后才回到 E 的失败结算页。
 */
export interface LevelFailureSummary {
  levelId: string;
  elapsedSec: number;
  /** D 的 FailureReason：attempts-exhausted / timeout；空字符串表示未知 */
  reason: string;
  collectedItems: string[];
}

export interface AppState {
  page: PageId;
  profile: PlayerProfile | null;
  mode: PlayMode | null;
  room: RoomState | null;
  selectedNodeId: string | null;
  unlockedProgress: string[];
  completedLevelIds: string[];
  bestTimes: Record<string, number>;
  collection: CollectionEntry[];
  completedAchievementIds: string[];
  /** 跨关收藏：线索道具 + 彩蛋发现记录（本地缓存，C 的收藏接口就绪后替换） */
  library: PlayerLibrary;
  /** 服务端个人统计；没登录 / 没拉到就是 null */
  stats: PlayerStats | null;
  lastResult: LevelResultSummary | null;
  lastFailure: LevelFailureSummary | null;
  settings: UserSettings;
}

export const MINI_PROGRAM_CONFIG: MiniProgramConfig = {
  appId: 'wxf23657dd9d6612f4',
  cloudEnv: 'cloudbase-d2gvkcghabfaf9768',
};

export const MAP_NODES: MapNodeDefinition[] = [
  {
    nodeId: 'node_campus_gate',
    levelId: 'GUIDE',
    title: '第 0 关',
    place: '南门门口',
    chapter: '序幕',
    unlockText: '初始开放',
    visible: true,
    anchor: 'south',
    offsetY: -34,
  },
  {
    nodeId: 'node_gate_plaza',
    levelId: 'L01',
    title: '第 1 关',
    place: '南门迎新广场',
    chapter: '校园启程',
    unlockText: '完成新手引导后解锁',
    anchor: 'south',
    offsetY: 58,
  },
  {
    nodeId: 'node_road',
    levelId: 'L02',
    title: '第 2 关',
    place: '林荫路',
    chapter: '校园启程',
    unlockText: '通关第 1 关后解锁',
    anchor: 'south',
    offsetY: 148,
  },
  {
    nodeId: 'node_teaching',
    levelId: 'L03',
    title: '第 3 关',
    place: '思源楼',
    chapter: '通知校准',
    unlockText: '通关第 2 关后解锁',
    anchor: 'east',
    offsetX: -126,
    offsetY: -68,
  },
  {
    nodeId: 'node_library',
    levelId: 'L04',
    title: '第 4 关',
    place: '图书馆',
    chapter: '半页线索',
    unlockText: '通关第 3 关后解锁',
    anchor: 'center',
    offsetX: -4,
    offsetY: 0,
  },
  {
    nodeId: 'node_canteen',
    levelId: 'L05',
    title: '第 5 关',
    place: '学四餐厅',
    chapter: '流程误读',
    unlockText: '通关第 4 关后解锁',
    anchor: 'northEast',
    offsetX: -86,
    offsetY: -24,
  },
  {
    nodeId: 'node_history',
    levelId: 'L06',
    title: '第 6 关',
    place: '机械楼',
    chapter: '展板重排',
    unlockText: '通关第 5 关后解锁',
    anchor: 'west',
    offsetX: 126,
    offsetY: -62,
  },
  {
    nodeId: 'node_train_model',
    levelId: 'L07',
    title: '第 7 关',
    place: '八教',
    chapter: '线路连接',
    unlockText: '通关第 6 关后解锁',
    anchor: 'east',
    offsetX: 86,
    offsetY: 22,
  },
  {
    nodeId: 'node_sports',
    levelId: 'L08',
    title: '第 8 关',
    place: '西操场',
    chapter: '接力顺序',
    unlockText: '通关第 7 关后解锁',
    anchor: 'northWest',
    offsetX: 42,
    offsetY: 4,
  },
  {
    nodeId: 'node_service_center',
    levelId: 'L09',
    title: '第 9 关',
    place: '学生活动服务中心',
    chapter: '任务复原',
    unlockText: '通关第 8 关后解锁',
    anchor: 'southWest',
    offsetX: 112,
    offsetY: 44,
  },
  {
    nodeId: 'node_main_exhibit',
    levelId: 'L10',
    title: '第 10 关',
    place: '天佑会堂前展区',
    chapter: '知行谜站',
    unlockText: '通关第 9 关后解锁',
    anchor: 'southEast',
    offsetX: -118,
    offsetY: 52,
  },
];

/**
 * 地图探索区域按第 0 关到第 10 关从外向里推进。
 * 这里先只负责区域显示和锁定状态，区域内的彩蛋互动后续另接。
 */
export const MAP_REGIONS: MapRegionDefinition[] = [
  { regionId: 'region_south_gate_entrance', nodeId: 'node_campus_gate', levelId: 'GUIDE', title: '南校门 · 指路石', description: '从南校门进来，先看见指路石和迎新广场。', interactionId: 'achievement_south_gate_entrance', order: 0, anchor: 'south', widthCells: 1.1, heightCells: 0.7, offsetY: 8 },
  { regionId: 'region_south_gate', nodeId: 'node_gate_plaza', levelId: 'L01', title: '南门 · 升旗台', description: '清晨的升旗台，是南门迎新广场最醒目的坐标。', interactionId: 'achievement_south_gate', order: 1, anchor: 'south', widthCells: 1.4, heightCells: 0.7, offsetY: 8 },
  { regionId: 'region_east_west_gates', nodeId: 'node_road', levelId: 'L02', title: '东西门 · 林荫路', description: '东西门之间的林荫路，银杏一黄就到了交大的秋天。', interactionId: 'achievement_east_west_gates', order: 2, anchor: 'south', widthCells: 1.3, heightCells: 0.85, offsetY: 72 },
  { regionId: 'region_siyuan', nodeId: 'node_teaching', levelId: 'L03', title: '思源楼 · 思源碑', description: '思源楼前立着思源碑，饮水思源是交大人的老话。', interactionId: 'achievement_siyuan', order: 3, anchor: 'east', widthCells: 0.75, heightCells: 0.8, offsetX: -80, offsetY: 24 },
  { regionId: 'region_library', nodeId: 'node_library', levelId: 'L04', title: '图书馆 · 明湖', description: '图书馆挨着明湖，湖边有茅以升坐像。', interactionId: 'achievement_library', order: 4, anchor: 'center', widthCells: 0.9, heightCells: 0.7, offsetX: -18, offsetY: 8 },
  { regionId: 'region_minghu', nodeId: 'node_canteen', levelId: 'L05', title: '明湖 · 茅以升坐像', description: '明湖边的茅以升坐像，是中国桥梁工程的一段注脚。', interactionId: 'achievement_minghu', order: 5, anchor: 'northEast', widthCells: 0.85, heightCells: 0.75, offsetX: -28, offsetY: -8 },
  { regionId: 'region_history', nodeId: 'node_history', levelId: 'L06', title: '机械楼 · 校史馆', description: '机械楼一带藏着交大从铁路管理传习所走来的校史。', interactionId: 'achievement_history', order: 6, anchor: 'west', widthCells: 0.75, heightCells: 0.75, offsetX: 64, offsetY: -42 },
  { regionId: 'region_train', nodeId: 'node_train_model', levelId: 'L07', title: '八教 · 铁路线路', description: '八教里藏着铁路线路和信号的老故事。', interactionId: 'achievement_train', order: 7, anchor: 'east', widthCells: 0.72, heightCells: 0.7, offsetX: 54, offsetY: 46 },
  { regionId: 'region_sports', nodeId: 'node_sports', levelId: 'L08', title: '西操场 · 奋进雕塑', description: '西操场边的奋进雕塑，是交大体育精神的老地标。', interactionId: 'achievement_sports', order: 8, anchor: 'northWest', widthCells: 0.95, heightCells: 0.75, offsetX: 24, offsetY: -8 },
  { regionId: 'region_service', nodeId: 'node_service_center', levelId: 'L09', title: '学生活动中心 · 芳华园', description: '学生活动中心旁的芳华园，社团和青春都在这片园子。', interactionId: 'achievement_service_center', order: 9, anchor: 'southWest', widthCells: 0.85, heightCells: 0.75, offsetX: 72, offsetY: 58 },
  { regionId: 'region_exhibit', nodeId: 'node_main_exhibit', levelId: 'L10', title: '天佑会堂 · 詹天佑铜像', description: '天佑会堂前立着詹天佑铜像，中国铁路之父还看着这条线。', interactionId: 'achievement_main_exhibit', order: 10, anchor: 'southEast', widthCells: 0.7, heightCells: 0.8, offsetX: -52, offsetY: 62 },
];

export const DEFAULT_SETTINGS: UserSettings = {
  bgmEnabled: true,
  sfxEnabled: true,
  tutorialEnabled: true,
  vibrationEnabled: true,
};

/** 设置读缓存时的合并：只认已知字段，缺的用默认值补齐 */
export function settingsFromUnknown(raw: unknown): UserSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const source = raw as Partial<Record<keyof UserSettings, unknown>>;
  return {
    bgmEnabled: typeof source.bgmEnabled === 'boolean' ? source.bgmEnabled : DEFAULT_SETTINGS.bgmEnabled,
    sfxEnabled: typeof source.sfxEnabled === 'boolean' ? source.sfxEnabled : DEFAULT_SETTINGS.sfxEnabled,
    tutorialEnabled: typeof source.tutorialEnabled === 'boolean' ? source.tutorialEnabled : DEFAULT_SETTINGS.tutorialEnabled,
    vibrationEnabled: typeof source.vibrationEnabled === 'boolean' ? source.vibrationEnabled : DEFAULT_SETTINGS.vibrationEnabled,
  };
}

export function createInitialAppState(): AppState {
  return {
    page: 'signin',
    profile: null,
    mode: null,
    room: null,
    selectedNodeId: null,
    unlockedProgress: ['node_campus_gate'],
    completedLevelIds: [],
    bestTimes: {},
    collection: MAP_REGIONS.map((region) => ({
      id: region.interactionId,
      title: region.title,
      description: region.description,
      sourceRegionId: region.regionId,
      unlocked: false,
    })),
    completedAchievementIds: [],
    library: emptyLibrary(),
    stats: null,
    lastResult: null,
    lastFailure: null,
    settings: { ...DEFAULT_SETTINGS },
  };
}

export function signinAsGuest(state: AppState, nickname: string): AppState {
  const cleanName = nickname.trim() || '临时接线员';
  return {
    ...state,
    page: 'home',
    profile: {
      playerId: 'local-player',
      nickname: cleanName,
    },
  };
}

export function signinAsProfile(state: AppState, profile: AuthLoginResult): AppState {
  const next = signinAsGuest(state, profile.nickname);
  return {
    ...next,
    profile: {
      ...next.profile!,
      playerId: 'wechat-player',
      avatarUrl: profile.avatarUrl,
    },
  };
}

const LEGACY_STATION_UNLOCKS: Record<string, string> = {
  L05: 'node_sports',
  L06: 'node_history',
  L08: 'node_service_center',
};

/**
 * 把 C 的 level.list 结果映射到 E 的地图状态。
 * 未知 nodeId 会被忽略，避免服务端旧种子把不存在的节点误画成已解锁。
 */
export function applyCloudLevelList(state: AppState, entries: LevelEntry[]): AppState {
  const knownNodeIds = MAP_NODES.map((node) => node.nodeId);
  let completedLevelIds = entries
    .filter((entry) => entry.status === 'cleared')
    .map((entry) => entry.levelId);
  // 早期云端数据没有写入 GUIDE。既然账号已经通关任一正式关卡，
  // 第 0 关必然完成过，登录时补齐，避免第 0 区域反复显示为锁定。
  if (completedLevelIds.some((levelId) => /^L\d+$/.test(levelId))) {
    completedLevelIds = addUnique(completedLevelIds, 'GUIDE');
  }
  const unlockedProgress = entries
    .filter((entry) => entry.status === 'cleared')
    .reduce((list, entry) => {
      // 兼容仍返回旧站序的云端种子。
      let unlocks = entry.unlocks;
      if (unlocks.length === 1 && unlocks[0] === LEGACY_STATION_UNLOCKS[entry.levelId]) {
        const newNext = MAP_NODES.find((node) => node.levelId === nextLevelId(entry.levelId));
        if (newNext) unlocks = [newNext.nodeId];
      }
      return unlocks.reduce(
        (inner, nodeId) => knownNodeIds.indexOf(nodeId) >= 0 ? addUnique(inner, nodeId) : inner,
        list,
      );
    }, ['node_campus_gate']);
  const bestTimes = entries.reduce((times, entry) => {
    if (entry.bestTimeMs > 0) times[entry.levelId] = Math.floor(entry.bestTimeMs / 1000);
    return times;
  }, {} as Record<string, number>);
  return {
    ...state,
    completedLevelIds,
    unlockedProgress,
    bestTimes,
    collection: state.collection,
  };
}

/**
 * 地图区域状态接口，供 D 的关卡结算/云端同步接入。
 * 传入已解锁节点和已通关关卡后，地图会自动把对应区域恢复为原色。
 * GUIDE 作为第 0 关保存在地图节点和进度数据里，通关后同步开放第 0 区域。
 */
export function applyMapRegionProgress(
  state: AppState,
  unlockedNodeIds: string[],
  completedLevelIds: string[] = state.completedLevelIds,
): AppState {
  const knownNodeIds = MAP_NODES.map((node) => node.nodeId);
  const unlockedProgress = unlockedNodeIds.reduce(
    (list, nodeId) => knownNodeIds.indexOf(nodeId) >= 0 ? addUnique(list, nodeId) : list,
    ['node_campus_gate'],
  );
  return {
    ...state,
    unlockedProgress,
    completedLevelIds: completedLevelIds.filter((levelId) => MAP_NODES.some((node) => node.levelId === levelId)),
  };
}

type CompatibleRoomSnapshot = Pick<RoomSnapshot, 'code' | 'levelId' | 'status' | 'myViewId' | 'isHost'>
  & Partial<Pick<RoomSnapshot, 'players' | 'playableLevelIds' | 'startedAt' | 'serverNow'>>;

/** 把从本地缓存读出来的图鉴装回状态（登录前 / 登录后都可以调） */
export function applyPlayerLibrary(state: AppState, library: PlayerLibrary): AppState {
  return { ...state, library };
}

/** `auth.profile` 的统计口径；失败时保持 null，页面会用本地数据顶上 */
export function applyPlayerStats(state: AppState, stats: PlayerStats | null): AppState {
  return { ...state, stats };
}

export function roomSnapshotToState(snapshot: CompatibleRoomSnapshot, fallbackNickname = '我'): RoomState {
  // 兼容精简版 room.create 响应：players 和
  // playableLevelIds。之前这里直接对缺失字段调用 .slice()/.map()，导致房间已在
  // 云端创建成功，客户端却抛异常并显示“创建房间失败”。
  const players = Array.isArray(snapshot.players)
    ? snapshot.players
    : snapshot.myViewId
      ? [{ nickname: fallbackNickname, viewId: snapshot.myViewId, online: true }]
      : [];
  const playableLevelIds = Array.isArray(snapshot.playableLevelIds) && snapshot.playableLevelIds.length > 0
    ? snapshot.playableLevelIds
    : [snapshot.levelId || 'GUIDE'];
  const isHost = snapshot.isHost === true;

  return {
    roomId: snapshot.code,
    inviteCode: snapshot.code,
    // 服务端直接返回 isHost；ownerId 只保留给旧界面兼容，不再作为权限依据。
    ownerId: isHost ? 'wechat-player' : 'room-host',
    playerCount: players.length,
    readyCount: snapshot.status === 'playing' ? players.length : 1,
    levelId: snapshot.levelId,
    status: snapshot.status,
    myViewId: snapshot.myViewId,
    isHost,
    startedAt: typeof snapshot.startedAt === 'number' ? snapshot.startedAt : 0,
    serverNow: typeof snapshot.serverNow === 'number' ? snapshot.serverNow : Date.now(),
    playableLevelIds: playableLevelIds.slice(),
    players: players.map((player) => ({ ...player })),
  };
}

export function roomPresentationChanged(previous: RoomState | null, next: RoomState): boolean {
  if (!previous) return true;
  if (
    previous.inviteCode !== next.inviteCode
    || previous.levelId !== next.levelId
    || previous.status !== next.status
    || previous.myViewId !== next.myViewId
    || previous.isHost !== next.isHost
    || previous.startedAt !== next.startedAt
    || previous.playerCount !== next.playerCount
    || previous.readyCount !== next.readyCount
    || previous.playableLevelIds.length !== next.playableLevelIds.length
    || previous.players.length !== next.players.length
  ) return true;
  if (previous.playableLevelIds.some((id, index) => id !== next.playableLevelIds[index])) return true;
  return previous.players.some((player, index) => {
    const other = next.players[index];
    return player.nickname !== other.nickname
      || (player.avatarUrl || '') !== (other.avatarUrl || '')
      || player.viewId !== other.viewId
      || player.online !== other.online;
  });
}

export function navigateTo(state: AppState, page: PageId): AppState {
  if (page !== 'signin' && state.profile === null) {
    return { ...state, page: 'signin' };
  }
  return { ...state, page };
}

export function selectMode(state: AppState, mode: PlayMode): AppState {
  return {
    ...state,
    mode,
    page: mode === 'duo' ? 'room' : 'map',
    room: mode === 'solo' ? null : state.room,
  };
}

export function createLocalRoom(state: AppState): AppState {
  const ownerId = state.profile ? state.profile.playerId : 'local-player';
  return {
    ...state,
    mode: 'duo',
    page: 'room',
    room: {
      roomId: 'local-room',
      inviteCode: '2048',
      ownerId,
      playerCount: 1,
      readyCount: 1,
      levelId: 'L01',
      status: 'waiting',
      myViewId: 'A',
      isHost: true,
      startedAt: 0,
      serverNow: Date.now(),
      playableLevelIds: ['GUIDE'],
      players: [{ nickname: state.profile?.nickname || '玩家', viewId: 'A', online: true }],
    },
  };
}

export function joinLocalRoom(state: AppState, inviteCode: string): AppState {
  const normalized = inviteCode.trim() || '2048';
  const ownerId = state.profile ? state.profile.playerId : 'local-player';
  return {
    ...state,
    mode: 'duo',
    page: 'room',
    room: {
      roomId: 'joined-' + normalized,
      inviteCode: normalized,
      ownerId,
      playerCount: 2,
      readyCount: 1,
      levelId: 'L01',
      status: 'playing',
      myViewId: 'B',
      isHost: false,
      startedAt: 0,
      serverNow: Date.now(),
      playableLevelIds: ['GUIDE'],
      players: [
        { nickname: '房主', viewId: 'A', online: true },
        { nickname: state.profile?.nickname || '玩家', viewId: 'B', online: true },
      ],
    },
  };
}

export function leaveRoom(state: AppState): AppState {
  return {
    ...state,
    room: null,
    page: 'mode',
  };
}

export function getMapNodes(state: AppState): MapNodeView[] {
  return MAP_NODES.map((node) => {
    const completed = state.completedLevelIds.indexOf(node.levelId) >= 0;
    const unlocked = state.unlockedProgress.indexOf(node.nodeId) >= 0;
    // 彩蛋总数来自关卡结算带回来的 `LevelReview.eggs`（D 还没实现）；
    // 没配置彩蛋的关保持 0/0，界面显示「本关暂未配置」，不再假装 1/1。
    const eggTotal = eggTotalForLevel(state.library, node.levelId);
    return {
      ...node,
      state: completed ? 'completed' : unlocked ? 'unlocked' : 'locked',
      bestTimeSec: state.bestTimes[node.levelId],
      hiddenFound: countDiscoveredEggs(state.library, node.levelId),
      hiddenTotal: eggTotal,
    };
  });
}

export function getMapRegions(state: AppState): MapRegionView[] {
  const nodes = getMapNodes(state);
  return MAP_REGIONS.map((region) => {
    const node = nodes.filter((item) => item.nodeId === region.nodeId)[0];
    // 第 0 区域和第 0 关绑定：引导关完成前，即使入口节点可见，区域仍保持锁定。
    const guideRegionLocked = region.levelId === 'GUIDE' && state.completedLevelIds.indexOf('GUIDE') < 0;
    return {
      ...region,
      state: guideRegionLocked ? 'locked' : node ? node.state : 'locked',
      achievementFound: state.completedAchievementIds.indexOf(region.interactionId) >= 0,
    };
  });
}

export function getCampusGates(state: AppState): CampusGateView[] {
  const firstLevelComplete = state.completedLevelIds.indexOf('L01') >= 0
    || state.completedLevelIds.indexOf('level_1') >= 0;
  return [
    { gateId: 'south', title: '南门', unlocked: true },
    { gateId: 'west', title: '西门', unlocked: firstLevelComplete },
    { gateId: 'east', title: '东门', unlocked: firstLevelComplete },
    { gateId: 'north', title: '北门', unlocked: firstLevelComplete },
  ];
}

export function completeMapAchievement(state: AppState, interactionId: string): AppState {
  const region = MAP_REGIONS.filter((item) => item.interactionId === interactionId)[0];
  if (!region) return state;
  return {
    ...state,
    completedAchievementIds: addUnique(state.completedAchievementIds, interactionId),
    collection: state.collection.map((entry) => entry.id === interactionId ? { ...entry, unlocked: true } : entry),
  };
}

export function selectMapNode(state: AppState, nodeId: string): AppState {
  const nodes = getMapNodes(state);
  const target = nodes.filter((node) => node.nodeId === nodeId)[0];
  if (!target || target.state === 'locked') {
    return { ...state, selectedNodeId: nodeId };
  }
  return {
    ...state,
    selectedNodeId: nodeId,
    page: 'map',
  };
}

export function getSelectedMapNode(state: AppState): MapNodeView | null {
  if (!state.selectedNodeId) {
    return null;
  }
  const nodes = getMapNodes(state);
  const selected = nodes.filter((node) => node.nodeId === state.selectedNodeId)[0];
  return selected || null;
}

export function startSelectedLevel(state: AppState): AppState {
  const selected = getSelectedMapNode(state);
  if (!selected || selected.state === 'locked') {
    return state;
  }
  return {
    ...state,
    page: 'level-bridge',
  };
}

export function completeLevel(
  state: AppState,
  levelId: string,
  elapsedSec: number,
  unlockNodeIds: string[],
  collectedItems: string[] = [],
  eggs?: EggSummary,
): AppState {
  const completedLevelIds = addUnique(state.completedLevelIds, levelId);
  const unlockedProgress = unlockNodeIds.reduce((list, nodeId) => addUnique(list, nodeId), state.unlockedProgress);
  const oldBest = state.bestTimes[levelId];
  const bestTimes = {
    ...state.bestTimes,
    [levelId]: oldBest === undefined ? elapsedSec : Math.min(oldBest, elapsedSec),
  };
  return {
    ...state,
    page: 'result',
    completedLevelIds,
    unlockedProgress,
    bestTimes,
    lastResult: {
      levelId,
      elapsedSec,
      collectedItems: collectedItems.slice(),
      unlockedNodeIds: unlockNodeIds.slice(),
      eggs: eggs && eggs.total > 0
        ? { found: eggs.found, total: eggs.total, titles: eggs.titles.slice() }
        : undefined,
    },
    collection: state.collection,
  };
}

/** 结算和图鉴共用本局取得的道具记录。 */
export function completeLevelFromReview(state: AppState, review: LevelReview, completedAt: number): AppState {
  const { levelId, elapsedSec, unlockedNodeIds, collectedItems, eggs } = review;
  const next = completeLevel(state, levelId, elapsedSec, unlockedNodeIds, collectedItems.map((item) => item.name), eggs);
  const library = mergeCollectedClues(next.library, levelId, collectedItems, completedAt);
  return applyPlayerLibrary(next, mergeEggDiscoveries(library, levelId, eggs, completedAt));
}

/**
 * 失败结算：只更新复盘数据，**不动通关进度、最好用时、解锁节点**。
 * 关卡里如果不退出而是直接「再来一次」，这份数据会在下次失败时被覆盖。
 */
export function recordFailure(
  state: AppState,
  levelId: string,
  elapsedSec: number,
  reason: string,
  collectedItems: string[] = [],
): AppState {
  return {
    ...state,
    page: 'failed',
    lastFailure: {
      levelId,
      elapsedSec,
      reason,
      collectedItems: collectedItems.slice(),
    },
  };
}

export function toggleSetting(state: AppState, key: keyof UserSettings): AppState {
  return {
    ...state,
    settings: {
      ...state.settings,
      [key]: !state.settings[key],
    },
  };
}

export function formatTime(sec: number | undefined): string {
  if (sec === undefined) {
    return '--:--';
  }
  const wholeSeconds = Math.max(0, Math.floor(sec));
  const minutes = Math.floor(wholeSeconds / 60);
  const seconds = wholeSeconds % 60;
  return twoDigits(minutes) + ':' + twoDigits(seconds);
}

/**
 * 这关通关后该解锁哪些地图节点。
 *
 * @deprecated 别再用它算解锁 —— 解锁节点是**关卡配置**里的事实（`rewards.progress`），
 * 由 D 的 `LevelReview.unlockedNodeIds` 带出来，直接透传给 `completeLevel` 就行。
 * 这份硬编码写在客户端，和配置一改就对不上（L01 那条原来解了三个节点，配置里只有一个）。
 * 留着只是因为 `uiAppState.test.ts` 还在用它造演示数据。
 */
export function getNextUnlocks(levelId: string): string[] {
  const index = MAP_NODES.map((node) => node.levelId).indexOf(levelId);
  if (index < 0 || index + 1 >= MAP_NODES.length) {
    return [];
  }
  if (levelId === 'GUIDE') {
    return ['node_gate_plaza'];
  }
  if (levelId === 'L01') {
    return ['node_teaching', 'node_library', 'node_canteen'];
  }
  return [MAP_NODES[index + 1].nodeId];
}

function addUnique(list: string[], value: string): string[] {
  return list.indexOf(value) >= 0 ? list : list.concat(value);
}

function twoDigits(value: number): string {
  return value < 10 ? '0' + value : String(value);
}
