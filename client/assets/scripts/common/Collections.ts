/**
 * 将 Set 转为数组，避免使用 [...set]。
 * Cocos 的 Babel loose 构建可能将其转换为 [].concat(set)，得到 [Set]。
 * 例如，遍历后调用元素会报错，join() 则可能输出 [object Set]；浏览器预览不一定复现。
 */

export function setToArray<T>(set: ReadonlySet<T>): T[] {
  const out: T[] = [];
  // 用 forEach 而不是迭代协议：这是一次普通的方法调用，
  // 该调用不涉及展开运算符转换，不受 loose 模式影响。
  set.forEach((value) => {
    out.push(value);
  });
  return out;
}
