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

/**
 * 上下文面板的展开 / 收起只经 Zotero 自己的 `togglePane()`，用例不直接写上下文面板的状态：
 * 划选「问 AI」走的也是这条路（`selectionEntry` 的 `expandContextPane`），
 * 上下文面板真的变了才算数，改了 Zotero 的接口就在这里红。
 */
export async function setContextPaneCollapsed(
  win: any,
  collapsed: boolean,
  label = "上下文面板",
): Promise<void> {
  const pane = win?.ZoteroContextPane;
  if (!pane) {
    throw new Error(`${label}：主窗口没有 ZoteroContextPane`);
  }
  if (pane.collapsed === collapsed) {
    return;
  }
  pane.togglePane();
  await until(
    () => pane.collapsed === collapsed,
    `${label}没有${collapsed ? "收起" : "展开"}`,
    { timeoutMs: 5000 },
  );
}
