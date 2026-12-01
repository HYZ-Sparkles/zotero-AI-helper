# Seam 2 手工验收 · AI 对话标题（#23）

覆盖：`test/seam1/title.test.ts`（请求边界：只有首条提问与回答前 1000 字、不带文献标题/摘要/全文/选段/图片、沿用思考参数且不额外设 `max_tokens`、不进入历史与用量；首轮 ok 只发一次，停止/出错/追问不发；失败、超时、空正文保留临时标题；手动改名竞态与标题归一化截断）与 `test/zotero/title.test.ts`（真实 Zotero 内标题落到 `conversations/<key>.json` 后读回为 `ai`、失败保留 `temp`、手动改名后晚到结果被丢弃）；只能手工：标题到达与刷新、标题输入边界、不进入历史与用量、停止与出错不触发、重启恢复、手动标题优先。

下面几行只能手工核对，**需手工**。

假服务对非流式请求直接回显 `buildAnswer(body)`，客户端按 10 字截断，所以标题会是回显正文的前 10 个字；
这足以证明请求走了独立非流式通道，不用于评估标题质量。

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 标题到达与刷新（**需手工**） | 新对话提问一次，等回答结束 | 数秒内 header 标题与对话列表都从临时标题换成 AI 短标题（≤10 字），线程内容不变、不写第二条回答 | `.seam2/logs/requests.jsonl` 新增一条 `stream: false` 记录 |
| 标题输入边界（**需手工**） | 看上面那条 `stream: false` 记录的 `messages` | 只有一条 user message，内容是提问 + 回答前 1000 字；没有 system、摘要、全文、选段、`image_url`，且要求「不超过 10 个字」 | 同一日志文件的 `body.messages` |
| 不进入历史与用量（**需手工**） | 标题出现后在同一对话追问一次 | 新请求只有 system + 两条 turn 历史（提问/回答各一），没有标题请求；状态行 usage 仍来自流式回答 | 两条记录的 `messages` 与状态行截图（本地） |
| 停止与出错不触发（**需手工**） | 先用 `SEAM2-TRIGGER-SLOW` 提问后点停止；再用 `SEAM2-TRIGGER-HTTP400` 提问 | 两次都只有一条 `stream: true` 记录，没有标题请求；标题保持临时标题 | `.seam2/logs/requests.jsonl` 无 `stream: false` 记录 |
| 重启恢复（**需手工**） | 首轮 AI 标题出现后关闭并重启隔离 Zotero，重开该 PDF 的 Reader | header 与对话列表仍显示该 AI 标题，不是临时标题 | `conversations/<key>.json` 的 `title` 与 `titleSource: "ai"` |
| 手动标题优先（**需手工**） | AI 标题出现后手动改名，再重启一次 | 重启后仍是手动标题（`titleSource: "manual"`），不会被旧的 AI 标题覆盖 | 同一 JSON 文件的 `title` / `titleSource` |
