# ADR 0001：MVP 实现决策

记录 spec 已定、但代码本身读不出来的取舍。行内注释只留指向本文件的指针。

## 状态

已采纳（MVP）

## 决策

### 图片阈值写死，不设偏好项

长边 2048px、缩放后超 2 MB 转 JPEG 0.9、最终超 5 MB 拒绝、每条提问最多 8 张，全部写在 `images/process.ts` 的常量里；GIF 只取首帧转 PNG，BMP / TIFF / HEIC 直接拒绝。

理由：请求大小与失败模式必须可预测，多一个偏好项就多一种线上无法复现的配置。

### 一份附件只有一版全文

全文按内容 hash 缓存在对话文档里；PDF 被原地替换不在 MVP 内检测，也不刷新缓存。因此 `conversationFullText` 优先用最近一次携带全文的提问记录的 hash，从未提问过时只在文档里恰好存在一份全文时才取用，避免多版全文互相污染。

### SSE 解析按字节流而非按网络 chunk

解析器累积增量 UTF-8 解码结果，因此多字节字符、JSON、`data:` 行与事件边界可以在任意字节位置被切断，并兼容 CRLF、空行分帧、`:` 注释 / keep-alive、多行 data 与 `data: [DONE]`。一个网络 chunk 从不被当作一个完整事件。

### 附件身份只用附件 key

对话按 PDF 附件的 key 归属并落盘到同名文件；库 ID、文献标题与附件路径只作冗余字段，用于按 key 反查附件与调试，不参与归属判断。附件移动或重命名不切断历史，删除后重新创建的附件是一条新附件。

### Zotero 10 item pane 传父条目

外部约束（Zotero 10.0.8 `omni.ja`）：`chrome/content/zotero/elements/contextPane.js:311-352` 在 Reader tab 下把 `itemDetails.item` 设为 PDF 的**父条目**而非附件本身；`itemPaneCustomSection.js:202` 以 `setEnabled: (enabled) => this.hidden = !enabled` 控制自定义 section 的显隐。宿主源码不在本仓库，这一行为无法从插件代码推断，只能靠证据说明。

因此条目面板传入的条目不能直接当作 PDF 附件用于会话归属与全文读取，否则会落到父条目上。本轮修复按 `Zotero.Reader.getByTabID(tabID)` 取 `reader.itemID` 反查真正的 PDF 附件；反查失败时才回退接受传入条目已是附件（无父条目的情形）。相关行内注释只指向本节，不重复解释。

### Reader 上下文面板的 section 高度

外部约束（Zotero 10.0.8 `omni.ja`）：Reader 的上下文面板把全部 section 纵向叠放在 `.zotero-view-item`（`display: flex; flex-direction: column; overflow-y: scroll`，高度确定）里，由 sidenav 滚动定位；原生 section 的 `min-height` 为 `auto`，不会被压缩。自定义 section 一旦同时声明 `overflow: hidden` 与 `min-height: 0`，就成了唯一可压缩的 flex item：只要上方原生 section 的总高超过面板（信息区通常就已超过），默认的 `flex-shrink: 1` 会把它压到 0px，已渲染的面板被整体裁掉，表现为「sidenav 入口可见、面板一片空白」。

因此 `.zah-section` 显式 `flex-shrink: 0` 并保留 `height: 100%`：section 始终等于一屏可视高度，线程在内部滚动，不随上方 section 的多少变化。`test/zotero/readerPane.test.ts` 打开真实 Reader tab 复现这一布局并量 section 与输入区的高度。

### 插件沙箱缺失的 Web 全局

外部约束（Zotero 10.0.8 `omni.ja` 的 `chrome/content/zotero/xpcom/plugins.js#_loadScope`）：插件代码跑在一个 `Cu.Sandbox` 里，Web 全局只按 `wantGlobalProperties` 白名单注入——`atob`、`btoa`、`Blob`、`crypto`、`CSS`、`ChromeUtils`、`DOMParser`、`fetch`、`File`、`FileReader`、`TextDecoder`、`TextEncoder`、`URL`、`URLSearchParams`、`XMLHttpRequest`，再加上 `Zotero`、`IOUtils`、`PathUtils`、`Services`、`Localization` 等宿主对象。`AbortController` / `AbortSignal` 不在白名单里，直接 `new AbortController()` 会抛 `ReferenceError`；而 `send()` 是 async 函数，这个抛错变成未处理的 promise rejection，表现为「点发送完全没反应、草稿还在、日志里只有一行 ReferenceError」。

因此需要 AbortController 时走 `utils/abort.ts#createAbortController`，从窗口作用域取构造函数（窗口一定有）。同类风险对任何未列入白名单的 Web 全局都成立：新增 Web API 调用前先确认它在白名单里，取 DOM 相关对象一律经由 `body.ownerDocument.defaultView`。Seam 2a 的测试跑在宿主自己的 mocha 作用域里，那个作用域**有** AbortController，所以这个缺陷只有真机日志能暴露；`test/zotero/sandbox-globals.test.ts` 通过在测试作用域里摘掉该全局复现。

### 面板挂载按 body 串行

宿主可能在短时间内连续触发同一个 section 的 `onRender`（打开 Reader tab、切换条目、sidenav 定位都会触发）。两次 `mountPanel` 共用模板里的 `[data-zah="thread"]` / `[data-zah="composer"]` 容器：并发挂载会各自 `replaceChildren()` 再各自追加，留下两份输入区；更糟的是 `readerSection` 的代次守卫会在旧挂载晚到时就地 `dispose()`，而 `dispose()` 清的是共享容器，于是把**已挂载的新面板**一起清空——表现为「点开侧边栏一片空白」，且没有任何报错。

因此 `ui/panel.ts` 对同一 body 的挂载排队执行（`mountQueues`），并给每次挂载一个 `mountId` 写进容器的 `data-zah-mount`：`dispose()` 只在自己仍是容器当前主人时才清空 DOM。`test/zotero/panel-mount-race.test.ts` 并发挂载两次后断言只留一份输入区、卸载旧 handle 不影响当前面板。

### section 的 paneID 被宿主命名空间化

外部约束（Zotero 10.0.8 `omni.ja`）：`chrome/content/zotero/xpcom/pluginAPI/pluginAPIBase.mjs#_namespacedMainKey` 把插件注册的 `paneID` 换成 `CSS.escape("<pluginID>-<paneID>")` 写回注册表；`elements/itemDetails.js#renderCustomSections` 用它设 `item-pane-custom-section` 的 `data-pane`，`elements/itemPaneSidenav.js#addPane` 用它设 sidenav 按钮的 `data-pane`。DOM 里的值因此是 `zotero-ai-helper\@local\.invalid-aipanel`，不是注册时写的 `aipanel`。

所以从 DOM 找本插件的 section / sidenav 按钮不能用固定选择器：`[data-pane="aipanel"]` 与 `.btn[data-pane="aipanel"]` 永远取不到，且取不到时是静默 no-op——点划选弹窗的「问 AI」什么都不发生（`selectionPopup.ts` 在 `sectionBody()` 为 null 时直接 return），sidenav 也不会被激活。section 宿主改用插件自己打的 `zah-section` class 找（`readerSection.ts#sectionHost`），sidenav 按钮按 `registerSection` 的返回值比对（`sectionPaneKey`）。`test/zotero/header-entry.test.ts` 在真实 Reader tab 里覆盖这两处。

### section header 的标题节点是 `.head .title`

外部约束（Zotero 10.0.8 `omni.ja` 的 `elements/collapsibleSection.js#init`）：header 是 `.head > .title-box > .title`（加 `.summary`），另有 `.twisty` 与 `section-custom-button`，**没有** `.label` 节点。对话列表靠点标题打开，`ui/panel.ts#headerLabel` 因此取 `.head .title`（`.head .label` 只作旧版回退）；取错时标题点击根本不会挂上监听，表现为「对话管理打不开」且没有任何报错。`test/zotero/header-entry.test.ts` 用合成点击断言 popover 出现；真实鼠标点击仍按 `docs/agents/seam2/conversations.md` 手工验收。

### section 的 no-collapse 必须给真值

外部约束（Zotero 10.0.8 `omni.ja` 的 `elements/collapsibleSection.js`）：`collapsible` 取 `!this.getAttribute("no-collapse")`，空字符串是假值，因此 `setAttribute("no-collapse", "")` 仍然是可折叠的；`.twisty` 的 `hidden` 只在宿主自己 `render()` 时同步，属性改了不会立刻重绘。

结果是 header 上留着折叠箭头，点标题（以及标题右侧空白）走宿主的 `_handleClick`，把整个 AI Helper section 收起来——用户看到的是「点标题没反应，面板反而消失」。`readerSection.ts#applyNoCollapse` 因此写 `no-collapse="true"` 并直接给 `.twisty` 打 `hidden`；`test/zotero/header-entry.test.ts` 断言这两点。
