// `e2e.mjs` 有顶层副作用（起应答服务、spawn 子进程），收尾判定单独放这里给单测 import。
export const SHUTDOWN_GRACE_MS = 30 * 1000;

/**
 * Zotero 退出时间文件变新后该怎么做：
 * - `wait`：退出时间文件没变新，Zotero 可能还活着，完成标记不能单独作为成功依据；
 * - `self-quit`：Zotero 已退出但输出里没有完成标记，按自退失败处理；
 * - `settling`：Zotero 已退出且完成标记已到，等 `npm test` 自己收尾，宽限期后强收。
 */
export function decideOnShutdownPoll({ shutdownMtime, hasCompletionMark }) {
  if (shutdownMtime === undefined) return "wait";
  return hasCompletionMark ? "settling" : "self-quit";
}
