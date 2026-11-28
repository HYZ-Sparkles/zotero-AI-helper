# 侧边栏原型 v3（#7 · 已选定 A）

> 本目录是一次性原型，不进入产品代码。约束性规范见 [`DESIGN.md`](DESIGN.md)。
> 分支：`research/prototype-sidebar-v3`。术语以仓库根目录 `GLOSSARY.md` 为准。
> **用户已拍板选定 variant A，B / C 作废**；原型里只保留 A 的骨架。

## 打开方式

直接用浏览器打开单文件（无需本地服务器）：

```
prototype/sidebar.html
```

`?variant=A|B|C` **已作废并忽略**，任何取值都只渲染 A。屏幕底部的深色浮动条是原型专用控件，不属于被评审的设计：宽度 320 / 372 / 620、三个场景开关、重置；variant 切换的左右箭头与 `←` / `→` 键已删除，只留一行静态标签 `A · 经典三段（已选定）`。

另外两个只用于验收的查询参数：`?nomodel=1`（不加载任何模型配置，用于查看模型选择空态）、`?corrupt=1`（触发「对话记录读取失败」通知）。`window.sidebarProto` 是原型专用的调试句柄，暴露 `getStore()` / `render()` / `overflow()` / `submit()` / `setWidth()` / `setCollapsed()` / `showNotice()`，以及复核用的 `scrollState()`（返回 `top` / `max` / `delta` / `following` / `backHidden`）与 `pauseStream()`（冻结流式，保留光标、`思考中…` 与停止键，仅用于截流式截图）。

`marked` 与 `KaTeX` 从 npmmirror 加载，`curl -I` 全部返回 200（`marked/12.0.2/files/marked.min.js`、`katex/0.16.9/files/dist/katex.min.css`、`katex/0.16.9/files/dist/katex.min.js`，以及 KaTeX 自带字形 `fonts/KaTeX_Main-Regular.woff2`）。加载失败时回答退化为纯文本、公式退化为 `<code>`，不报错；其余没有任何外链，界面文字只用系统字体栈。

## 选定的方向

### A · 经典三段（已选定）

输入区从上到下是 chips 行（有内容才出现）、工具行（`携带全文` 开关 / 图片 / 发送键）、textarea、底部行 `[状态行] …… [模型]`。空输入时共 3 行。线程里一轮是「右对齐提问块 → 材料条逐条 → 思考条 → 回答」；对话列表是锚定在 section header 下方的 popover。header 为单行 32px Zotero section header，会话标题并入这一行，新建对话全界面只有一个入口。

**它被选中的原因**：输入区行数和信息密度最贴近 Zotero 自己的信息面板，发送键在工具行不抢 textarea 的空间，320px 下也不折行。

### 被否的方向（存档，仅记录）

- **B · 文稿式**（提问改为左 2px 引用行、缩进材料条、对话列表侧滑、`携带全文` 开关挤在底行）：没选，因为开关挤进底行后 320px 下状态行被压到只剩截断文字，底行信息过载。
- **C · 上下文条**（常驻横向滚动上下文条、材料条合并为一条 `附带：…`）：没选，因为常驻条始终占一行高度，把上下文透明做成了常驻噪声，窄宽度还要横向滚动才能看到 `+ 图片`。

## Zotero header 实现备注（给 spec 用）

以下事实从本机 Zotero 10 `omni.ja` 源码核实，原型按此模拟；真实实现需照此接入。

真实 section header 结构（整行 32px，`role="button"`）：

```
<div class="head" role="button">                      ← 整行 32px，Zotero 自己的点击 = 折叠/展开
  <div class="title-box" style="flex:1; display:flex; gap:8px">
    <span class="title">                              ← 600 字重、fill-secondary 色；::before 是 16px section 图标
                                                       （自定义 section 用 --custom-section-icon）
    <span class="summary">                            ← 副文本槽，只在折叠时显示；展开时 opacity:0
  </div>
  <toolbarbutton class="twisty" 20×20>                ← 12px chevron；位置在右侧、在按钮之前
  <toolbarbutton class="section-custom-button" 20×20> ← registerSection 的 sectionButtons，这里就是我们的「+」
</div>
```

要点：

1. **`_handleClick` 只对 `.section-custom-button, menupopup` 内的点击放行**，其余点击一律折叠 / 展开。因此原型里「点标题开对话列表」在真实实现时**必须在标题元素上 `stopPropagation`**，否则会先被 section 的折叠逻辑吃掉；原型没有模拟 `_handleClick`，直接给标题自己的 click 打开 popover。
2. **twisty 在右侧、在 `+` 之前**，20×20，12px `chevron-down`；展开态 `rotate(-180deg)`（指向上方 ⌃），折叠态不旋转（指向下方 ⌄）。原型用 `.head.expanded .twisty-icon { transform: rotate(-180deg) }`。
3. **`.summary` 只在折叠时显示**，展开时 `opacity: 0`。原型把它做成 `4 轮问答` / `还没有提问`，展开态同时把 `max-width` 收成 0，避免白占标题空间。
4. **标题文字可通过 `section.label = …` 动态更新**：有 setter，`render()` 会写进 `_title`，所以当前对话标题不需要自己重建 header 节点。
5. 原型新 header 为 `[16px 线性占位图标] <对话标题 …> ……… [twisty ⌄] [+]`，单行 32px、hairline 下边线；图标用 `message-square-text` 线性 SVG、`--text-secondary`。标题 `--fs-body` 600 `--text` 且 ellipsize，点击打开 `aria-label="对话列表"` 的 popover。
6. **hover 才显露可点性**：无 hover 时标题区域无背景、无 chevron；hover / focus-visible 时标题区域 `--bg-subtle` 背景 + 末尾 12px `chevron-down`。这样保持「干爽」。
7. **折叠态**：整个 body（线程 + 输入区 + 浮层）隐藏，header 保留标题 / `.summary` / twisty / `+`；点 `+` 新建对话并展开，划选「问 AI」在折叠态也会先展开再聚焦输入框。
8. **去重**：旧的「`AI Helper` 行 + 对话标题行」两行结构整行删除；对话列表 popover 去掉头部「对话」和 `+`，直接是列表项 + 底部「对话回收站」入口，`+` 全界面只剩 header 一枚。

## 演示数据

当前对话有 4 轮：① 通用提问 + `携带全文`（有序列表 + 表格）；② 划选提问（`选中文字 · 第 3 页` + `2 张图片`，代码块 + `$$\sqrt{d_k}$$` 的 KaTeX display 公式）；③ 被停止的回答（`已停止`）；④ 出错行。对话列表另有 2 个对话，对话回收站有 1 个。模型配置按能力区分：`GLM-5.4` 多模态 + 有 reasoning、`DeepSeek-V3` 非多模态 + 有 reasoning、`Qwen2.5-72B` / `Llama-3.1-8B` 非多模态 + 无 reasoning（选到这两个时线程不显示思考条）。

## 逐组件状态矩阵

状态取值：`default` / `hover` / `focus-visible` / `pressed` / `disabled` / `streaming` / `error` / `stopped` / `empty` / `loading`（`loading` 仅思考条）。「不适用」指该组件在规范里没有这个状态，不是漏做。

| 组件 | 已实现 | 不适用 | 缺哪些 |
| --- | --- | --- | --- |
| Header 区（单行 section header） | `default`（32px：图标 / 标题 / twisty / `+`）`hover` `focus-visible` `pressed` `empty`（折叠态：body 隐藏、`.summary` 显示、twisty 不旋转）；展开态 twisty `rotate(-180deg)`；标题 ellipsize；新建入口全界面唯一 | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 对话列表 / 对话回收站 | `default` `hover` `focus-visible` `pressed` `empty`（列表空态 / 回收站空态；重命名、删除淡出、恢复、彻底删除、键盘 ↑↓/Enter/Esc）；popover 无头部、无 `+`，`aria-label="对话列表"`，底部仅「回收站」入口 | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 提问 | `default`（右对齐块） | 其余九个（非交互元素） | 无 |
| 折叠条（思考过程 / 材料） | `default` `hover` `focus-visible` `pressed` `loading` `streaming`（`思考中…`、默认展开、accent 竖线 pulse）`stopped`（`思考过程 · 已停止`）`empty`（无材料时不出条） | `disabled` `error` | 无 |
| 回答 | `default` `streaming`（末尾光标）`stopped`（`已停止`）`empty`（新对话空状态）`error`（由出错行占位，不留空回答） | `hover` `focus-visible` `pressed` `disabled` `loading` | 无 |
| 出错行 | `error`（`回答失败：请求超时 ｜ 输入 /retry 撤回并重发`） | 其余九个 | 无 |
| 输入区容器 / textarea | `default` `hover` `focus-visible` `streaming` `empty`（空草稿）`disabled`（`isComposing` 时 Enter 不发送）；未到 max-height 时 `overflow-y: hidden`，到顶后 `auto` | `pressed` `error` `stopped` `loading` | 无 |
| 发送 / 停止键 | `default`（空输入灰箭头 + `aria-disabled`）`hover` `focus-visible` `pressed` `disabled` `streaming`（白色 square，两枚 SVG crossfade） | `error` `stopped` `empty` `loading` | 无 |
| 图片按钮 | `default` `hover` `focus-visible` `pressed` `disabled`（非多模态 + tooltip + 拒绝通知） | `streaming` `error` `stopped` `empty` `loading` | 无 |
| 携带全文开关 | `default`（off/on）`hover` `focus-visible` `pressed` `disabled`（扫描版 + tooltip + 拒绝通知） | `streaming` `error` `stopped` `empty` `loading` | 无 |
| 选中 chip / 图片 chip | `default` `hover` `focus-visible` `pressed` `disabled`（非多模态下历史图片 `--scrim` + `未发送`）`empty`（无 chip 时整行隐藏） | `streaming` `error` `stopped` `loading` | 无 |
| 模型按钮 / 模型选择 popover | `default` `hover` `focus-visible` `pressed` `empty`（`尚未配置模型 · 打开偏好设置`） | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 状态行 | `default` `empty`（首次回答前空白但 20px 高度恒定）、单行截断 | 其余九个 | 无 |
| 通知 / 未知命令行 | `default`（warning）`error`（danger，`对话记录读取失败，已从空开始`）`empty`（4s 后淡出消失） | `hover` `focus-visible` `pressed` `disabled` `streaming` `stopped` `loading` | 无 |
| 空状态 | `empty`（`就这篇文献提问` / 居中提示两行） | 其余九个 | 无 |
| 划选弹窗「问 AI」 | `default` `hover` `focus-visible` `pressed`（白底 hairline + popover 阴影 + 28px 按钮）；折叠态下先展开再聚焦 | `disabled` `streaming` `error` `stopped` `empty` `loading` | **缺侧边栏整体折叠态**：现已实现 section body 折叠，但 Zotero 宿主把整个侧边栏收起（sidenav 切换）仍未原型化 |
| 「回到最新」 | `default`（露出）`empty`（贴底时隐藏，首次加载 / 切对话 / `/new` / `/retry` / 提交后刚打开即隐藏）`hover` `focus-visible` `pressed`；只有用户主动上翻才停跟、点击平滑回到底 | `disabled` `streaming` `error` `stopped` `loading` | 无 |
| 图标按钮 / popover / tooltip | `default` `hover`（tooltip 400ms）`focus-visible` `pressed` `disabled`；popover 出现 / 消失过渡、Esc 与点击外部关闭、焦点回到触发元素 | `streaming` `error` `stopped` `empty` `loading` | 无 |
| 底部 switcher | `default` `hover` `pressed`（active）`focus-visible`；仅宽度 / 场景 / 重置，静态 variant 标签 | `disabled` `streaming` `error` `stopped` `empty` `loading` | 无 |

## 自检清单

| # | 项目 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 320 / 372 / 620：面板容器 `scrollWidth ≤ clientWidth` | ✅ | ego-browser 逐档读取 `window.sidebarProto.overflow()`：3/3 全为 `sidebar:[w,w]`、`panel:[w,w]`；`head` 同为 `[w,w]`，标题 `text-overflow: ellipsis`。10 个截图状态逐一检查 `document.scrollingElement.scrollWidth === clientWidth`（1440/1440），全部通过。320px 下状态行 `white-space: nowrap` + 省略号，高度恒 20px。 |
| 2 | 组件 CSS 无硬编码颜色（`grep -nE '#[0-9a-fA-F]{3,8}'` 只命中 `:root`） | ✅ | `prototype/sidebar.html:15–114` 是 `:root`；该命令共 37 行命中，全部落在第 16–66 行的 `:root` 色值定义里（含模拟阅读器与 switcher 专用色），其余零命中。字号 / 间距 / 圆角 / 时长 / 固定高度同样只通过 `--fs-*` / `--sp-*` / `--r-*` / `--dur-*` / `--h-*` 引用。 |
| 3 | 交互全通 | ✅ | ego-browser 实测：流式（光标 / `思考中…` / 发送键变停止）、停止、出错行 + `/retry`、`/new` 空状态、未知命令、划选「问 AI」（含折叠态展开 + 聚焦）、携带全文开关 + 扫描版拒绝、非多模态拒图 + 「未发送」遮罩、对话列表重命名 / 删除 + 计数 / 回收站恢复与彻底删除 / Esc 焦点回标题、模型切换、输入法 `isComposing` 时 Enter 不发送、折叠展开、标题 hover、twisty 旋转、自动跟随「上翻即停」与「回到最新」。新增：header 单行 32px、`+` 全界面唯一（计数 1）、列表 popover 无头无 `+`、`?variant=B` 被忽略、折叠态点 `+` 新建并展开。 |
| 4 | console 无报错 | ✅ | ego-browser 开启 `Runtime` / `Log` 后 CDP 事件里无 `exceptionThrown` / `entryAdded` / error 级 console；页面内 `error` + `unhandledrejection` 收集器在全部交互轮次与 10 个截图状态均返回 `[]`。`marked`、`katex` 与 KaTeX 字形加载成功（表格 1、代码块 1、`.katex-display` 1）。 |
| 5 | 截图覆盖 A 单套 10 个状态 | ✅ | 10 张，本地生成于 `prototype/screens/`（已 gitignore，不入库），B / C 截图已删除。 |

### 截图清单（本地文件，不提交到仓库）

截图是派生物，`prototype/screens/` 已被 `.gitignore` 忽略；需要时按 ego-browser 流程重新生成。清单：

| 文件 | 内容 |
| --- | --- |
| `A-372-default.png` | 372 默认，打开即贴底（`delta=0`、无「回到最新」），单行 header |
| `A-320.png` | 320 底线宽度，空 textarea 无竖滚动条 |
| `A-620.png` | 620 最大宽度 |
| `A-collapsed.png` | 折叠态：body 隐藏、`.summary` 显示、twisty 不旋转 |
| `A-title-hover.png` | 标题 hover：`--bg-subtle` 背景 + 末尾 12px chevron |
| `A-conversation-list.png` | 对话列表 popover：无头部、无 `+`，列表项 + 底部「回收站」 |
| `A-streaming.png` | 提交后约 420ms 用 `pauseStream()` 冻结：`思考中…`、`.stream-caret`、停止键 |
| `A-error-stopped.png` | 出错行 + `已停止` |
| `A-model-select.png` | 模型选择 popover |
| `A-320-codeblock.png` | 320px、1440×620 视口，代码块滚到只剩 22px 底边贴在 header 下；横向滚动条为 8px 无箭头 |

除 `A-320-codeblock.png` 用 1440×620 视口（为了把代码块滚到只剩底边）外，其余均为 1440×900。底部深色 switcher 是原型控件，不属于设计。

## 复核记录

| 项目 | 复测数据 |
| --- | --- |
| header | 单行 `headerRows=1`、`headH=32px`、标题「Transformer 与注意力的三个问题」、展开态 `.summary` `opacity=0` / `4 轮问答`、twisty 20×20 且 `transform: matrix(-1,0,0,-1,0,0)`、`+` 20×20、`[data-action="new-conv"]` 计数 **1** |
| 标题可点性 | 无 hover 背景透明 / chevron `opacity=0`；hover 背景 `rgb(246,245,244)` / chevron `opacity=1` |
| 对话列表 | `aria-label="对话列表"`、无 `.popover-head`、popover 内 `+` 计数 0、3 个列表项、底部 `.conv-foot` 存在，popover 顶部对齐 header 下沿 |
| 折叠 | `panel.collapsed`；`.thread-wrap` / `#composer` 均 `display:none`；`.summary` `opacity=1`；twisty `transform:none`、`aria-expanded=false`；折叠态点 `+` → 新对话「新对话」+ 展开 + 空状态 |
| 折叠态「问 AI」 | 划选后点「问 AI」→ `collapsed=false`、选中 chip 就位、`document.activeElement.id === "draft"` |
| 滚动规则 | 首次加载 372/320/620 均 `top=max`（764/764、850/850、610/610）、`delta=0`、`following=true`、`backHidden=true`；提交后无条件跟随；用户滚轮上翻才 `following=false` |
| Chromium 滚动条 | `.answer pre` 计算样式 `scrollbar-width: auto`（未命中 `@supports not` 分支）；`CSS.supports("selector(::-webkit-scrollbar)")` 为 true；`::-webkit-scrollbar` 的 `height/width` 均为 **8px**、thumb `rgb(201,198,196)` / 圆角 4px、track 透明；`A-320-codeblock.png` 截图确认无箭头 |
| textarea | 320px 空框 `overflow-y: hidden`、`at-max=false`、`scrollHeight=53 / clientHeight=53`；填入 14 行后高度 160px、`at-max=true`、`overflow-y: auto` |
| 溢出 | 320 / 372 / 620 三档 `sidebar` / `panel` / `head` 全部 `scrollWidth === clientWidth`；10 个截图状态零横向溢出、零 console 错误 |

## 自行决定的细节

1. **switcher 不遮挡内容**：`body` 底部预留 48px，深色浮动条落在这条空白里；v2 是直接浮在内容上。
2. **宽度断点用 CSS 容器查询**（`@container side (min-width: …)`）而不是视口媒体查询，因为规范要求按侧边栏自身宽度响应。实测 620px 时 `--pad-x` 变为 16px、提问块 `max-width` 变为 75%。
3. **图标全部内联 SVG**：switcher 的左右箭头、`↓ 回到最新`、section 图标、twisty、`+` 都是内联 SVG，不用 Unicode 字符冒充图标（§2.3）。阅读器工具栏与 sidenav 沿用 v2 外壳但同样改成 SVG。
4. **模拟阅读器沿用 v2 的纸面与 `3 / 12` 页码**，使划选 chip 的「第 3 页」自洽。
5. **通知条位置**：放在 composer 顶部单独的 `notice-slot`（chips 行上方）28px 条，不替换 chips 行。
6. **图片缩略图是内联 `data:image/svg+xml`**，不产生外链；它是「模拟截图内容」而不是 UI 控件，配色写在图片内部，界面颜色仍全部走令牌。
7. **KaTeX CSS 会顺带加载 KaTeX 自带的数学字形字体**（npmmirror，200）。界面文字仍只用 `--font-ui` 系统栈。
8. **折叠条间距 6px** 是 §1.5 / §3.4 的明确值，虽然不在 4px 刻度上；单独命名为 `--gap-fold`。
9. **提问块宽度串**合并 §3.3 与 §5：`<360px` 90% → 默认 85% → `≥400px` 80% → `≥480px` 75%。
10. **术语与短标签**：界面短标签按 §3.2 / §4 用「回收站」，README、aria-label 与说明用完整术语「对话回收站」；其余用词按 `GLOSSARY.md`。
11. **文案表未给的正文**：折叠条里「携带全文」的说明写成 `整篇 PDF 附件文本已随本次提问携带。`；新对话在首条提问前显示「新对话」，首条提问后取前 30 字作临时标题；`.summary` 折叠态显示 `n 轮问答` / `还没有提问`。
12. **两个隐藏验收入口**：`?nomodel=1`（模型空态）与 `?corrupt=1`（损坏通知），switcher 只保留宽度 / 场景 / 重置。
13. **自动跟随规则**：首次加载、切换对话、`/new` 首轮、`/retry` 一律 `following=true` 并贴底；提交提问**无条件**跟随；只有用户主动上翻（滚轮 / 拖滚动条 / 键盘 / 触控）才置 false，程序渲染、流式追加与「回到最新」平滑滚动都不改写该标志；`renderThread` 非贴底时以实时 DOM `scrollTop` 复原；`setWidth` 在贴底态重新贴底。
14. **细滚动条按引擎分流**：Chromium 121+ 见到非 `auto` 的 `scrollbar-width` 会忽略 `::-webkit-scrollbar` 并退回带箭头的原生滚动条，所以标准属性只放在 `@supports not selector(::-webkit-scrollbar)` 里（Firefox / Zotero 走这里），Chromium 只走 8px 自定义 `::-webkit-scrollbar`。`.katex-display` 同样处理。
15. **textarea 竖滚动条**：`.ta` 默认 `overflow-y: hidden`，`autoGrow` 在 `scrollHeight > max-height` 时加 `.at-max` 切到 `auto`；320px 下占位符折成两行也不会冒出孤零零的竖滚动条。
16. **标题可点性靠 hover 背景显露**：无 hover 时标题区域无背景、无 chevron，保持「干爽」；hover / focus-visible 才给 `--bg-subtle` 背景和末尾 12px `chevron-down`。这与 §1.3「状态即入口、hover 才显露可点性」一致，也避免常驻箭头抢标题文字。
17. **折叠态的行为**：twisty 折叠 / 展开整个 body；折叠时 `.summary` 显示、`+` 仍可点（新建并展开）、「问 AI」先展开再聚焦。原型没有模拟 Zotero `_handleClick` 的「点行即折叠」，真实实现要在标题上 `stopPropagation`（见 header 备注）。
18. **流式演示节奏**为 150ms / 片段（共 9 片段）；`pauseStream()` / `scrollState()` / `setCollapsed()` 是验收专用调试句柄，不参与产品交互路径。
