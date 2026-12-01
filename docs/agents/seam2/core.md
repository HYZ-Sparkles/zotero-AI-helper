# Seam 2 手工验收 · 四个核心场景（#14 / #18 / #19 / #15）

覆盖：`test/zotero/smoke.test.ts`（插件初始化、Reader section 与偏好面板注册）、`test/zotero/readerPane.test.ts`（真实 Reader tab 里量上下文面板 section 与输入区高度）、`test/zotero/selection.test.ts`（草稿选段 chip 与提问上下文）；只能手工：本文件四个场景（真实 Reader tab、真实点击与真实划选）。

以下四段涉及真实 Reader tab、真实点击与真实划选，自动化造不出这些条件；按本文操作后把结果记入验收记录，判据见「执行状态与判据」。

### 场景 1 · 通用提问

1. 打开主窗口里该 PDF 的 Reader tab，点右侧 sidenav 的 AI Helper（图标应出现；
   若仍不可见按入口缺陷上报，不要继续往下做）。
2. 输入 `请只回答这句：SEAM2-PING-7Q`，按 Enter。
3. 观察回答。

预期：回答逐字流式出现；出现思考条（`思考中…` → 完成后收起）；输入区底部状态行出现 token 数；
`.seam2/logs/requests.jsonl` 新增一条 `stream: true` 记录，`hits.prompt` 为 `true`。

证据：`.seam2/logs/requests.jsonl` 最后一条；`.scaffold/logs/` 中无错误行。

### 场景 2 · 划选后「问 AI」

1. 在同一 PDF 的**第 2 页**（含 `SEAM2-FULLTEXT-7Q` 与 `SEAM2-SELECTION-7Q` 的那一页）划选一段文字，
   确保选段里包含 `SEAM2-SELECTION-7Q`。
2. 点击选择弹窗里的「问 AI」。
3. 观察右侧栏与输入区，然后输入 `这段在讲什么`，按 Enter。

预期：右侧栏若处于收起状态则自动展开；AI Helper section 被激活；输入区出现 chip
`选中文字 · 第 2 页`，输入框已聚焦且**没有自动发送**（线程里仍只有历史内容）；
发送后请求同时带选段与第 2 页全文：`.seam2/logs/requests.jsonl` 该条的 `messages[1].content`
（user）含 `选段标记` 与 `SEAM2-FULLTEXT-7Q`，且带 `第 2 页全文：` 字样；`messages[0].content`
（system）不带 `SEAM2-FULLTEXT-7Q`。注意整篇全文与页全文用同一个标记句，靠所在消息区分。

证据：`.seam2/logs/requests.jsonl` 最后一条的 `messages`；线程里提问块下方的材料条可展开出选中原文。

### 场景 3 · 携带全文

1. 打开对话级「携带全文」。
2. 提问「这篇文献第 2 页讲了什么」。
3. 观察回答。

预期：回答含「全文第 2 页标记」，说明请求带上了整篇正文；此时 system 里**不含摘要**；
首次打开开关后不再重复提取 PDF（第二次提问时 `.scaffold/logs/` 无新的提取日志）。

证据：`.seam2/logs/requests.jsonl` 中 `hits.fullText` 为 `true`，以及请求体 `messages[0].content` 含全文。

### 场景 4 · 切换另一组模型配置后重问

1. 在偏好面板把模型名改为 `seam2-text-only` 并保存。
2. 回到侧边栏重问 `SEAM2-PING-7Q`。

预期：请求成功，`.seam2/logs/requests.jsonl` 中新记录的 `model` 为 `seam2-text-only`；
旧记录的模型名不被改写。

证据：同一日志文件里相邻两条记录的 `model` 字段。
