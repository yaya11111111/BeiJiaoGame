import { MINI_PROGRAM_CONFIG } from './AppState';

type WxCloudApi = {
  init: (options: { env: string; traceUser: boolean }) => void;
  uploadFile?: (options: {
    cloudPath: string;
    filePath: string;
    success: (result: { fileID: string }) => void;
    fail: (error: unknown) => void;
  }) => void;
  getTempFileURL?: (options: {
    fileList: string[];
    success: (result: { fileList?: Array<{ fileID: string; tempFileURL?: string; status?: number }> }) => void;
    fail: (error: unknown) => void;
  }) => void;
};

type WxRuntime = {
  cloud?: WxCloudApi;
  previewImage?: (options: { urls: string[]; current?: string; success?: () => void; fail?: (error: unknown) => void }) => void;
  getUserProfile?: (options: {
    desc: string;
    success: (result: { userInfo?: { nickName?: string; avatarUrl?: string } }) => void;
    fail: (error: unknown) => void;
  }) => void;
  chooseMedia?: (options: {
    count: number;
    mediaType: ['image'];
    sourceType: Array<'album' | 'camera'>;
    sizeType?: Array<'original' | 'compressed'>;
    success: (result: { tempFiles?: Array<{ tempFilePath?: string }> }) => void;
    fail: (error: unknown) => void;
  }) => void;
  compressImage?: (options: {
    src: string;
    quality: number;
    compressedWidth?: number;
    compressedHeight?: number;
    success: (result: { tempFilePath: string }) => void;
    fail: (error: unknown) => void;
  }) => void;
  SDKVersion?: string;
  getImageInfo?: (options: {
    src: string;
    success: (result: { width: number; height: number }) => void;
    fail: (error: unknown) => void;
  }) => void;
  getFileSystemManager?: () => {
    getFileInfo: (options: {
      filePath: string;
      success: (result: { size: number }) => void;
      fail: (error: unknown) => void;
    }) => void;
  };
  requirePrivacyAuthorize?: (options: {
    success: () => void;
    fail: (error: unknown) => void;
  }) => void;
};

let initialized = false;

export function initWechatCloud(runtime: WxRuntime | undefined = getWxRuntime()): boolean {
  if (initialized) {
    return true;
  }
  if (!runtime) {
    console.warn('[WechatCloud] Non-WeChat runtime, skipped cloud init.');
    return false;
  }
  if (!runtime.cloud) {
    console.error('当前基础库不支持云开发');
    return false;
  }

  try {
    runtime.cloud.init({
      env: MINI_PROGRAM_CONFIG.cloudEnv,
      traceUser: true,
    });
    initialized = true;
    return true;
  } catch (error) {
    // A wrong AppID, missing environment, or an invalid developer session can
    // make wx.cloud.init throw before any callFunction is attempted.
    console.error('[WechatCloud] cloud init error:', error);
    initialized = false;
    return false;
  }
}

export function resetWechatCloudInitForTest(): void {
  initialized = false;
}

/** 调用相册/保存图片前先弹微信隐私协议。未配置隐私接口时直接放行。 */
export function requireWechatPrivacy(): Promise<void> {
  const runtime = getWxRuntime();
  if (!runtime?.requirePrivacyAuthorize) return Promise.resolve();
  return new Promise((resolve, reject) => {
    runtime.requirePrivacyAuthorize!({
      success: () => resolve(),
      fail: () => reject(new Error('需要同意隐私保护指引后才能使用相册/保存图片')),
    });
  });
}

export function requestWechatProfile(): Promise<{ nickname: string; avatarUrl?: string }> {
  const runtime = getWxRuntime();
  if (!runtime?.getUserProfile) {
    return Promise.reject(new Error('当前微信基础库不支持资料授权'));
  }
  return new Promise((resolve, reject) => {
    runtime.getUserProfile!({
      desc: '用于显示你的昵称和头像',
      success: ({ userInfo }) => resolve({
        nickname: userInfo?.nickName?.trim() || '',
        avatarUrl: userInfo?.avatarUrl,
      }),
      fail: reject,
    });
  });
}

export function chooseAndUploadWechatAvatar(): Promise<{ fileID: string; previewUrl: string }> {
  return chooseAndUploadWechatImage('avatars');
}

/** 选图 + 缩放到 imgSecCheck 允许的尺寸，并保证 ≤1MB。只返回本地临时路径。 */
export async function chooseCompressedWechatImage(): Promise<{ filePath: string; previewUrl: string }> {
  const runtime = getWxRuntime();
  if (!runtime?.chooseMedia) throw new Error('当前微信基础库不支持选择图片');
  await requireWechatPrivacy();

  const picked = await callWx<{ tempFiles?: Array<{ tempFilePath?: string }> }>(runtime.chooseMedia, {
    count: 1,
    mediaType: ['image'],
    sourceType: ['album', 'camera'],
    sizeType: ['compressed'],
  });
  const source = picked.tempFiles?.[0]?.tempFilePath;
  if (!source) throw new Error('没有选择图片');

  if (!runtime.getImageInfo || !runtime.compressImage) return { filePath: source, previewUrl: source };
  const info = await callWx<{ width: number; height: number }>(runtime.getImageInfo, { src: source });
  if (!info.width || !info.height) throw new Error('读不到图片尺寸，请换一张');

  const scale = Math.min(750 / info.width, 1334 / info.height, 1);
  const targetW = Math.max(1, Math.floor(info.width * scale));
  const targetH = Math.max(1, Math.floor(info.height * scale));

  const sdkVersion = runtime.SDKVersion;
  if (sdkVersion) {
    const [major, minor] = String(sdkVersion).split('.').map((value) => parseInt(value, 10) || 0);
    const supportsResize = major > 2 || (major === 2 && minor >= 26);
    if (!supportsResize) throw new Error('微信版本过低，请升级微信后再换头像');
  }

  // PNG / 部分机型 compressImage 不会改像素，直接用离屏 Canvas 重绘成 JPG。
  try {
    const converted = await resizeWithCanvas(runtime, source, targetW, targetH);
    const convertedInfo = await callWx<{ width: number; height: number }>(runtime.getImageInfo, { src: converted });
    const convertedSize = await localFileSize(converted);
    console.log('[WechatCloud] avatar converted', {
      width: convertedInfo.width,
      height: convertedInfo.height,
      size: convertedSize,
      targetW,
      targetH,
    });
    if (convertedInfo.width > 750 || convertedInfo.height > 1334) {
      throw new Error('图片转换后仍超过 750×1334，请换一张 JPG');
    }
    if (convertedSize <= 0 || convertedSize <= 1024 * 1024) {
      return { filePath: converted, previewUrl: converted };
    }
  } catch (error) {
    console.warn('[WechatCloud] Canvas 缩放失败，回退 compressImage', error);
  }

  let path = source;
  for (const quality of [85, 75, 65, 55]) {
    try {
      const result = await callWx<{ tempFilePath?: string }>(runtime.compressImage, {
        src: source,
        quality,
        compressedWidth: targetW,
        compressedHeight: targetH,
      });
      path = result.tempFilePath || source;
    } catch (error) {
      throw new Error('这张图片格式不支持（iOS 只能压缩 JPG），请换一张 JPG 图片');
    }
    const size = await localFileSize(path);
    if (size <= 0 || size <= 1024 * 1024) {
      const finalInfo = await callWx<{ width: number; height: number }>(runtime.getImageInfo, { src: path }).catch(() => null);
      if (!finalInfo || (finalInfo.width <= 750 && finalInfo.height <= 1334)) {
        return { filePath: path, previewUrl: path };
      }
      // 某些机型（尤其 iOS 的 PNG）compressImage 只压质量、不改像素，走 canvas 强制缩放。
      path = await resizeWithCanvas(runtime, source, targetW, targetH);
      return { filePath: path, previewUrl: path };
    }
  }
  throw new Error('图片压到 1MB 以内会太模糊，请换一张更简单的图片');
}

async function resizeWithCanvas(runtime: WxRuntime, source: string, width: number, height: number): Promise<string> {
  const wxApi = runtime as unknown as {
    createOffscreenCanvas?: (options: { type: '2d'; width: number; height: number }) => any;
    createImage?: () => any;
    canvasToTempFilePath?: (options: Record<string, unknown>) => void;
  };
  const canvas = wxApi.createOffscreenCanvas?.({ type: '2d', width, height });
  if (!canvas || typeof canvas.getContext !== 'function') {
    throw new Error('这张图片宽度超过 750 像素，请在相册里裁剪或换一张 JPG');
  }
  const image = wxApi.createImage ? wxApi.createImage() : canvas.createImage?.();
  if (!image) throw new Error('当前微信版本不支持图片转换，请换一张 JPG');
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('图片解码失败，请换一张'));
    image.src = source;
  });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  return new Promise<string>((resolve, reject) => {
    const options = {
      x: 0,
      y: 0,
      width,
      height,
      destWidth: width,
      destHeight: height,
      fileType: 'jpg',
      quality: 0.9,
      success: (result: { tempFilePath?: string }) => {
        result.tempFilePath ? resolve(result.tempFilePath) : reject(new Error('图片转换失败'));
      },
      fail: () => reject(new Error('图片转换失败，请换一张 JPG')),
    };
    if (typeof canvas.toTempFilePath === 'function') {
      canvas.toTempFilePath(options);
      return;
    }
    if (typeof wxApi.canvasToTempFilePath === 'function') {
      wxApi.canvasToTempFilePath({ ...options, canvas });
      return;
    }
    reject(new Error('当前微信版本不支持图片转换，请换一张 JPG'));
  });
}

function callWx<T>(fn: (options: any) => void, options: Record<string, unknown>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    fn({
      ...options,
      success: (result: T) => resolve(result),
      fail: reject,
    });
  });
}

async function localFileSize(filePath: string): Promise<number> {
  try {
    const fs = getWxRuntime()?.getFileSystemManager?.();
    if (!fs) return 0;
    const result = await new Promise<{ size: number }>((resolve, reject) => {
      fs.getFileInfo({ filePath, success: resolve, fail: reject });
    });
    return result.size || 0;
  } catch {
    return 0;
  }
}

/** 按服务端给的 cloudPath 直传；不要自己拼路径。 */
export function uploadWechatCloudFile(cloudPath: string, filePath: string): Promise<string> {
  const cloud = getWxRuntime()?.cloud;
  if (!cloud?.uploadFile) return Promise.reject(new Error('当前云环境不支持图片上传'));
  return new Promise((resolve, reject) => {
    cloud.uploadFile!({
      cloudPath,
      filePath,
      success: (result) => result.fileID ? resolve(result.fileID) : reject(new Error('云存储上传未返回 fileID')),
      fail: (error) => reject(wechatAvatarError('云存储上传', error)),
    });
  });
}

/**
 * 选一张图并传到云存储。头像（`avatars/`）和反馈截图（`feedback/`）共用，
 * 区别只有云存储目录。
 */
export async function chooseAndUploadWechatImage(folder: string): Promise<{ fileID: string; previewUrl: string }> {
  const runtime = getWxRuntime();
  if (!runtime?.chooseMedia) {
    throw new Error('当前微信基础库不支持选择图片');
  }
  if (!runtime.cloud?.uploadFile) {
    throw new Error('当前云环境不支持图片上传');
  }
  await requireWechatPrivacy();

  const filePath = await new Promise<string>((resolve, reject) => {
    runtime.chooseMedia!({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (result) => {
        const selected = result.tempFiles?.[0]?.tempFilePath;
        selected ? resolve(selected) : reject(new Error('没有选择图片'));
      },
      fail: (error) => reject(wechatAvatarError('选择图片', error)),
    });
  });
  const extension = filePath.match(/\.([a-zA-Z0-9]+)(?:\?|$)/)?.[1]?.toLowerCase() || 'jpg';
  const safeFolder = folder.replace(/^\/+|\/+$/g, '') || 'uploads';
  const cloudPath = `${safeFolder}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${extension}`;
  const fileID = await new Promise<string>((resolve, reject) => {
    runtime.cloud!.uploadFile!({
      cloudPath,
      filePath,
      success: (result) => result.fileID
        ? resolve(result.fileID)
        : reject(new Error('云存储上传未返回 fileID')),
      fail: (error) => reject(wechatAvatarError('云存储上传', error)),
    });
  });
  return { fileID, previewUrl: filePath };
}

export function wechatAvatarError(stage: string, error: unknown): Error {
  const details = error instanceof Error
    ? error.message
    : error && typeof error === 'object' && 'errMsg' in error && typeof error.errMsg === 'string'
      ? error.errMsg
      : String(error);
  return new Error(`${stage}失败：${details}`);
}

const avatarUrlCache = new Map<string, { url: string; at: number }>();
const AVATAR_URL_TTL_MS = 10 * 60 * 1000;
const AVATAR_URL_CACHE_MAX = 120;

function readAvatarUrlCache(fileID: string): string {
  const hit = avatarUrlCache.get(fileID);
  if (!hit) return '';
  if (Date.now() - hit.at > AVATAR_URL_TTL_MS) {
    avatarUrlCache.delete(fileID);
    return '';
  }
  return hit.url;
}

function writeAvatarUrlCache(fileID: string, url: string): void {
  if (!url) return;
  if (avatarUrlCache.size >= AVATAR_URL_CACHE_MAX) {
    const oldest = avatarUrlCache.keys().next().value;
    if (oldest) avatarUrlCache.delete(oldest);
  }
  avatarUrlCache.set(fileID, { url, at: Date.now() });
}

/** 批量换临时链接；失败静默降级，头像永远不阻塞页面。 */
export async function resolveAvatarUrls(fileIDs: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const fileID of fileIDs) {
    if (!fileID || !fileID.startsWith('cloud://')) continue;
    const cached = readAvatarUrlCache(fileID);
    if (cached) out[fileID] = cached;
    else if (missing.indexOf(fileID) < 0) missing.push(fileID);
  }
  if (missing.length === 0) return out;
  const cloud = getWxRuntime()?.cloud;
  if (!cloud?.getTempFileURL) return out;
  const batch = missing.slice(0, 50);
  try {
    const result = await new Promise<{ fileList?: Array<{ fileID?: string; tempFileURL?: string }> }>((resolve, reject) => {
      cloud.getTempFileURL!({
        fileList: batch,
        success: resolve,
        fail: reject,
      });
    });
    for (const item of result?.fileList || []) {
      if (item?.fileID && item?.tempFileURL) {
        writeAvatarUrlCache(item.fileID, item.tempFileURL);
        out[item.fileID] = item.tempFileURL;
      }
    }
  } catch (error) {
    console.warn('[WechatCloud] 头像临时链接获取失败', error);
  }
  return out;
}

export function resolveWechatImageUrl(fileID: string): Promise<string> {
  if (!fileID.startsWith('cloud://')) return Promise.resolve(fileID);
  const cached = readAvatarUrlCache(fileID);
  if (cached) return Promise.resolve(cached);
  const cloud = getWxRuntime()?.cloud;
  if (!cloud?.getTempFileURL) return Promise.reject(new Error('当前云环境无法读取头像'));
  return new Promise((resolve, reject) => {
    cloud.getTempFileURL!({
      fileList: [fileID],
      success: (result) => {
        const item = result.fileList?.[0];
        if (item?.tempFileURL) {
          writeAvatarUrlCache(fileID, item.tempFileURL);
          resolve(item.tempFileURL);
        } else {
          reject(new Error('头像临时地址获取失败'));
        }
      },
      fail: reject,
    });
  });
}

export async function previewWechatImage(fileID: string): Promise<void> {
  const url = await resolveWechatImageUrl(fileID);
  const runtime = getWxRuntime();
  if (!runtime?.previewImage) throw new Error('当前微信基础库不支持图片预览');
  await new Promise<void>((resolve, reject) => {
    runtime.previewImage!({ urls: [url], current: url, success: resolve, fail: reject });
  });
}

function getWxRuntime(): WxRuntime | undefined {
  return (globalThis as { wx?: WxRuntime }).wx;
}
