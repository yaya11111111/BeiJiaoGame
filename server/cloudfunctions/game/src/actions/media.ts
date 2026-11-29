/**
 * 用户图片上传。
 *
 * 头像：先进入 quarantine 临时目录，由服务端调用微信官方 imgSecCheck；通过后复制到 avatars/。
 * 反馈截图：不进行内容审核。用户上传到 feedback_uploads/ 后，由服务端校验文件格式和归属，
 *          再转存到 feedback/ 私有目录；管理员通过 admin.feedback.list 获取短时预览链接。
 *
 * 当前小游戏只开放图片上传，不开放用户视频上传。
 */

import { createHash, randomBytes } from 'node:crypto'
import { C, cloud, db, getDoc, now } from '../shared/db'
import { ApiError, ERROR, requireString } from '../shared/errors'
import { approvedMediaDocId } from '../shared/contentSecurity'
import type { ApiContext } from '../shared/types'

const MAX_AVATAR_BYTES = 1024 * 1024
const MAX_FEEDBACK_IMAGE_BYTES = 5 * 1024 * 1024
const TICKET_TTL_MS = 10 * 60 * 1000

function wxErrorCode(error: any): number | null {
  const value = error && (error.errCode ?? error.errcode ?? error.code)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

function detectImage(buffer: Buffer): { contentType: string; extension: string } | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { contentType: 'image/jpeg', extension: 'jpg' }
  }
  if (
    buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { contentType: 'image/png', extension: 'png' }
  }
  if (
    buffer.length >= 6
    && (buffer.toString('ascii', 0, 6) === 'GIF87a' || buffer.toString('ascii', 0, 6) === 'GIF89a')
  ) {
    return { contentType: 'image/gif', extension: 'gif' }
  }
  return null
}

function imageDimensions(buffer: Buffer, contentType: string): { width: number; height: number } | null {
  if (contentType === 'image/png' && buffer.length >= 24) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }
  if (contentType === 'image/gif' && buffer.length >= 10) {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) }
  }
  if (contentType === 'image/jpeg') {
    let offset = 2
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = buffer[offset + 1]
      const segmentLength = buffer.readUInt16BE(offset + 2)
      if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) return null
      if (
        marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3
        || marker === 0xc5 || marker === 0xc6 || marker === 0xc7
        || marker === 0xc9 || marker === 0xca || marker === 0xcb
        || marker === 0xcd || marker === 0xce || marker === 0xcf
      ) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
        }
      }
      offset += 2 + segmentLength
    }
  }
  return null
}

async function deleteCloudFile(fileID: string): Promise<void> {
  if (!fileID) return
  try {
    await cloud.deleteFile({ fileList: [fileID] })
  } catch (error) {
    console.warn('[media] temporary file cleanup failed:', error)
  }
}

async function updateAvatarTicket(ticketId: string, data: Record<string, unknown>): Promise<void> {
  await db.collection(C.mediaAudits).doc(ticketId).update({ data: { ...data, updatedAt: now() } })
}

async function updateFeedbackUpload(ticketId: string, data: Record<string, unknown>): Promise<void> {
  await db.collection(C.feedbackUploads).doc(ticketId).update({ data: { ...data, updatedAt: now() } })
}

/** 申请头像审核的一次性上传路径，绑定当前 openid。 */
export async function prepareUpload(params: any, ctx: ApiContext) {
  const purpose = requireString(params, 'purpose')
  if (purpose !== 'avatar') {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '该上传凭证仅用于头像' })
  }

  const ticketId = randomBytes(16).toString('hex')
  const cloudPath = `quarantine/${ctx.openid}/${ticketId}.bin`
  const ts = now()

  await db.collection(C.mediaAudits).doc(ticketId).set({
    data: {
      ticketId,
      openid: ctx.openid,
      purpose: 'avatar',
      cloudPath,
      status: 'issued',
      createdAt: ts,
      updatedAt: ts,
      expiresAt: ts + TICKET_TTL_MS,
    },
  })

  return { ticketId, cloudPath, expiresAt: ts + TICKET_TTL_MS }
}

/** 头像审核：只有当前用户自己的头像上传票据可以调用。 */
export async function auditImage(params: any, ctx: ApiContext) {
  const ticketId = requireString(params, 'ticketId')
  const fileID = requireString(params, 'fileID')
  if (!/^[a-f0-9]{32}$/.test(ticketId) || !fileID.startsWith('cloud://')) {
    throw new ApiError(ERROR.MEDIA_INVALID)
  }

  const ticket: any = await getDoc(C.mediaAudits, ticketId)
  if (!ticket || ticket.openid !== ctx.openid || ticket.purpose !== 'avatar') {
    throw new ApiError(ERROR.MEDIA_NOT_APPROVED)
  }

  const expectedSuffix = `/${ticket.cloudPath}`
  if (typeof ticket.cloudPath !== 'string' || !fileID.endsWith(expectedSuffix)) {
    throw new ApiError(ERROR.MEDIA_NOT_APPROVED)
  }

  if (ticket.status === 'approved' && ticket.sourceFileID === fileID && ticket.approvedFileID) {
    return { fileID: ticket.approvedFileID, approved: true }
  }
  if (ticket.status !== 'issued' || ticket.expiresAt < now()) {
    await deleteCloudFile(fileID)
    throw new ApiError(ERROR.MEDIA_NOT_APPROVED)
  }

  await db.runTransaction(async (tx: any) => {
    const freshRes = await tx.collection(C.mediaAudits).doc(ticketId).get()
    const fresh = freshRes && freshRes.data
    if (!fresh || fresh.openid !== ctx.openid || fresh.purpose !== 'avatar' || fresh.status !== 'issued' || fresh.expiresAt < now()) {
      throw new ApiError(ERROR.MEDIA_NOT_APPROVED)
    }
    await tx.collection(C.mediaAudits).doc(ticketId).update({
      data: { status: 'processing', sourceFileID: fileID, updatedAt: now() },
    })
  })

  let approvedFileID = ''
  try {
    const downloaded = await cloud.downloadFile({ fileID })
    const buffer: Buffer = downloaded && downloaded.fileContent
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_AVATAR_BYTES) {
      throw new ApiError(ERROR.MEDIA_INVALID)
    }

    const image = detectImage(buffer)
    if (!image) throw new ApiError(ERROR.MEDIA_INVALID)
    const dimensions = imageDimensions(buffer, image.contentType)
    if (
      !dimensions
      || dimensions.width <= 0
      || dimensions.height <= 0
      || dimensions.width > 750
      || dimensions.height > 1334
    ) {
      throw new ApiError(ERROR.MEDIA_INVALID)
    }

    const security = cloud && cloud.openapi && cloud.openapi.security
    if (!security || typeof security.imgSecCheck !== 'function') {
      throw new Error('security.imgSecCheck is not available')
    }

    let auditResult: any
    try {
      auditResult = await security.imgSecCheck({
        media: { contentType: image.contentType, value: buffer },
      })
    } catch (error) {
      if (wxErrorCode(error) === 87014) throw new ApiError(ERROR.CONTENT_REJECTED)
      throw error
    }

    if (!auditResult || typeof auditResult !== 'object') {
      throw new Error('imgSecCheck returned an empty result')
    }
    const auditCode = wxErrorCode(auditResult)
    const suggest = auditResult.result && auditResult.result.suggest
    if (auditCode === 87014 || (typeof suggest === 'string' && suggest !== 'pass')) {
      throw new ApiError(ERROR.CONTENT_REJECTED)
    }
    if (auditCode !== 0) {
      throw new Error(`imgSecCheck returned ${auditCode === null ? 'an unknown result' : auditCode}`)
    }

    // v3.13：目录名用 openid 的哈希，**不要写成 avatars/<openid>/**。
    // 这个 fileID 会下发给同房间的另一个玩家、以及排行榜上的所有人，而契约里明确
    // 「不返回他人 openid」—— 路径里带 openid 等于换个字段把它泄出去。
    // 哈希不影响任何逻辑：审核凭证按 fileID 的 sha256 存（见 approvedMediaDocId），
    // 不依赖路径里的 openid。
    const ownerTag = createHash('sha256').update(ctx.openid).digest('hex').slice(0, 16)
    const approvedPath = `avatars/${ownerTag}/${ticketId}.${image.extension}`
    const uploaded = await cloud.uploadFile({ cloudPath: approvedPath, fileContent: buffer })
    approvedFileID = uploaded && uploaded.fileID
    if (!approvedFileID) throw new Error('approved avatar upload did not return fileID')

    await updateAvatarTicket(ticketId, {
      status: 'approved', sourceFileID: fileID, approvedFileID,
      contentType: image.contentType, fileSize: buffer.length, auditedAt: now(),
    })
    await db.collection(C.mediaAudits).doc(approvedMediaDocId(approvedFileID)).set({
      data: {
        openid: ctx.openid,
        purpose: 'avatar',
        approvedFileID,
        status: 'approved',
        createdAt: now(),
        auditedAt: now(),
      },
    })
    await deleteCloudFile(fileID)
    return { fileID: approvedFileID, approved: true }
  } catch (error) {
    if (approvedFileID) {
      await deleteCloudFile(approvedFileID)
      try {
        await db.collection(C.mediaAudits).doc(approvedMediaDocId(approvedFileID)).remove()
      } catch (_removeError) {
        // The ticket remains non-usable; a stale approval index cannot pass fileID verification.
      }
    }
    await deleteCloudFile(fileID)

    if (error instanceof ApiError) {
      const status = error.code === ERROR.CONTENT_REJECTED.code ? 'rejected' : 'failed'
      try {
        await updateAvatarTicket(ticketId, { status, failureCode: error.code })
      } catch (updateError) {
        console.error('[media] failed to update avatar ticket:', updateError)
      }
      throw error
    }

    try {
      await updateAvatarTicket(ticketId, { status: 'failed', failureCode: wxErrorCode(error) ?? 0 })
    } catch (updateError) {
      console.error('[media] failed to update avatar ticket:', updateError)
    }
    console.error('[media] avatar audit failed; image was not made available:', error)
    throw new ApiError(ERROR.CONTENT_REVIEW_UNAVAILABLE)
  }
}

/** 申请反馈截图上传路径。此流程只验证用户归属和文件格式，不调用内容审核接口。 */
export async function prepareFeedbackUpload(_params: any, ctx: ApiContext) {
  const ticketId = randomBytes(16).toString('hex')
  const cloudPath = `feedback_uploads/${ctx.openid}/${ticketId}.bin`
  const ts = now()

  await db.collection(C.feedbackUploads).doc(ticketId).set({
    data: {
      ticketId,
      openid: ctx.openid,
      cloudPath,
      status: 'issued',
      createdAt: ts,
      updatedAt: ts,
      expiresAt: ts + TICKET_TTL_MS,
    },
  })

  return { ticketId, cloudPath, expiresAt: ts + TICKET_TTL_MS }
}

/**
 * 确认反馈截图上传完成并校验文件格式，再由服务端转存到私有 feedback/ 目录。
 * 不调用任何文本、图片或视频内容审核接口。
 */
export async function completeFeedbackUpload(params: any, ctx: ApiContext) {
  const ticketId = requireString(params, 'ticketId')
  const sourceFileID = requireString(params, 'fileID')
  if (!/^[a-f0-9]{32}$/.test(ticketId) || !sourceFileID.startsWith('cloud://')) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图上传信息无效' })
  }

  const ticket: any = await getDoc(C.feedbackUploads, ticketId)
  if (!ticket || ticket.openid !== ctx.openid || typeof ticket.cloudPath !== 'string') {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图上传凭证无效' })
  }
  if (!sourceFileID.endsWith(`/${ticket.cloudPath}`)) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图与上传凭证不匹配' })
  }

  if (ticket.status === 'ready' && ticket.sourceFileID === sourceFileID && ticket.feedbackFileID) {
    return { fileID: ticket.feedbackFileID, ticketId, uploaded: true }
  }
  if (ticket.status !== 'issued' || typeof ticket.expiresAt !== 'number' || ticket.expiresAt < now()) {
    await deleteCloudFile(sourceFileID)
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图上传凭证已失效，请重新选择' })
  }

  await db.runTransaction(async (tx: any) => {
    const freshRes = await tx.collection(C.feedbackUploads).doc(ticketId).get()
    const fresh = freshRes && freshRes.data
    if (!fresh || fresh.openid !== ctx.openid || fresh.status !== 'issued' || fresh.expiresAt < now()) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图上传凭证已失效，请重新选择' })
    }
    await tx.collection(C.feedbackUploads).doc(ticketId).update({
      data: { status: 'processing', sourceFileID, updatedAt: now() },
    })
  })

  let feedbackFileID = ''
  try {
    const downloaded = await cloud.downloadFile({ fileID: sourceFileID })
    const buffer: Buffer = downloaded && downloaded.fileContent
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_FEEDBACK_IMAGE_BYTES) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图为空或超过 5MB，请更换图片' })
    }

    const image = detectImage(buffer)
    if (!image) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图仅支持 JPG、PNG 或 GIF 图片' })
    }
    const dimensions = imageDimensions(buffer, image.contentType)
    if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0 || dimensions.width > 4096 || dimensions.height > 4096) {
      throw new ApiError({ ...ERROR.PARAM_INVALID, message: '反馈截图尺寸不符合要求，请更换图片' })
    }

    // 由云函数服务端身份转存为正式反馈文件；客户端安全规则禁止读取 feedback/ 目录。
    const finalPath = `feedback/${ctx.openid}/${ticketId}.${image.extension}`
    const uploaded = await cloud.uploadFile({ cloudPath: finalPath, fileContent: buffer })
    feedbackFileID = uploaded && uploaded.fileID
    if (!feedbackFileID) throw new Error('feedback screenshot copy did not return fileID')

    await updateFeedbackUpload(ticketId, {
      status: 'ready',
      sourceFileID,
      feedbackFileID,
      contentType: image.contentType,
      fileSize: buffer.length,
      uploadedAt: now(),
    })
    await deleteCloudFile(sourceFileID)
    return { fileID: feedbackFileID, ticketId, uploaded: true }
  } catch (error) {
    if (feedbackFileID) await deleteCloudFile(feedbackFileID)
    await deleteCloudFile(sourceFileID)
    try {
      await updateFeedbackUpload(ticketId, { status: 'failed' })
    } catch (updateError) {
      console.error('[media] failed to update feedback upload ticket:', updateError)
    }
    if (error instanceof ApiError) throw error
    console.error('[media] feedback screenshot transfer failed:', error)
    throw new ApiError({ ...ERROR.INTERNAL, message: '反馈截图上传失败，请稍后重试' })
  }
}
