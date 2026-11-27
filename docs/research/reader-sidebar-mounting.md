# Zotero 10 Reader 侧边栏挂载点与生命周期调研（wayfinder #2）

> 调研口径：只采信一手来源（Zotero 源码、Zotero GPT / PDF Translate / zotero-ai-reader 源码、zotero-types）。`main` 分支源码可能略超前于本机 10.0.8，凡未能逐字核验的 10.0.8 行为均标注「未核实」。下面引用的源码均给出文件路径 + GitHub URL；**行号未逐行核验，故不标 #L**。

## 结论

1. **有官方 API，不是只能挂 DOM。** Zotero 提供 `Zotero.ItemPaneManager.registerSection()`，在 Reader 中对应「右侧信息面板（item pane / context pane）里的一个可折叠 section + 右侧 sidenav 按钮」；注册接口定义在 `chrome/content/zotero/xpcom/pluginAPI/itemPaneManager.js`，消费端在 `chrome/content/zotero/elements/itemDetails.js` 的 `renderCustomSections()`。**Reader 自带的左侧 sidebar（缩略图/大纲/注释）没有公开的「新增 tab」注册接口**；`Zotero.Reader.registerEventListener()` 只允许往文本选择弹窗、注释头、工具栏、右键菜单注入 DOM（源码见 zotero-types 的 `ReaderEventMap`）。要做「左侧 sidebar 新 tab」只能操作 reader iframe 内部 DOM，属于未公开/脆弱路径。

2. **可用位置与布局：** 推荐位置是右侧 sidenav 按钮 + 右侧自定义 section，宿主是 `#zotero-context-pane`（`chrome/content/zotero/contextPane.js`）：宽度由 splitter 与该元素的 `width` 属性控制、用户可拖拽；`layout=stacked` 时宽度自动铺满并给左侧 sidebar 留出空间，`standard` 时固定宽度且 `min-height:100%`。主窗口 Reader tab 与独立 Reader 窗口都复用同一套 `item-details` / `context-pane` 结构，可用 `reader.tabID` 是否存在、`reader._window`、`item-details.tabType === 'reader'` 区分形态；独立窗口下的细节差异未逐项核实。

3. **生命周期与附件 ID：** `registerSection()` 给出 `onInit / onDestroy / onItemChange / onRender / onAsyncRender / onToggle` 六个钩子，`onItemChange` 提供 `tabType`（`"reader"` / `"library"`）和 `setEnabled()`，因此用 `setEnabled(tabType === 'reader')` 即可只在 PDF 阅读器里出现；`item.id` 就是当前显示的附件 itemID（父条目用 `item.parentItem` / `parentID` 取）。Reader 侧另有 `Zotero.Reader.registerEventListener(type, handler, pluginID)`（支持 `renderTextSelectionPopup` 等 7 类事件，回调里 `event.reader.itemID` 即附件 ID）、`Zotero.Reader.getByTabID(tabID)`，以及 `Zotero.Notifier` 的 `tab` / `itempane` 事件用于 tab 切换/面板刷新。

4. **参考实现与共存：** PDF Translate 用 `registerSection({ bodyXHTML: "<translator-plugin-panel />", onItemChange: setEnabled(tabType === 'reader'), ... })`；Zotero GPT 不是侧边栏 section，而是在主窗口 document 里注入一个 `position:fixed`、可拖拽的 `#zotero-GPT-container` 浮层，因此与本插件**基本不冲突**。真正需要协调的是同为 section 的 PDF Translate：Zotero 按 pluginID 命名空间化 paneID 并可用户拖拽排序，zotero-ai-reader 用 `MutationObserver` 把自己的 section 固定在翻译 section 之后，并提醒 DOM 移动会重建 custom element、必须重新渲染——这是本插件最直接的共存范式。

5. **面板内 UI：** `bodyXHTML` 直接作为 section body 的 innerHTML，`onRender` 可任意 `body.appendChild()`；zotero-ai-reader 用 `createElementNS(XHTML, ...)` 构造完整聊天 UI，混用 Zotero 原生控件（`editable-text`、`menupopup`），并通过 `<link rel="stylesheet">` 和 `<link rel="localization">` 加载自有 CSS/FTL。普通 HTML DOM 完全可行；iframe 与 Preact 没有一手证据，属**未核实**（推断：同文档 DOM 无沙箱，技术上可挂载，但需自行处理样式隔离与生命周期）。

## 发现

1. **官方 section 注册 API（high）** `Zotero.ItemPaneManager.registerSection(options)` 返回 paneID 或 `false`，`unregisterSection(paneID)` 注销，`customSectionData` 暴露已注册项；`onRender` 明确「Cannot be async」，耗时应放 `onAsyncRender`。源码：`chrome/content/zotero/xpcom/pluginAPI/itemPaneManager.js` — https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/pluginAPI/itemPaneManager.js （blob SHA `f8890fc7999c3355593859c723d0d048dbf62d50`）。

2. **section 如何进入 Reader 界面（high）** `ItemDetails.renderCustomSections()` 读取 `Zotero.ItemPaneManager.customSectionData`，为每个 section 创建 `<item-pane-custom-section>`，写入 `paneID`、`bodyXHTML`、注册各 hook、加入 sidenav（`this.sidenav.addPane(paneID)`），并挂到 `#zotero-view-item`；`render()` 把 `item/tabID/tabType` 传给每个 pane。源码：`chrome/content/zotero/elements/itemDetails.js` — https://github.com/zotero/zotero/blob/main/chrome/content/zotero/elements/itemDetails.js 。

3. **右侧面板布局与两种形态（high）** `contextPane.js` 中 `_contextPane = #zotero-context-pane`，`_readerSidenav = #zotero-context-pane-sidenav`；`_isStacked()` 读 `Zotero.Prefs.get('layout')`，stacked 时 `#zotero-context-pane.style.width='auto'` 并把 sidenav 移入 inner，standard 时按 `width` 属性设固定宽度、sidenav 留在 pane 内；`updateLayout()` 为左侧 sidebar 预留宽度。源码：`chrome/content/zotero/contextPane.js` — https://github.com/zotero/zotero/blob/main/chrome/content/zotero/contextPane.js 。

4. **sidenav 排序 / 固定（high）** `item-details` 实现 `supportsReorder = true` / `supportsPinning = true`，`getPane(id)`、`scrollToPane(paneID)`、`changePaneOrder()` 可用；`registerSection` 的 `sidenav.orderable: false` 可禁止用户拖动。`itemPaneContainerBase.mjs` 提供 `[data-pane]` 容器的通用实现。源码：https://github.com/zotero/zotero/blob/main/chrome/content/zotero/elements/itemDetails.js 与 https://github.com/zotero/zotero/blob/main/chrome/content/zotero/elements/itemPaneContainerBase.mjs 。

5. **Reader 事件注册 API（high）** zotero-types 记录 `Zotero.Reader.registerEventListener(type, handler, pluginID)` / `unregisterEventListener`，事件类型仅 `renderTextSelectionPopup`、`renderSidebarAnnotationHeader`、`renderToolbar`、`createColorContextMenu`、`createViewContextMenu`、`createAnnotationContextMenu`、`createThumbnailContextMenu`、`createSelectorContextMenu`；回调参数含 `reader / doc / params / append`，`ReaderInstance.itemID` 为附件 ID。源码：https://github.com/windingwind/zotero-types/blob/master/types/xpcom/reader.d.ts （对应 Zotero `chrome/content/zotero/xpcom/reader.js`）。

6. **Reader 实例获取（high）** `Zotero.Reader.getByTabID(tabID)`；`ReaderInstance` 有 `_window`、`_iframe`、`_iframeWindow`、`tabID`、`_item`；`onToolbarShiftTab` 中 `if (!this.tabID) return` 证明独立 Reader 窗口没有 tabID。源码：https://github.com/windingwind/zotero-types/blob/master/types/xpcom/reader.d.ts 与 https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/reader.js 。

7. **PDF Translate 挂载方式（high）** `registerReaderTabPanel()` 调 `Zotero.ItemPaneManager.registerSection({ paneID:'translate', pluginID:config.addonID, bodyXHTML:'<translator-plugin-panel />', onInit, onDestroy, onRender, onItemChange(tabType!=='reader' → setEnabled(false)), sectionButtons:[openStandalone, fullHeight] })`；`onRender` 里 `panel.item = item` 并调 `onUpdateHeight()` 动态设置 `--details-height`。源码：https://github.com/windingwind/zotero-pdf-translate/blob/master/src/modules/tabpanel.ts 。

8. **PDF Translate 的 Reader 事件与 tab 事件（high）** `src/modules/reader.ts` 注册 `renderTextSelectionPopup` 与 `renderSidebarAnnotationHeader`；`src/hooks.ts` 的 `onNotify` 处理 `type === 'tab'` 的 `select/add/close`，并在 startup 中等待 `Zotero.initializationPromise/unlockPromise/uiReadyPromise` 后才 `registerReaderTabPanel()`。源码：https://github.com/windingwind/zotero-pdf-translate/blob/master/src/modules/reader.ts 、 https://github.com/windingwind/zotero-pdf-translate/blob/master/src/hooks.ts 。

9. **Zotero GPT 的挂载方式（high）** `Views.buildContainer()` 用 `ztoolkit.UI.createElement(document, 'div', { id:'zotero-GPT-container', styles:{ position:'fixed', width: Zotero.Prefs.get(`${addonRef}.width`) ... } })`，`show()` 计算屏幕坐标并设置 left/top，`addDragEvent()` 支持拖动；样式通过 `<style>` 和 `<link rel=stylesheet href=chrome://.../md.css>` 注入 document。**不是** item pane section，也不会占用右侧 sidenav；但它是全局 DOM/CSS 注入，选择器和 id 需避开。源码：https://github.com/MuiseDestiny/zotero-gpt/blob/ethereal/src/modules/views.ts 。

10. **Zotero 10 同构参考实现（high，第三方）** zotero-ai-reader（目标 Zotero 10.0.6–10.0.x）也用 `registerSection({ paneID:'chat', sidenav:{ orderable:false }, onInit/onItemChange/onRender/onDestroy, sectionButtons:[settings] })`；`onItemChange` 里 `setEnabled(tabType === 'reader' && !!scope)`；`onRender` 调 `mountSidebar(body, scope, host)`；`onDestroy` 清理 DOM。源码：https://github.com/kcodea516/zotero-ai-reader/blob/main/src/main.ts 、 https://github.com/kcodea516/zotero-ai-reader/blob/main/src/sidebar.ts 。

11. **与 PDF Translate 共存的显式处理（high，第三方）** 该实现用 `Zotero.ItemPaneManager.customSectionData.options.find(o => o.pluginID === 'zoteropdftranslate@euclpts.com')?.paneID` 找到翻译面板，再用 `MutationObserver` 监听 section 父节点和 sidenav 按钮组，把自己的 section 和 sidenav 按钮移动到翻译项之后；注释指出「Zotero custom elements rebuild on a DOM move」，移动后必须重新渲染。源码：https://github.com/kcodea516/zotero-ai-reader/blob/main/src/main.ts 。

12. **从工具条/选中文本定位当前 section（high，第三方）** `await reader.setContextPaneOpen(true)` 后，取 `reader._window?.document || reader._iframe?.ownerDocument`，将 `ZoteroContextPane.collapsed=false`、`context.mode='item'`，再按 `item-details.tabID === reader.tabID` 或 `tabType==='reader' + 同一条目` 找到详情面板，`details.getPane(paneID)` → `collapsible.open=true` → `details.render()` / `details.scrollToPane(paneID)`。源码：https://github.com/kcodea516/zotero-ai-reader/blob/main/src/main.ts ；`setContextPaneOpen` / `setBottomPlaceholderHeight` 见 zotero-types `ReaderInstance`。

13. **面板内 HTML/CSS/FTL 注入（high，第三方）** `injectWindow(win)` 向 `doc.head` 追加 `<link rel="localization" href="ai-reader.ftl">`、`<link rel="stylesheet" href=rootURI+"styles.css">` 和 KaTeX CSS，并在 `unload` 时移除；`mountSidebar` 用 `doc.createElementNS('http://www.w3.org/1999/xhtml', tag)` 构建完整 UI 并 `body.append(root)`，混用 XUL 命名空间原生控件。源码：https://github.com/kcodea516/zotero-ai-reader/blob/main/src/main.ts 、 https://github.com/kcodea516/zotero-ai-reader/blob/main/src/sidebar.ts 。

14. **reader iframe 的网络限制（medium）** `ReaderInstance._open()` 注册 `BlockingObserver` 阻断 iframe 内的 `http/https` 请求；这只说明 reader iframe 受限，**section body 位于宿主窗口**，因此第三方外链脚本/CSS 在 section 中是否同样受限未核实。源码：https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/reader.js 。

## 对本插件的建议

- **首选实现**：`Zotero.ItemPaneManager.registerSection()`，paneID 用插件专属前缀，`sidenav.orderable:false`（避免用户顺序漂移），`onItemChange` 中 `setEnabled(tabType === 'reader')`。UI 放 `onRender`（同步建骨架）＋`onAsyncRender`（异步拉数据/渲染消息），遵守官方「onRender 不可 async」约束。
- **上下文获取**：优先用 hook 的 `item.id` 作为附件 itemID、`item.parentID/parentItem` 作为文献维度 key；从选中文字弹窗触发时用 `event.reader.itemID` 与 `event.params.annotation.text`。需要聚焦面板时调用 `reader.setContextPaneOpen(true)` + `ZoteroContextPane.collapsed=false` + `details.scrollToPane(paneID)`；tab 生命周期用 `Zotero.Notifier` 观察 `tab` 事件。
- **共存**：不要改动 PDF Translate 的注册项或全局 pane 顺序；若必须保证顺序，参考 zotero-ai-reader 用 `MutationObserver` 只移动自己的节点，并在移动后重新渲染。CSS 全部使用插件前缀类名，避免全局 `#output-container` 之类泛化选择器（Zotero GPT 有这类全局样式）。
- **UI 技术**：先用原生 DOM + 插件自有 CSS（必要时 Preact，但未经本调研核实，建议做 spike 验证）；FTL 用 `<link rel="localization">` 注入，卸载时清理 `<link>/<style>`、notifier、Reader 事件与 section。
- **避免**：不要试图注册「Reader 左侧 sidebar 新 tab」——无官方接口；不要使用二手博客提到的 `ztoolkit.ReaderTabPanel.register`（见下方未核实项）。

## 矛盾与未核实

- `ztoolkit.ReaderTabPanel.register()` 出现在二手 CSDN 教程中，但在 `windingwind/zotero-plugin-toolkit` 的 `src/helpers` 文件列表中**不存在** `readerTabPanel.ts`；判断为过时/错误信息，未采用，需实际安装 toolkit 后复核。
- 右侧 context pane 的**具体默认宽度、min/max 约束、宽度持久化 pref 名**未在一手源码中核实；只确认由 `#zotero-context-pane` 的 `width` 属性与 splitter 控制。
- 独立 Reader 窗口下 `ZoteroContextPane` 是否存在、`item-details` 的 sidenav 行为与主窗口 tab 是否完全一致，**未逐项核实**；第三方实现用 `reader._window?.document || reader._iframe?.ownerDocument` 兜底，说明存在形态差异。
- iframe / Preact 在 section body 内的可用性、外链 JS/CSS 的加载策略均未做运行验证。
- 抓取的 Zotero `main` 分支可能超前于本机 10.0.8；所有源码 API 的 10.0.8 精确行为标记为「高置信但未在 10.0.8 实机验证」。
- zotero-gpt 的 `ethereal` 分支与本机 3.1.208 版本未必完全一致；关于 GPT 的结论仅代表该分支源码。
- `deepwiki.com` 页面触发 429 安全校验，未作为来源；Zotero 官方论坛帖子与 CSDN/AtomGit 博客均为二手，仅用于定位方向，未作为结论依据。

## 来源

**保留（一手）**
- `https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/pluginAPI/itemPaneManager.js` — registerSection 官方定义、hook 契约、内置 paneID 白名单。
- `https://github.com/zotero/zotero/blob/main/chrome/content/zotero/elements/itemDetails.js` — section 在 item pane/reader 中的创建、渲染、tab 切换处理。
- `https://github.com/zotero/zotero/blob/main/chrome/content/zotero/elements/itemPaneContainerBase.mjs` — `[data-pane]` 容器、`getPane`/`scrollToPane`。
- `https://github.com/zotero/zotero/blob/main/chrome/content/zotero/contextPane.js` — 右侧面板、sidenav、standard/stacked 布局、宽度控制。
- `https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/reader.js` — Reader 事件分发、iframe BlockingObserver、tab/window 差异。
- `https://github.com/windingwind/zotero-types/blob/master/types/xpcom/reader.d.ts` — Reader 事件表与 ReaderInstance API 的类型化一手记录。
- `https://github.com/windingwind/zotero-pdf-translate/blob/master/src/modules/tabpanel.ts`、`.../src/modules/reader.ts`、`.../src/hooks.ts` — 已安装参考插件的真实挂载与生命周期写法。
- `https://github.com/MuiseDestiny/zotero-gpt/blob/ethereal/src/modules/views.ts` — 浮层 DOM/CSS 注入与拖拽实现。
- `https://github.com/kcodea516/zotero-ai-reader/blob/main/src/main.ts`、`.../src/sidebar.ts` — Zotero 10 同构 AI 侧栏的真实实现、共存与清理策略（第三方，非官方）。
- `https://www.zotero.org/support/dev/zotero_7_for_developers`、`https://www.zotero.org/blog/zotero-7/` — 官方对 bootstrapped 插件与新 item pane 的说明。

**淘汰（非一手或不可核验）**
- CSDN / AtomGit / GitCode 博客（如「Zotero 7 插件开发实战」系列、`zotero-gpt 完整使用指南`）：二手转述，且含未验证的 `ReaderTabPanel.register` 说法，未作结论依据。
- `deepwiki.com`（zotero/zotero、zotero-pdf-translate、zotero-gpt 页面）：自动生成摘要且触发 429，未采用。
- Zotero 论坛 `zotero-ai-reader` 发布帖、zotero-chinese 插件开发指南：二手/社区整理，仅用于发现线索；结论已回到源码核验。
- `zotero-plugin-toolkit` npm 页面 / DeepWiki 项目结构页：未包含本 ticket 需要的 reader 面板 API，且 `ReaderTabPanel` 与文件列表矛盾，未采用。
- SourceForge / Gitee 镜像仓库：非一手镜像，未采用。