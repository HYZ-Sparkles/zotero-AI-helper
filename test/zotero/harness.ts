// Seam 2 共用探针装置。scaffold 只把 `*.test.ts` 当用例，这里的导出不会自成一组测试。

/**
 * 用 `Zotero.Promise.delay` 而不是 `setTimeout`：让出当前任务、与 Zotero 自己的
 * 事件循环对齐，否则被测的写盘 / 渲染步骤不会推进。
 */
export async function until(
  check: () => boolean | Promise<boolean>,
  message: string,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const { timeoutMs = 5000, intervalMs = 20 } = options;
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${message}`);
    }
    await Zotero.Promise.delay(intervalMs);
  }
}
