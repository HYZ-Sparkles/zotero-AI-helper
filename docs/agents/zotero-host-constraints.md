# Zotero 约束台账

插件代码读不出来、只能靠 Zotero 源码或真机证据说明的事实。它不是决策：每条都是「撞上的墙」加「绕过去的路」。每条固定五项：症状 / 证据 / 规避 / 守卫 / 版本。

- 证据以 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 同目录的 `app/omni.ja`（Zotero 自身 JS）为准，取单个文件用 `unzip -o -q <ja> <路径>`，不要整包解压。
- 本地与 CI 用同一 release 版本（见 `AGENTS.md`「实现导航」）。「版本」只写已经验证的，没验证的就写「未验证」。
- 改 `src/modules/lifecycle/readerSection.ts`、`src/modules/ui/sidebar.ts` 或 item pane section 注册前先读本表；新增条目按同一格式追加。

## Zotero 10 item pane 传父条目

- **症状**：把传入的条目当 PDF 附件用于对话归属与全文读取，会落到父条目上。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/elements/contextPane.js:311-352`，阅读器下 `itemDetails.item` 被设为 PDF 的**父条目**；`itemPaneCustomSection.js:202` 以 `setEnabled: (enabled) => (this.hidden = !enabled)` 控制自定义 section 显隐。
- **规避**：`readerSection.ts` 按 `Zotero.Reader.getByTabID(tabID).itemID` 反查真正的 PDF 附件；反查失败才接受传入条目本身（无父条目的情形）。
- **守卫**：`test/e2e/section.test.ts`、`test/unit/readerSection.test.ts`。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## Reader 上下文面板的 section 高度

- **症状**：sidenav 入口可见、侧边栏一片空白，没有任何报错。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero-platform/win/zotero.css`（压缩成 3 行，按选择器搜）：`.zotero-view-item` 是 `display: flex; flex-direction: column; overflow-y: scroll`，高度由 `.zotero-view-item-container { height: 100% }` 一链确定；`item-pane-custom-section` 只有 `display: flex; flex-direction: column`，没声明 `min-height` 与 `flex-shrink`。原生 section 的 `min-height` 为 `auto` 且 `overflow: visible`，不会被压缩；自定义 section 只要 `overflow: hidden` 或 `min-height: 0` **任一**成立，就成了唯一可压缩的 flex item，默认的 `flex-shrink: 1` 会把它压到 0px。真机：容器 clientHeight 486、scrollHeight 1787，上方原生 section 总高 1295；`height: 100%` + `min-height: 0` + `overflow: hidden` 量得 0px，加 `flex-shrink: 0` 后 486px。
- **规避**：内容给固定高度、不参与 flex 分配：`readerSection.ts` 在 `onRender` 里量 `#zotero-view-item` 的可视高减去 section header 高与 8px 余量，以 inline px 写到 `.zah-sidebar`；`base.css` 不再声明 `height: 100%` / `flex-shrink` / `min-height: 0` / `overflow: hidden`，section 的 `min-height: auto` 因此保住内容高度，上方 section 再多也不会把它压成 0px。量到的高度 ≤ 0（上下文面板折叠、容器还没有布局）时不写入，改挂一次性 `ResizeObserver`，容器有高度后写一次即断开。决策见 `docs/adr/0004-sidebar-as-scrolling-section.md`。
- **量高的时刻可能早于布局**：Zotero 启动后**第一个**阅读器 tab 渲染时 `#zotero-view-item` 的 clientHeight 是 279（祖先 `#zotero-context-pane-item-deck` 当时 320），下一个宏任务前才变成 486（deck 527）；后续阅读器 tab（包括从 library tab 打开）渲染时就已是 486。真机 10.0.10 探针实测；写成固定 px 后若不再纠正，症状是「侧边栏只有半屏」（247px）且切 tab 也不自愈。因此 `readerSection.ts#scheduleHeightRewrite` 在同步写之后用窗口作用域的 `setTimeout(…, 0)` 再量一次，值变了才重写一次；**不要**换成常驻观察器或 resize 监听（ADR 0004 明确不自适应）。上下文面板折叠后展开时 Zotero 会自己重渲染 section（`contextPane.handleCollapse`），那条路径不靠观察器也能补上高度。
- **守卫**：`test/e2e/readerPane.test.ts`（打开真实阅读器，量 section 与输入区高度）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## 插件沙箱缺失的 Web 全局

- **症状**：`new AbortController()` 抛 `ReferenceError`；`send()` 是 async 函数，抛错变成未处理的 promise rejection——「点发送完全没反应、输入草稿还在、日志里只有一行 ReferenceError」。`new ResizeObserver()` 同样抛 `ReferenceError`，在 `onRender` 里抛时 section 的其余渲染步骤整段不执行。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/xpcom/plugins.js#_loadScope`（141-156 行）：插件代码跑在 `Cu.Sandbox`，Web 全局只按 `wantGlobalProperties` 白名单注入——`atob`、`btoa`、`Blob`、`crypto`、`CSS`、`ChromeUtils`、`DOMParser`、`fetch`、`File`、`FileReader`、`TextDecoder`、`TextEncoder`、`URL`、`URLSearchParams`、`XMLHttpRequest`，再加 `Zotero`、`IOUtils`、`PathUtils`、`Services`、`Localization` 等 Zotero 对象。`AbortController` / `AbortSignal` / `ResizeObserver` 都不在其中（白名单共 15 项，逐项对过）。
- **规避**：需要时走 `utils/abort.ts#createAbortController`（从窗口作用域取构造函数）；`ResizeObserver` 走 `body.ownerDocument.defaultView.ResizeObserver`（`readerSection.ts#observePaneHeight`）；取 DOM 相关对象一律经由 `body.ownerDocument.defaultView`；新增 Web API 调用前先确认它在白名单里（`eslint.config.mjs` 对容易被顺手用上的全局报同样的错）。
- **守卫**：`test/e2e/sandbox-globals.test.ts` 在测试作用域里摘掉该全局复现。Zotero 的 mocha 作用域**有** AbortController，这个用例只能复现「缺全局」的机制。
- **版本**：本地真机日志复现；CI 同版本跑同一用例。

## section 的 paneID 被 Zotero 命名空间化

- **症状**：`[data-pane="aisidebar"]` 与 `.btn[data-pane="aisidebar"]` 永远取不到，且取不到时是静默 no-op——点划选入口的「问 AI」什么都不发生（`selectionEntry.ts` 在 `sectionBody()` 为 null 时直接 return），sidenav 也不会被激活。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/xpcom/pluginAPI/pluginAPIBase.mjs#_namespacedMainKey` 把插件注册的 `paneID` 换成 `CSS.escape("<pluginID>-<paneID>")` 写回注册表；`elements/itemDetails.js#renderCustomSections` 用它设 `item-pane-custom-section` 的 `data-pane`，`elements/itemPaneSidenav.js#addPane` 用它设 sidenav 按钮的 `data-pane`。DOM 里的值因此是 `zotero-ai-helper\@local\.invalid-aisidebar`，不是注册时写的 `aisidebar`。
- **规避**：section 元素用插件自己打的 `zah-section` class 找（`readerSection.ts#sectionHost`）；sidenav 按钮按 `registerSection` 的返回值比对（`sectionPaneKey`）。
- **守卫**：`test/e2e/header-entry.test.ts`（真实阅读器里覆盖两处）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## section header 的标题节点是 `.head .title`

- **症状**：对话列表靠点标题打开；节点取错时监听根本挂不上——「对话管理打不开」且没有任何报错。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/elements/collapsibleSection.js#init`：header 是 `.head > .title-box > .title`（加 `.summary`），另有 `.twisty` 与 `section-custom-button`，**没有** `.label` 节点。
- **规避**：`ui/sidebar.ts#headerLabel` 只取 `.head .title`。
- **守卫**：`test/e2e/header-entry.test.ts` 在真实阅读器里点 section 标题，断言对话列表 popover 出现（该用例在 `test/e2e/layout-entries.test.ts` 的加号用例里由可信鼠标点击再覆盖一次）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## section 的 no-collapse 必须给真值

- **症状**：header 上留着折叠箭头；点标题若未被插件截断、或点标题右侧空白，走 Zotero 的 `_handleClick` 把整个 section 收起来——「点标题没反应，侧边栏反而消失」。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/elements/collapsibleSection.js`：`collapsible` 取 `!this.getAttribute("no-collapse")`（110-112 行），空字符串是假值；`no-collapse` 在 `observedAttributes` 里（136-138 行），`attributeChangedCallback` 同步调 `render()`（140-147 行），`render()` 末尾同步写 `twisty.hidden = … || !this.collapsible`（497 行）——属性一改箭头立刻重绘，不需要插件碰 `.twisty`。XUL 的 `hidden` 只认 `"true"`（同目录 Gecko `omni.ja` 的 `chrome/toolkit/content/global/xul.css:25` `[hidden="true"]`）：`setAttribute("hidden", "")` 不隐藏，还会覆盖 `render()` 写好的 `"true"`，箭头在那一刻重新可见，要等下一次 `render()` 才收回。
- **规避**：`readerSection.ts#applyNoCollapse` 只写 `no-collapse="true"`（Zotero 自带的 `section.collapsible = false` 等价，写的是 `"false"`），不要手动给 `.twisty` 打 `hidden`。
- **守卫**：`test/e2e/header-entry.test.ts` 断言挂载后 `twisty.hidden === true`，并在真实 section 上复跑 `applyNoCollapse` 后同步断言箭头仍隐藏——手动打 `hidden` 的写法会在这一步立刻复现。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## 可信输入事件与系统剪贴板

- **症状**：合成事件走不进真实输入路径——`new Event("paste")` 的 `clipboardData` 是 null；`windowUtils.sendKeyEvent` 一调就抛「不是函数」；只发一个带 `ctrlKey: true` 的 `v`，输入框里出现字面量「v」（修饰键没生效）；想把图片写进系统剪贴板再粘，写进去的剪贴板被清空。
- **证据**（Windows 11 + 10.0.10 / Gecko 140 实测）：`win.windowUtils.sendKeyEvent` 的 `typeof` 为 `undefined`；`nsITextInputProcessor` 派发 Ctrl+V 必须先单独 `keydown` / `keyup` 一次 `Control`，否则 TIP 只看到一次普通 `v`；`new ClipboardEvent("paste", { clipboardData })` 的 init 被忽略——`event.clipboardData !== dt`、`files` 恒为 `[]`、`types` 为 `[]`（主窗口、测试页、内容 iframe 三处一致）；`navigator.clipboard.writeText` / `readText` 可写可读，但 `ClipboardItem({ "image/png" })` 的 promise resolve 而剪贴板被清空（`hasDataMatchingFlavors(["image/png"]) === false`、`read()` 返回 `[]`），`nsIClipboard.setData` 的 imgIContainer / 字符串流 / `application/x-moz-file` 路由同样写不进，同一个 transferable 同时带 text 与 png 时只留下文本 flavor。另有一条影响几何用例的事实：主窗口是 chrome 文档，`windowUtils.sendWheelEvent` 派发的滚轮在这里**不跨滚动容器链式滚动**（同一结构放进内容 iframe 才会链式滚），所以「外层不跟着滚」在本环境由 Gecko 侧保证，CSS 变异造不出红。
- **规避**：文字走 `navigator.clipboard.writeText()` 写真系统剪贴板 + `nsITextInputProcessor` 派发可信 Ctrl+V，由平台自己发出 trusted `paste`；图片没有可用路由，走真 `ClipboardEvent` + 真 `DataTransfer`，只把 `clipboardData` 用 `Object.defineProperty` 绑到那个真 `DataTransfer` 上；滚轮用 `windowUtils.sendWheelEvent`。
- **守卫**：`test/e2e/inputEvents.test.ts`（`S2-8.1 真实剪贴板与粘贴`、`S2-8.6 输入法组合序列`）。
- **版本**：Windows 11 + 10.0.10 / Gecko 140 实测；CI（windows-latest）同版本跑同一用例。

## 平滑滚动与 reduced-motion

- **症状**：本地与 CI 对同一条「回到最新」用例给出不同的帧序列；CI 上即使把 `ui.prefersReducedMotion` 强制成 2（无偏好），点一下也第一帧就到到底。
- **证据**（windows-latest 与本地同为 10.0.10）：`ui.prefersReducedMotion` 的 0 / 1 / 2 分别对应「跟随系统」/「强制 reduce」/「强制无偏好」，但**是否真的做平滑动画**由平台另判——CI runner 关掉了系统动画，Gecko 直接跳到目标位置；本地开着系统动画才有中间帧。另：CI runner 的系统设置本身就是 reduce，所以拿「系统默认值」当基线在 CI 上必红。
- **规避**：`test/e2e/inputEvents.test.ts` 的 reduced-motion 用例显式写 `ui.prefersReducedMotion=2` 建基线、`=1` 验证，结束时还原原值；平滑性只锁「向平台请求了什么」（记录 `scrollTo` 的参数为 `{ top: scrollHeight, behavior: "smooth" }`）与「reduce 下第一帧就到到底」、过渡时长归零，不锁帧序列。
- **守卫**：`test/e2e/inputEvents.test.ts` 的 `S2-9.5` 用例（改 `behavior` 为 `auto` 立刻红）。
- **版本**：本地（开系统动画）与 CI（关系统动画）都跑同一用例，两侧断言一致。

## Reader 内层 pdfDocument

- **症状**：携带全文永远打不开，只提示「扫描版 PDF 没有可提取的文字」；`readerPdfDocument` 返回 null，或取到文档但页文本恒为空。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/xpcom/reader.js:2635` 自己也是经 `_internalReader._primaryView._iframeWindow.PDFViewerApplication` 取 pdf.js 视图——PDF.js 跑在阅读器 app 的 `#primary-view` 嵌套 iframe 里，`reader._iframeWindow`（`reader.html`）上没有 `PDFViewerApplication`。`resource/reader/pdf/web/viewer.mjs:19988` 把它写成窗口上的普通 expando；`getPage()` 返回的页对象跨 compartment 回来时带 Xray 包装，原型上的 `getTextContent` 在包装上不可见（真机：`page.getTextContent === undefined`、`page.wrappedJSObject.getTextContent` 是函数），`getPageText` 的 `catch` 把 `TypeError` 静默吞掉。另有一条时序坑：阅读器刚打开、`webviewerloaded` 还没触发时 `PDFViewerApplication` 也是 undefined，症状相同。
- **规避**：`fullTextCache.ts#pdfDocumentOfReader` 先取 `_iframeWindow`，再取 `_internalReader._primaryView._iframeWindow`；页对象用 `wrappedJSObject` 解包，由同一函数包一层 `getTextContent`（`pageText.ts` / `extractFullText` / 缓存 / 开关零改动）。两个入口都委托它：`readerPdfDocument(win)` 从主窗口当前阅读器 tab 拿 reader 再转交，划选入口 `selectionEntry.ts` 直接传自己手里的 reader。首分支（`_iframeWindow`）是 Zotero API 的回退路径，当前版本走 `_primaryView`。
- **守卫**：`test/e2e/fulltextReader.test.ts`（真实阅读器上三条：标记句回答、页文本提取计数、纯图片页拒绝）与 `test/e2e/selectionChain.test.ts`（划选复用同一实现：annotation 的页码与矩形都从内层 `pdfDocument` 的页文本项里取）。
- **版本**：本地与 CI 同版本（10.0.10）复现。
