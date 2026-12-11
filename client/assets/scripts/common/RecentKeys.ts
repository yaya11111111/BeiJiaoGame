/** 缓存最近使用顺序的纯函数，独立于 Cocos，便于验证淘汰规则。 */

export interface RecentKeysResult {
  /** 新的顺序：最近用过的在末尾 */
  order: string[];
  /** 这次被挤出去的，**最老的在前** */
  evicted: string[];
}

/**
 * 将 key 移至末尾，并从头淘汰超出 limit 的旧项。
 * 末尾项与 keep 中的项保留；异步换图时，keep 用于保护仍在显示的旧背景。
 */
export function touchRecent(
  order: readonly string[],
  key: string,
  limit: number,
  keep: readonly string[] = [],
): RecentKeysResult {
  const next = order.filter((item) => item !== key);
  next.push(key);

  // limit 至少 1：否则「当前这张」自己就会被淘汰，那是必然的花屏
  const max = Math.max(1, limit);
  const evicted: string[] = [];
  let at = 0;
  while (next.length > max && at < next.length) {
    const candidate = next[at];
    // 当前这张和被钉住的那几张跳过，去看下一个 —— 不能为了凑数把它们放掉
    if (candidate === key || keep.indexOf(candidate) !== -1) {
      at += 1;
      continue;
    }
    next.splice(at, 1);
    evicted.push(candidate);
  }
  return { order: next, evicted };
}
