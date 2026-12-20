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

**PR 可以发出但是不准进行合并，合并交给人工进行。**

## 仓库 guardrails

- 提交检查：`.githooks/pre-commit` 拒绝冲突标记、空白错误和未列入白名单的二进制文件（白名单见脚本内 `ALLOWED`）。clone 后执行一次 `git config core.hooksPath .githooks` 启用；确需绕过用 `git commit --no-verify`，并在 body 写明理由。
- PR 检查：GitHub Actions 的 `check` job 运行 `lint:check`、`test:unit`、`build`，`e2e` job 在隔离 Zotero dev 实例里运行 `test:e2e`；两者都通过才算 PR 绿。
- 提交检查（格式）：`.githooks/pre-commit` 对暂存文件跑 `prettier --check`；失败时用 `npx prettier --write <file>` 修好再 `git add`。
- 提交检查（聚焦标记）：`.githooks/pre-commit` 拒绝暂存 `test/**/*.ts` 里的 `.only` 与静态 `it.skip` / `describe.skip` / `xit`（`this.skip()` 是运行时能力检测，允许；带 `.only` 的 e2e 只跑命中用例却仍以退出码 0 结束）。单用例迭代用临时 `.only`，跑完删掉。
- 提交检查（术语）：`.githooks/pre-commit` 与 `lint:check` 都跑 `npm run check-terms`，从 `GLOSSARY.md` 的 `_避免_` 派生禁词，只扫 `src` / `test` 的注释与标识符、`docs`（`docs/adr/` 除外）与本文件；**新增术语只改 `GLOSSARY.md`**。用户可见文案不归它管。
- push 检查：`.githooks/pre-push` 跑 `npm run build`，不通过拒绝 push；绕过用 `git push --no-verify` 并在 PR 正文写明理由。
- 类型检查：`lint:check` 含 `tsc -p tsconfig.test.json`，覆盖 `test/` 全部（unit、e2e、e2e 重启）。
- 完成判据（可检查）：**关闭 spec issue 前必须 `npm run test:all` 全绿且 CI 的 `e2e` job 通过；缺 e2e 证据视为未完成**。细则见 `docs/agents/issue-tracker.md` 的「关闭 spec 的判据」。涉及 Web 全局、Zotero API 或布局的改动另需 CI e2e 通过。
- 内测期数据策略：当前为内测版，不做数据向下兼容——遗留格式（旧 schema 版本、废弃字段、迁移代码）用最简方式直接改掉，不写兼容分支。

## 子代理委派

- 一个 worker 只承担一个阶段；阶段之间开新 worker，brief 里给上一阶段的产出路径（分支、文件、README），不 resume（resume 会把上一阶段全部上下文带进来）。
- brief 写明文件改法：已存在且 >20KB 的文件（如 `prototype/preferences-redesign.html`）只用 `edit` 改，新建文件才用 `write`；整文件重写是 worker 上下文最大的单项消耗。
- brief 写要跑的命令与路径，不写「已通过」结论；实测值只放报告（environment 是 source of truth，文档只是 cache）。
- 验收靠测量：brief 要求读图 ≤ 3 张、其余用 DOM 量，交付必须附测量值；父 session 复跑 `prototype/verify.mjs` 后再给用户看。
- **变异验证必须真红**：用测试锁死行为后，临时回退实现/数据验证至少一条用例失败、且失败信息指向症状，再恢复；「改了代码测试仍绿」是假绿——测试数据没触发路径或断言太松，停下查原因再继续，不要接受假绿。
- **测试环境对齐要有断言**：布局/几何探针必须对「环境与生产一致」有可失败的断言（如 `compatMode === "CSS1Compat"`、Zotero 的基础样式表已载入、视口语义真实），不能只靠注释承诺；像素阈值只锚在已验证的对齐基线上。

## 编排对话的职责边界

`/implement-spec` 这类编排流程下，编排对话承担：开分支、写 brief、合并、跑验收、操作 CI 与 issue。源码、diff、issue 正文的阅读发生在子代理里；要引用某段内容时，先把它落到文件再传绝对路径（`/tmp/<spec>.md`、`git diff > /tmp/<name>.diff`）。要在这里读某段代码时，先 `rg -n` 定位再 `read` 带 `offset`/`limit`（≤80 行）。

fresh worktree 缺依赖、而安装依赖违反全局「环境变更边界」时，退化为串行分支：每个 ticket 用自己的 branch，完成后合并回 integration branch，不开 worktree。

实施流程本身见 `implement-spec` skill；本节只写本仓库的边界与退化路径。

## 实现导航

- 查证 Zotero 行为（item pane、Reader、插件沙箱、Notifier）读 Zotero 源码：`ZOTERO_PLUGIN_ZOTERO_BIN_PATH` 所在目录的 `app/omni.ja`（Zotero 自身 JS，`chrome/content/zotero/**`）与同目录 `omni.ja`（Gecko 与资源）。用 `unzip -o -q <ja> <单个路径>` 取单个文件，不要整包解压。
- 改 `src/modules/lifecycle/readerSection.ts` 或 item pane section 注册前，先读 `docs/agents/zotero-host-constraints.md` 的「Zotero 10 item pane 传父条目」。
- **本地 Zotero 跟到最新 10.x：CI 自动取最新 10.x（`.github/workflows/ci.yml` 不钉补丁版本，只断言主版本为 10，实际版本见 job summary 与 e2e 日志首行），本地看 `D:/APPS/Zotero/app/application.ini` 的 `Version`，落后就升级本地 Zotero；本地绿 ≠ CI 绿**。涉及 Web 全局 / Zotero 的 CSS / iframe / 原生弹层的改动，默认要 push 后看 CI e2e。本地无法复现的，验证走 push + CI，不在本机改系统环境。
- 跑测试与看结果：见 `docs/agents/testing.md`（一条阻塞命令 + `.e2e/last-run.json`）。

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
