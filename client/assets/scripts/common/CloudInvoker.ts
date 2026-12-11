/** 微信云函数适配层；初始化由外层负责，CloudApi 通过注入保持平台无关。 */

import { CLOUD_CODE, type CloudEnvelope, type CloudInvoker } from './CloudApi';

/** 仅声明当前使用的接口；引入官方类型包后可替换为对应类型。 */
interface WxCloud {
  callFunction(options: { name: string; data?: unknown }): Promise<{ result?: unknown }>;
}

interface WxGlobal {
  cloud?: WxCloud;
}

declare const wx: WxGlobal | undefined;

/** 检查 wx.cloud 接口是否存在；不验证云环境配置或初始化是否成功。 */
export function isCloudAvailable(): boolean {
  return typeof wx !== 'undefined' && !!wx && !!(wx as WxGlobal).cloud;
}

/**
 * 客户端请求超时控制，避免 SDK 重试造成较长等待。
 * 超时后向上层返回失败，由调用方执行降级处理。
 * 底层请求无法通过此计时器取消，因此仍需捕获其后续拒绝，避免未处理的 Promise 拒绝。
 */
const CALL_TIMEOUT_MS = 10000;
const LONG_CALL_TIMEOUT_MS = 25000;
/** 内容安全审核 / 昵称查重会多一次微信 OpenAPI 或数据库查询，给更长的等待。 */
const LONG_ACTIONS = ['auth.updateProfile', 'media.auditImage'];

function callWithTimeout<T>(work: Promise<T>, action: string): Promise<T> {
  const timeoutMs = LONG_ACTIONS.indexOf(action) >= 0 ? LONG_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`云函数 ${action} 超过 ${timeoutMs / 1000} 秒没返回`));
    }, timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 造一个走微信云的调用器。云开发不可用时返回 **null** ——
 * 让调用方明确知道自己要退到离线路径，而不是等一个必然失败的请求。
 */
export function createWechatCloudInvoker(): CloudInvoker | null {
  if (!isCloudAvailable()) return null;

  const cloud = (wx as WxGlobal).cloud as WxCloud;

  return async (action, params) => {
    let res: { result?: unknown };
    try {
      const pending = cloud.callFunction({ name: 'game', data: { action, params } });
      // 本地超时后底层请求仍可能继续执行；捕获其后续拒绝，避免未处理的 Promise 拒绝。
      pending.catch(() => {});
      res = await callWithTimeout(pending, action);
    } catch (error) {
      const detail = error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : '请检查云函数 game 是否已部署，以及 AppID 与云环境是否匹配';
      // **带上 action 名** —— 不然日志只有一句「调用失败」，根本不知道是
      // room.state、event.pull 还是 level.submit 挂了，排查时全靠猜
      console.error(`[CloudInvoker] ${action} 调用失败：`, error);
      return {
        ok: false,
        code: CLOUD_CODE.INTERNAL,
        message: `云函数调用失败（${action}）：${detail}`,
      };
    }

    // 云函数约定 res.result 就是信封（见 server/API.md 第 1 节）。
    // 响应格式无效时转换为错误码 5000 的失败响应，统一上层错误处理流程。
    const result = res && res.result;
    if (!result || typeof result !== 'object') {
      return { ok: false, code: CLOUD_CODE.INTERNAL, message: '云函数没有返回结果' };
    }

    return result as CloudEnvelope<unknown>;
  };
}
