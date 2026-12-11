/** 平台无关的云接口封装，实际调用由 CloudInvoker 注入。字段约定见 server/API.md。 */

/** 成功信封 */
export interface CloudOk<T> {
  ok: true;
  data: T;
}

/** 失败信封。**业务失败也是这个形状，不会抛异常** —— 所以一定要判 ok */
export interface CloudFail {
  ok: false;
  code: number;
  message: string;
}

export type CloudEnvelope<T> = CloudOk<T> | CloudFail;

/** 错误码。与 `server/API.md` 第 2 节一致，改一边必须改另一边 */
export const CLOUD_CODE = {
  UNAUTHORIZED: 1001,
  FORBIDDEN: 1002,
  ROOM_NOT_FOUND: 2001,
  ROOM_FULL: 2002,
  ROOM_CLOSED: 2003,
  NOT_IN_ROOM: 2004,
  PARAM_INVALID: 3001,
  LEVEL_NOT_FOUND: 4001,
  /** 提交时背包里缺少关卡要求的道具。**不消耗容错次数** */
  MISSING_ITEM: 4002,
  INTERNAL: 5000,
} as const;

/**
 * 业务失败。调用方根据 code 判断错误类型，不依赖 message 文本匹配 ——
 * message 是给玩家看的，改文案不该让逻辑失效。
 */
export class CloudError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(`[云函数 ${code}] ${message}`);
    this.name = 'CloudError';
    this.code = code;
  }
}

/** 一次平台调用：把 action + params 发出去，拿回信封。由适配层注入 */
export type CloudInvoker = (
  action: string,
  params: Record<string, unknown>,
) => Promise<CloudEnvelope<unknown>>;

// ---------------------------------------------------------------- 契约类型

export type PlayModeArg = 'solo' | 'duo';

/** 答案的形状与客户端配置一致：数组 = 有序，对象 = 按键 */
export type CloudAnswer = string[] | Record<string, string>;

export interface GetViewParams {
  levelId: string;
  mode: PlayModeArg;
  /** duo 模式必传：房间码 */
  code?: string;
}

export interface GetViewResult {
  levelId: string;
  /** nodeId → 线索正文。duo 模式只有一个键 */
  views: Record<string, { clues: Record<string, string> }>;
  /**
   * 答题通关的关有；**操作通关的关是 null**（客户端走 completes 热点那条路）。
   * 响应不包含 answer，以满足按视角分发线索的接口约定。
   */
  puzzle: {
    type: string;
    submitNodeId: string;
    maxAttempts: number;
    hasRequiredItems: boolean;
  } | null;
}

export interface SubmitParams {
  levelId: string;
  /** 答题通关的关必传；操作通关的关不传 */
  answer?: CloudAnswer;
  /** 关卡配了 requiredItems 时必传 —— 服务端不持有本地背包状态，需由客户端提供 */
  inventory?: string[];
  /** 本局用时（毫秒）。**不传或 ≤0 视为未提供，不影响最好成绩** */
  elapsedMs?: number;
  code?: string;
}

/** Server authoritative personal best in the current solo/duo leaderboard. */
export interface ServerScore {
  score?: number | null;
  rank?: number | null;
  isNewBest?: boolean;
  scoreRuleVersion?: string | number;
}
export interface SubmitResult extends ServerScore {
  correct: boolean;
  failed: boolean;
  /** 操作通关的关固定为 null（没有容错次数的概念） */
  remainAttempts: number | null;
  bestTimeMs?: number;
  /** 通关时返回本关解锁的地图节点 id 列表 */
  unlocks?: string[];
}

export interface LevelEntry {
  levelId: string;
  chapterId: string;
  title: string;
  unlocks: string[];
  hasPuzzle: boolean;
  /** none = 还没碰过 */
  status: 'none' | 'unlocked' | 'cleared';
  bestTimeMs: number;
  clearedAt: number;
}

export interface AuthLoginResult {
  nickname: string;
  avatarUrl?: string;
  currentLevelId: string;
  isNewUser: boolean;
}

export interface AuthProfileResult {
  nickname: string;
  avatarUrl?: string;
  currentLevelId: string;
  clearedCount: number;
  totalTimeMs: number;
}

export type AdminFeedbackStatus = 'open' | 'triaged' | 'fixed' | 'closed';
export type AdminFeedbackCategory = 'bug' | 'stuck' | 'suggestion' | 'newmode';

export interface AdminFeedbackItem {
  feedbackId: string;
  openid: string;
  category: AdminFeedbackCategory;
  content: string;
  screenshotFileId: string;
  levelId: string;
  levelTitle: string;
  mode: string;
  viewId: string;
  page: string;
  roomCode: string;
  clientVersion: string;
  submittedAt: number;
  createdAt: number;
  status: AdminFeedbackStatus;
}

export interface AdminFeedbackListResult {
  list: AdminFeedbackItem[];
  hasMore: boolean;
  nextBefore: number;
}

export interface RoomPlayerSnapshot {
  nickname: string;
  /** 服务端审核后的云文件 ID；空串表示回退首字母 */
  avatarUrl?: string;
  viewId: 'A' | 'B';
  online: boolean;
}

export interface RoomSnapshot {
  code: string;
  levelId: string;
  status: 'waiting' | 'playing' | 'closed';
  myViewId: 'A' | 'B' | null;
  isHost: boolean;
  /** 房主统一开局的服务端毫秒时间戳；0 表示仍在准备。 */
  startedAt: number;
  /** 生成本快照时的服务端时间，用于抵消两台设备本地时钟差。 */
  serverNow: number;
  playableLevelIds: string[];
  players: RoomPlayerSnapshot[];
}

export interface RoomCreateResult extends RoomSnapshot {
  myViewId: 'A';
  status: 'waiting';
  isHost: true;
}

export interface RoomSyncPage {
  room: RoomSnapshot & { hasSave: boolean; saveComplete: boolean };
  events: RoomEvent[];
  /** 本页最后一条事件的序号；空页返回入参 sinceSeq。 */
  lastSeq: number;
  hasMore: boolean;
}

export interface ProgressEntry {
  levelId: string;
  status: 'unlocked' | 'cleared';
  bestTimeMs: number;
  attempts: number;
  clearedAt: number;
}

export type ReportType = 'level:enter' | 'level:exit' | 'level:finish';

/** 房间同步事件。seq 由服务端分配，客户端按升序回放。 */
export interface RoomEvent {
  seq: number;
  /** 服务端关卡 ID，旧事件可能缺失；回放过滤使用 payload.levelId。 */
  levelId?: string;
  /** 关卡自定义：pickup / use / reveal / scene / result … */
  type: string;
  /** 谁发的（openid）。客户端不靠它去重，靠「应用是幂等的」 */
  senderId: string;
  ts: number;
  payload: Record<string, unknown>;
}

// ---------------------------------------------------------------- 封装本体

/**
 * 云接口的封装。E 也可以直接用它调 auth / room 那些 —— `call` 是通用的，
 * 下面那几个只是 D 用到的、带类型的快捷方法。
 */
export class CloudApi {
  constructor(private readonly invoke: CloudInvoker) {}

  /** 成功返回 data，失败抛出 CloudError；调用方通过 err.code 区分错误。 */
  async call<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
    const envelope = await this.invoke(action, params);

    // 信封本身不是合法形状（比如网关返回了别的东西）—— 当成服务端错误
    if (!envelope || typeof envelope !== 'object' || typeof envelope.ok !== 'boolean') {
      throw new CloudError(CLOUD_CODE.INTERNAL, '云函数返回了意外的形状');
    }

    if (envelope.ok) return envelope.data as T;
    throw new CloudError(envelope.code, envelope.message);
  }

  /** 按身份下发当前视角的线索。（本地配置里也有线索，那是离线/开发期用的） */
  getView(params: GetViewParams): Promise<GetViewResult> {
    return this.call<GetViewResult>('level.getView', { ...params });
  }

  /** 答错返回 { correct: false }；参数或业务条件错误才抛出异常。 */
  submit(params: SubmitParams): Promise<SubmitResult> {
    return this.call<SubmitResult>('level.submit', { ...params });
  }

  /** 埋点：关卡进入 / 退出 / 完成。供后台统计 */
  report(type: ReportType, levelId: string, extra?: Record<string, unknown>): Promise<{ logged: boolean }> {
    return this.call<{ logged: boolean }>('event.report', { type, levelId, extra });
  }

  /**
   * 发布房间操作，由服务端分配 seq。
   * levelId 为服务端字段；payload.levelId 供客户端回放过滤，两者均需传入。
   */
  publish(params: {
    code: string;
    type: string;
    levelId?: string;
    payload?: Record<string, unknown>;
  }): Promise<{ seq: number; ts: number }> {
    return this.call<{ seq: number; ts: number }>('event.publish', { ...params });
  }

  /**
   * sinceSeq 为已接收的最大序号，重连后沿用。
   * lastSeq 是本页末尾序号；满 200 条时继续拉取，避免跳过后续事件。
   */
  pull(params: { code: string; sinceSeq: number }): Promise<{ events: RoomEvent[]; lastSeq: number }> {
    return this.call<{ events: RoomEvent[]; lastSeq: number }>('event.pull', { ...params });
  }

  /** 拉取房间快照和增量事件，同时刷新在线状态。已关房返回 status: 'closed'。 */
  syncRoom(code: string, sinceSeq: number): Promise<RoomSyncPage> {
    return this.call<RoomSyncPage>('room.sync', { code, sinceSeq });
  }

  /** 关卡目录 + 我的进度。E 的地图页用 */
  list(): Promise<{ list: LevelEntry[] }> {
    return this.call<{ list: LevelEntry[] }>('level.list');
  }

  login(): Promise<AuthLoginResult> {
    return this.call<AuthLoginResult>('auth.login');
  }

  profile(): Promise<AuthProfileResult> {
    return this.call<AuthProfileResult>('auth.profile');
  }

  adminWhoami(): Promise<{ openid: string; isAdmin: boolean }> {
    return this.call<{ openid: string; isAdmin: boolean }>('admin.whoami');
  }

  listAdminFeedback(params: {
    status?: AdminFeedbackStatus;
    category?: AdminFeedbackCategory;
    levelId?: string;
    limit?: number;
    before?: number;
  } = {}): Promise<AdminFeedbackListResult> {
    return this.call<AdminFeedbackListResult>('admin.feedback.list', { ...params });
  }

  updateProfile(nickname: string, avatarUrl?: string): Promise<{ nickname: string; avatarUrl?: string }> {
    return this.call<{ nickname: string; avatarUrl?: string }>('auth.updateProfile', { nickname, avatarUrl });
  }

  createRoom(levelId: string): Promise<RoomCreateResult> {
    return this.call<RoomCreateResult>('room.create', { levelId });
  }

  joinRoom(code: string): Promise<RoomSnapshot> {
    return this.call<RoomSnapshot>('room.join', { code });
  }

  // 房主离开时服务端会把房间直接关掉，roomClosed 为 true；另一个人要靠轮询看到 status
  // 变成 closed 才知道（见 API.md §4 room.leave）
  leaveRoom(code: string): Promise<{ left: boolean; roomClosed: boolean }> {
    return this.call<{ left: boolean; roomClosed: boolean }>('room.leave', { code });
  }

  getRoomState(code: string): Promise<RoomSnapshot> {
    return this.call<RoomSnapshot>('room.state', { code });
  }

  setRoomLevel(code: string, levelId: string): Promise<RoomSnapshot> {
    return this.call<RoomSnapshot>('room.setLevel', { code, levelId });
  }

  startRoom(code: string): Promise<RoomSnapshot> {
    return this.call<RoomSnapshot>('room.start', { code });
  }

  /** @deprecated 使用 room.sync 轮询时，接口已刷新 lastSeenAt。 */
  heartbeatRoom(code: string): Promise<{ online: boolean }> {
    return this.call<{ online: boolean }>('room.heartbeat', { code });
  }

  getProgress(levelId?: string): Promise<{ list: ProgressEntry[] }> {
    return this.call<{ list: ProgressEntry[] }>('progress.get', levelId ? { levelId } : {});
  }
}
