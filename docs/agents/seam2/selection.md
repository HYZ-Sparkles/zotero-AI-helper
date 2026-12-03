# Seam 2 手工验收 · 划选「问 AI」（#18）

覆盖：`test/zotero/selection.test.ts`（草稿选段 chip、新替旧、移除、材料条与提问上下文里只固定选段/页码）与 `test/seam1/selection.test.ts`；入口的 DOM 查找（section 主体与 sidenav 按钮）由 `test/zotero/header-entry.test.ts` 覆盖，见 `docs/agents/zotero-host-constraints.md` 的「section 的 paneID 被宿主命名空间化」；只能手工：真实划选与「问 AI」点击、跨页选段、流式中再次划选、重启后的材料条。

## 场景 2b · 跨页选段与携带全文互斥

1. 跨第 2–3 页划选一段文字后点「问 AI」，发送提问。
   预期：chip 与材料条显示 `选中文字 · 第 2、3 页`，请求的 user message 含两页全文（页序递增）。
2. 打开该对话的「携带全文」后重复第 1 步。
   预期：全文在 system 里（`messages[0].content` 含 `SEAM2-FULLTEXT-7Q`）；user message 仍带选段与页码，
   但**不再重复**所在页全文（不带 `第 2 页全文：`）。

证据：`.seam2/logs/requests.jsonl` 对应记的 `messages[0].content` 与 `messages[1].content`。

## 手工场景

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 划选入口与焦点（**需手工**） | 先把右侧栏拖到收起，再划选文字点「问 AI」 | 右侧栏展开、AI Helper 激活、chip 就位、输入框聚焦，且没有自动发送 | 截图（本地）+ `.seam2/logs/requests.jsonl` 无新记录 |
| chip 新替旧与移除（**需手工**） | 连续划选两段文字各点一次「问 AI」；再点 chip 上的移除 | 始终只有一个 chip 且页码为最后一次选段；移除后变成通用提问，请求不再带选段 | 截图（本地）+ 请求体无「选段」段 |
| 流式中再次划选（**需手工**） | 发送一条慢流提问（含 `SEAM2-TRIGGER-SLOW`），回答过程中再划选并点「问 AI」 | 当前回答继续流式不中断、不新增请求；chip 更新为新选段，供下一次提问使用 | `.seam2/logs/requests.jsonl` 无并发新增 |
| 选中材料跨重启（**需手工**） | 选段提问后重启隔离 Zotero，重新打开该 PDF 的 Reader | 线程里的材料条仍在、仍可展开出选中原文；后续提问的历史回放带同一选段与页码 | `conversations/<key>.json` 中 `context.selection` 字段 |
