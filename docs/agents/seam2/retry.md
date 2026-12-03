# Seam 2 手工验收 · `/retry` 与所见即所得历史（#24）

覆盖：`test/seam1/history.test.ts`（线程里可见的提问、正常回答、停止后的半截回答与单行出错摘要按原样回放；思考不回放；每条历史提问只带自己的选段/页码/图片，携带全文的历史提问不再重复页全文；非多模态在回放层再剥一次；真实请求体与可见线程一致）、`test/seam1/retry.test.ts`（`/retry` 命令识别、三种终态撤回的原子性、材料回填、空态安全、标题联动与撤回后重发）与 `test/zotero/retry.test.ts`（真实 Zotero 内的撤回、落盘读回、不自动发送、修改后重发、首轮标题恢复与重新生成）；只能手工：下表七项。

实现是 `conversation/service.ts#retractLastTurn`（原子撤回一轮 + 标题回退）、
`pipeline/history.ts#retryDraft`（线程 → 输入区的材料映射）与 `ui/panel.ts#retryLastTurn`（回填并落盘，不重发）。

下面几行只能手工核对，**需手工**。

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 三种终态可撤回（**需手工**） | 分别在正常完成、`SEAM2-TRIGGER-SLOW` 停止后、`SEAM2-TRIGGER-HTTP400` 出错后输入 `/retry` 回车 | 该轮提问与回答从线程消失，输入区回填该轮提问文字；没有产生新请求 | 截图（本地）+ `.seam2/logs/requests.jsonl` 无新增 |
| 材料回填（**需手工**） | 划选第 2 页后提问，再 `/retry`；随后带图片提问再 `/retry` | 输入区出现 `选中文字 · 第 2 页` chip 与图片缩略图，可移除也可再添加；只回填不重发 | 截图（本地）+ `conversations/<key>.json` 的 `context.selection` |
| 不自动发送也不存档（**需手工**） | `/retry` 后什么都不做，等 10 秒 | 线程仍少一轮、输入区仍是回填内容；命令文本不进线程；`conversations/<key>.json` 里没有 `/retry` 字样 | 同一 JSON 文件 + 无新请求 |
| 修改后重发（**需手工**） | 回填后改文字或删掉 chip，再按 Enter | 只有这次 Enter 产生新请求；请求的历史只有保留下来的轮次 + 本轮提问 | `.seam2/logs/requests.jsonl` 该条的 `messages` |
| 没有可重试轮次（**需手工**） | 在空对话里输入 `/retry` 回车 | 输入区内联提示「没有可重试的轮次」；没有请求、对话不变 | 截图（本地）+ 日志无新增 |
| 首轮标题联动（**需手工**） | 首轮 AI 标题出现后 `/retry`；再发一次首轮；另用一个对话手动改名后 `/retry` | 撤回后 header 恢复临时标题；新的首轮正常完成后标题再次生成（日志多一条 `stream: false`）；手动标题不因 `/retry` 改变 | 日志 + `conversations/<key>.json` 的 `title` / `titleSource` |
| 撤回首轮后重启（**需手工**） | 撤回首轮后关闭并重启隔离 Zotero，重开该 PDF 的 Reader | 该对话不在列表里（没有轮次的对话不落盘），不出现半截历史 | `conversations/<key>.json` 的 `conversations` 数组 |
