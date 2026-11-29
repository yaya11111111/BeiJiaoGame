/** 统一的错误码表。客户端拿到的 ok:false 里，code 一定来自这里。 */
export interface ErrorShape {
  code: number
  message: string
}

export const ERROR = {
  /** 云函数拿不到 openid，一般是用户没进过小游戏或环境没配对 */
  UNAUTHORIZED: { code: 1001, message: '未能获取用户身份，请重新进入小游戏' },
  /** 调了管理端接口，但 openid 不在 admins 名单里（或权限已被收回） */
  FORBIDDEN: { code: 1002, message: '没有管理权限' },
  ROOM_NOT_FOUND: { code: 2001, message: '房间不存在，请检查房间码' },
  ROOM_FULL: { code: 2002, message: '房间已满，每间房最多 2 人' },
  ROOM_CLOSED: { code: 2003, message: '房间已关闭' },
  NOT_IN_ROOM: { code: 2004, message: '你不在这个房间里' },
  /** 只有房主（建房者）能换关。注意：不是 2004，越权者确实在房里 */
  NOT_HOST: { code: 2005, message: '只有房主可以更换关卡' },
  PARAM_INVALID: { code: 3001, message: '参数缺失或格式不正确' },
  LEVEL_NOT_FOUND: { code: 4001, message: '关卡数据缺失，请联系管理员' },
  /** 提交答案时背包里缺少关卡要求的道具。不消耗容错次数 */
  MISSING_ITEM: { code: 4002, message: '缺少必要道具，先去场景里找找' },
  /**
   * 用户提交的文字或图片未通过微信内容安全审核（2026-11-27 新增）。
   *
   * 昵称走 `security.msgSecCheck`、头像走 `security.imgSecCheck`。
   * 审核不通过是**用户可修正**的问题（换一个昵称/换一张图），所以码段放在 3xxx，
   * 不要和 4xxx 的「关卡数据/道具」、5xxx 的「服务端故障」混在一起。
   */
  CONTENT_REJECTED: { code: 3002, message: '内容未通过微信安全审核，请修改后重试' },
  /** 上传媒体不符合审核接口的格式或大小限制 */
  MEDIA_INVALID: { code: 3003, message: '图片格式不受支持或大小超过 1MB，请更换图片后重试' },
  /** 图片尚未通过审核，禁止写入用户资料或反馈记录 */
  MEDIA_NOT_APPROVED: { code: 3004, message: '图片尚未通过审核，暂时无法使用' },
  /**
   * 昵称已被其他玩家占用（2026-11-29 新增）。
   *
   * 以前昵称允许重名，排行榜上出现两个「交大同学1234」时分不清谁是谁，
   * 房间页、搭档档案也一样。现在 `auth.updateProfile` 写库前查一次
   * `users.nickname`（排除自己），命中就拒绝。
   * 码段放在 3xxx 的理由和 3002 相同：换一个名字就能过，属于用户可自行修正的问题。
   */
  NICKNAME_TAKEN: { code: 3005, message: '这个昵称已经被别人用了，换一个吧' },
  /**
   * 限时关倒计时已归零后才提交（2026-11-19 新增，对应缺陷 T10）。
   *
   * 只对配了 `timeLimitSec` 的关生效，且依据是客户端上报的 `elapsedMs` ——
   * 服务端没有「开局」时刻可比（单人局没有 room.startedAt，双人局又允许暂停，
   * 用墙钟会误杀暂停过的玩家），所以这是一道**软校验**，挡的是"老老实实超时后
   * 才上报"的正常客户端与低级改包，挡不住把 elapsedMs 改小的作弊。
   */
  TIME_UP: { code: 4003, message: '本关时间已到，不能记为通关' },
  /**
   * 服务端判定该关卡尚未解锁（2026-11-27 新增，对应缺陷 T6）。
   *
   * 规则和 `room.ts` 的 `playableLevelIds` 完全一致：只允许 GUIDE、已有
   * unlocked/cleared 记录的关，或「最远已通关关卡的下一关」。
   * 挡的是改包直接 `level.submit` 跳关——通关记录只能由合法进度产生。
   */
  LEVEL_LOCKED: { code: 4004, message: '该关卡尚未解锁，请先完成前置关卡' },
  INTERNAL: { code: 5000, message: '服务端出错了，请稍后重试' },
  /**
   * 内容安全服务不可用时必须 fail closed（2026-11-27 新增）。
   *
   * 为什么不让它 fallback 到「跳过审核继续保存」：那样违规内容就有了
   * 一条稳定的绕过路径（把网络打挂即可），审核等于没做。
   * 代价是审核接口抖动时用户改不了昵称/头像，所以文案要求「稍后重试」。
   */
  CONTENT_REVIEW_UNAVAILABLE: { code: 5001, message: '内容安全审核服务暂不可用，请稍后重试' },
} as const

/**
 * 业务异常。想返回错误码时，就 `throw new ApiError(ERROR.ROOM_FULL)`，
 * 入口会自动把它翻译成 { ok:false, code, message }。
 * 不要自己 return 错误对象，统一抛异常，出口才唯一。
 */
export class ApiError extends Error {
  code: number
  constructor(shape: ErrorShape) {
    super(shape.message)
    this.name = 'ApiError'
    this.code = shape.code
  }
}

/** 成功信封 */
export function okEnvelope(data: unknown) {
  return { ok: true, data }
}

/** 失败信封 */
export function errorEnvelope(shape: ErrorShape) {
  return { ok: false, code: shape.code, message: shape.message }
}

/**
 * 把任意异常转成信封。
 * - ApiError（我们自己抛的）→ 原样透出，客户端看得懂
 * - 其他异常（数据库超时等）→ 只记日志，对外统一说"服务端出错"，避免把内部细节泄露给玩家
 */
export function toEnvelope(err: unknown) {
  if (err instanceof ApiError) {
    return errorEnvelope({ code: err.code, message: err.message })
  }
  console.error('[game] 未捕获异常：', err)
  return errorEnvelope(ERROR.INTERNAL)
}

/** 取字符串参数，空或不是字符串就抛 3001 */
export function requireString(params: any, key: string): string {
  const v = params && params[key]
  if (typeof v !== 'string' || v.trim() === '') {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: `参数 ${key} 缺失或不是非空字符串` })
  }
  return v.trim()
}

/** 取数组参数 */
export function requireArray(params: any, key: string): any[] {
  const v = params && params[key]
  if (!Array.isArray(v)) {
    throw new ApiError({ ...ERROR.PARAM_INVALID, message: `参数 ${key} 必须是数组` })
  }
  return v
}
