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

## 仓库 guardrails

- 二进制不入库：`.githooks/pre-commit` 拒绝图片 / 媒体 / 可执行文件（白名单见脚本内 `ALLOWED`）。clone 后执行一次 `git config core.hooksPath .githooks` 启用；确需绕过用 `git commit --no-verify`，并在 body 写明理由。
- 原型自检：`ego-browser nodejs -e "await import('file:///E:/git_program/zotero-AI-helper/prototype/verify.mjs')"` 跑 DESIGN.md §9 全部自检项，交付前运行；`?shots` 重拍本地截图。见 `prototype/README.md`。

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
