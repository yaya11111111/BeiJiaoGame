/**
 * action 路由表：字符串 → 处理函数。
 * 新增接口时，只需要在对应模块里写好函数，再来这里加一行。
 * 客户端传的字符串必须和这里的键完全一致。
 */

import * as auth from './auth'
import * as room from './room'
import * as level from './level'
import * as event from './event'
import * as progress from './progress'
import * as feedback from './feedback'
import * as library from './library'
import * as save from './save'
import * as admin from './admin'
import * as rank from './rank'
import * as partner from './partner'
import * as media from './media'
import type { ApiContext } from '../shared/types'

type Handler = (params: any, ctx: ApiContext) => Promise<any>

export const ACTIONS: Record<string, Handler> = {
  // 账号
  'auth.login': auth.login,
  'auth.profile': auth.profile,
  'auth.updateProfile': auth.updateProfile,

  // 房间
  'room.create': room.create,
  'room.join': room.join,
  'room.leave': room.leave,
  'room.state': room.state,
  'room.setLevel': room.setLevel, // 房主换关（2026-10-10 新增）
  'room.start': room.start,
  'room.heartbeat': room.heartbeat,
  // 快照 + 事件聚合拉取（2026-11-13 新增）。客户端接完它之后心跳可以停掉，
  // 老的 room.state / room.heartbeat 至少保留一个版本，不要提前删。
  'room.sync': room.sync,

  // 关卡私密数据与判定
  'level.list': level.list,
  'level.getView': level.getView,
  'level.submit': level.submit,

  // 事件与同步
  'event.publish': event.publish,
  'event.pull': event.pull,
  'event.report': event.report,

  // 进度
  'progress.get': progress.get,
  'progress.save': progress.save,

  // 第 8 周新增：玩家反馈（FR-14）
  'feedback.submit': feedback.submit,

  // 2026-11-27 新增：用户生成内容（昵称/头像）合规
  // 头像：先签发临时路径，客户端上传到 quarantine/，再由服务端调微信 imgSecCheck；
  // 审核通过后才写进 users.avatarUrl（auth.updateProfile 会再校验一次凭证）。
  'media.prepareUpload': media.prepareUpload,
  'media.auditImage': media.auditImage,
  // 玩家反馈截图：不做内容审核；服务端校验格式和归属后转存到私有 feedback/ 目录，
  // 只有 admin.feedback.list 会给管理员签发短时预览链接
  'media.prepareFeedbackUpload': media.prepareFeedbackUpload,
  'media.completeFeedbackUpload': media.completeFeedbackUpload,

  // 第 8 周新增：跨关收藏与图鉴彩蛋（FR-11 / FR-12 / FR-13）
  'library.get': library.get,
  'library.add': library.add,

  // 第 8 周新增：双人关卡存档（FR-15）
  'save.write': save.write,
  'save.load': save.load,
  'save.clear': save.clear,

  // 第 8 周新增：管理端（反馈查看，仅 admins 名单）
  // 注意不是 feedback.list —— 那个名字留给「玩家看自己的反馈」
  'admin.whoami': admin.whoami,
  'admin.feedback.list': admin.list,
  // 第 9 周补录：一次性回填单人榜（仅 admins，默认 dryRun）
  'admin.backfillSoloScores': admin.backfillSoloScores,
  // 第 9 周补录：按 LEVEL_ORDER 补历史进度缺行（仅 admins，默认 dryRun，只增不减）
  'admin.repairProgress': admin.repairProgress,

  // 第 9 周新增（2026-11-19）：排行榜 / 双人搭档档案
  // 这两个接口的写入都在服务端内部完成（level.submit），没有单独的写接口 ——
  // 客户端能自己写分数的话，排行榜就没有意义了
  'rank.level': rank.level,
  'partner.list': partner.list,
}
