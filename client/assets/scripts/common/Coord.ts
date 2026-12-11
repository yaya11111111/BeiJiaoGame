/**
 * 原图坐标转 UI 局部坐标：原图以左上角为原点，目标以左下角为原点。
 * 转换需翻转 y 轴，并计入缩放及 contain 留边；本模块不依赖 Cocos。
 */

export interface Size {
  width: number;
  height: number;
}

/** 与 LevelTypes.HotspotConfig['rect'] 同一个约定 */
export type RawRect = readonly [number, number, number, number];

/** 左下原点坐标系里的矩形 */
export interface LocalRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function assertPositiveSize(size: Size, what: string): void {
  if (!(size.width > 0) || !(size.height > 0)) {
    throw new Error(`${what}的宽高必须大于 0，实际是 ${size.width}x${size.height}`);
  }
}

/** 分别计算 x/y 缩放比例；等比布局先使用 fitContain，避免图片与热点错位。 */
export function scaleFactors(original: Size, displayed: Size): { sx: number; sy: number } {
  assertPositiveSize(original, '原图尺寸');
  assertPositiveSize(displayed, '显示尺寸');
  return { sx: displayed.width / original.width, sy: displayed.height / original.height };
}

/**
 * 把原图坐标的矩形换算到「以图片左下角为原点」的节点局部坐标。
 * 返回值可以当成 `x` / `y` 位置 + `w` / `h` 尺寸，配 anchor(0,0) 的子节点直接用。
 */
export function mapRect(rect: RawRect, original: Size, displayed: Size): LocalRect {
  const [x, y, w, h] = rect;
  const { sx, sy } = scaleFactors(original, displayed);
  // 原图是左上原点，矩形的【下】边缘在 (y + h)，翻到左下原点要减掉它，
  // 而不是减 y。减 y 会让热点上下颠倒 —— 原图上方的热点会错误映射至下方。
  return {
    x: x * sx,
    y: (original.height - (y + h)) * sy,
    w: w * sx,
    h: h * sy,
  };
}

/** 返回 contain 适配后的居中矩形。使用 cover 会裁掉部分热点，影响可解性。 */
export function fitContain(original: Size, box: Size): LocalRect {
  assertPositiveSize(original, '原图尺寸');
  assertPositiveSize(box, '可用区域');
  const scale = Math.min(box.width / original.width, box.height / original.height);
  const w = original.width * scale;
  const h = original.height * scale;
  return { x: (box.width - w) / 2, y: (box.height - h) / 2, w, h };
}

/** 合并 contain 布局与热点坐标换算，统一计入留边偏移。 */
export function mapRectIntoBox(rect: RawRect, original: Size, box: Size): LocalRect {
  const content = fitContain(original, box);
  const inner = mapRect(rect, original, { width: content.w, height: content.h });
  return { x: content.x + inner.x, y: content.y + inner.y, w: inner.w, h: inner.h };
}
