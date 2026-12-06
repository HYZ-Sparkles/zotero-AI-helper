# 调研笔记：AI 时代的代码注释规范

> 调研对象：2024–2026 AI 辅助编程语境下的工程实践者（Matt Pocock、Lauren Tan "poteto"/PStack、Armin Ronacher、Addy Osmani、Mitchell Hashimoto、Thorsten Ball），Anthropic / OpenAI / Cursor 官方文档与系统提示词；Ousterhout 作经典基线，2025–2026 文献作实证反方。
> 方法：只用一手来源（本人博客、本人仓库 SKILL.md / AGENTS.md / CLAUDE.md、官方提示词与文档、文献页）。二手转述仅用于定位；X 原帖本环境不可抓取，已标注。英文短引为原话，「推断」单独标注。
> 日期范围：2025-06-12（Ronacher）至 2026-11-18（Pocock 视频页更新）；仓库按本次抓取 `main`。

## 结论

1. **主流不是「不写注释」，而是「稀有且只承载代码承载不了的信息」**。OpenAI 官方 starter prompt："Add succinct code comments that explain what is going on if code is not self-explanatory... Usage of these comments should be rare." 禁的是复述型注释，不是全部。（high）
2. **注释会误导后续 agent：有条件肯定**。Ronacher 说 AI 留下的 "breadcrumbs" 在依赖升级后会被后续 agent 沿用过时模式；Pocock 说注释是 "more surface the agent has to update"、workaround 旁注释是 "fig leaf"；实证显示过时/错误注释使生成偏向历史实现或降低 pass@1。**但没有一人主张「代码是唯一真相」**：PStack `/why` 恰恰要求 "Answer from the record, not the code"。准确表述是「可执行结构 > 散文注释」。（high）
3. **最激进规则来自 PStack**：`comment-sicko` 以 "I hate comments" 开场，默认全删，仅 5 类例外；"Surprises in our own code are meat"，必须靠重命名/抽取/类型/架构消除。（high）
4. **约定进结构与指令文件，而非散落注释**：PStack `/correct` "Write docs or agent rules last, only for judgment calls. Nothing fails when an agent skips them."；Anthropic "Only write down what Claude can't find by reading the repo"；Cursor "Use a linter instead."。（high）
5. **经典基线在「why not what」上一致、在「写多少」上冲突**：Ousterhout 视注释为设计的一部分；AI 实践者因维护成本与过时风险把它压缩到极少。采纳时应显式说明这是对经典的权衡。（medium）

---

## 发现

### 1. Lauren Tan（poteto）/ PStack

- **身份与仓库（high）**：[pstack README](https://github.com/cursor/plugins/blob/main/pstack/README.md) 原话："i'm [poteto](https://x.com/poteto)... i've worked with millions of lines of code at Meta, Netflix, and Cursor. i'm also on the react core team where i help build and maintain react compiler." 仓库 `github.com/cursor/plugins/tree/main/pstack`，MIT，拼作 **pstack**。入口 `/poteto-mode`，另有 `/no-comments` `/correct` `/why` `/how` `/unslop` 等、24 条 principle、22 个 playbook、2 个子代理。见 [skills 目录](https://github.com/cursor/plugins/tree/main/pstack/skills)、[08-principles.md](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/08-principles.md)。父 session 给的 `@sugarpirate_` 未在一手来源出现，见「矛盾」。
- **"2500 PRs"（medium）**：二手一致指向 X 帖 `https://x.com/poteto/status/2102050467505430555`（**2026-09-21**），标题 "Here's How I Shipped 2,500 PRs Last Month to Production"；演讲口述约 2,000。本环境 x.com 不可抓取，**未能直核原帖**。按指示记为「用户转述，部分核实」，不作确定事实。
- **`comment-sicko`（high）**：[agents/comment-sicko.md](https://github.com/cursor/plugins/blob/main/pstack/agents/comment-sicko.md)："I hate comments... Narration, banners, commented-out corpses, workaround sermons. I want them all." 例外仅："Legal or license headers. / Non-obvious behavior forced by an external dependency, platform, vendor, or protocol we cannot reshape. Surprises in our own code are meat. Kill them and mark the exact symbol `MUST KILL` for rename, extract, type, or rearchitecture that makes the behavior obvious without prose. / `// prettier-ignore`. Lint suppressions survive only when their rule is faulty, pedantic, or style-only. / Doc comments that define a public API contract. / Issue or RFC links that explain a constraint code cannot express." 判定："When I am not sure a keep clause applies, the comment dies."；"`IMPORTANT`, `do not remove`, `too risky`, `fine for now`, and long justifications are scent, not conviction."
- **`/no-comments`（high）**：[SKILL.md](https://github.com/cursor/plugins/blob/main/pstack/skills/no-comments/SKILL.md)："Spawn Comment Sicko, fix accepted findings, and offer encodings for claimed constraints." 步骤 5："Constraint comments say `do not remove`, `do not change wording`, or `talk to X before changing`... Offer the cheapest in-scope type, runtime, test, or CI lint... If approved, encode then delete." 步骤 4："Remove every named workaround."
- **`/correct`（high）**：[SKILL.md](https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md)："Try architecture first, then types, then a lint whose error names the fix, then a test, and write docs last."；"Assume every contributor is an agent that sees only the files it opened, copies the nearest example, and takes the shortest path that compiles."；"Write docs or agent rules last, only for judgment calls. Nothing fails when an agent skips them."；"keep a table in the agent instruction file that pairs each rule with what enforces it."
- **`/principle-encode-lessons-in-structure`（high）**：[SKILL.md](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-encode-lessons-in-structure/SKILL.md)："Encode the rule as a lint, metadata flag, runtime check, or script instead of more text."；"If the fix is structural, only use the structural fix. The instruction is the symptom."
- **`/why`（high，反「代码唯一真相」）**：[SKILL.md](https://github.com/cursor/plugins/blob/main/pstack/skills/why/SKILL.md)："Answer from the record, not the code: read the commits and PR discussions that introduced the target and each later change... Cite what the authors wrote, mark your own inferences as inferences." **推断**：问「为什么」要看 commit/PR，简化成「代码唯一真相」是误读。
- **`/poteto-mode`（high）**：[SKILL.md](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md)："Before commit → `/deslop`... Before review → no-comments."

### 2. Matt Pocock

- [Watch me ship a 21,000-line feature](https://www.aihero.dev/watch-me-ship-a-21-000-line-feature-with-mattpocock-skills~ez95n)，Updated **2026-11-18**（posts 索引 Nov 19）。原话："My comments, in short: too many code comments, everywhere (more surface the agent has to update, and often just notes to itself from one session)."；"On comments: 18% of lines in the new feature were comments, against a 12% repo average. The comment next to a workaround often acts as a fig leaf. If you were banned from writing the comment, you might not take the workaround. Pushed to be more aggressive, the audit found 22 comments that could simply be deleted, 18 workarounds that need changing, and three that should be ADRs."（high）
- 落点："All 12 comments had one root cause: nothing in my written standards covered them, and the existing docs taught the opposite, with thousands of instances on main."；"The fixes became ratcheted lint checks, doc fixes, and issues on my skills repo."；"The glossary describes the application as it is now, as does the code. The ADRs explain why we made those decisions."（high）
- [CLAUDE.md](https://github.com/mattpocock/skills/blob/main/CLAUDE.md)（[AGENTS.md](https://github.com/mattpocock/skills/blob/main/AGENTS.md) 为其符号链接）与 [implement/SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/implement/SKILL.md) **没有注释硬规则**；只有 "No em-dashes anywhere in this repo's prose (... code comments)"。**推断（medium）**：其注释立场主要在视频实测/retro，尚未固化为 skill 条款。

### 3. Armin Ronacher

[Armin Ronacher's Thoughts and Writings](https://lucumr.pocoo.org/2025/6/12/agentic-coding/)，**2025-06-12**："The AI likes to leave all kinds of breadcrumbs lying around when writing code that can turn into confusion later. For instance I have seen the agents leave useful comments about why it chose one path over another. If you nilly-willy let the AI upgrade libraries where some of those decisions no longer make sense, you now might have the AI continue making a now outdated pattern."（high）替代方案："Have the agent do 'the dumbest possible thing that will work'."、"Prefer functions with clear, descriptive and longer than usual function names over classes."；日志可观察性 + `CLAUDE.md` 指令。**推断（high）**：用本地化结构与指令替代行内解释。

### 4. Addy Osmani

[My LLM coding workflow going into 2026](https://addyosmani.com/blog/ai-coding-workflow/)，**2026-01-04**："Finally, guide the AI with comments and rules inside the prompt... LLMs are literalists - they'll follow instructions, so give them detailed, contextual instructions." 此处 "comments" 指**提示词内说明**；另："If the AI generates something convoluted, I'll ask it to add comments explaining it, or I'll rewrite it in simpler terms."（high）——注释是理解失败的补救之一，与「改写更简单」并列。无数量/类型硬规则。**推断（medium）**：立场比 Pocock/Poteto 温和。

### 5. Mitchell Hashimoto

[My AI Adoption Journey](https://mitchellh.com/writing/my-ai-adoption-journey)，**2026-02-05**："anytime you find an agent makes a mistake, you take the time to engineer a solution such that the agent never makes that mistake again."；"For simple things, like the agent repeatedly running the wrong commands or finding the wrong APIs, update the AGENTS.md (or equivalent)... Each line in that file is based on a bad agent behavior."（high）[Vibing a Non-Trivial Ghostty Feature](https://mitchellh.com/writing/non-trivial-vibing) 中 "descriptive function names, parameters, todo comments" 是给 agent 的任务脚手架，非维护用解释。**推断（medium）**。

### 6. Thorsten Ball

二手称 2026-10-25 在 X 发《How I work with Agents... as of October 2026》15 条（[整理](https://explainx.ai/blog/how-i-work-with-agents-thorsten-ball-15-rules-october-2026-guide)）。x.com 不可抓取，未取原文，且二手内容与注释无直接条款。**不列为注释立场来源**。

### 7. 官方提示词与文档

- **OpenAI Codex starter prompt（high）**：[Codex Prompting Guide](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)，**2026-02-25**："Add succinct code comments that explain what is going on if code is not self-explanatory. You should not add comments like 'Assigns the value to the variable', but a brief comment might be useful ahead of a complex code block that the user would otherwise have to spend time parsing out. Usage of these comments should be rare."；"Codex-cli automatically enumerates these files and injects them into the conversation; the model has been trained to closely adhere to these instructions." → **不是「除非要求否则禁止注释」**。
- **Anthropic（high）**：[Best practices for Claude Code](https://code.claude.com/docs/en/best-practices)（当前文档页）："Only write down what Claude can't find by reading the repo, or what it would otherwise spend time rediscovering every session."；"1. Could it find this by reading the code? 2. Would it actually go and look? If both are yes, leave it out."；把 "Places where the code is misleading" 列为该写进 CLAUDE.md 的内容；"A line like `Always typecheck before you finish` in this file works most of the time, not every time... belongs in a hook."
- **Cursor（high）**：[Rules](https://cursor.com/docs/rules)："Copying entire style guides: Use a linter instead. Agent already knows common style conventions."；"Duplicating what's already in your codebase: Point to canonical examples instead of copying code."；"Start simple. Add rules only when you notice Agent making the same mistake repeatedly."
- **AGENTS.md（medium）**：[agentsmd.io](https://agentsmd.io/) 说明其为开放格式、无强制 schema、被多工具读取；不是注释风格标准，而是承载约定的位置。

### 8. 经典基线：Ousterhout（medium）

_A Philosophy of Software Design_（2018/2021）：第 12 章 "Why Write Comments? The Four Excuses"、第 13 章 "Comments Should Describe Things That Aren't Obvious From the Code"、第 15 章 "Write The Comments First"（[章节索引](https://synchronium.github.io/software-architecture-wiki/sources/a-philosophy-of-software-design.html) 为二手，仅定位）。**章节标题为原话；正文措辞未取得作者在线原文，故不逐字引用。**

### 9. 实证

- **过时注释误导（high）**：[ASE 2026 官方页](https://dl.acm.org/doi/10.1145/3832783.3834359)，**2026-10-07**："outdated comments tend to introduce a systematic misleading effect: instead of merely degrading performance, they can bias generated code toward historical implementations, producing outputs that remain globally plausible while failing in regions where the implementation has changed". 正文 403，**样本量未核实**。
- **内容正确性决定增益（high）**：[arXiv:2609.09242](https://arxiv.org/abs/2609.09242)，**2026-09-08**，EMNLP Findings 2026："Comments from source solutions that pass the tests raise recipient pass@1 by 17.2% on average... comments describing failed solutions provide no reliable gain, while comments written for a different problem reduce pass@1 by 20.8%."；"comments help code generation not merely because they are comments, but because they can provide correct solution content."
- **注释掉的代码放大缺陷（high）**：[arXiv:2512.20334](https://arxiv.org/abs/2512.20334)，v1 **2025-12-23** / v2 **2026-02-18**，FSE 2026："defective CO code in the context causes AI coding assistants to generate more defective code, reaching up to 58.17 percent... the reduction in defects does not exceed 21.84 percent."
- **注释概念影响可正可负（high）**：[arXiv:2512.16790](https://arxiv.org/abs/2512.16790)，**2025-12-18**，ICSE 2026："shifts in performance ranging from -90% to +67%"; "code summarization consistently triggered the strongest activation of comment concepts, whereas code completion elicited the weakest sensitivity."

---

## 立场对照表

| 来源（日期）                    | (a) 该不该写、写哪些                | (b) 帮助还是误导；是否「代码唯一真相」                                                 | (c) 规则落点                           |
| ------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------- |
| Codex 提示词（2026-02-25）      | 稀有、简短、非显然处；禁复述        | 未直接讨论；**未主张代码唯一真相**                                                     | `AGENTS.md` 注入；apply_patch/测试     |
| PStack（main；X 帖未直核）      | 默认删；5 类例外                    | 最激进反注释；但 `/why` 说 "Answer from the record, not the code" → **非代码唯一真相** | lint/类型/运行时/测试优先，docs 最后   |
| Pocock（2026-11-18）            | 过多（18% vs 12%）；fig leaf        | 负面：agent 要同步的额外表面                                                           | ADR / GLOSSARY / ratcheted lint        |
| Ronacher（2025-06-12）          | 不鼓励解释性 breadcrumbs            | 明确误导：升级后沿用过时模式                                                           | 简单代码、长名字、局部检查、CLAUDE.md  |
| Osmani（2026-01-04）            | prompt 说明有用；难懂时补注释或改写 | 中性，未直接讨论                                                                       | spec.md、context packing、Skills、评审 |
| Hashimoto（2026-02-05）         | 无直接规则；TODO 作脚手架           | 未直接讨论                                                                             | AGENTS.md / harness 工具               |
| Thorsten Ball（一手未取）       | 未核实                              | 未核实                                                                                 | 仅二手：what-not-how、证据导向         |
| Anthropic / Cursor docs（当前） | 无直接规则                          | 写 CLAUDE.md 中「code is misleading」处                                                | 短指令、路径作用域、hooks/linter       |
| Ousterhout（2018/2021）         | 写不显然的信息、先写注释            | 不适用                                                                                 | 注释即设计                             |
| 文献（2025-12 至 2026-10）      | 内容正确的注释有益                  | 过时/错主题有害；**非所有注释有害**                                                    | 不适用                                 |

---

## 矛盾与未核实

1. **handle 冲突**：线索称 `@sugarpirate_`；README 一手链接 `x.com/poteto`。`no.lol` 确为 Lauren Tan 博客（搜索结果），但抓取 EOF。采信 `poteto`，`@sugarpirate_` 未核实。
2. **2500 PRs 未直核**：x.com 返回 "private address"；标题 2,500 与口述 2,000 不一致。记为「用户转述，部分核实」。
3. **Thorsten Ball 一手未取**：x.com 不可抓；二手一致但非一手，不用于注释结论。
4. **ASE 2026 正文 403**：仅官方摘要；样本量/模型清单未核实，不编数字。
5. **`pstack/docs/reference.md` 404**：`/no-comments` 的一句话定义未取得；所引均来自成功抓取的 SKILL.md。
6. **Pocock 日期两口径**：页面 "Updated Nov 18, 2026"，索引 "Nov 19, 2026"；不断言首发日。
7. **Ousterhout 正文未取得**：仅章节标题经二手目录定位，不冒充原话。
8. **未找到任何人主张「代码是唯一真相」**；反向证据是 `/why` 的 "Answer from the record, not the code"。请引用「结构/记录优先于散文注释」。
9. **工具限制**：x.com、no.lol、dl.acm.org 正文、`raw.githubusercontent.com`（已知限制未重试）。

---

## 来源

### 保留（一手优先）

[pstack README](https://github.com/cursor/plugins/blob/main/pstack/README.md)、[comment-sicko.md](https://github.com/cursor/plugins/blob/main/pstack/agents/comment-sicko.md)、[no-comments](https://github.com/cursor/plugins/blob/main/pstack/skills/no-comments/SKILL.md)、[correct](https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md)、[encode-lessons-in-structure](https://github.com/cursor/plugins/blob/main/pstack/skills/principle-encode-lessons-in-structure/SKILL.md)、[why](https://github.com/cursor/plugins/blob/main/pstack/skills/why/SKILL.md)、[poteto-mode](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md)、[08-principles](https://github.com/cursor/plugins/blob/main/pstack/docs/guide/08-principles.md)（身份、注释规则、结构优先，high）；[aihero.dev 21,000-line](https://www.aihero.dev/watch-me-ship-a-21-000-line-feature-with-mattpocock-skills~ez95n)、[mattpocock CLAUDE.md](https://github.com/mattpocock/skills/blob/main/CLAUDE.md)、[implement SKILL.md](https://github.com/mattpocock/skills/blob/main/skills/engineering/implement/SKILL.md)（Pocock 实测与仓库现状，high）；[Ronacher](https://lucumr.pocoo.org/2025/6/12/agentic-coding/)、[Osmani](https://addyosmani.com/blog/ai-coding-workflow/)、[Hashimoto](https://mitchellh.com/writing/my-ai-adoption-journey)、[Ghostty 记录](https://mitchellh.com/writing/non-trivial-vibing)（high）；[Codex Prompting Guide](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)、[Anthropic best practices](https://code.claude.com/docs/en/best-practices)、[Cursor Rules](https://cursor.com/docs/rules)（high）；[agentsmd.io](https://agentsmd.io/)（medium）；[arXiv:2609.09242](https://arxiv.org/abs/2609.09242)、[2512.20334](https://arxiv.org/abs/2512.20334)、[2512.16790](https://arxiv.org/abs/2512.16790)、[ASE 2026 页](https://dl.acm.org/doi/10.1145/3832783.3834359)（high / medium-high）；Ousterhout 书（章节标题，medium）。

### 淘汰 / 降级

CSDN / 掘金 / 腾讯云 / GitCode 上的 pstack 解读、PJFP / explainx / Habr / Bilibili 简介：二手，仅定位；`synchronium.github.io` 书籍索引：仅核章节标题；`x.com` / `no.lol`：不可抓取；`dl.acm.org` 正文：403；`pstack/docs/reference.md`：404。

---

## 对本仓库规范的可借鉴点

> 以下 8 条为**推断**（多来源去重合并后的改写），非任何来源原话，供审查取舍。

1. **注释默认稀有**：只在代码不自解释处写简短注释，禁复述型；每条须能回答「删掉它读者会误解什么」。（Codex starter prompt；PStack `comment-sicko`）
2. **「为什么」不写行内注释**：现状/术语进代码与 `GLOSSARY.md`，决策进 `docs/adr/`，行内只留无法表达的外部约束并附 issue/RFC 链接。（Pocock；PStack `why` 与例外清单）
3. **workaround 必须解释为何不能改结构，否则不许用注释回退**：把「解释 workaround 的注释」当重构信号。（Pocock "fig leaf"；PStack `/no-comments` 步骤 4）
4. **禁止注释掉的代码入库**：用删除 + git 历史。（PStack "commented-out corpses"；arXiv:2512.20334）
5. **约定不散落注释**：机械约束进 lint/类型/测试/CI；判断性规则进 `AGENTS.md` / `CLAUDE.md` / `.cursor/rules`，只写 agent 读代码得不到的信息。（PStack `/correct`；Anthropic；Cursor；Hashimoto）
6. **同一文本规则被违反两次就升级为确定性机制**：改 hook/lint，错误信息指出正确写法。（Anthropic "belongs in a hook"；PStack "Nothing fails when an agent skips them"）
7. **agent 指令文件短且单一职责**：根文件放全局，局部用路径作用域，style guide 交给 linter。（Anthropic；Cursor）
8. **注释与指令要有保鲜机制**：review 前对 diff 跑注释审计；升级依赖时清理由旧决策留下的注释；过时注释按 bug 处理。（Ronacher；PStack "Before review → no-comments"；ASE 2026）
