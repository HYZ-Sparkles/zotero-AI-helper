# 领域文档

Engineering skills 探索 codebase 时，应如何消费这个 repo 的 domain documentation。

## 探索前先读取这些

- repo 根目录的 **`GLOSSARY.md`**，或
- repo 根目录的 **`GLOSSARY-MAP.md`**（如果存在）：它指向每个 context 的一个 `GLOSSARY.md`。读取与当前话题相关的每个文件。
- **`docs/adr/`**：读取与你即将处理区域相关的 ADRs。在 multi-context repos 中，也检查 `src/<context>/docs/adr/` 中的 context-scoped decisions。

如果这些文件不存在，**静默继续**。不要标记缺失；不要提前建议创建。`/domain-modeling` skill（经由 `/grill-with-docs` 和 `/improve-codebase-architecture` 调用）会在 terms 或 decisions 实际被解决时懒创建它们。

## 文件结构

Single-context repo（大多数 repos）：

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multi-context repo（根目录存在 `GLOSSARY-MAP.md`）：

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 使用 glossary 的词汇

当你的输出命名某个 domain concept 时（issue title、refactor proposal、hypothesis、test name），使用 `GLOSSARY.md` 中定义的 term。不要漂移到 glossary 明确避免的 synonyms。

如果你需要的概念还不在 glossary 中，这是一个信号：要么你正在发明项目没有使用的语言（重新考虑），要么确实存在缺口（为 `/domain-modeling` 记录）。

## 标记 ADR 冲突

如果你的输出与现有 ADR 矛盾，明确指出，而不是静默覆盖：

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_

## 已落地的 ADR 只覆盖，不改正文

已经合入 `master` 的 ADR，正文保持采纳时的写法。决定变了就新写一份 ADR（连续编号），在它的状态栏写明取代了哪一份的哪几条；旧 ADR 只在状态栏加一句指向新 ADR，正文不动。这样「当时为什么这么定」和「后来为什么改」都读得到。

## 本地化：中文术语格式

本 repo 的 `GLOSSARY.md` 使用**中文术语为主、英文为代码标识符**的格式。这是对 `domain-modeling` skill 自带 `GLOSSARY-FORMAT.md` 中英文样式的本地覆盖。

术语表定义了的意思用术语表的词说，不偏移成别的词；通用词按通用义出现是正常的。

- **中文术语为 canonical**：讨论、grilling 拷问、issue 标题、文档统一使用中文术语。
- **括号内英文 = 代码标识符**：对应代码中的 class / function / field 名，必须与中文术语一一对应。没有代码落点的纯概念可省略括号。
- **定义与 `_避免_` 行用中文**：保持一两句，只写"是什么"，不写 implementation details。
- **通用编程概念不入表**：沿用原规则，只有本 context 独有的概念才属于这里。
- 条目放在 `## 术语` heading 下（替代原格式的 `## Language`）。
- **口径变更须经维护者确认**：`GLOSSARY.md` 的任何改动（新增、删除、改 `_避免_`）先在 grilling 或 issue comment 里经维护者同意再提交；不得为了让术语检查通过而改术语表。
- **通用词不入表**：组合得出、望文知义的词（如「对话列表」）不单列条目。
- **`_避免_` 只写中文**：代码标识符与括号内英文的对应靠 review，不靠禁词。
- **用户可见文案不归术语检查**：界面文案默认向术语表靠拢，允许为版式与可读性变通，变通须经维护者同意并在 issue / PR 里记录。
- **禁词只出现在 `GLOSSARY.md` 的 `_避免_` 行**：文档要提旧词就写「旧称见 `GLOSSARY.md`」，不加行内豁免标记。

条目样式（仅示意格式，不是本项目的既定术语）：

```md
## 术语

**文献（Item）**:
Zotero 中的一条引用记录，对应一个 PDF 附件或元数据条目。
_避免_: 旧词甲、旧词乙

**知识库（Library）**:
用户在 Zotero 中维护的全部文献集合，可按分类（Collection）组织。
_避免_: 书库、仓库
```

对照术语表质询时，用中文术语指代概念，例如："你的 glossary 把「文献」定义为 X，但你现在说的像是 Y —— 是哪个？"
