/**
 * 房间内事件：发布、增量拉取、埋点上报。
 *
 * 同步方案的取舍（C 在这里拍的板）：
 *   不用数据库的 watch 实时推送，改用「客户端每 1 秒轮询 event.pull」。
 *   理由：
 *     1. watch 受集合权限、连接数、切后台断连影响，出问题很难排查；
 *     2. 轮询和断线重连可以共用同一套 sinceSeq 逻辑，代码只有一份；
 *     3. 点击解谜对延迟不敏感，1 秒以内完全够。
 *   以后若真觉得慢，可以把定时轮询换成推送，客户端拿到的还是同一份数据，不用改。
 *
 * events 表是「只追加」的：写完不改不删，所以天然不会有两个人互相覆盖的问题。
 */

import { C, db, getDoc, nextSeq, now } from '../shared/db'
import { ApiError, ERROR, requireString } from '../shared/errors'
import { LEVEL_ORDER } from '../shared/rules'
import type { ApiContext, RoomDoc } from '../shared/types'

/** 一次最多拉多少条。防止有人攒了一堆事件把单次返回撑爆 */
const PULL_LIMIT = 200
const ROOM_EVENT_TYPES = new Set([
  'train', 'pickup', 'use', 'reveal', 'scene', 'routeBook', 'result',
  'start', 'close', 'leave',
])
const REPORT_TYPES = new Set(['level:enter', 'level:exit', 'level:finish'])
const MAX_EVENT_PAYLOAD_CHARS = 16 * 1024
const EVENT_PAYLOAD_KEYS: Record<string, string[]> = {
  train: ['snapshot', 'levelId', 'runId'],
  pickup: ['nodeId', 'itemIds', 'levelId', 'runId'],
  use: ['nodeId', 'consumed', 'produced', 'levelId', 'runId'],
  reveal: ['nodeId', 'levelId', 'runId'],
  scene: ['viewId', 'sceneId', 'levelId', 'runId'],
  // 线路拼图（L04/L06/L07）：双人共享残片与拼合进度，是本轮新增的唯一事件类型。
  // 字段固定为「谁 + 持有哪些残片 + 拼到几片 + 拼图面板是否打开」，
  // 客户端 LevelView.sendRouteBook 发出的形状即此，不接受其它字段。
  routeBook: ['viewId', 'fragments', 'collected', 'assembled', 'active', 'levelId', 'runId'],
  result: ['status', 'elapsedSec', 'failureReason', 'levelId', 'runId'],
  start: ['levelId', 'runId'],
  close: ['levelId', 'runId'],
  leave: ['levelId', 'runId'],
}

/** 线路残片只有三片，id 固定，拼合进度只可能是 0/2/3 */
const ROUTE_FRAGMENT_RE = /^route_fragment_[123]$/
const ROUTE_ASSEMBLED_VALUES = [0, 2, 3]

function isRouteFragmentList(value: unknown, max: number): boolean {
  if (!Array.isArray(value) || value.length > max) return false
  return value.every((item) => typeof item === 'string' && ROUTE_FRAGMENT_RE.test(item))
}

/**
 * event.publish —— 发布一条房间事件
 * 仅接受当前客户端实现的结构化同步事件；不开放任意文本事件或聊天事件。
 */
export async function publish(params: any, ctx: ApiContext) {
  const openid = ctx.openid
  const code = requireString(params, 'code').toUpperCase()
  const type = requireString(params, 'type')
  if (!ROOM_EVENT_TYPES.has(type)) {
    // 当前版本没有游戏内文字聊天入口，不能接受 chat 或任意自定义事件。
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '当前版本不支持该房间事件类型' })
  }

  const payload = params.payload === undefined ? {} : params.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '事件 payload 必须是对象' })
  }
  let payloadSize = 0
  try {
    payloadSize = JSON.stringify(payload).length
  } catch (_error) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '事件 payload 格式不正确' })
  }
  if (payloadSize > MAX_EVENT_PAYLOAD_CHARS) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '事件内容过大' })
  }
  const allowedKeys = EVENT_PAYLOAD_KEYS[type] || []
  if (Object.keys(payload).some((key) => allowedKeys.indexOf(key) < 0)) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '事件包含不支持的字段' })
  }
  if (type === 'train') {
    const snapshot = payload.snapshot
    const snapshotKeys = [
      'version', 'revision', 'a', 'b', 'c', 'd', 'eightChecked',
      'phase', 'route', 'routeTime', 'running',
    ]
    if (
      !snapshot
      || typeof snapshot !== 'object'
      || Array.isArray(snapshot)
      || Object.keys(snapshot).some((key) => snapshotKeys.indexOf(key) < 0)
    ) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '列车状态快照格式不正确' })
    }
  }
  if (type === 'routeBook') {
    // 残片 id、拼合进度、面板开关都必须落在客户端定义的取值范围内。
    // 这些字段只是双人共享进度，不参与判题，但仍然要挡掉畸形/超量数据，
    // 免得一条脏事件让对面 mergeRouteBook 写出越界状态。
    const valid = (payload.viewId === 'A' || payload.viewId === 'B')
      && isRouteFragmentList(payload.fragments, 3)
      && (payload.collected === undefined || isRouteFragmentList(payload.collected, 3))
      && ROUTE_ASSEMBLED_VALUES.indexOf(payload.assembled) >= 0
      && typeof payload.active === 'boolean'
    if (!valid) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '线路拼图事件格式不正确' })
    }
  }

  // levelId 提升为服务端字段（2026-10-10）：
  // 之前只是客户端塞在 payload 里的口头约定，服务端既不过问也无法按关过滤/清理。
  // 仍然可选（缺省空字符串）——个人埋点和房间级事件都走这个接口。
  const levelId = typeof params.levelId === 'string' ? params.levelId.trim() : ''
  if (!levelId || LEVEL_ORDER.indexOf(levelId) < 0) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '事件关卡编号缺失或不正确' })
  }
  if (payload.levelId !== levelId) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '事件载荷与关卡编号不一致' })
  }

  const room: RoomDoc | null = await getDoc(C.rooms, code)
  if (!room) throw new ApiError(ERROR.ROOM_NOT_FOUND)
  if (!room.players.some((p) => p.openid === openid)) {
    throw new ApiError(ERROR.NOT_IN_ROOM)
  }
  // 房间关了就不再接受新事件（房主离开会把房间关掉，见 room.leave）。
  // 注意这时候另一个人可能还在 players 里，光靠 NOT_IN_ROOM 拦不住，必须显式判 status
  if (room.status === 'closed') throw new ApiError(ERROR.ROOM_CLOSED)
  // close 是关卡卸载时的收尾事件，可能在房间切换为 waiting 后迟到；
  // 它只允许记录，不允许携带新的游戏状态。其余事件必须属于正在进行的当前关卡。
  if (type === 'close') {
    if (payload && Object.keys(payload).some((key) => key !== 'levelId' && key !== 'runId')) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: 'close 事件不允许携带额外内容' })
    }
  } else if (room.status !== 'playing' || room.levelId !== levelId) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '房间未处于对应关卡的进行状态' })
  }

  // seq 由服务端统一分配，保证房间内事件有全序，客户端才能按序回放
  const seq = await nextSeq(code)
  const ts = now()

  await db.collection(C.events).add({
    data: { roomId: code, levelId, type, senderId: openid, seq, ts, payload },
  })

  return { seq, ts, levelId }
}

/**
 * events 文档 → 客户端事件。
 *
 * **`event.pull` 和 `room.sync` 共用这一份映射**：两边都在往外吐事件，
 * 各写一份的话，某天给 payload 加字段时只改了一边，客户端就会按「走的是哪个
 * 接口」看到两种形状 —— 这类漂移排查起来极慢，所以只留一处。
 */
export function toEventItem(e: any) {
  return {
    seq: e.seq,
    // 老事件（2026-10-10 之前写的）没有这个字段，按空字符串补齐，
    // 客户端不要假设它一定非空
    levelId: typeof e.levelId === 'string' ? e.levelId : '',
    type: e.type,
    senderId: e.senderId,
    ts: e.ts,
    payload: e.payload,
  }
}

/**
 * event.pull —— 增量拉取事件
 *
 * 客户端用法：
 *   1. 记住上次拿到的最大 seq
 *   2. 下次调用带 sinceSeq = 那个 seq
 *   3. 服务端只返回比它大的
 * 断线重连后照样从旧 seq 拉，中间的事件一条都不会丢。
 */
export async function pull(params: any, ctx: ApiContext) {
  const openid = ctx.openid
  const code = requireString(params, 'code').toUpperCase()
  const sinceSeq = typeof params.sinceSeq === 'number' ? params.sinceSeq : 0

  const room: RoomDoc | null = await getDoc(C.rooms, code)
  if (!room) throw new ApiError(ERROR.ROOM_NOT_FOUND)
  if (!room.players.some((p) => p.openid === openid)) {
    throw new ApiError(ERROR.NOT_IN_ROOM)
  }

  // 复合条件：roomId 相等 且 seq 大于 sinceSeq，再按 seq 升序
  // 注意：这两个字段必须建复合索引（roomId 升序 + seq 升序），否则数据量大时会很慢
  const res = await db
    .collection(C.events)
    .where({ roomId: code, seq: db.command.gt(sinceSeq) })
    .orderBy('seq', 'asc')
    .limit(PULL_LIMIT)
    .get()

  const list: any[] = (res && res.data) || []

  // lastSeq 必须是「本页最后一条事件的 seq」，不能用房间全局的 lastSeq：
  // 如果事件超过一页（PULL_LIMIT），全局值会让客户端把没拉到的中间事件跳过去
  const lastSeq = list.length > 0 ? list[list.length - 1].seq : sinceSeq

  return {
    events: list.map(toEventItem),
    lastSeq,
  }
}

/**
 * event.report —— 埋点上报，给后台统计用
 * 统计口径：独立玩家数（users）、关卡进入/完成/退出数（events 里 type 为 level:* 的记录）
 */
export async function report(params: any, ctx: ApiContext) {
  const openid = ctx.openid
  const type = requireString(params, 'type')
  if (!REPORT_TYPES.has(type)) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '埋点类型不正确' })
  }
  const levelId = typeof params.levelId === 'string' ? params.levelId.trim() : ''
  if (levelId && LEVEL_ORDER.indexOf(levelId) < 0) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '埋点关卡编号不正确' })
  }
  const extra = params.extra && typeof params.extra === 'object' && !Array.isArray(params.extra)
    ? params.extra
    : {}
  if (JSON.stringify(extra).length > 2048) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '埋点附加数据过大' })
  }

  await db.collection(C.events).add({
    data: {
      // 个人埋点不属于任何房间，roomId 留空字符串，查询时用 where({ roomId: '' }) 区分
      roomId: '',
      // 和房间事件保持同一套字段；payload 里那份留着是为了兼容已经在跑的客户端
      levelId,
      type,
      senderId: openid,
      seq: 0, // 个人埋点不参与房间内的排序
      ts: now(),
      payload: { levelId, extra },
    },
  })

  return { logged: true }
}
