# Seam 2 手工验收 · 对话持久化与重启恢复（#17）

覆盖：`test/zotero/persistence.test.ts`（对话文档写入后重新读取、附件间隔离、损坏与未知版本隔离、永久删除后的对话与无引用图片清理）与 `test/seam1/persistence.test.ts`；只能手工：真实重启恢复、真实附件切换 / 移动 / 重命名 / 重建、写盘失败只提示一次。

## 手工场景

<!-- prettier-ignore -->
| 场景 | 步骤 | 预期 | 证据 |
| --- | --- | --- | --- |
| 重启恢复 | 完成一次提问后关闭并重启隔离 Zotero，重新打开该 PDF 的 Reader | 侧边栏仍显示该对话与回答 | `conversations/<attachmentKey>.json` 存在且含两条 turn |
| 损坏恢复 | 往 `conversations/<key>.json` 写入非法 JSON 后重开 Reader | 原文件被改名为 `*.corrupt-<时间戳>`，从空对话开始，提示一次 | 目录文件名 + `.scaffold/logs/` |
| 两附件对话隔离 | 在 PDF A 提问后切到 PDF B 的 Reader，再切回 A | B 不显示 A 的对话；切回 A 恢复原对话与标题 | `conversations/` 下两个各自独立文件 |
| 移动或重命名后仍可打开 | 提问后在条目列表里重命名附件或其父条目，并移动到另一分类 | 重新打开该 PDF 的 Reader，对话仍在（文件名仍是同一个 key） | `conversations/<attachmentKey>.json` 未改名 |
| 删除后重建视为新附件 | 彻底删除该附件后重新导入同一份 PDF | 新附件从空对话开始，看不到旧对话 | 新 `<key>.json`；旧文件已被清理 |
| 回收站保留与彻底删除 | 先把附件移入回收站再恢复，然后再彻底删除 | 回收站期间对话保留；彻底删除后 `conversations/<key>.json` 消失、无引用图片被删除 | 数据目录文件名 |
| 写盘失败只提示一次 | 把 `conversations/` 设为只读后完成一次提问，再切换一次对话 | 输入区内联提示「对话保存失败」只出现一次，技术细节只在日志 | `.scaffold/logs/` |
