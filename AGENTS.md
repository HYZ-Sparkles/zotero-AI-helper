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

clone 后执行 `git config core.hooksPath .githooks` 会一并启用 `.githooks/commit-msg`，由它校验 type 白名单、subject 非空 / ≤50 字 / 不以句号结尾；语义（中文、动词开头）仍靠 review。

## 仓库 guardrails

- 提交检查：`.githooks/pre-commit` 拒绝冲突标记、空白错误和未列入白名单的二进制文件（白名单见脚本内 `ALLOWED`）。clone 后执行一次 `git config core.hooksPath .githooks` 启用；确需绕过用 `git commit --no-verify`，并在 body 写明理由。
- PR 检查：GitHub Actions 的 `check` job 运行 `lint:check`、`test:seam1`、`build`，`e2e` job 在隔离 Zotero dev 实例里运行 `test:e2e`；两者都通过才算 PR 绿。需人工制造条件的验收项仍以 `docs/agents/seam2-runbook.md` 与 `docs/agents/seam2/*.md` 的证据为准。
- 提交检查（格式）：`.githooks/pre-commit` 对暂存文件跑 `prettier --check`；失败时用 `npx prettier --write <file>` 修好再 `git add`。
- 提交检查（聚焦标记）：`.githooks/pre-commit` 拒绝暂存 `test/**/*.ts` 里的 `.only` 与静态 `it.skip` / `describe.skip` / `xit`（`this.skip()` 是运行时能力检测，允许；带 `.only` 的 e2e 只跑命中用例却仍以退出码 0 结束）。单用例迭代用临时 `.only`，跑完删掉；配方与实测耗时见 `docs/agents/seam2-runbook.md` 的「执行状态与判据」。
- 手工验收表：顶层 `docs/agents/seam2-runbook.md` 只留入场信息、四个核心场景摘要与盲区清单，各 ticket 的完整验收表在 `docs/agents/seam2/*.md`（场景全文见 `docs/agents/seam2/core.md`），按改动触发的指针见顶层「各 ticket 验收表」一节。
- 完成判据（可检查）：**关闭 spec issue 前必须 `npm run test:all` 全绿且 CI 的 `e2e` job 通过；缺 e2e 证据视为未完成**。细则见 `docs/agents/issue-tracker.md` 的「关闭 spec 的判据」。涉及 Web 全局、宿主 API 或布局的改动另需真机证据：按 `docs/agents/seam2-runbook.md` 的盲区清单验证（测试作用域 ≠ 插件沙箱）。

## 子代理委派

- 一个 worker 只承担一个阶段；阶段之间开新 worker，brief 里给上一阶段的产出路径（分支、文件、README），不 resume（resume 会把上一阶段全部上下文带进来）。
- brief 写明文件改法：已存在且 >20KB 的文件（如 `prototype/preferences-redesign.html`）只用 `edit` 改，新建文件才用 `write`；整文件重写是 worker 上下文最大的单项消耗。
- brief 写要跑的命令与路径，不写「已通过」结论；实测值只放报告（environment 是 source of truth，文档只是 cache）。
- 验收靠测量：brief 要求读图 ≤ 3 张、其余用 DOM 量，交付必须附测量值；父会话复跑 `prototype/verify.mjs` 后再给用户看。

## 实现导航

- 查证宿主行为（item pane、Reader、插件沙箱、Notifier）读 Zotero 源码：`ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 所在目录的 `app/omni.ja`（Zotero 自身 JS，`chrome/content/zotero/**`）与同目录 `omni.ja`（Gecko 与资源）。用 `unzip -o -q <ja> <单个路径>` 取单个文件，不要整包解压。
- 改 `src/modules/lifecycle/readerSection.ts` 或 item pane section 注册前，先读 `docs/adr/0001-mvp-implementation-decisions.md` 的「Zotero 10 item pane 传父条目」。

## code-review 约定

- 跑 `code-review` 时，除 diff 与 commit list 外，一并导出 `rg` 结果与测试文件清单给 reviewer。
- Spec 轴若发现完成标准未达成，verdict 必须写 BLOCK，不得 OK with notes。

## Agent skills

### Issue tracker

Issues 存放在 GitHub Issues（`HYZ-Sparkles/zotero-AI-helper`），通过 `gh` CLI 操作。见 `docs/agents/issue-tracker.md`。

### Triage labels

使用五个默认 canonical labels：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。见 `docs/agents/triage-labels.md`。

### Domain docs

Single-context：repo 根目录 `GLOSSARY.md` + `docs/adr/`。条目使用中文术语格式，见 `docs/agents/domain.md`。

### Code style

注释默认稀有，只写代码、类型、测试、git 记录都表达不了的信息。禁止复述代码、变更历史、注释掉的代码、AI 口水，以及 `IMPORTANT` / `do not remove` 类气味注释。「为什么」超出一行进 `docs/adr/` 或 `GLOSSARY.md`，行内只留指针；解释 workaround 的注释先当重构信号处理。完整规则与审查清单见 `docs/agents/code-style.md`，依据见 `docs/notes/ai-code-comments.md`。
