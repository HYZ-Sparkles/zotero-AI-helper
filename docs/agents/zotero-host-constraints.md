# Zotero 约束台账

插件代码读不出来、只能靠 Zotero 源码或真机证据说明的事实。它不是决策：每条都是「撞上的墙」加「绕过去的路」。每条固定五项：症状 / 证据 / 规避 / 守卫 / 版本。

- 证据以 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 同目录的 `app/omni.ja`（Zotero 自身 JS）为准，取单个文件用 `unzip -o -q <ja> <路径>`，不要整包解压。
- 本地是 release 10.0.8，CI 是 beta 11.x。「版本」只写已经验证的，没验证的就写「未验证」。
- 改 `src/modules/lifecycle/readerSection.ts`、`src/modules/ui/sidebar.ts` 或 item pane section 注册前先读本表；新增条目按同一格式追加。

## Zotero 10 item pane 传父条目

- **症状**：把传入的条目当 PDF 附件用于对话归属与全文读取，会落到父条目上。
- **证据**：10.0.8 `app/omni.ja` `chrome/content/zotero/elements/contextPane.js:311-352`，阅读器下 `itemDetails.item` 被设为 PDF 的**父条目**；`itemPaneCustomSection.js:202` 以 `setEnabled: (enabled) => (this.hidden = !enabled)` 控制自定义 section 显隐。
- **规避**：`readerSection.ts` 按 `Zotero.Reader.getByTabID(tabID).itemID` 反查真正的 PDF 附件；反查失败才接受传入条目本身（无父条目的情形）。
- **守卫**：`test/zotero/section.test.ts`、`test/seam1/readerSection.test.ts`。
- **版本**：本地 10.0.8 复现；CI beta 11.x 由 `test:e2e` 跑同一用例。

## Reader 上下文面板的 section 高度

- **症状**：sidenav 入口可见、侧边栏一片空白，没有任何报错。
- **证据**：Reader 的上下文面板把全部 section 纵向叠放在 `.zotero-view-item`（`display: flex; flex-direction: column; overflow-y: scroll`，高度确定），原生 section 的 `min-height` 为 `auto`，不会被压缩；自定义 section 一旦同时声明 `overflow: hidden` 与 `min-height: 0`，就成了唯一可压缩的 flex item，默认的 `flex-shrink: 1` 会把它压到 0px。结论来自真实阅读器的测量，Zotero 的 CSS 规则的位置未定位。
- **规避**：`.zah-section` 显式 `flex-shrink: 0` 并保留 `height: 100%`（`addon/content/sidebar/base.css`）：section 始终等于一屏可视高度，对话区在内部滚动，不随上方 section 的多少变化。
- **守卫**：`test/zotero/readerPane.test.ts`（打开真实阅读器，量 section 与输入区高度）。
- **版本**：本地 10.0.8 复现；CI beta 11.x 由 `test:e2e` 跑同一用例。

## 插件沙箱缺失的 Web 全局

- **症状**：`new AbortController()` 抛 `ReferenceError`；`send()` 是 async 函数，抛错变成未处理的 promise rejection——「点发送完全没反应、输入草稿还在、日志里只有一行 ReferenceError」。
- **证据**：10.0.8 `app/omni.ja` `chrome/content/zotero/xpcom/plugins.js#_loadScope`：插件代码跑在 `Cu.Sandbox`，Web 全局只按 `wantGlobalProperties` 白名单注入——`atob`、`btoa`、`Blob`、`crypto`、`CSS`、`ChromeUtils`、`DOMParser`、`fetch`、`File`、`FileReader`、`TextDecoder`、`TextEncoder`、`URL`、`URLSearchParams`、`XMLHttpRequest`，再加 `Zotero`、`IOUtils`、`PathUtils`、`Services`、`Localization` 等 Zotero 对象。`AbortController` / `AbortSignal` 不在其中。
- **规避**：需要时走 `utils/abort.ts#createAbortController`（从窗口作用域取构造函数）；取 DOM 相关对象一律经由 `body.ownerDocument.defaultView`；新增 Web API 调用前先确认它在白名单里（`eslint.config.mjs` 对容易被顺手用上的全局报同样的错）。
- **守卫**：`test/zotero/sandbox-globals.test.ts` 在测试作用域里摘掉该全局复现。Zotero 的 mocha 作用域**有** AbortController，这个用例只能复现「缺全局」的机制，证明不了 beta 的白名单与 10.0.8 相同。
- **版本**：本地 10.0.8 真机日志复现；CI beta 11.x 跑同一用例，白名单差异未验证。

## section 的 paneID 被 Zotero 命名空间化

- **症状**：`[data-pane="aisidebar"]` 与 `.btn[data-pane="aisidebar"]` 永远取不到，且取不到时是静默 no-op——点划选入口的「问 AI」什么都不发生（`selectionPopup.ts` 在 `sectionBody()` 为 null 时直接 return），sidenav 也不会被激活。
- **证据**：10.0.8 `app/omni.ja` `chrome/content/zotero/xpcom/pluginAPI/pluginAPIBase.mjs#_namespacedMainKey` 把插件注册的 `paneID` 换成 `CSS.escape("<pluginID>-<paneID>")` 写回注册表；`elements/itemDetails.js#renderCustomSections` 用它设 `item-pane-custom-section` 的 `data-pane`，`elements/itemPaneSidenav.js#addPane` 用它设 sidenav 按钮的 `data-pane`。DOM 里的值因此是 `zotero-ai-helper\@local\.invalid-aisidebar`，不是注册时写的 `aisidebar`。
- **规避**：section 元素用插件自己打的 `zah-section` class 找（`readerSection.ts#sectionHost`）；sidenav 按钮按 `registerSection` 的返回值比对（`sectionPaneKey`）。
- **守卫**：`test/zotero/header-entry.test.ts`（真实阅读器里覆盖两处）。
- **版本**：本地 10.0.8 复现；CI beta 11.x 由 `test:e2e` 跑同一用例。

## section header 的标题节点是 `.head .title`

- **症状**：对话列表靠点标题打开；节点取错时监听根本挂不上——「对话管理打不开」且没有任何报错。
- **证据**：10.0.8 `app/omni.ja` `chrome/content/zotero/elements/collapsibleSection.js#init`：header 是 `.head > .title-box > .title`（加 `.summary`），另有 `.twisty` 与 `section-custom-button`，**没有** `.label` 节点。
- **规避**：`ui/sidebar.ts#headerLabel` 取 `.head .title`（`.head .label` 只作旧版回退）。
- **守卫**：`test/zotero/header-entry.test.ts` 用合成点击断言 popover 出现；真实鼠标点击用 `npm start` 起带界面的 Zotero 人工检验。
- **版本**：本地 10.0.8 复现；CI beta 11.x 由 `test:e2e` 跑同一用例。

## section 的 no-collapse 必须给真值

- **症状**：header 上留着折叠箭头，点标题（以及标题右侧空白）走 Zotero 的 `_handleClick` 把整个 AI Helper section 收起来——「点标题没反应，侧边栏反而消失」。
- **证据**：10.0.8 `app/omni.ja` `chrome/content/zotero/elements/collapsibleSection.js`：`collapsible` 取 `!this.getAttribute("no-collapse")`，空字符串是假值，`setAttribute("no-collapse", "")` 仍然可折叠；`.twisty` 的 `hidden` 只在 Zotero 自己 `render()` 时同步，属性改了不会立刻重绘。
- **规避**：`readerSection.ts#applyNoCollapse` 写 `no-collapse="true"` 并直接给 `.twisty` 打 `hidden`。
- **守卫**：`test/zotero/header-entry.test.ts` 断言这两点。
- **版本**：本地 10.0.8 复现；CI beta 11.x 由 `test:e2e` 跑同一用例。
