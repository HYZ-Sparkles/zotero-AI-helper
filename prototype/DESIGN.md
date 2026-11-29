# Zotero AI Helper 侧边栏 · 原型设计规范（v3）

> 状态：#7 第二轮原型的**约束性规范**。子代理据此实现 `prototype/sidebar.html`；用户据此评审。
> 上一轮（`research/prototype-sidebar-v2`，commit `15871f2`）被否的原因在**元素层**而不在布局层：饱和蓝气泡、只有两级灰度、Unicode 字符冒充图标、折叠条与气泡贴死、底部状态行与按钮基线错位、公式裸文本。本文先把"基本元素怎么搭"定死，布局骨架交给三个 variant（§8）。
> 术语以仓库根目录 `GLOSSARY.md` 为准。

**一句话方向**：嵌在阅读器里的安静工具——看起来像 Zotero 自己的面板，读起来像一段排好版的文章，用起来像一个顺手的输入框。

---

## 1. 设计原则

1. **原生于 Zotero。** 继承阅读器信息面板的字体、灰度、hairline 边框、32px 的 section header。不引入聊天 App 的视觉词汇：饱和色气泡、大圆角卡片、渐变、投影卡片。
2. **回答是文档，不是消息。** 用户是在"读"，所以回答按阅读排版：14px、行高 1.65、段落节奏清晰；表格 / 代码 / 公式各有容器且自带横向滚动。
3. **状态即入口。** 携带全文开关、当前对话标题、当前模型——它们的可见状态本身就是入口；hover 时才显露可点性（箭头 / 背景），不额外加按钮。每个动作只有一种入口（#8）。
4. **一种强调色。** 整个界面只有一个 accent，且只用于：焦点环、开关开态、发送键激活态、流式光标、链接、"正在思考"指示。提问块、折叠条、chip 全部用中性灰阶，不染色。
5. **亲密性与节奏。** 4px 间距刻度。一轮"提问 → 材料条 → 思考条 → 回答"是一个 group；group 间距（20px）> group 内间距（8px）> 折叠条之间（6px）。线程的呼吸感只来自这三档，不要第四种。
6. **流畅。** 所有状态变化 120–240ms 有过渡；流式期间有明确的"正在写"信号；自动滚动尊重用户意图（上翻即停、露出「回到最新」）；没有布局跳动。
7. **320px 是底线。** 320–620px 任何宽度下：不横向溢出、底部状态行不折行（可截断）、header 不换行。
8. **只做必要的。** 没有操作栏（复制 / 重新生成 / 反馈）、没有建议问题、没有头像、没有时间戳。线程里不显示文献标题 / 摘要 / system 文字。

---

## 2. 设计令牌（Design tokens）

全部以 CSS 自定义属性定义在 `:root`，组件**只引用令牌**。交付前自检：`grep -nE '#[0-9a-fA-F]{3,8}' prototype/sidebar.html` 只允许命中 `:root` 块。实现时这些令牌一一映射到 Zotero 的 CSS 变量（如 `--color-background`、`--color-border`），本文数值是"贴近 Zotero 10 / Win 11 的近似值"。

### 2.1 颜色

```css
:root {
  /* 中性面 */
  --bg:             #ffffff;   /* 面板背景 */
  --bg-subtle:      #f6f5f4;   /* 折叠条、chip、菜单 hover、代码块（Zotero 面板灰）*/
  --bg-pressed:     #eceae8;   /* 按下态、行内 code */
  --bg-overlay:     #ffffff;   /* popover / menu / tooltip */

  /* 边框 */
  --border:         #c9c6c4;   /* 输入框、可交互控件 */
  --border-hairline:#e4e2e0;   /* 分隔线、折叠条、表格 */
  --border-strong:  #a8a4a1;   /* hover 加深 */

  /* 文字：三级灰 + 禁用（tertiary 在白底对比度 ≥ 4.5:1）*/
  --text:           #1c1c1c;
  --text-secondary: #5c5956;
  --text-tertiary:  #767270;
  --text-disabled:  #b8b4b1;
  --text-inverse:   #ffffff;

  /* 强调色（唯一）*/
  --accent:         #2f5ec4;
  --accent-hover:   #264da6;
  --accent-subtle:  #eaf0fa;   /* 选中项底色、菜单当前项 */
  --accent-ring:    rgba(47, 94, 196, .28);

  /* 语义 */
  --danger:         #b3372b;   --danger-bg:  #fbeceb;
  --warning:        #8a5a00;   --warning-bg: #fdf4e3;
  --success:        #2b7a4b;

  /* 特殊 */
  --question-bg:    #f1f4f9;   /* 提问块：比 accent-subtle 更灰的蓝灰，不抢回答 */
  --scrim:          rgba(255, 255, 255, .72); /* 「未发送」遮罩（白色，压在缩略图上）*/

  --shadow-popover: 0 1px 2px rgba(0,0,0,.06), 0 6px 20px rgba(0,0,0,.10);
}
```

规则：
- 线程内、输入区、折叠条、chip **一律无阴影**；阴影只给 popover / menu / tooltip。
- `--accent` 出现的面积总量在任一屏内要小：焦点环、开关轨道、一枚 24px 发送键、一条光标、若干链接。看到第二块"蓝色区域"就是错。
- 暗色模式不在本轮范围；令牌化即可，不要写死。

### 2.2 字体

```css
--font-ui:   "Segoe UI", "Segoe UI Variable Text", -apple-system, BlinkMacSystemFont,
             "Helvetica Neue", "PingFang SC", "Microsoft YaHei UI", Arial, sans-serif;
--font-mono: "Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace;
```

- Win 11 下拉丁字落到 Segoe UI、中文落到微软雅黑，与 Zotero 10 一致。**不加载任何 Web 字体。**
- 字号刻度（只用这五档）：

| 令牌 | 值 | 用途 |
|---|---|---|
| `--fs-micro` | 11px | 状态行、「已停止」、chip 内辅助文字、分组标题 |
| `--fs-small` | 12px | 元信息、折叠条标签、菜单项、tooltip、出错行、思考过程正文、代码 |
| `--fs-body` | 13px | UI 基准：输入框、提问、header、列表项、表格 |
| `--fs-reading` | 14px | 回答正文 |
| `--fs-reading-lg` | 15px | 回答内标题（h1–h3 统一） |

- 行高：UI 1.4；提问 1.5；回答 1.65；代码 1.5；思考过程 1.6。
- 字重：只有 400 / 600（header 标题、回答内标题、列表当前项）。不用 700。
- 数字：状态行、时间、页码用 `font-variant-numeric: tabular-nums`。
- 不用 <11px；不用全大写（中文无此需要，英文缩写如 PDF / AI 保持原样）。

### 2.3 间距、圆角、尺寸

- 间距刻度：`--sp-1: 4px; --sp-2: 8px; --sp-3: 12px; --sp-4: 16px; --sp-5: 20px; --sp-6: 24px; --sp-8: 32px`。组件内一切间距只能取刻度值。
- 圆角：`--r-sm: 4px`（chip、折叠条、图标按钮、tooltip）/ `--r-md: 6px`（输入框、菜单、代码块、提问块以外的容器）/ `--r-lg: 8px`（仅提问块）。没有 pill（开关轨道除外）；没有 >8px。
- 固定高度（不随内容变）：

| 元素 | 高度 |
|---|---|
| header（单行 section header） | 32px |
| 折叠条 | 28px |
| chip | 22px（图片 chip 为 40px 方形缩略图）|
| 图标按钮 | 24 × 24（命中区即 24）|
| 菜单 / 列表项 | 28px |
| 底部状态行 | 20px（**始终预留**，无内容也占位）|
| textarea | 最小 44px（2 行）→ 最大 160px，自动增长 |

- 内边距：面板水平 12px（<400px）/ 16px（≥400px）；线程上下 16px；输入区上 8px 下 8px；折叠条左右 8px；菜单项左右 8px。
- 图标：16px、`stroke-width: 1.5`、圆角线帽的线性 SVG（Lucide 风格），**全部内联**，同一图标在所有地方尺寸一致。**禁止** emoji、禁止用 Unicode 字符（▲ ▼ ∧ ✕ ⏎ …）冒充图标。chevron / close / plus / arrow-up / square / image / file-text / text-select / brain / trash / pencil / undo / check / arrow-left 全部是 SVG。
- 图标命名（Lucide 名）：`chevron-down` `chevron-left` `x` `plus` `arrow-up`（发送）`square`（停止）`image`（添加图片）`file-text`（携带全文）`text-select`（选中文字）`brain`（思考过程）`trash-2` `pencil` `undo-2`（恢复）`check`。

### 2.4 动效

```css
--dur-fast: 120ms; --dur-base: 180ms; --dur-slow: 240ms;
--ease: cubic-bezier(.2, .8, .2, 1);
```

- hover / pressed：`--dur-fast`；只动画 `background-color` `color` `border-color` `opacity` `transform`。
- popover / menu 出现：opacity 0→1、translateY(4px)→0、scale(.98)→1，`--dur-fast`；消失同长。
- 折叠展开：`grid-template-rows: 0fr → 1fr`，`--dur-base`；chevron 旋转 180°。
- 发送 ↔ 停止：两枚 SVG 叠放 crossfade `--dur-fast`。
- 流式光标：回答末尾 2px 宽、1em 高的 `--accent` 竖条，`blink 1s steps(2)`。
- 思考条 live 态：左侧 2px `--accent` 竖线，`pulse 2s` 透明度 .4↔1。
- 列表项删除：height + opacity `--dur-base`。
- 尊重 `prefers-reduced-motion: reduce`：全部过渡 0ms。
- 不做：弹跳、放大回弹、粒子、超过 240ms 的过渡、视差。

---

## 3. 组件规范

每个组件给：结构 / 状态 / 行为。所有组件在三个 variant 中外观一致；variant 只改它们的位置与组合（§8）。

### 3.1 Header 区（单行，32px；Zotero section header，宿主渲染，原型里模拟）

- 结构：`[16px section 图标] <对话标题> ……… [plus]`。对话标题并入 section header 的标题槽（`section.label`），不再有单独的「AI Helper」行 + 对话标题行；section 身份靠图标与 sidenav tooltip。
- 对话标题：`--fs-body` 600 `--text`，超长 ellipsis；整块可点，hover / focus-visible 时 `--bg-subtle` 背景 + 末尾显露 12px `chevron-down`（`--text-tertiary`）；无 hover 时无背景、无 chevron。
- 右：sectionButtons 只放 `plus`（新建对话，§3.12），**全界面唯一的新建入口**。不放「…」菜单——偏好设置走 Zotero 自己的入口。
- 不折叠：section 设 `no-collapse`，无 twisty、无 `.summary` 槽、无折叠态。理由：AI Helper 占满右侧面板，折叠没有意义；收起面板是宿主（`ZoteroContextPane.collapsed`）的事。#12 决议 1 已定：AI Helper 独占右侧面板、不与 Info / Notes 堆叠、不提供「占满高度」切换，twisty 不恢复。
- 临时标题（首条提问前 30 字）与 AI 标题样式相同，不做区分。
- 点击标题 → 打开对话列表（§3.2）。

### 3.2 对话列表（内容规范；呈现见 §8）

- 无头部：popover 直接是列表项（新建入口只在 header，§3.1）。
- 列表项 28px：标题 13px ellipsis + 右侧 12px `--text-tertiary` 相对时间（`3 分钟前` / `昨天` / `11 月 20 日`）。
- 当前对话：`--accent-subtle` 背景 + 600 字重。
- hover：`--bg-subtle`；时间淡出，右侧显露两枚 24px 图标按钮：`pencil`（重命名）、`trash-2`（移入回收站）。
- 重命名：标题原位变输入框（13px，`--accent` 边框 + ring，宽 = 列表宽 − 图标区）；Enter / blur 确认，Esc 取消；空串不生效。
- 删除：项 height+opacity 淡出；回收站入口计数 +1 即反馈，不弹 toast。
- 底部：hairline 分隔 + 「回收站」入口行（`trash-2` + 文字 + 有内容时右侧计数）。
- 空态：居中 `还没有其他对话` 12px `--text-tertiary`。
- 回收站视图：头部 `chevron-left` + `回收站`；项：标题 + 11px `删除于 3 天前 · 27 天后彻底删除`；hover 显露 `undo-2`（恢复）/ `trash-2`（彻底删除）；空态 `回收站是空的`。
- 键盘：↑↓ 移动、Enter 选中、Esc 关闭；打开时 focus 第一项，关闭时 focus 回到对话标题。

### 3.3 线程 · 提问（Question）

- 右对齐块，`max-width: 85%`（≥480px 时 75%），`--question-bg` 背景，`--r-lg`，padding 8px 12px，13px/1.5 `--text`，`overflow-wrap: anywhere`。
- 无头像、无「你」、无时间戳。一条提问一块，不合并。
- variant B 探索"引用行"替代（§8），A / C 用本规范。

### 3.4 线程 · 折叠条（思考过程 / 附带材料，同一视觉语言）

- 一行 28px：`--bg-subtle` 背景、hairline 边框、`--r-sm`、padding 0 8px。
- 左：`chevron-down` 12px（展开时旋转 180°）+ 类型图标 16px + 标签 12px `--text-secondary`。右：无。
- 标签文案：

| 条 | 流式中 | 完成 | 特殊 |
|---|---|---|---|
| 思考过程 | `思考中…`（左 2px accent 竖线 pulse）| `思考过程 · 8 秒` | 被停止：`思考过程 · 已停止`；模型无 reasoning：**不显示此条** |
| 选中文字 | — | `选中文字 · 第 3 页` | — |
| 图片 | — | `2 张图片` | — |
| 携带全文 | — | `携带全文` | — |

- 不写字数。
- 展开：内容区 `grid-rows` 过渡；思考过程正文 12px/1.6 `--text-secondary`，`max-height: 200px` 内滚动；选中文字原文用引用样式（左 2px `--border` 竖线，13px/1.6）；图片显示 48px 缩略图行。
- 思考条：流式中**默认展开**，完成后**自动收起**（用户在流式中手动点过的，保持用户选择）。
- 位置：材料条紧跟提问下方、思考条在回答上方；条与条之间 6px。
- 材料条是一条一条（A / B）还是合并一条 `附带：选中文字 · 第 3 页 · 2 张图片`（C）由 variant 决定；合并时展开区用小标题分段。

### 3.5 线程 · 回答（Answer）

- 左对齐、占满线程宽度（不缩进、无气泡、无背景），14px/1.65 `--text`。
- 排版：
  - 段落间距 10px。列表 `padding-left: 20px`，项间距 4px，bullet 色 `--text-tertiary`；有序列表用数字。
  - 标题 h1–h3 统一 15px 600，上 16px 下 6px，不再放大（侧栏窄）。
  - 链接 `--accent`，无下划线，hover 下划线。
  - 行内 code：`--bg-pressed`，3px 圆角，12px mono，padding 1px 5px。
  - 代码块：`--bg-subtle`、hairline、`--r-md`、12px/1.5 mono、padding 10px 12px、`max-width: 100%; overflow-x: auto`；右上角可放 11px `--text-tertiary` 语言标签。
  - 表格：`border-collapse`，hairline 外框 + 行线，表头 `--bg-subtle` 600 13px，单元格 padding 6px 8px；外层容器 `max-width: 100%; overflow-x: auto`；不斑马纹。
  - 公式：KaTeX。display 公式容器 `overflow-x: auto; max-width: 100%`；行内公式不折行。
  - 引用块：左 2px `--border` 竖线，`--text-secondary`。`hr`：hairline。
- 流式态：末尾光标（§2.4）；内容只增不跳。
- 结束态：无操作栏。
- 停止态：半截回答原样保留，末尾另起一行 11px `--text-tertiary` `已停止`。
- 出错态：在回答位置显示出错行（§3.6），不留空回答。

### 3.6 出错行（inline error row）

- `--danger-bg` 背景、1px `--danger`（40% 不透明度）边框、`--r-sm`、padding 6px 10px、12px `--danger`。
- 文案：`回答失败：请求超时 ｜ 输入 /retry 撤回并重发`；`/retry` 用行内 code 样式（底色白 60%）。
- 它留在线程、原样发送——视觉上要"像一条记录"，不要"像一个弹窗"。

### 3.7 输入区

三段（从上到下）：chips 行（有则显示）→ textarea → 底部行 `[状态行] …… [模型 ▾]`。携带全文开关、图片按钮、发送键的位置是 variant 轴（§8）；元素本身如下。

- **容器**：上方 hairline；背景 `--bg`；上 8px 下 8px；popover 从此向上展开。
- **textarea**：13px/1.5；min 44px → max 160px 自动增长；边框 1px `--border`、`--r-md`、padding 8px 10px；focus：`--accent` 边框 + 2px `--accent-ring` 环；无 resize 手柄；若该 variant 内嵌发送键，右下预留 28px。
- **键盘**：Enter 发送、Shift+Enter 换行；`event.isComposing === true` 时**绝不**发送；Tab 在 chip 间移动。
- **发送 / 停止键**：24px 图标按钮 `--r-sm`。空输入：`arrow-up` `--text-disabled`，不可点；有输入：`--accent` 填充 + 白色 `arrow-up`；流式中：`--accent` 填充 + 白色 `square`；hover 加深 `--accent-hover`。
- **图片按钮**：24px 图标按钮 `image`；非多模态模型下 disabled（`--text-disabled`）+ tooltip `当前模型不支持图片`。
- **携带全文开关**：`携带全文` 12px `--text-secondary` + 28×16 轨道（off `--border`，on `--accent`，knob 12px 白，位移 120ms）；整块可点；对话级，新对话默认关；扫描版：disabled + tooltip `扫描版 PDF 没有可提取的文本，可截图后作为图片提问`。
- **选中 chip**：22px，`--bg-subtle`、hairline、`--r-sm`、12px；内容 `text-select` 14px + `选中文字 · 第 3 页` + `x` 14px（hover `--text`）；hover chip 本体 → tooltip 显示原文前 40 字 + `…`；一条提问只带一段，新替旧。
- **图片 chip**：40px 方形缩略图（`object-fit: cover`，`--r-sm`），右上角 16px 圆形 `x`（白底 hairline）；历史图片在非多模态模型下加 `--scrim` 遮罩 + 居中 11px `未发送`。
- **模型按钮**：文字按钮 12px `--text-secondary`：`<配置> · <模型>`（如 `Magpie · GLM-5.4`）+ `chevron-down` 12px；hover `--text` + `--bg-subtle`；点击 → 模型选择 popover：按配置分组（组标题 11px `--text-tertiary`，上 8px 下 2px），项 28px 13px，当前项左 `check` 14px + `--accent-subtle`；无任何配置时显示 `尚未配置模型 · 打开偏好设置`。
- **状态行**（左下）：11px `--text-tertiary`，tabular-nums，`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`，**单行**：`缓存命中 94% · 上下文 9.9% · 103K/1.0M`；首次回答前 / 无 usage 时空白但高度保留；与右侧模型按钮 `align-items: center` 对齐。
- **未知命令**：输入 `/xxx` 回车 → 不发送；textarea 下方出现 11px `--warning` 行 `未知命令 /xxx`；再次输入即消失。
- **通知（notice）**：输入区相关的一次性提示（非多模态拒图、扫描版拒绝开关、对话文件损坏）显示在 chips 行位置的 28px 条：`--warning-bg` + hairline + 11px `--warning`（损坏用 danger 色），4s 后淡出。不用系统 toast、不用 modal。
- **空输入 + 发送**：无操作。

### 3.8 空状态（新对话）

- 线程区垂直居中两行：`就这篇文献提问` 13px `--text-secondary`；`划选文字后点「问 AI」可附带选中段落；打开「携带全文」可问全文` 12px `--text-tertiary`，居中，max-width 240px。
- 无按钮、无建议问题、无插画、**不显示文献标题**（线程里显示的即发送的）。

### 3.9 划选弹窗「问 AI」

- 左侧模拟 PDF 页：划选 → 浮动弹窗（Zotero 官方 `renderTextSelectionPopup` 风格：白底、hairline、`--shadow-popover`、`--r-md`、内含 28px 高按钮），其中「问 AI」为 accent 文字按钮 + `text-select` 图标。
- 点击：宿主面板若收起则先展开（#12 决议 2：通过主窗口 `ZoteroContextPane.collapsed / togglePane()`，不用 `reader.setContextPaneOpen`）；chip `选中文字 · 第 N 页` 就位；textarea 聚焦。

### 3.10 滚动与自动跟随

- 线程容器 `overflow-y: auto; overscroll-behavior: contain`；滚动条 8px（`scrollbar-width: thin` + webkit 自定义：thumb `--border`，hover `--border-strong`，track 透明）。
- 流式跟随：仅当 `scrollHeight − scrollTop − clientHeight < 48px` 时跟随；否则在输入区上方 8px 居中显示「↓ 回到最新」浮动按钮（popover 样式，12px，`arrow-down` 图标）；点击平滑滚到底并隐藏。

### 3.11 焦点与可达性

- 所有可交互元素 `:focus-visible`：2px `--accent` outline，offset 2px。
- 对比度：`--text-tertiary` 只用于白 / `--bg-subtle` 底上的 ≥11px 文字。
- 语义：折叠条 `aria-expanded`；开关 `role="switch"`；列表 `role="listbox"` + `aria-selected`；popover 打开时 focus 进入、关闭时回到触发元素；Esc 关闭最上层。
- 全部操作键盘可达。

### 3.12 图标按钮（通用）

- 24×24，图标 16px 居中，`--r-sm`，默认 `--text-secondary` 无背景；hover `--text` + `--bg-subtle`；pressed `--bg-pressed`；disabled `--text-disabled`；focus-visible 同 §3.11。带 tooltip 的按钮 hover 400ms 后出现。

### 3.13 Popover / Menu / Tooltip（通用）

- popover / menu：`--bg-overlay`、hairline、`--shadow-popover`、`--r-md`、padding 4px；项 28px、13px、padding 0 8px；hover `--bg-subtle`；出现动画 §2.4；点击外部 / Esc 关闭。
- tooltip：`--bg-overlay`、hairline、`--shadow-popover`、`--r-sm`、12px `--text-secondary`、padding 4px 8px、max-width 260px；400ms 延迟出现。

---

## 4. 文案表

| 位置 | 文案 |
|---|---|
| 占位符 | `提问，或 /new 新建对话 · /retry 撤回上一条` |
| 出错行 | `回答失败：<摘要> ｜ 输入 /retry 撤回并重发`（摘要 ≤ 20 字，无技术细节）|
| 超限 | `回答失败：超过模型上下文上限，建议关闭携带全文或新建对话 ｜ 输入 /retry 撤回并重发` |
| 停止 | `已停止` |
| 思考（流式）| `思考中…` |
| 思考（完成）| `思考过程 · 8 秒` |
| 选中 chip | `选中文字 · 第 3 页` |
| 图片条 | `2 张图片` |
| 状态行 | `缓存命中 94% · 上下文 9.9% · 103K/1.0M` |
| 未知命令 | `未知命令 /foo` |
| 列表空态 | `还没有其他对话` |
| 回收站空态 | `回收站是空的` |
| 回收站项 | `删除于 3 天前 · 27 天后彻底删除` |
| 非多模态 | `当前模型不支持图片，图片未添加` |
| 扫描版 | `扫描版 PDF 没有可提取的文本，可截图后作为图片提问` |
| 损坏 | `对话记录读取失败，已从空开始` |
| 模型空态 | `尚未配置模型 · 打开偏好设置` |
| 空状态 | `就这篇文献提问` / `划选文字后点「问 AI」可附带选中段落；打开「携带全文」可问全文` |
| 回到最新 | tooltip `回到最新` |

规则：不用「您」、不用感叹号；中英文之间加空格；分隔符用 `·`（U+00B7）两侧空格；命令用 code 样式；标点全角；省略号用 `…`。

---

## 5. 布局与响应

- 三段：header 固定；线程 `flex: 1; min-height: 0`；输入区 `flex-shrink: 0` 固定底部。
- 宽度档：320（底线）/ 372（原型与验收档）/ 620（最大）。插件不设默认宽度，沿用宿主当前宽度（#12 决议 4）。
  - `<360px`：header 右侧只留图标；提问块 `max-width: 90%`。
  - `≥400px`：面板 padding 16px；提问块 80%。
  - `≥520px`：代码块 / 表格 padding 加 4px。
- 不横向溢出硬规则：所有 `pre` / `table` / `.katex-display` / 长单词容器 `max-width: 100%; overflow-x: auto`；flex 子项 `min-width: 0`；提问与回答 `overflow-wrap: anywhere`。
- 原型外壳：与 v2 同——左侧模拟 Zotero reader（工具栏 + PDF 首页 + sidenav），右侧为本面板；面板宽度由底部 switcher 调（320 / 372 / 620）。
- switcher：深色高对比 pill，明显不属于设计；含 `← A · 经典三段 →`、宽度分段控件、场景开关（`下次请求失败` / `扫描版 PDF` / `非多模态模型`）、`重置`。`←` `→` 切 variant（focus 不在输入元素时）。
- **切换 variant 时保留对话数据、输入草稿与滚动位置**——同一内容对比不同骨架，这是本轮最重要的比较方式。

---

## 6. 状态矩阵（每个组件都要有）

`default` · `hover` · `focus-visible` · `pressed` · `disabled` · `streaming` · `error` · `stopped` · `empty` · `loading`（仅思考条）。

README 里逐组件列出已实现的状态；缺一个就写明缺哪个。

---

## 7. 反模式清单（出现任意一条即退回）

1. 饱和蓝色提问气泡、渐变、投影卡片、>8px 圆角。
2. 灰度只有两级；元信息与正文同色同重。
3. 间距随意：折叠条贴着提问块、底部状态行与模型按钮基线错位、header 与线程首项距离为 0。
4. emoji / Unicode 字符冒充图标；图标尺寸不一。
5. hover 无反馈、切换无过渡、折叠生硬跳变。
6. 公式裸文本（`√d_k`、上划线 hack）、代码块无背景、表格默认边框。
7. 输入区堆成四行；320px 折行或溢出。
8. 中文输入法选词时 Enter 误发送。
9. 线程里出现文献标题 / 摘要 / system 文字。
10. 复制 / 重新生成 / 点赞等操作栏。
11. 一屏内出现第二块 accent 面积。
12. 线程内出现阴影。

---

## 8. 三个 variant（骨架不同，元素相同）—— 已选定 A，B / C 作废

共享：全部令牌、组件样式、外壳、演示数据、switcher。不同：输入区组成、线程节奏、对话列表呈现。实现上共用组件 CSS，布局差异写在 `.v-A` / `.v-B` / `.v-C` 作用域下，方便用户"要 A 的输入区 + B 的线程"这样拆着选。

| | **A · 经典三段** | **B · 文稿式** | **C · 上下文条** |
|---|---|---|---|
| 输入区 | chips 行 → 工具行 `[携带全文 ◯] [图片] ……… [发送]` → textarea → `[状态] …… [模型 ▾]` | chips 行 → textarea（发送键内嵌右下、图片键内嵌左下）→ `[携带全文 ◯] [状态…] …… [模型 ▾]` | 常驻上下文条（横向可滚）`[携带全文 ◯] [选中 chip] [图片 chip] [+ 图片]` → textarea（发送键内嵌右下）→ `[状态] …… [模型 ▾]` |
| 空输入时行数 | 3 | 2 | 3 |
| 线程节奏 | group：提问块右对齐 → 材料条逐条 → 思考条 → 回答 | 文稿：提问为左 2px accent 竖线的引用行（不右对齐、无块）→ 材料 / 思考条缩进 12px → 回答 | 同 A，但材料条**合并**为一条 `附带：选中文字 · 第 3 页 · 2 张图片` |
| 对话列表 | 标题下拉 popover（锚定标题行下方）| 侧滑：覆盖整个面板宽的层，顶部 `← 返回` | popover + 顶部分段 `对话 ｜ 回收站`（切换不换页）|
| 要回答的问题 | 发送键在输入框上方是否顺手？ | 提问不用块、线程像一页文稿是否更"读"？开关挤在底行是否可接受？| 把"附带"做成常驻可见的一条，上下文透明是否更直观？ |

**结论（2026-11-28）**：选定 **A · 经典三段**。B 的引用行提问与 C 的常驻上下文条都被否：前者让线程失去"提问有块、回答是文"的节奏，后者在 320px 挤压内容且常驻信息与折叠条重复。原型、截图与 README 只保留 A，B / C 仅作为被否方向记录。

---

## 9. 交付物与自检

- 分支 `research/prototype-sidebar-v3`（从 master 切，push，不开 PR）。
- 文件：
  - `prototype/DESIGN.md`（本文）
  - `prototype/sidebar.html`（单文件；A 单 variant）
  - `prototype/README.md`（打开方式、A 的骨架说明、状态矩阵、自检结果、**自行决定的细节**清单）
  - 截图**不入库**：`prototype/screens/` 已在 `.gitignore`，用 ego-browser 本地生成，README 只记录清单与生成方式。
- 外链：允许从 npmmirror（`https://registry.npmmirror.com/<pkg>/<ver>/files/...`）加载 `marked` 与 `KaTeX`（css + js），URL 需 `curl -I` 验证 200；加载失败时回退为纯文本 / `<code>` 渲染，不报错。字体只用系统栈。其余零外链。
- 自检清单（由 `prototype/verify.mjs` 在 ego-browser 里一键执行，README 中逐条打勾）：
  1. 320 / 372 / 620 × A：面板容器 `scrollWidth ≤ clientWidth`。
  2. 组件 CSS 无硬编码颜色（§2 grep）。
  3. 交互全通：流式 / 停止 / 出错 + `/retry` / `/new` / 未知命令 / 划选「问 AI」/ 携带全文 + 扫描版拒绝 / 非多模态拒图与「未发送」遮罩 / 对话列表增删改 + 回收站 / 模型切换 / 输入法 Enter 不误发。
  4. console 无报错。
  5. 截图 ≥ 8 张：{372, 320, 620, 流式中, 出错或停止, 对话列表, 模型选择, 标题 hover}，本地生成、不入库。
- Commit：Conventional Commits，中文 subject，scope `prototype`。
