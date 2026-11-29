/**
 * 账号相关：登录建档、取档案、改昵称。
 *
 * 说明：项目按「最少必要信息」设计，**不收集真实姓名、手机号、密码**，
 * 身份完全依赖微信的 openid。所以这里没有注册接口——第一次调用 login 就是建档。
 */

import { C, db, getDoc, now } from '../shared/db'
import { ApiError, ERROR, requireString } from '../shared/errors'
import { assertApprovedMedia, assertTextSafe } from '../shared/contentSecurity'
import type { ApiContext, UserDoc } from '../shared/types'

/** 随机昵称兜底：玩家一直不改昵称时也有个能看的显示名 */
function randomNickname(): string {
  const n = Math.floor(1000 + Math.random() * 9000) // 4 位随机数
  return `交大同学${n}`
}

/**
 * 昵称查重（2026-11-29 新增，v3.13）。
 *
 * 昵称是唯一对外的身份标识（排行榜、房间、搭档档案都只显示它），重名会让玩家
 * 没法分辨谁是谁。以前 `auth.updateProfile` 完全不查，两个人都能叫「交大同学1234」。
 *
 * 实现上：**昵称没变直接放行**（改头像场景 + 历史重名用户自救），
 * 变了才查库；查库取前 20 条比对 openid，而不是 `limit(1)` —— 只取一条时，
 * 如果命中的正好是自己，就会漏掉另一个同名的玩家。
 *
 * 已知局限：应用层查重挡不住「两个人同时抢同一个昵称」的极小概率并发。
 * 要彻底堵死得给 `users.nickname` 建唯一索引，但历史数据里已经有重名时索引建不上，
 * 所以这一版先只做应用层拦截，索引的事写在 API.md §6 里作为上线前待办。
 */
async function assertNicknameAvailable(nickname: string, openid: string): Promise<void> {
  const me: UserDoc | null = await getDoc(C.users, openid)
  // 昵称没变就直接放行，两个目的：
  // ① 客户端改头像时会把当前昵称一起传上来，这条路径不该多花一次查重；
  // ② 历史数据里可能已经存在重名（v3.13 之前没有任何限制）。若严格查重，
  //    这两个玩家连"只换头像"都会被 3005 挡住 —— 自己撞自己，谁也改不了资料。
  if (me && me.nickname === nickname) return

  const res = await db.collection(C.users).where({ nickname }).limit(20).get()
  const rows: UserDoc[] = (res && res.data) || []
  const takenByOther = rows.some((row) => row.openid !== openid && row._id !== openid)
  if (takenByOther) throw new ApiError(ERROR.NICKNAME_TAKEN)
}

/** 建档用的随机昵称也要避开重名（撞了就重摇，最多 5 次） */
async function uniqueRandomNickname(): Promise<string> {
  for (let i = 0; i < 5; i += 1) {
    const candidate = randomNickname()
    const res = await db.collection(C.users).where({ nickname: candidate }).limit(1).get()
    const rows: UserDoc[] = (res && res.data) || []
    if (rows.length === 0) return candidate
  }
  // 极端情况（随机段被占满）：拼一个时间尾巴，仍然是 1-16 字符
  return `${randomNickname()}${Date.now() % 97}`
}

/** 旧版本昵称没有审核标记时补做微信审核；违规昵称替换为系统安全昵称。 */
async function approvedNickname(user: UserDoc, openid: string): Promise<string> {
  if (user.nicknameAuditVersion === 1 && user.nicknameAuditedAt) return user.nickname

  const nickname = typeof user.nickname === 'string' && user.nickname.trim()
    ? user.nickname.trim().normalize('NFC')
    : await uniqueRandomNickname()

  try {
    await assertTextSafe(nickname, openid, 1)
    await db.collection(C.users).doc(openid).update({
      data: { nickname, nicknameAuditVersion: 1, nicknameAuditedAt: now() },
    })
    return nickname
  } catch (error) {
    if (error instanceof ApiError && error.code === ERROR.CONTENT_REJECTED.code) {
      const fallback = await uniqueRandomNickname()
      await db.collection(C.users).doc(openid).update({
        data: { nickname: fallback, nicknameAuditVersion: 1, nicknameAuditedAt: now() },
      })
      return fallback
    }
    throw error
  }
}

/** 旧版本头像没有审核凭证时不再下发，避免历史未审核图片继续展示。 */
async function approvedAvatarUrl(user: UserDoc, openid: string): Promise<string | undefined> {
  const avatarUrl = typeof user.avatarUrl === 'string' ? user.avatarUrl : ''
  if (!avatarUrl) return undefined

  try {
    await assertApprovedMedia(avatarUrl, openid, 'avatar')
    return avatarUrl
  } catch (error) {
    if (error instanceof ApiError && error.code === ERROR.MEDIA_NOT_APPROVED.code) {
      await db.collection(C.users).doc(openid).update({ data: { avatarUrl: '' } })
      return undefined
    }
    throw error
  }
}

/**
 * auth.login —— 无感登录
 * 客户端启动时调一次。老用户更新 lastLoginAt，新用户建档。
 */
export async function login(_params: any, ctx: ApiContext) {
  const openid = ctx.openid
  const ts = now()

  let user: UserDoc | null = await getDoc(C.users, openid)

  if (!user) {
    // 新用户：建档（随机昵称也要避重名，v3.13）
    user = {
      _id: openid,
      openid,
      nickname: await uniqueRandomNickname(),
      nicknameAuditVersion: 1,
      nicknameAuditedAt: ts,
      currentLevelId: 'GUIDE', // 所有人从新手引导开始
      createdAt: ts,
      lastLoginAt: ts,
    }
    // add 时手动指定 _id 为 openid，这样以后就能直接用 openid 查，不用再索引
    await db.collection(C.users).add({ data: user })
    return { nickname: user.nickname, avatarUrl: user.avatarUrl, currentLevelId: user.currentLevelId, isNewUser: true }
  }

  // 历史版本的昵称和头像也必须补审；未通过的历史头像清空，违规昵称替换为系统昵称。
  const nickname = await approvedNickname(user, openid)
  const avatarUrl = await approvedAvatarUrl(user, openid)

  await db.collection(C.users).doc(openid).update({ data: { lastLoginAt: ts } })
  return { nickname, avatarUrl, currentLevelId: user.currentLevelId, isNewUser: false }
}

/**
 * auth.profile —— 档案 + 进度概览，E 的个人记录页用
 */
export async function profile(_params: any, ctx: ApiContext) {
  const openid = ctx.openid
  const user: UserDoc | null = await getDoc(C.users, openid)
  if (!user) {
    // 理论上不会发生（login 一定先跑过）。真出现了就当作要重新登录
    throw new ApiError(ERROR.UNAUTHORIZED)
  }

  // 统计已通关数量与总用时。云开发单次最多取 100 条，10 关绰绰有余
  const res = await db
    .collection(C.progress)
    .where({ openid, status: 'cleared' })
    .limit(100)
    .get()

  const list: any[] = (res && res.data) || []
  const totalTimeMs = list.reduce((sum, p) => sum + (p.bestTimeMs || 0), 0)

  const nickname = await approvedNickname(user, openid)
  const avatarUrl = await approvedAvatarUrl(user, openid)

  return {
    nickname,
    avatarUrl,
    currentLevelId: user.currentLevelId,
    clearedCount: list.length,
    totalTimeMs,
  }
}

/**
 * auth.updateProfile —— 改昵称 / 换头像
 *
 * 校验顺序（v3.13）：长度 → 内容安全 → **昵称查重** → 头像审核凭证。
 * 查重放在审核之后：违规词不应该因为「已经有人用过」而拿到 3005，
 * 那样等于把「这个词在库里存在」这件事透给了客户端。
 */
export async function updateProfile(params: any, ctx: ApiContext) {
  const openid = ctx.openid
  const nickname = requireString(params, 'nickname').normalize('NFC')

  // 长度校验：1-16 个字符（中文也算 1 个）
  if (nickname.length > 16) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '昵称不能超过 16 个字符' })
  }

  // 昵称属于用户可编辑文本，必须在写入数据库前通过微信官方审核。
  await assertTextSafe(nickname, openid, 1)

  // v3.13：昵称唯一。昵称是排行榜/房间/搭档档案上唯一的身份标识，重名就没法分辨。
  await assertNicknameAvailable(nickname, openid)

  const avatarUrl = typeof params.avatarUrl === 'string' ? params.avatarUrl.trim() : undefined
  if (avatarUrl) {
    // 不接受任意 HTTPS 地址；头像只能使用当前用户上传并审核通过的云文件。
    await assertApprovedMedia(avatarUrl, openid, 'avatar')
  }

  const data: Record<string, unknown> = {
    nickname,
    nicknameAuditVersion: 1,
    nicknameAuditedAt: now(),
  }
  if (avatarUrl) data.avatarUrl = avatarUrl
  await db.collection(C.users).doc(openid).update({ data })
  return { nickname, avatarUrl }
}
