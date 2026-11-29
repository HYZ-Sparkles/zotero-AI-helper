# zotero-AI-helper

## 语言约定

- 讨论、grilling 拷问、issue / PR 正文、`docs/` 与 `GLOSSARY.md` 全部使用**中文**。
- 代码标识符（class / function / variable / 文件名）、commit type 前缀、GitHub label 名保持**英文**。
- `GLOSSARY.md` 条目格式见 `docs/agents/domain.md`（中文术语 + 英文代码标识符）。

## Git 提交约定

采用 Conventional Commits：

```
<type>(<scope>)!: <subject>

<body>

<footer>
```

- **type**：`feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert`
- **scope**：可选，模块 / context 名，如 `reader`、`triage`
- **subject**：中文，动词开头，不超过 50 字，不加句号
- **body**：可选，说明 what / why
- 破坏性变更：subject 末尾加 `!`，或在 footer 写 `BREAKING CHANGE: ...`
- 关联 issue：footer 写 `Closes #N`

示例：

```
feat(reader): 支持 PDF 批量导入

fix(triage): 修复 label 大小写不匹配

docs(agents): 新增 Agent skills 配置
```

纯约定，不引入 commitlint / husky 等工具。

## 分支约定

- `master` 是主干，也是 GitHub 默认分支，只承载仓库约定与决策文档：`AGENTS.md`、`GLOSSARY.md`、`docs/agents/`。这类全局文档直接提交到 master。
- 按 wayfinder 推进时，`research/<name>` 与 prototype 分支是**一次性资产分支**：从 master 切出，推送但不开 PR、不合并；成果通过 ticket 的 resolution comment 链接到分支文件。不要在 research 分支上再叠另一个 research 分支，也不要把它们合入 master，除非用户明确决定。
- 决策只认三处：地图 issue 的 Decisions so far、ticket 的 resolution comment、master 上的 `GLOSSARY.md`。调研笔记是证据不是决策；被后续决策取代的建议就地标注「已被 #N 取代」，不改写历史笔记。

## 仓库 guardrails

- 二进制不入库：`.githooks/pre-commit` 拒绝图片 / 媒体 / 可执行文件（白名单见脚本内 `ALLOWED`）。clone 后执行一次 `git config core.hooksPath .githooks` 启用；确需绕过用 `git commit --no-verify`，并在 body 写明理由。

## 子代理委派

- 一个 worker 只承担一个阶段；阶段之间开新 worker，brief 里给上一阶段的产出路径（分支、文件、README），不 resume（resume 会把上一阶段全部上下文带进来）。
- brief 写明文件改法：已存在且 >20KB 的文件（如 `prototype/sidebar.html`）只用 `edit` 改，新建文件才用 `write`；整文件重写是 worker 上下文最大的单项消耗。
- 验收靠测量：brief 要求读图 ≤ 3 张、其余用 DOM 量，交付必须附测量值；父会话复跑 `prototype/verify.mjs` 后再给用户看。

## Agent skills

### Issue tracker

Issues 存放在 GitHub Issues（`HYZ-Sparkles/zotero-AI-helper`），通过 `gh` CLI 操作。见 `docs/agents/issue-tracker.md`。

### Triage labels

使用五个默认 canonical labels：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。见 `docs/agents/triage-labels.md`。

### Domain docs

Single-context：repo 根目录 `GLOSSARY.md` + `docs/adr/`。条目使用中文术语格式，见 `docs/agents/domain.md`。

### Code style

注释默认稀有，只写代码、类型、测试、git 记录都表达不了的信息。禁止复述代码、变更历史、注释掉的代码、AI 口水，以及 `IMPORTANT` / `do not remove` 类气味注释。「为什么」超出一行进 `docs/adr/` 或 `GLOSSARY.md`，行内只留指针；解释 workaround 的注释先当重构信号处理。完整规则与审查清单见 `docs/agents/code-style.md`，依据见 `docs/notes/ai-code-comments.md`。
