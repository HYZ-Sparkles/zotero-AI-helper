# Seam 2 手工验收 · 排版与线程阅读（#26）

覆盖：`test/zotero/layout.test.ts`（离屏探针量 320 / 372 / 620 三档的排版溢出、跟随与键盘行为）与 `test/zotero/readerPane.test.ts`（真实 Reader tab 里量上下文面板 section 与输入区高度）；只能手工：真实 Reader 宽度与 header 换行、回答排版与公式外观、真实滚动位置、reduced-motion、输入框焦点环、独立 Reader 无入口。

## 手工场景

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 独立 Reader 无入口 | 用「在新窗口中打开」打开独立 Reader | 右侧无 AI Helper 入口，划选弹窗无「问 AI」 | 截图（本地） |
| 320 / 372 / 620px（**需手工**） | 拖动右侧栏宽度到三档；`test/zotero/layout.test.ts` 只量离屏探针 | 无横向溢出，状态行与 header 不折行，输入区贴底 | 截图（本地）+ `scrollWidth ≤ clientWidth` |
| 回答排版与公式（**需手工**） | 让假服务返回表格、长代码行、`$$…$$` 与 `$…$` | 段落 / 列表 / 标题 / 代码 / 表格 / 引用按原型排版，代码、表格、display 公式各自横向滚动；公式样式与字体取自 `content/vendor/katex/`，无外链 | 截图（本地）+ 构建产物含 `content/vendor/katex/` |
| 跟随与回到最新（**需手工**） | 流式中上翻线程，再点「回到最新」 | 上翻即停止跟随并露出按钮；程序渲染与平滑回底不改跟随状态；回底后按钮隐藏 | 截图（本地）+ 手工观察滚动位置 |
| 输入框与焦点（**需手工**） | 输入多行文本超过 160px；Tab / Shift+Tab 走输入区与「回到最新」；打开系统「减少动态效果」 | 44→160px 自动增长后自身滚动；焦点环可见可辨；reduced-motion 下无过渡 | 截图（本地）+ 系统动效开关 |
| 无 twisty / 独占高度 | 观察 section 头部与高度（头部已由 `test/zotero/header-entry.test.ts` 断言 twisty 隐藏，高度已由 `test/zotero/readerPane.test.ts` 断言） | 没有折叠三角，section 占满剩余高度，线程独立滚动 | 截图（本地） |
