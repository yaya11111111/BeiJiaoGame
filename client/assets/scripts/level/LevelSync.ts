/**
 * 使用 sinceSeq 增量轮询，网络失败不阻塞本地交互。
 * runId 由服务端 startedAt 提供，仅回放同关同轮事件，避免旧结果误触发结算。
 * 未提供 runId 的入口通过 start/result/close 推算轮次边界；选择原因见 server/README.md。
 */

import type { CloudApi, RoomEvent } from '../common/CloudApi';
import type { LevelSyncEvent } from './LevelRuntime';
import { parseTrainSnapshot } from './TrainRuntime';

const ACTIVE_INTERVAL_SEC = 1.2;
const IDLE_INTERVAL_SEC = 2.5;
const IDLE_ROUNDS_BEFORE_SLOW = 6;

/**
 * 进关探测时 event.pull 的页大小，与服务端 PULL_LIMIT 一致。
 * 返回满页数据时继续拉取后续页；分页大小必须与服务端一致，避免跳过事件。
 */
const PULL_PAGE_SIZE = 200;

/** 同步用的控制事件（不是关卡操作，不会被 applyRemote 处理） */
const START = 'start';
const CLOSE = 'close';
/** 独立的中途退出事件；close 也在正常通关卸载时发送，不能据此判断玩家退出。 */
const LEAVE = 'leave';

/** 探测失败后延迟重试；成功时从本轮起点补放遗漏事件，已完成操作由 consumed 去重。 */
const PROBE_RETRY_SEC = 3;

/** 探测重试次数上限，避免云服务持续不可用时无限发送请求。 */
const MAX_PROBE_ATTEMPTS = 12;

/** 发送失败需显式重试，防止操作或结果遗漏；第 n 次重试等待 n × SEND_RETRY_MS 毫秒。 */
const SEND_ATTEMPTS = 3;
const SEND_RETRY_MS = 500;

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((item) => typeof item === 'string') ? (value as string[]) : null;
}

function asNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** 校验网络 payload，未知事件返回 null，兼容双方版本差异。 */
export function toSyncEvent(event: RoomEvent): LevelSyncEvent | null {
  const payload = event.payload ?? {};
  switch (event.type) {
    case 'routeBook': {
      const fragments = asStringArray(payload.fragments);
      const collected = payload.collected === undefined ? undefined : asStringArray(payload.collected);
      if (collected === null || collected?.some(id=>!/^route_fragment_[123]$/.test(id))) return null;
      if (!fragments || fragments.some(id=>!/^route_fragment_[123]$/.test(id)) || [0,2,3].indexOf(payload.assembled as number)<0 || typeof payload.active !== 'boolean' || (payload.viewId!=='A' && payload.viewId!=='B')) return null;
      return {type:'routeBook',viewId:payload.viewId,fragments,assembled:payload.assembled as number,active:payload.active,...(collected ? {collected} : {})};
    }
    case 'train': {
      const snapshot = parseTrainSnapshot(payload.snapshot);
      return snapshot ? { type: 'train', snapshot } : null;
    }
    case 'pickup': {
      const nodeId = asString(payload.nodeId);
      const itemIds = asStringArray(payload.itemIds);
      return nodeId && itemIds && itemIds.length > 0 ? { type: 'pickup', nodeId, itemIds } : null;
    }
    case 'use': {
      const nodeId = asString(payload.nodeId);
      const consumed = asStringArray(payload.consumed);
      const produced = asStringArray(payload.produced);
      return nodeId && consumed && produced ? { type: 'use', nodeId, consumed, produced } : null;
    }
    case 'reveal': {
      const nodeId = asString(payload.nodeId);
      return nodeId ? { type: 'reveal', nodeId } : null;
    }
    case 'scene': {
      const viewId = payload.viewId === 'A' || payload.viewId === 'B' ? payload.viewId : null;
      const sceneId = asString(payload.sceneId);
      return viewId && sceneId ? { type: 'scene', viewId, sceneId } : null;
    }
    case 'result': {
      if (payload.status !== 'success' && payload.status !== 'failed') return null;
      const result: LevelSyncEvent = { type: 'result', status: payload.status };
      const elapsedSec = asNonNegativeNumber(payload.elapsedSec);
      if (elapsedSec !== undefined) result.elapsedSec = elapsedSec;
      if (payload.status === 'failed') {
        if (payload.failureReason !== undefined && payload.failureReason !== 'timeout' && payload.failureReason !== 'attempts-exhausted') return null;
        result.failureReason = payload.failureReason ?? 'attempts-exhausted';
      }
      return result;
    }
    default:
      return null;
  }
}

/** 从本轮 start 向前扫描至上一轮 result/close，取最早 start 作为边界；忽略其他关卡。 */
export function currentRunStartSeq(
  events: RoomEvent[],
  levelId: string,
  myStartSeq: number,
): number {
  let candidate = myStartSeq;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event.seq > myStartSeq) continue;
    if (event.payload?.levelId !== levelId) continue;
    if (event.type === 'result' || event.type === CLOSE) break;
    if (event.type === START) candidate = event.seq;
  }
  return candidate;
}

export class LevelSync {
  /** 已经回放到哪一条。断线重连后接着用它，中间的事件不会丢 */
  private sinceSeq = 0;
  /** 距离上次 pull 攒了多少秒 */
  private accumulatedSec = 0;
  private idleRounds = 0;
  private inFlight = false;
  private stopped = false;
  /** 探测完之前不拉、不回放 —— 不然会把上一轮的 result 当成自己的 */
  private ready = false;
  /** 正在探测中。`begin()` 现在会被 tick 反复调，得挡住重入 */
  private probing = false;
  /** 探测试过几次、还要等几秒才能再试（失败后自愈用，见 PROBE_RETRY_SEC） */
  private probeAttempts = 0;
  private probeCooldownSec = 0;
  private pendingSend: Promise<unknown> = Promise.resolve();
  private startSeq: number | null = null;
  private ignoreLeaveThroughSeq = 0;

  constructor(
    private readonly cloud: CloudApi,
    private readonly roomCode: string,
    private readonly levelId: string,
    private readonly onRemote: (event: LevelSyncEvent) => void,
    private readonly onWarn: (message: string, error: unknown) => void = () => {},
    /** 队友中途退出了关卡（不是通关）。不接就只是不提示，行为照旧 */
    private readonly onPeerLeft: () => void = () => {},
    private readonly runId = '',
  ) {}

  /** 进关时发布 start 并探测本轮起点；只读取历史事件，不回放旧轮次结果。 */
  async begin(): Promise<void> {
    if (this.stopped || this.probing) return;
    this.probing = true;
    this.probeAttempts += 1;
    try {
      // 先把自己的 start 发出去 —— 探测要能看到它，才知道「我在这条流水里站哪个位置」
      if (this.startSeq === null) {
        this.startSeq = await this.enqueue(START, {});
        if (this.startSeq === null && !this.runId) throw new Error('关卡开始标记未送达');
      }
      const all = await this.pullAll();
      if (this.stopped) return;
      const first = this.runId
        ? all.find((event) => event.payload?.levelId === this.levelId && event.payload?.runId === this.runId)
        : undefined;
      this.sinceSeq = this.runId
        ? Math.max(0, (first?.seq ?? 1) - 1)
        : currentRunStartSeq(all, this.levelId, this.startSeq!);
      // 继续同一局时补操作和结果，但不重复处理进关前已经发生的退出通知。
      this.ignoreLeaveThroughSeq = this.startSeq ?? (all.length ? all[all.length - 1].seq : 0);
      this.idleRounds = 0;
      this.ready = true;
    } catch (error) {
      // 探测失败：**先不同步**（不置 ready）—— 此刻还没有可信的 sinceSeq，
      // 直接拉就可能是从 0 拉，把上一轮的 result 当自己的。
      // 但**不是就此放弃**：tick 会隔 PROBE_RETRY_SEC 秒再探一次（见那里的注释）
      this.probeCooldownSec = PROBE_RETRY_SEC;
      const last = this.probeAttempts >= MAX_PROBE_ATTEMPTS;
      this.onWarn(
        last
          ? `[LevelSync] 同步探测连续失败 ${this.probeAttempts} 次，本次不做双人同步`
          : `[LevelSync] 同步探测失败，${PROBE_RETRY_SEC} 秒后重试（第 ${this.probeAttempts} 次）`,
        error,
      );
    } finally {
      this.probing = false;
    }
  }

  /** 本地发生了一次操作 → 广播出去（失败会自动重试，见 SEND_ATTEMPTS） */
  send(event: LevelSyncEvent): void {
    if (this.stopped) return;
    this.idleRounds = 0;
    const { type, ...payload } = event;
    void this.enqueue(type, payload);
  }

  /**
   * 告诉大家「我退出这一关了」。**故意不看 `stopped`** ——
   * 调用它的时机正好是「关掉关卡之前」，而那条通知必须发得出去。
   */
  notifyLeave(): void {
    void this.enqueue(LEAVE, {});
  }

  /** 同一个客户端按操作顺序发送，结束标记排在操作和结算后面。 */
  private enqueue(type: string, payload: Record<string, unknown>): Promise<number | null> {
    const next = this.pendingSend.then(() => this.sendWithRetry(type, payload));
    this.pendingSend = next;
    return next;
  }

  /** 重试不受 stopped 限制，确保通关后立即卸载时，未送达的 result 仍可完成有限重试。 */
  private async sendWithRetry(type: string, payload: Record<string, unknown>): Promise<number | null> {
    for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt += 1) {
      try {
        const sent = await this.cloud.publish({
          code: this.roomCode,
          type,
          // 两处都要带：服务端字段（按关过滤/清理用）+ payload 里那份（对面回放读的是它）
          levelId: this.levelId,
          payload: { ...payload, levelId: this.levelId, ...(this.runId ? { runId: this.runId } : {}) },
        });
        return sent.seq;
      } catch (error) {
        if (attempt >= SEND_ATTEMPTS) {
          this.onWarn(
            `[LevelSync] 广播 ${type} 连续失败 ${SEND_ATTEMPTS} 次，这条操作对面收不到了（不影响本地游玩）`,
            error,
          );
          return null;
        }
        await new Promise((resolve) => setTimeout(resolve, SEND_RETRY_MS * attempt));
      }
    }
    return null;
  }

  /** 适配层每帧调它。探测没过就先重试探测，过了才攒间隔去拉 */
  tick(deltaSec: number, awaitingResult = false): void {
    if (this.stopped || this.inFlight || !(deltaSec > 0)) return;

    // 还没探到「本轮从哪条开始」→ 隔几秒重试，**而不是整局不同步**。
    // 见 PROBE_RETRY_SEC 的注释：一次云抖动不该让这一局彻底收不到对面
    if (!this.ready) {
      if (this.probing || this.probeAttempts >= MAX_PROBE_ATTEMPTS) return;
      this.probeCooldownSec -= deltaSec;
      if (this.probeCooldownSec > 0) return;
      void this.begin();
      return;
    }

    this.accumulatedSec += deltaSec;
    const slowPolling = !awaitingResult && this.idleRounds >= IDLE_ROUNDS_BEFORE_SLOW;
    const intervalSec = slowPolling ? IDLE_INTERVAL_SEC : ACTIVE_INTERVAL_SEC;
    if (this.accumulatedSec < intervalSec) return;
    this.accumulatedSec = 0;
    void this.pull();
  }

  /** 拆关卡 / 通关后调。广播一条 `close` 给这一轮封口，然后不再发也不再拉 */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (!this.ready) return;
    void this.enqueue(CLOSE, {});
  }

  /** 把房间流水整段拉一遍（分页拉完），只读不改状态 */
  private async pullAll(): Promise<RoomEvent[]> {
    const all: RoomEvent[] = [];
    let cursor = 0;
    let more = true;
    while (more) {
      const page = await this.cloud.pull({ code: this.roomCode, sinceSeq: cursor });
      const events = page.events ?? [];
      for (const event of events) all.push(event);
      if (events.length > 0) cursor = page.lastSeq;
      more = events.length >= PULL_PAGE_SIZE && cursor > 0;
    }
    return all;
  }

  /**
   * 拉增量。`inFlight` 挡住重入：云函数慢的时候每帧都会进 tick，不挡就会并发发一堆请求。
   */
  private async pull(): Promise<void> {
    this.inFlight = true;
    try {
      let received = false;
      let more = true;
      while (more && !this.stopped) {
        const cursor = this.sinceSeq;
        const page = await this.cloud.syncRoom(this.roomCode, cursor);
        if (this.stopped) return;
        if (page.room.status === 'closed') {
          this.stopped = true;
          this.onPeerLeft();
          return;
        }
        const events = page.events ?? [];
        if (events.length > 0) received = true;
        // 服务端按 seq 升序给，这里也按序回放 —— 顺序反了会先看到「没道具」再看到「拿到道具」
        for (const raw of events) {
          this.sinceSeq = Math.max(this.sinceSeq, raw.seq);
          // 过滤其他关卡的事件，适用于房间已切换关卡的情况。
          if (this.stopped) break;
          if (raw.payload?.levelId !== this.levelId) continue;
          if (this.runId && raw.payload?.runId !== this.runId) continue;
          // 将队友中途退出事件传递给关卡，用于显示提示并返回房间，不按普通控制事件过滤。
          if (raw.type === LEAVE) {
            if (raw.seq > this.ignoreLeaveThroughSeq) this.onPeerLeft();
            continue;
          }
          // 其余控制事件不交给关卡
          if (raw.type === START || raw.type === CLOSE) continue;
          const event = toSyncEvent(raw);
          if (event) this.onRemote(event);
        }
        more = page.hasMore;
        if (more && !this.stopped && this.sinceSeq <= cursor) {
          throw new Error('room.sync 分页游标没有前进');
        }
      }
      this.idleRounds = received ? 0 : this.idleRounds + 1;
    } catch (error) {
      this.onWarn('[LevelSync] 拉取失败（不影响本地游玩）', error);
    } finally {
      this.inFlight = false;
    }
  }
}
