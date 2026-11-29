/**
 * 玩家反馈（FR-14）。
 *
 * 玩家提交后立即写入 feedbacks 集合；客户端没有反馈列表读取接口。
 * 只有 admins 白名单中的管理员可以通过 admin.feedback.list 查看反馈。
 * 反馈文字和反馈截图不进行内容安全审核；截图由服务端转存到私有目录，
 * 管理员列表接口仅在确认管理员身份后签发短时预览链接。
 */

import { C, db, getDoc, now } from '../shared/db'
import { ApiError, ERROR } from '../shared/errors'
import { LEVEL_ORDER } from '../shared/rules'
import type { ApiContext } from '../shared/types'

/** 和 E 的表单选项一一对应，改这里必须同步改 E 的分类文案 */
const CATEGORIES = ['bug', 'stuck', 'suggestion', 'newmode'] as const

const CONTENT_MIN = 5
const CONTENT_MAX = 300

/** 取字符串，空则退回默认串（反馈里大量字段是可选的） */
function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback
}

async function consumeScreenshotTicket(
  ticketId: string,
  screenshotFileId: string,
  openid: string,
  feedbackData: Record<string, unknown>,
): Promise<{ feedbackId: string; createdAt: number }> {
  if (!/^[a-f0-9]{32}$/.test(ticketId) || !screenshotFileId.startsWith('cloud://')) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图凭证无效，请重新上传截图' })
  }

  const feedbackId = `fb_${ticketId}`
  const createdAt = typeof feedbackData.createdAt === 'number' ? feedbackData.createdAt : now()
  let alreadySubmitted = false

  await db.runTransaction(async (tx: any) => {
    const result = await tx.collection(C.feedbackUploads).doc(ticketId).get()
    const ticket = result && result.data
    if (!ticket || ticket.openid !== openid || ticket.feedbackFileID !== screenshotFileId) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图不属于当前用户，请重新上传' })
    }

    // 网络重试时复用同一票据，不重复创建反馈记录。
    if (ticket.status === 'submitted' && ticket.feedbackId === feedbackId) {
      alreadySubmitted = true
      return
    }

    if (ticket.status !== 'ready' || typeof ticket.expiresAt !== 'number' || ticket.expiresAt < now()) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图已失效，请重新上传' })
    }

    await tx.collection(C.feedbacks).doc(feedbackId).set({ data: feedbackData })
    await tx.collection(C.feedbackUploads).doc(ticketId).update({
      data: { status: 'submitted', feedbackId, submittedAt: createdAt, updatedAt: now() },
    })
  })

  if (alreadySubmitted) {
    const existing: any = await getDoc(C.feedbacks, feedbackId)
    return { feedbackId, createdAt: existing && typeof existing.createdAt === 'number' ? existing.createdAt : createdAt }
  }

  return { feedbackId, createdAt }
}

export async function submit(params: any, ctx: ApiContext) {
  const category = str(params.category)
  const content = str(params.content)

  if (CATEGORIES.indexOf(category as typeof CATEGORIES[number]) < 0) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈类型不正确' })
  }
  if (content.length < CONTENT_MIN || content.length > CONTENT_MAX) {
    throw new ApiError({
      ...ERROR.PARAM_INVALID,
      message: `反馈说明需要 ${CONTENT_MIN}-${CONTENT_MAX} 个字`,
    })
  }

  // 反馈文字不进行内容安全审核；字段格式和长度仍由服务端校验。
  const screenshotFileId = str(params.screenshotFileId)
  const screenshotTicketId = str(params.screenshotTicketId)
  if (!!screenshotFileId !== !!screenshotTicketId) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图信息不完整，请重新上传' })
  }

  // context 是可选的整体；缺了就整个按空处理，不要一个个字段去报参数错
  const context = params && typeof params.context === 'object' && params.context !== null
    ? params.context
    : {}

  // 上下文只保存受控元数据；关卡标题从服务端配置读取，不接受客户端任意文本。
  const rawLevelId = str(context.levelId)
  const levelId = LEVEL_ORDER.indexOf(rawLevelId) >= 0 ? rawLevelId : ''
  const levelDoc: any = levelId ? await getDoc(C.levels, levelId) : null
  const mode = context.mode === 'solo' || context.mode === 'duo' ? context.mode : ''
  const viewId = context.viewId === 'A' || context.viewId === 'B' ? context.viewId : ''
  const pageValue = str(context.page)
  const page = /^[a-z0-9_-]{1,32}$/i.test(pageValue) ? pageValue : ''
  const roomCodeValue = str(context.roomCode).toUpperCase()
  const roomCode = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(roomCodeValue) ? roomCodeValue : ''
  const clientVersionValue = str(params.clientVersion)
  const clientVersion = /^[a-z0-9._-]{1,32}$/i.test(clientVersionValue) ? clientVersionValue : ''

  const data = {
    openid: ctx.openid,
    category,
    content,
    screenshotFileId,
    levelId,
    levelTitle: levelDoc && typeof levelDoc.title === 'string' ? levelDoc.title : '',
    mode,
    viewId,
    page,
    roomCode,
    clientVersion,
    // 客户端时间只存不用：玩家手机时钟可能不准，统计一律以 createdAt 为准
    submittedAt: typeof context.submittedAt === 'number' ? context.submittedAt : 0,
    createdAt: now(),
    status: 'open',
  }

  if (screenshotFileId) {
    return consumeScreenshotTicket(screenshotTicketId, screenshotFileId, ctx.openid, data)
  }

  const res = await db.collection(C.feedbacks).add({ data })
  const feedbackId = (res && res._id) || ''
  return { feedbackId, createdAt: data.createdAt }
}
