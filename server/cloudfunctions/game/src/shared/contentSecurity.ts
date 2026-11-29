/**
 * 微信官方内容安全审核的统一封装。
 *
 * 所有用户可编辑文本在写库前调用 assertTextSafe；
 * 用户头像在写入资料前调用 assertApprovedMedia。反馈截图不使用本模块审核。
 * 审核接口异常一律 fail closed：不允许跳过审核继续保存。
 */

import { createHash } from 'node:crypto'
import { C, cloud, getDoc } from './db'
import { ApiError, ERROR } from './errors'

export type MediaPurpose = 'avatar'
export type TextScene = 1 | 2 | 3 | 4

function wxErrorCode(error: any): number | null {
  const value = error && (error.errCode ?? error.errcode ?? error.code)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

function isRejectedResult(result: any): boolean {
  const code = wxErrorCode(result)
  if (code === 87014) return true
  const suggest = result && result.result && result.result.suggest
  return typeof suggest === 'string' && suggest !== 'pass'
}

/**
 * 使用 security.msgSecCheck v2 检查用户文本。
 * scene=1：昵称/资料；scene=2：反馈留言/评论。
 */
export async function assertTextSafe(
  content: string,
  openid: string,
  scene: TextScene,
): Promise<void> {
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: '待审核文字不能为空' })
  }

  try {
    const security = cloud && cloud.openapi && cloud.openapi.security
    if (!security || typeof security.msgSecCheck !== 'function') {
      throw new Error('security.msgSecCheck is not available')
    }

    const result = await security.msgSecCheck({
      content: content.trim(),
      version: 2,
      openid,
      scene,
    })

    if (!result || typeof result !== 'object') {
      throw new Error('msgSecCheck returned an empty result')
    }
    if (isRejectedResult(result)) {
      throw new ApiError(ERROR.CONTENT_REJECTED)
    }

    const code = wxErrorCode(result)
    if (code !== 0) {
      throw new Error(`msgSecCheck returned ${code === null ? 'an unknown result' : code}`)
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (wxErrorCode(error) === 87014) {
      throw new ApiError(ERROR.CONTENT_REJECTED)
    }
    console.error('[content-security] msgSecCheck failed; content was not saved:', error)
    throw new ApiError(ERROR.CONTENT_REVIEW_UNAVAILABLE)
  }
}

/**
 * 只有由当前用户上传、且审核通过的头像云文件，才能进入用户资料。
 * 通过 fileID 精确匹配审核凭证，不能仅凭客户端传来的 URL/路径认定已审核。
 */
export function approvedMediaDocId(fileID: string): string {
  return `approved_${createHash('sha256').update(fileID).digest('hex')}`
}

export async function assertApprovedMedia(
  fileID: string,
  openid: string,
  purpose: MediaPurpose,
): Promise<void> {
  if (typeof fileID !== 'string' || !fileID.startsWith('cloud://')) {
    throw new ApiError(ERROR.MEDIA_NOT_APPROVED)
  }

  // 使用 fileID 的 SHA-256 作为审核凭证文档 ID，避免依赖新建复合索引。
  const record: any = await getDoc(C.mediaAudits, approvedMediaDocId(fileID))
  if (
    !record
    || record.openid !== openid
    || record.purpose !== purpose
    || record.approvedFileID !== fileID
    || record.status !== 'approved'
  ) {
    throw new ApiError(ERROR.MEDIA_NOT_APPROVED)
  }
}
