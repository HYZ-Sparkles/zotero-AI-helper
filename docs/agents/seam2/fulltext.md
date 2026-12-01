# Seam 2 手工验收 · 携带全文与扫描版（#19）

覆盖：`test/seam1/fulltext.test.ts`（全文进入 system、摘要互斥、无摘要不回退、选段去重、开关切换、空全文拒绝、内容 hash 去重与引用计数）与 `test/zotero/fulltext.test.ts`（真实 Zotero 里的开关 DOM 与状态、整篇按页提取、开关与全文落盘后重新读取、引用归零）；只能手工：真实 Reader 其他页句子、真实扫描版 PDF、重启后的缓存复用。

真实 Reader 的其他页句子、真实扫描版 PDF 与重启后的缓存复用无法在默认测试里造出来，按下面手工验证。

引用计数按「实际携带全文的提问条数」累加（`fullTexts[hash].referenceCount`）；`#25` 彻底删除对话时按每条带
`fullTextHash` 的提问调用 `releaseFullTextReferences`，归零的条目直接从文档移除（全文存在 JSON 里，没有独立文件）。

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 其他页测试句子被发送（**需手工**） | 打开「携带全文」，提问「这篇文献第 2 页讲了什么」 | 回答含「全文第 2 页标记」；请求 `messages[0].content` 含 `第 2 页` 与 `SEAM2-FULLTEXT-7Q`；不含 `文献摘要` | `.seam2/logs/requests.jsonl` 中 `hits.fullText` 为 `true` |
| 缓存复用（**需手工**） | 同一对话再提问一次；随后重启隔离 Zotero 重开该 PDF 再提问 | 只有首次打开开关时出现 `整篇全文提取` 调试行，之后两条提问都不再有该行；请求体仍带全文 | `.scaffold/logs/` 中该调试行只出现一次 + `conversations/<key>.json` 的 `fullTexts` |
| 扫描版拒绝（**需手工**） | 换一份无文本层的扫描版 PDF，点「携带全文」 | 开关保持关闭；输入区提示 `扫描版 PDF 没有可提取的文字，可截图后作为图片提问`；随后提问的请求体 `messages[0].content` 不含 `文献全文`，也不含任何 OCR 文本 | 截图（本地）+ `.seam2/logs/requests.jsonl` |
| 开关按对话保存（**需手工**） | 对话 A 打开开关并提问，切到对话 B；重启后再切回 A | B 的新请求带摘要、不带全文；重启后 A 仍为开启并直接复用缓存 | `conversations/<key>.json` 里各对话的 `carryFullText` 与 `fullTexts` 引用计数 |
| PDF 原地替换不刷新（**需手工**） | 关闭 Reader 后用同名文件替换该附件内容，再打开「携带全文」 | 仍使用缓存的旧全文，不重新提取（MVP 不检测原地替换） | 同上调试行不新增 + `fullTexts` 条目未变 |
