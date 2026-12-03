# Seam 2 手工验收 · 对话列表与新建对话（#21）

覆盖：`test/zotero/conversations.test.ts`（列表 popover 的排序、当前项高亮、↑↓ / Enter / Escape 与焦点回归、就地改名的 Enter / Escape / 空串、移入回收站后项消失与计数、空态文案、`/new` 与未知斜杠命令识别、新建用例、模型记忆写盘后读回）；只能手工：真实点击 header 标题与加号、流式中新建先停止、重启后切回对话恢复当时模型。

只能手工的是真实点击 header 标题与加号、流式中新建先停止、重启后切回对话恢复当时模型，
对应下表四行（`对话列表 popover`、`两种新建入口`、`流式中新建`、`模型记忆与重启`）。
标题点击依赖宿主 section header 的 `collapsible-section .head .title`（Zotero 10.0.8 没有 `.label` 节点），
见 `docs/agents/zotero-host-constraints.md` 的「section header 的标题节点是 `.head .title`」；监听是否挂上、点击是否真的开出 popover
由 `test/zotero/header-entry.test.ts` 用合成点击覆盖，真实鼠标点击仍需手工。

## 手工场景

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 对话列表 popover（**需手工**） | 完成一次提问后点 header 对话标题；再按 ↑↓ / Enter / Escape；点铅笔改名、点垃圾桶 | 标题下方出现无头部、无第二个加号的列表；当前项高亮；键盘可选中、Esc 关闭后焦点回到标题；改名 Enter 确认、Esc 取消、空串不生效；垃圾桶项消失且回收站计数 +1 | 截图（本地） |
| 两种新建入口（**需手工**） | 先在已提问对话里点 header 加号；再输入 `/new` 回车 | 两个入口行为一致：旧对话保留在列表、新对话标题为「新对话」、输入框聚焦；当前对话为空时再新建无变化 | 截图（本地）+ `conversations/<key>.json` 里没有空对话 |
| 流式中新建（**需手工**） | 用 `SEAM2-TRIGGER-SLOW` 提问，半截回答出现时点加号 | 当前请求先停止（旧对话留下「已停止」半截回答并落盘），随后切到新对话 | `.seam2/logs/requests.jsonl` 无并发新增；旧对话含停止轮 |
| 未知命令（**需手工**） | 输入 `/foo` 后回车 | 不发送、不产生请求；输入区显示「未知命令 /foo」内联提示，没有自动补全菜单 | `.seam2/logs/requests.jsonl` 无新增 |
| 模型记忆与重启（**需手工**） | 对话 A 用配置甲的模型乙提问；切到对话 B 用配置丙提问；重启隔离 Zotero 后切回 A | A 恢复为配置甲 + 模型乙（不是默认模型），B 为配置丙；`conversations/<key>.json` 的 `currentProfileId` / `modelByProfile` 一致 | JSON 字段 + 列表与底行显示 |
