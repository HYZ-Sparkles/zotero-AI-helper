# Zotero 约束台账

插件代码读不出来、只能靠 Zotero 源码或真机证据说明的事实。它不是决策：每条都是「撞上的墙」加「绕过去的路」。每条固定五项：症状 / 证据 / 规避 / 守卫 / 版本。

- 证据以 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 同目录的 `app/omni.ja`（Zotero 自身 JS）为准，取单个文件用 `unzip -o -q <ja> <路径>`，不要整包解压。
- 本地用最新 10.x，CI 取最新 release 并断言主版本为 10（见 `AGENTS.md`「实现导航」）。「版本」只写已经验证的，没验证的就写「未验证」。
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
- **规避**：内容给固定高度、不参与 flex 分配：`readerSection.ts` 在 `onRender` 里量 `#zotero-view-item` 的可视高减去 section header 高与 8px 余量，以 inline px 写到 `.zah-sidebar`；`base.css` 不再声明 `height: 100%` / `flex-shrink` / `min-height: 0` / `overflow: hidden`，section 的 `min-height: auto` 因此保住内容高度，上方 section 再多也不会把它压成 0px。量到的高度 ≤ 0（上下文面板折叠、容器还没有布局）时不写入，改挂一次性 `ResizeObserver`，容器有高度后写一次即断开。`base.css` 用 `collapsible-section:has(.zah-sidebar)` 收掉 section 的 `padding-block`：锚在插件自己的根元素上，因为 `data-pane` 是命名空间化后的值（含 `@` 与 `.`）；`:has` 在 Gecko 140 的 chrome 文档里生效，由 e2e 断言 header 贴住 section 顶边。决策见 `docs/adr/0004-sidebar-as-scrolling-section.md`。
- **守卫**：`test/e2e/readerPane.test.ts`（打开真实阅读器，量 section 与输入区高度）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## 自定义 section 的宽度被内容撑开

- **症状**：回答里出现列数很多的长表格后，侧边栏连同输入区整体比上下文面板宽，右侧被裁掉、也滚不到；拖动上下文面板的宽度后恢复，直到下一次宽内容出现。
- **证据**：真机量测（10.0.10 + 真 PDF 阅读器，上下文面板内宽 320）：表格单元格是 `white-space: nowrap`，整表最小内容宽度 767px，这条最小内容宽度经 `.zah-md-scroll` → `.zah-answer-body` → `.zah-thread` → `.zah-sidebar` → `[data-type="body"]` → `collapsible-section` → `item-pane-custom-section` 一路作为最小内容宽度上抛，把 Zotero 的 `hbox#zotero-view-item-container`（行向 flex，`min-width: auto` ⇒ 自动最小尺寸就是内容最小宽度）顶到 783px，`#zotero-view-item` 与 section 随之跨轴拉伸到 783 / 767；`item-details` 因为显式 `min-width: 320px` 不跟着长，整条链就裁在上下文面板右缘。`overflow-x: hidden/auto` 与 `min-width: 0` 都不改变最小内容宽度的上抛——实测给 section 补 `min-width: 0`、`max-width: 100%` 或给 `.zah-answer-body` 补 `width: 100%` 都无效。
- **规避**：`item-pane-custom-section:has(.zah-sidebar)` 加 `contain: inline-size`（`addon/content/sidebar/base.css`）：inline 轴尺寸不再取决于内容，宽度只由 Zotero 的跨轴拉伸决定，宽表格的滚动落回 `.zah-md-scroll` 自己（上下文面板内宽 320 时 clientWidth 272 / scrollWidth 767）。锚在插件自己的根元素上，与同文件收 `padding-block` 的规则同一套选择器：section 上没有插件自己的 class。
- **守卫**：`test/e2e/sidebar-width.test.ts`（真阅读器、上下文面板内宽 320 与 372 两档、真流式宽表：section / `.zah-sidebar` / `.zah-composer` 右侧不越界、`.zah-thread` 无横向溢出、`.zah-md-scroll` 出现内部横向滚动）。
- **版本**：本地与 CI 同版本（10.0.10）复现；`master` 上量到同一组数字，属既有缺陷，不是某次改动引入。

## 第一个阅读器 tab 的量高早于上下文面板布局

- **症状**：侧边栏只有半屏（247px），切 tab 也不自愈。
- **证据**：10.0.10 真机探针：Zotero 启动后**第一个**阅读器 tab 渲染时 `#zotero-view-item` 的 clientHeight 是 279（祖先 `#zotero-context-pane-item-deck` 当时 320），下一个宏任务前才变成 486（deck 527）；后续阅读器 tab（包括从 library tab 打开）渲染时就已是 486。
- **规避**：`readerSection.ts#scheduleHeightRewrite` 在同步写之后用窗口作用域的 `setTimeout(…, 0)` 再量一次，值变了才重写一次；**不要**换成常驻观察器或 resize 监听（ADR 0004 明确不自适应）。上下文面板折叠后展开时 Zotero 会自己重渲染 section（`contextPane.handleCollapse`），那条路径不靠观察器也能补上高度。决策见 `docs/adr/0004-sidebar-as-scrolling-section.md`。
- **守卫**：全量跑时**未锁住**——套件里在它之前已有阅读器 tab，首次量测不再早于布局，去掉 `scheduleHeightRewrite` 仍绿；只有把 `test/e2e/readerPane.test.ts` 的几何用例单独跑（此时它是整个进程里第一个阅读器）时才会红，失败信息是 `sidebar.height 247 / expected 454`。
- **版本**：本地 10.0.10 真机实测；CI 未复现（同一位置首次量测已晚于布局）。

## 插件沙箱缺失的 Web 全局

- **症状**：`new AbortController()` 抛 `ReferenceError`；`send()` 是 async 函数，抛错变成未处理的 promise rejection——「点发送完全没反应、输入草稿还在、日志里只有一行 ReferenceError」。`new ResizeObserver()` 同样抛 `ReferenceError`，在 `onRender` 里抛时 section 的其余渲染步骤整段不执行。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/xpcom/plugins.js#_loadScope`（141-156 行）：插件代码跑在 `Cu.Sandbox`，Web 全局只按 `wantGlobalProperties` 白名单注入——`atob`、`btoa`、`Blob`、`crypto`、`CSS`、`ChromeUtils`、`DOMParser`、`fetch`、`File`、`FileReader`、`TextDecoder`、`TextEncoder`、`URL`、`URLSearchParams`、`XMLHttpRequest`，再加 `Zotero`、`IOUtils`、`PathUtils`、`Services`、`Localization` 等 Zotero 对象。`AbortController` / `AbortSignal` / `ResizeObserver` 都不在其中（白名单共 15 项，逐项对过）。
- **规避**：需要时走 `utils/abort.ts#createAbortController`（从窗口作用域取构造函数）；`ResizeObserver` 走 `body.ownerDocument.defaultView.ResizeObserver`（`readerSection.ts#observePaneHeight`）；取 DOM 相关对象一律经由 `body.ownerDocument.defaultView`；新增 Web API 调用前先确认它在白名单里（`eslint.config.mjs` 对容易被顺手用上的全局报同样的错）。
- **守卫**：`test/e2e/sandbox-globals.test.ts` 在测试作用域里摘掉该全局复现。Zotero 的 mocha 作用域**有** AbortController，这个用例只能复现「缺全局」的机制。
- **版本**：本地真机日志复现；CI 同版本跑同一用例。

## section 的 paneID 被 Zotero 命名空间化

- **症状**：`[data-pane="aisidebar"]` 与 `.btn[data-pane="aisidebar"]` 永远取不到，且取不到时是静默 no-op——点划选入口的「问 AI」什么都不发生（`selectionEntry.ts` 在 `sectionBody()` 为 null 时直接 return），sidenav 也不会被激活。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/xpcom/pluginAPI/pluginAPIBase.mjs#_namespacedMainKey` 把插件注册的 `paneID` 换成 `CSS.escape("<pluginID>-<paneID>")` 写回注册表；`elements/itemDetails.js#renderCustomSections` 用它设 `item-pane-custom-section` 的 `data-pane`，`elements/itemPaneSidenav.js#addPane` 用它设 sidenav 按钮的 `data-pane`。DOM 里的值因此是 `zotero-ai-helper\@local\.invalid-aisidebar`，不是注册时写的 `aisidebar`。
- **规避**：section 元素与 sidenav 按钮都按 `registerSection` 返回的 key 比对 `data-pane`（`readerSection.ts#sectionHost` / `sectionPaneKey`）；不拼 paneID，也不靠插件自己打的标记 class。
- **守卫**：`test/e2e/header-entry.test.ts`（真实阅读器里覆盖两处）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## section header 的标题节点是 `.head .title`

- **症状**：对话列表靠点标题打开；节点取错时监听根本挂不上——「对话管理打不开」且没有任何报错。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/elements/collapsibleSection.js#init`：header 是 `.head > .title-box > .title`（加 `.summary`），另有 `.twisty` 与 `section-custom-button`，**没有** `.label` 节点。
- **规避**：`ui/sidebar.ts#headerLabel` 只取 `.head .title`。
- **守卫**：`test/e2e/header-entry.test.ts` 在真实阅读器里点 section 标题，断言对话列表 popover 出现（该用例在 `test/e2e/layout-entries.test.ts` 的加号用例里由可信鼠标点击再覆盖一次）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## 折叠交还 Zotero

- **症状**：点标题本想打开对话列表，侧边栏反而被收起来（折叠状态下点标题则被展开）；或者插件想关掉折叠，twisty 还在，用户点了什么也不发生。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/elements/collapsibleSection.js`：折叠的点击监听挂在 `.head` 上（`_handleClick` 403-407 行，`this.open = !this.open`），`.twisty` 只是 `.head` 里的一个 `toolbarbutton`，点它靠冒泡走同一个监听，插件不需要也不应该自己处理 twisty；`collapsible` 取 `!this.getAttribute("no-collapse")`（110-112 行），`no-collapse` 在 `observedAttributes` 里（136-138 行），属性一改同步 `render()`，`render()` 末尾写 `twisty.hidden = … || !this.collapsible`（497 行）。开合状态存在 pref `panes.<命名空间化 paneID>.open` 里（`_saveOpenState` 364 行 / `_restoreOpenState` 369-377 行，203 行用 `registerObserver` 监听同一个 pref）：**按 section 记、不按条目**，所以切条目后折叠状态保持，插件不需要也不应该自己存。XUL 的 `hidden` 只认 `"true"`（同目录 Gecko `omni.ja` 的 `chrome/toolkit/content/global/xul.css:25` `[hidden="true"]`）：`setAttribute("hidden", "")` 不隐藏，还会覆盖 `render()` 写好的 `"true"`，要等下一次 `render()` 才收回。
- **规避**：插件不写 `no-collapse`、不强制 `open`、不碰 `.twisty`，决策见 `docs/adr/0004-sidebar-as-scrolling-section.md`。标题是**对话列表**入口，`ui/sidebar.ts#onHeaderClick` 在 `.title` 上 `stopPropagation()`，事件到不了 `.head` 的折叠监听；twisty 的点击照常冒泡到 `.head`，由 Zotero 开合。要**展开**它也走同一个监听（`selectionEntry#expandSection` 点 `.head`，先看 `open` 属性，已展开就不动），因此开合状态始终只有 Zotero 一份。
- **守卫**：`test/e2e/header-entry.test.ts` 断言 `no-collapse` 未被写、twisty 可见；`test/e2e/readerPane.test.ts` 真点击 twisty 断言折叠后只剩 header、再展开回到原高度，点标题后折叠状态不变，切条目后折叠状态保持；`test/e2e/selectionChain.test.ts` 的 `S2-9.7` 断言折叠状态下点「问 AI」后 section 真的展开（内容区不被 `max-height` 裁着）。
- **版本**：本地与 CI 同版本复现（`test:e2e` 跑同一用例）。

## 上下文面板展开后条目面板还会重排

- **症状**：折叠状态下点「问 AI」，section 展开了、也滚进了视野，但整块差十几 px 没到条目面板顶边、底部露出缺口（实测 section 底边 615 超出条目面板底边 600），输入区下沿被裁掉。
- **证据**（Windows 11 + 10.0.10 实测）：`elements/contextPane.js#handleCollapse` 在上下文面板展开时调 `itemContext.render()`，整列 section 重渲染；上方原生 section 里有异步渲染的行，落地比这一帧晚——实测 `attachments-box` 从 35 长到 56（+21px，点击后 10–40ms）。Zotero 的 `scrollToPane`（`elements/itemPaneContainerBase.mjs:210`）在点击那一刻就算 `_makeSpaceForPane` 与 `scrollIntoView`，用的是重排前的布局，于是 section 落位差 21px；同文件的 `_beforeScrollToPane` / `_afterScrollToPane`（203 / 208 行）在本版本没有实现者，不会补滚。
- **规避**：`selectionEntry#keepSectionAligned` 在点击后按帧盯条目面板滚动容器 `#zotero-view-item` 的布局指纹（section 上下边 + `scrollTop` + `scrollHeight`），连续两帧不变后若 section 没有整个落在可视区里就 `scrollIntoView({ block: "start" })` 补一次；已经整个在可视区里就什么都不做（展开状态下点「问 AI」不能抖）。只盯 45 帧，之后不再干预用户的滚动；窗口期内用户自己滚了条目面板（`wheel` / `pointerdown` / `keydown` / `touchstart`）就立即取消，不把视图拽回去。
- **守卫**：`test/e2e/selectionChain.test.ts` 的 `S2-9.7` 断言折叠状态点「问 AI」后 section 顶边贴条目面板顶边、底边不出可视区、下方余量 ≤ 8px、侧边栏高 = 条目面板可视高 − header − 8；`S2-9.8` 断言已展开时点「问 AI」`scrollTop` 不变且条目面板一次 `scroll` 事件都没有。去掉 `keepSectionAligned` 后 `S2-9.7` 三次跑红两次，失败信息正是 section 135..615 / 条目面板 114..600。
- **版本**：本地 10.0.10 实测；CI 同版本跑同一用例。

## 可信输入事件与系统剪贴板

- **症状**：合成事件走不进真实输入路径——`new Event("paste")` 的 `clipboardData` 是 null；`windowUtils.sendKeyEvent` 一调就抛「不是函数」；只发一个带 `ctrlKey: true` 的 `v`，输入框里出现字面量「v」（修饰键没生效）；想把图片写进系统剪贴板再粘，写进去的剪贴板被清空。
- **证据**（Windows 11 + 10.0.10 / Gecko 140 实测）：`win.windowUtils.sendKeyEvent` 的 `typeof` 为 `undefined`；`nsITextInputProcessor` 派发 Ctrl+V 必须先单独 `keydown` / `keyup` 一次 `Control`，否则 TIP 只看到一次普通 `v`；`new ClipboardEvent("paste", { clipboardData })` 的 init 被忽略——`event.clipboardData !== dt`、`files` 恒为 `[]`、`types` 为 `[]`（主窗口、测试页、内容 iframe 三处一致）；`navigator.clipboard.writeText` / `readText` 可写可读，但 `ClipboardItem({ "image/png" })` 的 promise resolve 而剪贴板被清空（`hasDataMatchingFlavors(["image/png"]) === false`、`read()` 返回 `[]`），`nsIClipboard.setData` 的 imgIContainer / 字符串流 / `application/x-moz-file` 路由同样写不进，同一个 transferable 同时带 text 与 png 时只留下文本 flavor。另有一条影响几何用例的事实：主窗口是 chrome 文档，`windowUtils.sendWheelEvent` 派发的滚轮在这里**不跨滚动容器链式滚动**（同一结构放进内容 iframe 才会链式滚），所以「外层不跟着滚」在本环境由 Gecko 侧保证，CSS 变异造不出红。
- **规避**：文字走 `navigator.clipboard.writeText()` 写真系统剪贴板 + `nsITextInputProcessor` 派发可信 Ctrl+V，由平台自己发出 trusted `paste`；图片没有可用路由，走真 `ClipboardEvent` + 真 `DataTransfer`，只把 `clipboardData` 用 `Object.defineProperty` 绑到那个真 `DataTransfer` 上；滚轮用 `windowUtils.sendWheelEvent`。
- **守卫**：`test/e2e/inputEvents.test.ts`（`S2-8.1 真实剪贴板与粘贴`、`S2-8.6 输入法组合序列`）。
- **版本**：Windows 11 + 10.0.10 / Gecko 140 实测；CI（windows-latest）同版本跑同一用例。

## 平滑滚动与 reduced-motion

- **症状**：本地与 CI 对同一条「回到最新」用例给出不同的帧序列；CI 上即使把 `ui.prefersReducedMotion` 强制成 2（无偏好），点一下也第一帧就到到底。
- **证据**（windows-latest 与本地同为 10.0.10）：`ui.prefersReducedMotion` 的 0 / 1 / 2 分别对应「跟随系统」/「强制 reduce」/「强制无偏好」，但**是否真的做平滑动画**由平台另判——CI runner 关掉了系统动画，Gecko 直接跳到目标位置；本地开着系统动画才有中间帧。另：CI runner 的系统设置本身就是 reduce，所以拿「系统默认值」当基线在 CI 上必红。还有一条时序坑：写 pref 之后 `matchMedia(...).matches` 与 `getComputedStyle` 拿到的 `--zah-dur-fast` / `transition-duration` **不在同一个刷新 tick 翻转**，媒体查询先翻（实测 13–21ms；事件循环被 120ms 长任务占住时 145–155ms），样式重算要等下一次刷新（默认帧率下同 tick 内跟上，差 0.03–0.5ms；把 `layout.frame_rate` 降到 1 后复现出 matchMedia 已在 30.8ms 翻而 `--zah-dur-fast` 仍是 120ms、`transition-duration` 仍是 `0.12s, 0.12s`，同一帧率下计算值直到 671–1022ms 的刷新才翻）。这中间读计算值救不回来——读只 flush **已挂起**的重算（`offsetHeight` + `getBoundingClientRect` + 重读仍为旧值），CI 上那次偶发红就是 matchMedia 翻了而样式重算还没到，窗口超过了用例的 20ms 轮询间隔。
- **规避**：`test/e2e/inputEvents.test.ts` 的 reduced-motion 用例显式写 `ui.prefersReducedMotion=2` 建基线、`=1` 验证，结束时还原原值；平滑性只锁「向平台请求了什么」（记录 `scrollTo` 的参数为 `{ top: scrollHeight, behavior: "smooth" }`）与「reduce 下第一帧就到到底」、过渡时长归零，不锁帧序列。断言过渡时长前先轮询到计算值真的翻到目标状态（`waitForDurations`），不只等 `matchMedia`。
- **守卫**：`test/e2e/inputEvents.test.ts` 的 `S2-9.5` 用例（改 `behavior` 为 `auto` 立刻红）。
- **版本**：本地（开系统动画）与 CI（关系统动画）都跑同一用例，两侧断言一致。

## Reader 内层 pdfDocument

- **症状**：携带全文永远打不开，只提示「扫描版 PDF 没有可提取的文字」；`readerPdfDocument` 返回 null，或取到文档但页文本恒为空。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero/xpcom/reader.js:2635` 自己也是经 `_internalReader._primaryView._iframeWindow.PDFViewerApplication` 取 pdf.js 视图——PDF.js 跑在阅读器 app 的 `#primary-view` 嵌套 iframe 里，`reader._iframeWindow`（`reader.html`）上没有 `PDFViewerApplication`。`resource/reader/pdf/web/viewer.mjs:19988` 把它写成窗口上的普通 expando；`getPage()` 返回的页对象跨 compartment 回来时带 Xray 包装，原型上的 `getTextContent` 在包装上不可见（真机：`page.getTextContent === undefined`、`page.wrappedJSObject.getTextContent` 是函数），`getPageText` 的 `catch` 把 `TypeError` 静默吞掉。另有一条时序坑：阅读器刚打开、`webviewerloaded` 还没触发时 `PDFViewerApplication` 也是 undefined，症状相同。
- **规避**：`fullTextCache.ts#pdfDocumentOfReader` 先取 `_iframeWindow`，再取 `_internalReader._primaryView._iframeWindow`；页对象用 `wrappedJSObject` 解包，由同一函数包一层 `getTextContent`（`pageText.ts` / `extractFullText` / 缓存 / 开关零改动）。两个入口都委托它：`readerPdfDocument(win)` 从主窗口当前阅读器 tab 拿 reader 再转交，划选入口 `selectionEntry.ts` 直接传自己手里的 reader。首分支（`_iframeWindow`）是 Zotero API 的回退路径，当前版本走 `_primaryView`。
- **守卫**：`test/e2e/fulltextReader.test.ts`（真实阅读器上三条：标记句回答、页文本提取计数、纯图片页拒绝）与 `test/e2e/selectionChain.test.ts`（划选复用同一实现：annotation 的页码与矩形都从内层 `pdfDocument` 的页文本项里取）。
- **版本**：本地与 CI 同版本（10.0.10）复现。

## Zotero 主窗口的 button 高度

- **症状**：回答块顶部的材料条（`.zah-materials-toggle` 是 `<button>`）折叠态比同款思考过程条高出一截，两条并排时上沿对不齐。
- **证据**：10.0.10 `app/omni.ja` `chrome/content/zotero-platform/win/zotero.css`（压缩成 2 行，规则在第 1 行内，按选择器搜）：`:is(button:where(:not(.btn,[type=checkbox],[type=radio])),input:where([type=button],[type=submit])){height:28px;…;padding:4px 11px 6px 11px}`——主窗口文档里所有普通 `<button>` 一律 28px 高。侧边栏样式表由 `ui/sidebar.ts#ensureSidebarStyles` 挂到 `body.ownerDocument.documentElement`，和 Zotero 自己的规则同一个 chrome 文档，`<button>` 直接吃到它。`unix` 变体没有这条规则（macOS / Linux 未验证）。
- **规避**：`.zah-materials-toggle` 显式写 `height: auto`（`addon/content/sidebar/thread.css`）；思考过程条的标签是 `<div role="button">`，不吃这条规则。
- **守卫**：`test/e2e/reasoning.test.ts`「折叠态的思考过程条与选中文字条是同一个盒子」断言两条折叠条的高度差 ≤ 0.6px（同一条用例另断言折叠高 ≤ 28px）——去掉 `height: auto` 后按钮取 28px、再加上下内距与边框共 38px，与思考过程条的 26.8px 差 11.2px，立刻红。
- **版本**：本地与 CI 同版本（10.0.10）复现（`test:e2e` 跑同一用例）。

## 强制深色模式

- **症状**：本地与 CI 的系统主题都是浅色，主窗口（含探针文档）的 `prefers-color-scheme` 不翻转，深色媒体查询下的计算值测不到。
- **证据**：10.0.10 真机实测：pref `browser.theme.toolbar-theme` 写 `0` 立刻把 `matchMedia("(prefers-color-scheme: dark)")` 翻到 dark、写 `1` 翻回 light（`2` = auto），主窗口与内容 iframe 都翻转；`layout.css.prefers-color-scheme.content-override` 同样写法实测无效。
- **规避**：`test/e2e/probe.ts#setColorScheme` 写 `browser.theme.toolbar-theme`，轮询到可观察的计算值翻到目标状态才返回；收尾还原原 pref 并轮询回原值。
- **守卫**：`test/e2e/themeTokens.test.ts`（浅色与深色两档的 token 计算值）。
- **版本**：本地 10.0.11 实测；CI 同版本跑同一用例。
