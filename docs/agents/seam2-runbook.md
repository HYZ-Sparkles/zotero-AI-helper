# Seam 2 验收剧本（真实 Zotero 侧载）

Seam 2 覆盖「真实 Zotero + 真实 Reader + 真实偏好面板」的使用场景，外部模型服务由本地假服务替代。
它分两半，**不要混为一谈**：

- **2a 自动化**：`npm test` 启动真实 Zotero（隔离 profile 与数据目录）跑 `test/zotero/**/*.test.ts`。
  能覆盖进程内的注册、请求与落盘断言（`persistence.test.ts` 覆盖对话文档写入后重新读取、
  附件间隔离、损坏与未知版本隔离、永久删除后的对话与无引用图片清理；`selection.test.ts` 覆盖草稿
  选段 chip、新替旧、移除、材料条与提问上下文里只固定选段/页码），
  **不能**覆盖真实重启、真实附件切换/移动/重命名/重建、真实划选/点击、header 与真实 Reader 宽度、
  reduced-motion 与密钥库故障（`test/zotero/layout.test.ts` 只用离屏探针量排版溢出、跟随与键盘行为）。
- **2b 手工**：本文档的剧本 + `npm run seam2`（起假服务 → 构建 → 侧载）。

无法自动化或本 ticket 未自动化的场景在文中显式标注「手工」，不伪装成已覆盖。

## 安全边界

- 只允许使用隔离目录：`.env` 里的 `ZOTERO_PLUGIN_PROFILE_PATH` / `ZOTERO_PLUGIN_DATA_DIR` 必须指向仓库外，
  绝不能指向用户主 profile 或主数据目录。`scripts/seam2/run.mjs` 会先校验 `.env` 存在且三个键齐全。
- 假服务只监听 `127.0.0.1:8787`，不访问外网。默认测试不使用真实密钥；本文使用测试密钥 `seam2-test-key`。
- 证据规则：截图只留本地（`.seam2/screens/`，已 gitignore），不入库；断言不做像素比对。
- 失败时报告：场景名、操作步骤、预期、实际、脱敏请求摘要、日志位置。

## 环境准备

```bash
cp .env.example .env      # 填写仓库外的隔离 profile / data 目录与 Zotero 可执行文件
npm run build             # 产物：.scaffold/build/zotero-ai-helper.xpi
npm test                  # 2a：真实 Zotero 内跑 test/zotero
npm run seam2             # 2b：假服务 + 构建 + 侧载，人工按本文操作
```

插件数据落在 `<DATA_DIR>/zotero-ai-helper/`：`profiles.json` 与 `conversations/<attachmentKey>.json`。

## 测试材料

1. 准备一份带文本层的多页 PDF，在**第 2 页正文**写入标记句 `SEAM2-FULLTEXT-7Q`，第 1 页不要出现。
   该文件只放在隔离数据目录里，不入库。
2. 侧载后在偏好面板保存：
   - 接口地址：`http://127.0.0.1:8787/v1`
   - 测试密钥：`seam2-test-key`
   - 模型名：`seam2-echo`
3. 假服务把请求体写入 `.seam2/logs/requests.jsonl`，其中 `Authorization` 已脱敏成 `Bearer ***`。

假服务的可验证回答：回答正文回显「命中的材料标记：…」，命中项取自以下标记句是否出现在请求里。

| 标记句               | 出现在哪里      | 用来证明                               |
| -------------------- | --------------- | -------------------------------------- |
| `SEAM2-PING-7Q`      | 首条提问正文    | 请求确实到达服务并能回传               |
| `SEAM2-FULLTEXT-7Q`  | PDF 第 2 页正文 | 携带全文真的附带了正文，而不是只有摘要 |
| `SEAM2-SELECTION-7Q` | 划选的文字      | 选段进入请求                           |

另有两个触发器：提问里包含 `SEAM2-TRIGGER-HTTP400` 时服务返回 HTTP 400；
包含 `SEAM2-TRIGGER-SLOW` 时按 260ms/字推流，用来手工测试停止。

## 四个核心验收场景

### 场景 1 · 通用提问

1. 打开主窗口里该 PDF 的 Reader tab，点右侧 sidenav 的 AI Helper。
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

### 场景 2b · 跨页选段与携带全文互斥

1. 跨第 2–3 页划选一段文字后点「问 AI」，发送提问。
   预期：chip 与材料条显示 `选中文字 · 第 2、3 页`，请求的 user message 含两页全文（页序递增）。
2. 打开该对话的「携带全文」后重复第 1 步。
   预期：全文在 system 里（`messages[0].content` 含 `SEAM2-FULLTEXT-7Q`）；user message 仍带选段与页码，
   但**不再重复**所在页全文（不带 `第 2 页全文：`）。

证据：`.seam2/logs/requests.jsonl` 对应记的 `messages[0].content` 与 `messages[1].content`。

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

## 手工场景（本 ticket 未自动化）

| 场景                            | 步骤                                                                                     | 预期                                                                                                                                        | 证据                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 重启恢复                        | 完成一次提问后关闭并重启隔离 Zotero，重新打开该 PDF 的 Reader                            | 侧边栏仍显示该对话与回答                                                                                                                    | `conversations/<attachmentKey>.json` 存在且含两条 turn |
| 独立 Reader 无入口              | 用「在新窗口中打开」打开独立 Reader                                                      | 右侧无 AI Helper 入口，划选弹窗无「问 AI」                                                                                                  | 截图（本地）                                           |
| 划选入口与焦点（**需手工**）    | 先把右侧栏拖到收起，再划选文字点「问 AI」                                                | 右侧栏展开、AI Helper 激活、chip 就位、输入框聚焦，且没有自动发送                                                                           | 截图（本地）+ `.seam2/logs/requests.jsonl` 无新记录    |
| chip 新替旧与移除（**需手工**） | 连续划选两段文字各点一次「问 AI」；再点 chip 上的移除                                    | 始终只有一个 chip 且页码为最后一次选段；移除后变成通用提问，请求不再带选段                                                                  | 截图（本地）+ 请求体无「选段」段                       |
| 流式中再次划选（**需手工**）    | 发送一条慢流提问（含 `SEAM2-TRIGGER-SLOW`），回答过程中再划选并点「问 AI」               | 当前回答继续流式不中断、不新增请求；chip 更新为新选段，供下一次提问使用                                                                     | `.seam2/logs/requests.jsonl` 无并发新增                |
| 选中材料跨重启（**需手工**）    | 选段提问后重启隔离 Zotero，重新打开该 PDF 的 Reader                                      | 线程里的材料条仍在、仍可展开出选中原文；后续提问的历史回放带同一选段与页码                                                                  | `conversations/<key>.json` 中 `context.selection` 字段 |
| 320 / 372 / 620px（**需手工**） | 拖动右侧栏宽度到三档；`test/zotero/layout.test.ts` 只量离屏探针                          | 无横向溢出，状态行与 header 不折行，输入区贴底                                                                                              | 截图（本地）+ `scrollWidth ≤ clientWidth`              |
| 回答排版与公式（**需手工**）    | 让假服务返回表格、长代码行、`$$…$$` 与 `$…$`                                             | 段落 / 列表 / 标题 / 代码 / 表格 / 引用按原型排版，代码、表格、display 公式各自横向滚动；公式样式与字体取自 `content/vendor/katex/`，无外链 | 截图（本地）+ 构建产物含 `content/vendor/katex/`       |
| 跟随与回到最新（**需手工**）    | 流式中上翻线程，再点「回到最新」                                                         | 上翻即停止跟随并露出按钮；程序渲染与平滑回底不改跟随状态；回底后按钮隐藏                                                                    | 截图（本地）+ 手工观察滚动位置                         |
| 输入框与焦点（**需手工**）      | 输入多行文本超过 160px；Tab / Shift+Tab 走输入区与「回到最新」；打开系统「减少动态效果」 | 44→160px 自动增长后自身滚动；焦点环可见可辨；reduced-motion 下无过渡                                                                        | 截图（本地）+ 系统动效开关                             |
| 无 twisty / 独占高度            | 观察 section 头部与高度                                                                  | 没有折叠三角，section 占满剩余高度，线程独立滚动                                                                                            | 截图（本地）                                           |
| 损坏恢复                        | 往 `conversations/<key>.json` 写入非法 JSON 后重开 Reader                                | 原文件被改名为 `*.corrupt-<时间戳>`，从空对话开始，提示一次                                                                                 | 目录文件名 + `.scaffold/logs/`                         |
| 两附件对话隔离                  | 在 PDF A 提问后切到 PDF B 的 Reader，再切回 A                                            | B 不显示 A 的对话；切回 A 恢复原对话与标题                                                                                                  | `conversations/` 下两个各自独立文件                    |
| 移动或重命名后仍可打开          | 提问后在条目列表里重命名附件或其父条目，并移动到另一分类                                 | 重新打开该 PDF 的 Reader，对话仍在（文件名仍是同一个 key）                                                                                  | `conversations/<attachmentKey>.json` 未改名            |
| 删除后重建视为新附件            | 彻底删除该附件后重新导入同一份 PDF                                                       | 新附件从空对话开始，看不到旧对话                                                                                                            | 新 `<key>.json`；旧文件已被清理                        |
| 回收站保留与彻底删除            | 先把附件移入回收站再恢复，然后再彻底删除                                                 | 回收站期间对话保留；彻底删除后 `conversations/<key>.json` 消失、无引用图片被删除                                                            | 数据目录文件名                                         |
| 写盘失败只提示一次              | 把 `conversations/` 设为只读后完成一次提问，再切换一次对话                               | 输入区内联提示「对话保存失败」只出现一次，技术细节只在日志                                                                                  | `.scaffold/logs/`                                      |
| 密钥无明文                      | 保存密钥后检查 `profiles.json` 与日志、截图                                              | 只有 `oskv1:` 前缀密文；日志、界面、报告均无明文                                                                                            | `grep -c oskv1: profiles.json` ≥ 1                     |

## 停止与出错的现场操作

1. 提问里带 `SEAM2-TRIGGER-SLOW`，等半截回答出现后点停止。
   预期：立刻停止读取，已显示内容保留，末尾显示「已停止」，**不是**错误行。
2. 提问里带 `SEAM2-TRIGGER-HTTP400` 再发一次。
   预期：线程内出现 `回答失败：超过模型上下文上限`（服务端错误信息命中上下文提示时为该文案），
   不自动重试（`.seam2/logs/requests.jsonl` 只新增一条记录），该出错行在下一轮请求里原样回放。
3. 流式期间再次按 Enter。
   预期：不产生第二个请求（日志无并发新增）。
