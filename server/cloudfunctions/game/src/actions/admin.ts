/**
 * 管理端：谁能看玩家反馈。
 *
 * 权限模型：`admins` 集合，`_id` = openid。名单里没有 → 1002。
 * 为什么用集合而不是写死数组：
 *   加人、停用都不用重新部署云函数（`enabled: false` 即收回权限，保留记录）；
 *   项目就几个人，一次 `getDoc` 的开销可以忽略。
 *
 * 命名注意：**不要**把管理端列表叫 `feedback.list` ——
 * E 的《接口需求》§1.3 已经把 `feedback.list` 定义成「玩家看自己的反馈」。
 * 两个语义同名的接口一旦混淆，越权读全量会很难被发现，所以统一挂 `admin.` 前缀。
 *
 * 对应 E 的要求「反馈提交后由谁查看」：
 *   查看方式 A = 云开发控制台直接看 `feedbacks` 集合（不经过这里）；
 *   查看方式 B = `admin.feedback.list`，只对 admins 名单开放。
 */

import { C, cloud, db, _, getDoc, now, progressId, scoreId } from '../shared/db'
import { ApiError, ERROR } from '../shared/errors'
import { LEVEL_ORDER, scoreFromTimeMs, SCORE_RULE_VERSION } from '../shared/rules'
import type { ApiContext, ScoreDoc } from '../shared/types'

const STATUSES = ['open', 'triaged', 'fixed', 'closed'] as const
const CATEGORIES = ['bug', 'stuck', 'suggestion', 'newmode'] as const

const LIST_DEFAULT = 20
const LIST_MAX = 100

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/**
 * 判断某个 openid 是否管理员。
 * `enabled === false` 视为已收回 —— 用 `!== false` 而不是 `=== true`，
 * 是为了让「只写 _id 和 openid 的老文档」也算数，不用每条都补字段。
 */
export async function isAdmin(openid: string): Promise<boolean> {
  if (!openid) return false
  const doc = await getDoc(C.admins, openid)
  return !!doc && doc.enabled !== false
}

/**
 * admin.whoami —— 我是谁、我是不是管理员。
 *
 * 这个接口**不设权限**：它就是给「配名单的人」自查用的。
 * 把 3 个 openid 导进 admins 后，各自跑一次就能确认导对了没有，
 * 否则只能靠 `admin.feedback.list` 报 1002 反推，排查起来很绕。
 */
export async function whoami(_params: any, ctx: ApiContext) {
  return { openid: ctx.openid, isAdmin: await isAdmin(ctx.openid) }
}

/**
 * admin.feedback.list —— 分页读全量反馈（仅管理员）。
 *
 * 分页用 createdAt 游标（`before`），不用 skip：
 * 反馈是持续新增的，skip 分页在翻页途中会被新数据顶得重复/漏项。
 *
 * 注意 createdAt 是毫秒，同一毫秒内的两条记录在翻页边界上理论上会漏一条，
 * 实际量级（一天几十条）不会遇到；真遇到了再加 (_id) 二级游标。
 */
export async function list(params: any, ctx: ApiContext) {
  if (!(await isAdmin(ctx.openid))) {
    throw new ApiError(ERROR.FORBIDDEN)
  }

  const where: Record<string, any> = {}

  const status = str(params && params.status)
  if (status) {
    if (STATUSES.indexOf(status as typeof STATUSES[number]) < 0) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: 'status 只能是 open/triaged/fixed/closed' })
    }
    where.status = status
  }

  const category = str(params && params.category)
  if (category) {
    if (CATEGORIES.indexOf(category as typeof CATEGORIES[number]) < 0) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: 'category 取值不正确' })
    }
    where.category = category
  }

  const levelId = str(params && params.levelId)
  if (levelId) where.levelId = levelId

  const rawLimit = params && params.limit
  let limit = typeof rawLimit === 'number' && rawLimit > 0 ? Math.floor(rawLimit) : LIST_DEFAULT
  if (limit > LIST_MAX) limit = LIST_MAX

  const rawBefore = params && params.before
  const before = typeof rawBefore === 'number' && rawBefore > 0 ? Math.floor(rawBefore) : 0
  if (before) where.createdAt = _.lt(before)

  // 多取一条用来判断 hasMore，比再发一次 count 便宜
  let q: any = db.collection(C.feedbacks)
  if (Object.keys(where).length > 0) q = q.where(where)
  q = q.orderBy('createdAt', 'desc').limit(limit + 1)

  const res = await q.get()
  const rows: any[] = (res && res.data) || []
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows

  const items: any[] = page.map(toItem)
  const screenshotFileIds = items
    .map((item: any) => item.screenshotFileId)
    .filter((fileID: unknown): fileID is string => typeof fileID === 'string' && fileID.startsWith('cloud://'))

  // 此处已经完成管理员身份校验。反馈截图存放在客户端不可读的私有目录（feedback/），
  // 仅在管理员请求列表时由服务端签发 10 分钟临时预览链接。
  // 不要在 feedback.submit 里就把临时链接写进库：链接会过期，而且等于把私有图
  // 的访问权外泄给了写库那一刻的任何人。
  if (screenshotFileIds.length > 0) {
    try {
      const urlResult = await cloud.getTempFileURL({
        fileList: screenshotFileIds.map((fileID: string) => ({ fileID, maxAge: 10 * 60 })),
      })
      const urlByFileId = new Map<string, string>()
      for (const item of (urlResult && urlResult.fileList) || []) {
        if (item && item.status === 0 && typeof item.tempFileURL === 'string' && item.tempFileURL) {
          urlByFileId.set(item.fileID, item.tempFileURL)
        }
      }
      for (const item of items) {
        item.screenshotTempUrl = urlByFileId.get(item.screenshotFileId) || ''
      }
    } catch (error) {
      // 反馈正文仍可查看；截图链接失败时管理员刷新列表即可重新签发。
      console.error('[admin] failed to issue private feedback screenshot URLs:', error)
      for (const item of items) item.screenshotTempUrl = ''
    }
  }

  return {
    list: items,
    hasMore,
    // 下一页传 before: nextBefore；空页把游标原样带回去，客户端不会卡死
    nextBefore: page.length > 0 ? page[page.length - 1].createdAt : before,
  }
}

/** 只挑管理端要看的字段，别把整条文档（含 _openid 之类）原样透出去 */
function toItem(doc: any) {
  return {
    feedbackId: doc._id || '',
    openid: doc.openid || doc._openid || '',
    category: doc.category || '',
    content: doc.content || '',
    screenshotFileId: doc.screenshotFileId || '',
    // 字段固定存在、默认空串：客户端可以直接渲染，不用判 undefined
    screenshotTempUrl: '',
    levelId: doc.levelId || '',
    levelTitle: doc.levelTitle || '',
    mode: doc.mode || '',
    viewId: doc.viewId || '',
    page: doc.page || '',
    roomCode: doc.roomCode || '',
    clientVersion: doc.clientVersion || '',
    submittedAt: doc.submittedAt || 0,
    createdAt: doc.createdAt || 0,
    status: doc.status || 'open',
  }
}

/** 回填时每页读多少条 progress。云函数端单次上限 1000，这里保守取 100 */
const BACKFILL_PAGE = 100
/** 最多回传多少条样例给调用方核对，避免返回体过大 */
const BACKFILL_SAMPLE = 50

/**
 * admin.backfillSoloScores —— **一次性**回填单人榜（FR-16）。
 *
 * 背景：个人记录（`progress`）比排行榜早开发，早期通关的记录从来没写过 `scores`；
 * 后来补了 `level.submit` 的写榜逻辑，但只对**新通关**生效，老数据补不回来 ——
 * 表现就是「个人记录里有成绩，排行榜一片空白」。
 *
 * 口径（必须和 `writeSoloScore` 完全一致，否则回填出来的榜和真实打出来的对不上）：
 * - 用时取 `progress.bestTimeMs`（**历史最好**，不是首通用时）。榜单本来就是
 *   「每人只留最好的一次」，所以这个取值是对的，不需要首通数据。
 * - tie-break 用 `progress.clearedAt`（只在首次写入时落，之后不变 = 首通时间）。
 * - 分数必须走 `scoreFromTimeMs`，不能自己算。
 * - **绝对不能写 `openids` 字段** —— 双人榜的过滤条件是 `openids: _.exists(true)`，
 *   带上它这条单人记录会跑到双人榜里去。
 * - `GUIDE` 不进榜；`bestTimeMs <= 0` 不入榜（0 秒会霸榜）。
 *
 * 安全设计：
 * - 仅 `admins` 名单可调用（1002）。
 * - **默认 dryRun**，必须显式传 `dryRun: false` 才真写 —— 防止手滑。
 * - 已存在且 `timeMs > 0` 的记录**一律跳过**，绝不覆盖线上真实成绩。
 * - 只读 `progress`、只写 `scores`，不动任何其他集合。
 * - 用固定 `_id` + `set()`，天然幂等，重复跑不会产生重复行。
 *
 * 已知局限（2026-11-20 与用户确认后接受）：
 * `progress` 不区分单双人（`_id` 只有 openid + levelId），所以**只在双人房里
 * 通关过的玩家也会被算进单人榜**。数据量小的时候人工核一眼即可。
 * 双人榜**不回填** —— 历史房间已关闭，凑不出可靠的 pairKey。
 */
export async function backfillSoloScores(params: any, ctx: ApiContext) {
  if (!(await isAdmin(ctx.openid))) {
    throw new ApiError(ERROR.FORBIDDEN)
  }

  const dryRun = !(params && params.dryRun === false)

  let scanned = 0
  let eligible = 0
  let skippedExisting = 0
  let skippedInvalid = 0
  let skippedGuide = 0
  let written = 0
  const sample: any[] = []
  const errors: string[] = []

  let skip = 0
  // 按 _id 排序保证分页稳定（skip 分页要求顺序确定，否则会重复/漏项）
  for (;;) {
    const res = await db
      .collection(C.progress)
      .where({ status: 'cleared' })
      .orderBy('_id', 'asc')
      .skip(skip)
      .limit(BACKFILL_PAGE)
      .get()
    const rows: any[] = (res && res.data) || []
    if (rows.length === 0) break
    scanned += rows.length

    for (const row of rows) {
      const openid = typeof row.openid === 'string' ? row.openid : ''
      const levelId = typeof row.levelId === 'string' ? row.levelId : ''
      const bestTimeMs = typeof row.bestTimeMs === 'number' ? row.bestTimeMs : 0
      const clearedAt = typeof row.clearedAt === 'number' ? row.clearedAt : 0

      if (!openid || !levelId) {
        skippedInvalid += 1
        continue
      }
      if (levelId === 'GUIDE') {
        skippedGuide += 1
        continue
      }
      // timeMs <= 0 不入榜：既没法排名，还会把 0 秒顶到榜首
      if (!(bestTimeMs > 0)) {
        skippedInvalid += 1
        continue
      }

      eligible += 1
      const id = scoreId(openid, levelId, 'solo')

      const existing = (await getDoc(C.scores, id)) as ScoreDoc | null
      if (existing && typeof existing.timeMs === 'number' && existing.timeMs > 0) {
        skippedExisting += 1
        continue
      }

      const score = scoreFromTimeMs(bestTimeMs)
      if (sample.length < BACKFILL_SAMPLE) {
        sample.push({ _id: id, levelId, timeMs: bestTimeMs, score, clearedAt })
      }
      if (dryRun) continue

      try {
        await db
          .collection(C.scores)
          .doc(id)
          .set({
            data: {
              openid,
              levelId,
              mode: 'solo',
              score,
              timeMs: bestTimeMs,
              // 历史房间信息已不可考，留空串；不影响排名
              roomCode: '',
              scoreRuleVersion: SCORE_RULE_VERSION,
              clearedAt: clearedAt > 0 ? clearedAt : now(),
              updatedAt: now(),
            },
          })
        written += 1
      } catch (error: any) {
        errors.push(`${id}: ${(error && (error.errMsg || error.message)) || 'unknown'}`)
      }
    }

    if (rows.length < BACKFILL_PAGE) break
    skip += rows.length
  }

  return {
    dryRun,
    scanned, // 扫到的 cleared 进度条数
    eligible, // 符合回填条件（有 openid / 非 GUIDE / 有用时）
    written, // 实际写入条数（dryRun 时恒为 0）
    skippedExisting, // 榜单里已有，跳过
    skippedInvalid, // 缺字段或用时 <= 0
    skippedGuide, // GUIDE 不进榜
    sample,
    errors: errors.slice(0, 20),
  }
}

/**
 * admin.repairProgress —— 按 `LEVEL_ORDER` 修历史进度（仅管理员，默认 dryRun）。
 *
 * 修的是 2026-11-26 之前「解锁链断点」留下的洞：
 *   1) 玩家最远已经到第 N 关，但 0..N 之间有缺行（典型现场：有 L06 没有 L05）
 *      → 按关卡顺序补一条 `unlocked`，只补缺的，不动已有记录；
 *   2) 同一玩家同一关有多条记录（历史手改 / 旧 `_id` 规则留下的）
 *      → **只报告不删**。删除不可逆，交给人在控制台确认后处理；这里只给 `_id` 清单。
 *   3) `status` 不是 `unlocked` / `cleared` 的脏行 → 只统计，不改。
 *
 * 一条铁律：**只增不减**。补出来的都是 `unlocked`，绝不把 `cleared` 降级、绝不覆盖
 * `bestTimeMs`、绝不删任何带通关记录的行。
 */
export async function repairProgress(params: any, ctx: ApiContext) {
  if (!(await isAdmin(ctx.openid))) {
    throw new ApiError(ERROR.FORBIDDEN)
  }
  const dryRun = !(params && params.dryRun === false)

  const byPlayer: Record<string, any[]> = {}
  let scanned = 0
  let skip = 0
  const PAGE = 100
  for (;;) {
    // 按 _id 升序翻页：progress 的 _id 是 `${openid}_${levelId}`，天然按玩家聚在一起
    const res = await db.collection(C.progress).orderBy('_id', 'asc').skip(skip).limit(PAGE).get()
    const rows: any[] = (res && res.data) || []
    scanned += rows.length
    for (const row of rows) {
      const openid = str(row && row.openid)
      if (!openid) continue
      if (!byPlayer[openid]) byPlayer[openid] = []
      byPlayer[openid].push(row)
    }
    if (rows.length < PAGE) break
    skip += rows.length
  }

  let players = 0
  let filled = 0
  let dupGroups = 0
  let unknownStatus = 0
  const sample: any[] = []
  const duplicateSample: any[] = []

  for (const openid of Object.keys(byPlayer)) {
    players += 1
    const byLevel: Record<string, any[]> = {}
    let furthestReached = -1

    for (const row of byPlayer[openid]) {
      const levelId = str(row && row.levelId)
      const index = LEVEL_ORDER.indexOf(levelId)
      if (index < 0) continue
      if (!byLevel[levelId]) byLevel[levelId] = []
      byLevel[levelId].push(row)
      if (row.status === 'unlocked' || row.status === 'cleared') {
        furthestReached = Math.max(furthestReached, index)
      } else {
        unknownStatus += 1
      }
    }

    for (const levelId of Object.keys(byLevel)) {
      if (byLevel[levelId].length > 1) {
        dupGroups += 1
        if (duplicateSample.length < 10) {
          duplicateSample.push({
            openid,
            levelId,
            count: byLevel[levelId].length,
            ids: byLevel[levelId].map((r) => r._id),
            statuses: byLevel[levelId].map((r) => r.status),
          })
        }
      }
    }

    // 从 L01 开始补，跳过 GUIDE —— GUIDE 在 playableLevelIds 里是硬编码的初始关，
    // 没有进度文档也照样能玩，给它补一条 unlocked 只会平白多一条记录。
    for (let index = 1; index <= furthestReached; index += 1) {
      const levelId = LEVEL_ORDER[index]
      if (byLevel[levelId]) continue
      filled += 1
      if (sample.length < 20) sample.push({ openid, levelId, status: 'unlocked' })
      if (dryRun) continue
      const pid = progressId(openid, levelId)
      const existing = await getDoc(C.progress, pid)
      if (existing) continue
      try {
        await db.collection(C.progress).add({
          data: {
            _id: pid,
            openid,
            levelId,
            status: 'unlocked',
            bestTimeMs: 0,
            attempts: 0,
            clearedAt: 0,
            updatedAt: now(),
          },
        })
      } catch (error) {
        // 并发下已经建过：忽略
      }
    }
  }

  return {
    dryRun,
    scanned, // 扫过的进度条数
    players, // 涉及的玩家数
    filled, // 补齐的缺失关卡数（dryRun 时只统计不写）
    dupGroups, // 同一玩家同一关有多条记录的组数（只报告）
    unknownStatus, // status 不是 unlocked/cleared 的脏行数（只报告）
    sample, // 补齐样例
    duplicateSample, // 重复行样例（含 _id，便于控制台手工处理）
  }
}
