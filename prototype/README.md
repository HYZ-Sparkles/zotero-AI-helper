# 侧边栏原型 v3（#7 第二轮）

> 本目录是一次性原型，不进入产品代码。约束性规范见 [`DESIGN.md`](DESIGN.md)。
> 分支：`research/prototype-sidebar-v3`。术语以仓库根目录 `GLOSSARY.md` 为准。

## 打开方式

直接用浏览器打开单文件（无需本地服务器）：

```
prototype/sidebar.html
prototype/sidebar.html?variant=A
prototype/sidebar.html?variant=B
prototype/sidebar.html?variant=C
```

`?variant=` 缺省为 `A`。屏幕底部的深色浮动条是原型专用控件，不属于被评审的设计：左右箭头切 variant（焦点不在输入元素时也可用键盘 `←` / `→`）、宽度 320 / 372 / 620、三个场景开关、重置。切换 variant 时用 `history.replaceState` 只换骨架，**不刷新页面**，因此对话数据、输入草稿与滚动位置都保留；`file://` 下若浏览器拒绝 `replaceState`，仍会换骨架，只是地址栏不更新。

另外两个只用于验收的查询参数：`?nomodel=1`（不加载任何模型配置，用于查看模型选择空态）、`?corrupt=1`（触发「对话记录读取失败」通知）。`window.sidebarProto` 是原型专用的调试句柄，暴露 `getStore()` / `render()` / `overflow()` / `submit()` / `switchVariant()` / `setWidth()` / `showNotice()`，以及复核用的 `scrollState()`（返回 `top` / `max` / `delta` / `following` / `backHidden`）与 `pauseStream()`（冻结流式，保留光标、`思考中…` 与停止键，仅用于截流式截图）。

`marked` 与 `KaTeX` 从 npmmirror 加载，`curl -I` 全部返回 200（`marked/12.0.2/files/marked.min.js`、`katex/0.16.9/files/dist/katex.min.css`、`katex/0.16.9/files/dist/katex.min.js`，以及 KaTeX 自带字形 `fonts/KaTeX_Main-Regular.woff2`）。加载失败时回答退化为纯文本、公式退化为 `<code>`，不报错；其余没有任何外链，界面文字只用系统字体栈。

## 三个 variant

### A · 经典三段

输入区从上到下是 chips 行（有内容才出现）、工具行（`携带全文` 开关 / 图片 / 发送键）、textarea、底部行 `[状态行] …… [模型]`。线程里一轮是「右对齐提问块 → 材料条逐条 → 思考条 → 回答」，对话列表是锚定在对话标题行下方的 popover。

**它回答的问题**：发送键放在输入框上方（而不是嵌在框内）是否更顺手？经典三段在 320px 下还能否保持三行以内？

### B · 文稿式

提问不再是气泡，而是左侧 2px 细线的引用行；材料条与思考条缩进 12px，整段读起来像一页文稿。输入区只有 textarea（发送键内嵌右下、图片键内嵌左下）与底部行，`携带全文` 开关挤在底部行左侧，状态行仍占左半区、模型按钮固定右下。对话列表是覆盖整个侧边栏宽的侧滑层，顶部有返回。

**它回答的问题**：提问不用块、线程像一页文稿是否更「读」？开关挤在底行是否可接受？

### C · 上下文条

输入区顶部是一条常驻、可横向滚动的上下文条：`携带全文` 开关、选中文字 chip、图片 chip、`+ 图片` 全都在输入框外面始终可见；发送键内嵌 textarea 右下。上下文条内部一律 `flex-shrink: 0`，窄宽度下 chip 保持固有宽度、文字完整，超出部分由这根 8px 细滚动条横向滚出（而不是压缩 chip）；「还有内容」由滚动条本身提示，不加渐隐遮罩以免在输入区引入阴影。线程节奏同 A，但材料条合并成一条 `附带：选中文字 · 第 3 页 · 2 张图片`，展开后按小标题分段。对话列表是 popover，顶部有 `对话 ｜ 回收站` 分段，切换不换页。

**它回答的问题**：把「附带」做成常驻可见的一条，上下文透明是否更直观？

三个 variant 共用全部令牌、组件样式、阅读器外壳、演示数据与 switcher；布局差异只写在 `.v-A` / `.v-B` / `.v-C` 作用域内，便于单独拆走某一块。空输入时输入区行数实测 A=3 / B=2 / C=3，与 §8 一致。

## 演示数据

当前对话有 4 轮：① 通用提问 + `携带全文`（有序列表 + 表格）；② 划选提问（`选中文字 · 第 3 页` + `2 张图片`，代码块 + `$$\sqrt{d_k}$$` 的 KaTeX display 公式）；③ 被停止的回答（`已停止`）；④ 出错行。对话列表另有 2 个对话，对话回收站有 1 个。模型配置按能力区分：`GLM-5.4` 多模态 + 有 reasoning、`DeepSeek-V3` 非多模态 + 有 reasoning、`Qwen2.5-72B` / `Llama-3.1-8B` 非多模态 + 无 reasoning（选到这两个时线程不显示思考条）。

## 逐组件状态矩阵

状态取值：`default` / `hover` / `focus-visible` / `pressed` / `disabled` / `streaming` / `error` / `stopped` / `empty` / `loading`（`loading` 仅思考条）。「不适用」指该组件在规范里没有这个状态，不是漏做。

| 组件 | 已实现 | 不适用 | 缺哪些 |
| --- | --- | --- | --- |
| Header 区（两行） | `default` `hover` `focus-visible` `pressed` | `disabled` `streaming` `error` `stopped` `empty` `loading` | 无 |
| 对话列表 / 对话回收站 | `default` `hover` `focus-visible` `pressed` `empty`（列表空态 / 回收站空态；重命名、删除淡出、恢复、彻底删除、键盘 ↑↓/Enter/Esc） | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 提问 | `default`（A/C 块、B 引用行） | 其余九个（非交互元素） | 无 |
| 折叠条（思考过程 / 材料） | `default` `hover` `focus-visible` `pressed` `loading` `streaming`（`思考中…`、默认展开、accent 竖线 pulse）`stopped`（`思考过程 · 已停止`）`empty`（无材料时不出条） | `disabled` `error` | 无 |
| 回答 | `default` `streaming`（末尾光标）`stopped`（`已停止`）`empty`（新对话空状态）`error`（由出错行占位，不留空回答） | `hover` `focus-visible` `pressed` `disabled` `loading` | 无 |
| 出错行 | `error`（`回答失败：请求超时 ｜ 输入 /retry 撤回并重发`） | 其余九个 | 无 |
| 输入区容器 / textarea | `default` `hover` `focus-visible` `streaming` `empty`（空草稿）`disabled`（`isComposing` 时 Enter 不发送） | `pressed` `error` `stopped` `loading` | 无 |
| 发送 / 停止键 | `default`（空输入灰箭头 + `aria-disabled`）`hover` `focus-visible` `pressed` `disabled` `streaming`（白色 square，两枚 SVG crossfade） | `error` `stopped` `empty` `loading` | 无 |
| 图片按钮 | `default` `hover` `focus-visible` `pressed` `disabled`（非多模态 + tooltip + 拒绝通知） | `streaming` `error` `stopped` `empty` `loading` | 无 |
| 携带全文开关 | `default`（off/on）`hover` `focus-visible` `pressed` `disabled`（扫描版 + tooltip + 拒绝通知） | `streaming` `error` `stopped` `empty` `loading` | 无 |
| 选中 chip / 图片 chip | `default` `hover` `focus-visible` `pressed` `disabled`（非多模态下历史图片 `--scrim` + `未发送`）`empty`（无 chip 时 A/B 整行隐藏） | `streaming` `error` `stopped` `loading` | 无 |
| 模型按钮 / 模型选择 popover | `default` `hover` `focus-visible` `pressed` `empty`（`尚未配置模型 · 打开偏好设置`） | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 状态行 | `default` `empty`（首次回答前空白但 20px 高度恒定）、单行截断 | 其余九个 | 无 |
| 通知 / 未知命令行 | `default`（warning）`error`（danger，`对话记录读取失败，已从空开始`）`empty`（4s 后淡出消失） | `hover` `focus-visible` `pressed` `disabled` `streaming` `stopped` `loading` | 无 |
| 空状态 | `empty`（`就这篇文献提问` / 居中提示两行） | 其余九个 | 无 |
| 划选弹窗「问 AI」 | `default` `hover` `focus-visible` `pressed`（白底 hairline + popover 阴影 + 28px 按钮） | `disabled` `streaming` `error` `stopped` `empty` `loading` | **缺侧边栏折叠态**：§3.9 写「侧栏若折叠则展开」，但规范没有定义折叠态组件，原型没有做折叠 / 展开这一状态 |
| 「回到最新」 | `default`（露出）`empty`（贴底时隐藏，首次加载 / 切对话 / `/new` / `/retry` / 提交后刚打开即隐藏）`hover` `focus-visible` `pressed`；只有用户主动上翻才停跟、点击平滑回到底 | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 图标按钮 / popover / tooltip | `default` `hover`（tooltip 400ms）`focus-visible` `pressed` `disabled`；popover 出现 / 消失过渡、Esc 与点击外部关闭、焦点回到触发元素 | `streaming` `error` `stopped` `empty` `loading` | 无 |
| 底部 switcher | `default` `hover` `pressed`（active）`focus-visible`；variant / 宽度 / 场景 / 重置 | `disabled` `streaming` `error` `stopped` `empty` `loading` | 无 |

## 自检清单

| # | 项目 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 320 / 372 / 620 × A / B / C：面板容器 `scrollWidth ≤ clientWidth` | ✅ | ego-browser 逐组合读取 `window.sidebarProto.overflow()`：9/9 全为 `sidebar:[w,w]`、`panel:[w,w]`；`thread`、`composer` 同样无横向溢出。另外 23 张截图状态（含对话列表、模型选择、上下文条多 chip、通知）逐一检查 `document.scrollingElement.scrollWidth === clientWidth`，全部通过。320px 下状态行 `white-space: nowrap` + 省略号（`scrollWidth 197 / clientWidth 164`），高度恒为 20px；header 两行各 32px 不换行。C 上下文条在 320px 下 `scrollWidth 410 > clientWidth 294`（内部滚动，不撑破面板），选中 chip 保持 144px、文字 94px 完整可读。 |
| 2 | 组件 CSS 无硬编码颜色（`grep -nE '#[0-9a-fA-F]{3,8}'` 只命中 `:root`） | ✅ | `prototype/sidebar.html:14–112` 是 `:root`；该命令共 37 行命中，全部落在第 16–65 行的 `:root` 色值定义里（含模拟阅读器与 switcher 专用色），其余零命中。字号 / 间距 / 圆角 / 时长 / 固定高度同样只通过 `--fs-*` / `--sp-*` / `--r-*` / `--dur-*` / `--h-*` 引用。 |
| 3 | 交互全通 | ✅ | ego-browser 实测：流式（光标 / `思考中…` / 发送键变停止）、停止、出错行 + `/retry` 撤回回填、`/new` 空状态、未知命令（再输入即消失）、划选「问 AI」（chip 就位 + textarea 聚焦）、携带全文开关 + 扫描版拒绝通知、非多模态拒图 + 历史图片「未发送」遮罩、对话列表重命名 / 删除 + 计数 / 回收站恢复与彻底删除 / Esc 焦点回标题行、模型切换（含无 reasoning 时隐藏思考条、空配置态）、输入法 `isComposing` 时 Enter 不发送、折叠展开、`←` / `→` 切 variant 且输入框内不拦截、切换 variant 保留对话数据 / 草稿 / 滚动位置。复核新增：首次加载 / 切换对话 / `/new` 首轮 / `/retry` 均 `following=true` 且贴底（`delta ≤ 1`）、「回到最新」隐藏；用户滚轮上翻后 `following=false` 且 pill 露出，提交提问后无条件回到 `following=true` 并贴底；流式追加与「回到最新」平滑滚动不会把 `following` 改回。 |
| 4 | console 无报错 | ✅ | ego-browser 开启 `Runtime` / `Log` 后 CDP 事件里无 `exceptionThrown` / `entryAdded` / error 级 console；页面内 `error` + `unhandledrejection` 收集器在全部交互轮次与 23 个截图状态均返回 `[]`。`marked`、`katex` 与 KaTeX 字形加载成功（表格 1、代码块 1、`.katex-display` 1）。 |
| 5 | 截图 ≥ 12 张 | ✅ | 23 张，见 `prototype/screens/`：每 variant × {372 默认, 320, 620, 流式中, 出错或停止, 对话列表, 模型选择} 共 21 张，另加 2 张 C 上下文条溢出证据。 |

### 截图清单

`A-` / `B-` / `C-` 各 7 张，后缀为 `372-default`、`320`、`620`、`streaming`、`error-stopped`、`conversation-list`、`model-select`；另有 `C-320-context-scroll.png`、`C-372-context-scroll.png` 两张上下文条证据，共 **23 张 PNG**。`372-default` / `320` / `620` 均为「打开即贴底」的真实状态（`delta ≤ 1`，不出现「回到最新」）；`streaming` 三张在提交后约 420ms 用 `pauseStream()` 冻结，可同时看到 `思考中…`（accent 竖线 pulse）、`.stream-caret` 与变为停止键的发送键；两张 `context-scroll` 展示 1 个选中 chip + 2 张图片时 bar 横向滚动、chip 文字完整。截图在 1440 × 900 视口下用 ego-browser 打开本地文件生成；底部深色 switcher 是原型控件，不属于设计。

## 复核修正（第二轮）

父会话复核后修正的四个点，复测数据如下（1440 × 900 视口、ego-browser）：

| 项目 | 复测数据 |
| --- | --- |
| 首次加载 A / B / C 贴底 | `top/max` 分别 `801/801`、`666/666`、`782/783`；`delta` 0 / 0 / 1；`following=true`；`backHidden=true` |
| 320 / 620 宽度下贴底 | 9 组 `*-default` / `*-320` / `*-620` 截图断言 `top≈max`、`delta ≤ 1`、`backHidden=true`；宽度重排后 `setWidth` 会重新贴底 |
| 用户主动上翻 | 滚轮 -600 后 `top=201`、`max=801`、`delta=600`、`following=false`、`backHidden=false` |
| 提交提问后无条件跟随 | `section.round` 4→5；`top=1016=max`、`delta=0`、`following=true`、`backHidden=true`；`.stream-caret` 1、`.fold.live` 1、发送键 `streaming` |
| 流式中再次上翻 | `following=false` 保持，程序追加与渲染不把它改回；再切 variant 后 `top=301` 原样保留 |
| `/new` 首轮 / `/retry` / 切换对话 | 三者均 `following=true`、`backHidden=true`；`/retry` 回填 `把这一页的公式整理成一张表`，贴底 `top=706=max` |
| C 上下文条 320px（1 选中 chip + 2 图） | `.context-bar` `scrollWidth 410 > clientWidth 294`；`.chip` 144px、`.chip-text` 94px、文字 `选中文字 · 第 3 页` 完整；`sidebar/panel` 仍 320/320；文档无横向溢出 |
| C 上下文条 372px | `410 > 346`、可滚；`.chip` 144px、`.chip-text` 94px；620px 时 `586 = 586`（放得下不滚） |
| A / B chip 对照 | 320px 下 `.chip` 144px、`.chip-text` 94px，与 C 一致 |
| 细滚动条 | `.thread` / `.context-bar` / `.md-scroll` / `.answer pre` / `.math-block` 均为 `thin-scroll` 类且 `scrollbar-width: thin`；`.katex-display` 由同名选择器同样为 `thin`；webkit 伪元素统一 8px 宽高、`--border` thumb |
| console | 23 个截图状态 + 全部交互轮次 `[]`，CDP `Runtime`/`Log` 无异常 |

## 自行决定的细节

1. **switcher 不遮挡内容**：`body` 底部预留 48px，深色浮动条落在这条空白里；v2 是直接浮在内容上。
2. **宽度断点用 CSS 容器查询**（`@container side (min-width: …)`）而不是视口媒体查询，因为规范要求按侧边栏自身宽度响应。实测 620px 时 `--pad-x` 变为 16px、提问块 `max-width` 变为 75%。
3. **switcher 的左右箭头用内联 SVG**，不用 `←` / `→` 字符，遵守「禁止 Unicode 字符冒充图标」；`↓ 回到最新`、B 的「返回」同理用 SVG 加中文文字。
4. **模拟阅读器沿用 v2 的纸面与 `3 / 12` 页码**（标题 / 作者 / Abstract / 1–3 节演示文本），使划选 chip 的「第 3 页」自洽；阅读器工具栏与 sidenav 的图标也全部改成内联 SVG（v2 用的是 `‹ › ▨ ✎ ✦` 等字符）。
5. **通知条位置**：放在 composer 顶部单独的 `notice-slot`（chips 行上方）28px 条，而不是替换 chips 行，这样 C 的常驻上下文条不会被顶掉，A/B 有 chip 时两者可同时显示。
6. **图片缩略图是内联 `data:image/svg+xml`**，不产生外链；它是「模拟截图内容」而不是 UI 控件，配色写在图片内部，界面颜色仍全部走令牌。
7. **KaTeX CSS 会顺带加载 KaTeX 自带的数学字形字体**（npmmirror，200）。界面文字仍只用 `--font-ui` 系统栈；数学字形是公式渲染的一部分，不是 Web UI 字体。
8. **B 底部行的取舍**：§8 明确把 `携带全文` 开关放进 B 的底行，§5 又要求底行固定 `[状态行] …… [模型 ▾]`。实现为 `[携带全文 ◯] [状态行…] …… [模型 ▾]`：状态仍在左半区、模型固定右下、20px 高度恒定，320px 下状态行单行截断。
9. **折叠条间距 6px** 是 §1.5 / §3.4 的明确值，虽然不在 4px 刻度上；单独命名为 `--gap-fold`，不并入 `--sp-*`。group 间距 20px、group 内 8px 仍取自刻度。
10. **B 提问的 2px accent 竖线**沿用 §2.4「正在思考」指示的 2px 竖线语言（细线，不是色块），因此不违背「一种强调色、面积很小」。
11. **提问块宽度串**合并 §3.3 与 §5：`<360px` 90% → 默认 85% → `≥400px` 80% → `≥480px` 75%。
12. **术语与短标签**：界面短标签按 §3.2 / §4 用「回收站」，README、aria-label 与说明用完整术语「对话回收站」；其余用词按 `GLOSSARY.md`。
13. **文案表未给的正文**：折叠条里「携带全文」的说明写成 `整篇 PDF 附件文本已随本次提问携带。`；新对话在首条提问前显示「新对话」，首条提问后取前 30 字作临时标题。
14. **两个隐藏验收入口**：`?nomodel=1`（模型空态）与 `?corrupt=1`（损坏通知），switcher 只保留 §5 规定的三个场景，避免多加控件。
15. **自动跟随规则（第二轮定稿）**：① 首次加载、切换对话、`/new` 后的首轮、`/retry` 重发，一律置 `following = true` 并滚到底；② 提交提问时**无条件** `following = true` 并滚到底，因为用户的意图明确是看这一条的回答；③ 只有用户主动上翻（滚轮 / 拖滚动条 / 键盘 / 触控）才把 `following` 置 false——用 `wheel`、`touchmove`、右侧滚动条 `pointerdown`/`pointermove` 与滚动键标记「用户滚动意图」，程序自身的渲染、流式追加与「回到最新」平滑滚动都不改写该标志；④ 贴底时「回到最新」隐藏；⑤ `renderThread()` 非贴底时以实时 DOM 的 `scrollTop` 复原位置（只有 `renderAll()` 重建 `#thread` 时才用 `store.scrollTop`），避免流式渲染把用户刚滚到的位置拉回去；⑥ 宽度变化会让内容重排，`setWidth()` 在 `following=true` 时重新贴底。
16. **流式演示节奏**为 150ms / 片段（共 9 片段），便于看清「正在写」信号与停止键。
17. **细滚动条统一用 `.thin-scroll` 类**（线程、上下文条、表格 `.md-scroll`、代码块 `pre`、公式 `.math-block`、缩略图行），`.katex-display` 单独并用同一套 8px 规则；滚动条宽高 8px、thumb `--border`、hover `--border-strong`、track 透明，取代 Windows 原生带箭头的粗滚动条。未加右缘渐隐遮罩：输入区按 §2 不允许阴影，且 `mask-image` 会连滚动条一起裁淡。
18. **`pauseStream()` / `scrollState()` 调试句柄**只服务于复核与截图，冻结流式后仍保留 `思考中…`、光标与停止键；不参与任何产品交互路径。
