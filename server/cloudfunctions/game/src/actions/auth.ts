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

/** 旧版本昵称没有审核标记时补做微信审核；违规昵称替换为系统安全昵称。 */
async function approvedNickname(user: UserDoc, openid: string): Promise<string> {
  if (user.nicknameAuditVersion === 1 && user.nicknameAuditedAt) return user.nickname

  const nickname = typeof user.nickname === 'string' && user.nickname.trim()
    ? user.nickname.trim().normalize('NFC')
    : randomNickname()

  try {
    await assertTextSafe(nickname, openid, 1)
    await db.collection(C.users).doc(openid).update({
      data: { nickname, nicknameAuditVersion: 1, nicknameAuditedAt: now() },
    })
    return nickname
  } catch (error) {
    if (error instanceof ApiError && error.code === ERROR.CONTENT_REJECTED.code) {
      const fallback = randomNickname()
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
    // 新用户：建档
    user = {
      _id: openid,
      openid,
      nickname: randomNickname(),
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
 * auth.updateProfile —— 改昵称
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
