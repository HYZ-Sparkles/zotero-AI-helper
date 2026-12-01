# Seam 2 验收剧本（真实 Zotero 侧载）

Seam 2 覆盖「真实 Zotero + 真实 Reader + 真实偏好面板」的使用场景，外部模型服务由本地假服务替代。它分两半，**不要混为一谈**：**2a 自动化** `npm run test:e2e` 启动真实 Zotero（隔离 profile + `no-remote` + headless）跑 `test/zotero/**/*.test.ts`，按退出码判定，CI 的 `e2e` job 运行同一命令并阻塞 PR；**2b 手工** 是本文剧本与 `npm run seam2`（起假服务 → 构建 → 侧载）。各 ticket 覆盖哪些自动化用例、哪些只能手工，见 `docs/agents/seam2/*.md` 顶部。

## 执行状态与判据

- **完成判据**：关闭 spec issue 前必须 `npm run test:all` 全绿且 CI 的 `e2e` job 通过；缺 e2e 证据视为未完成。见 `AGENTS.md` 与 `docs/agents/issue-tracker.md` 的「关闭 spec 的判据」。结果只以退出码为准，本文档不写具体用例数。**隔离边界**：只用隔离 profile + `no-remote` + headless，不读写用户主 profile、主数据目录（`%APPDATA%\Zotero\Profiles\*`、`C:\Users\HYZ\Zotero`）。
- **单用例迭代**：临时给目标 `describe` / `it` 加 `.only`（scaffold 用 `mocha.setup` + `mocha.run`，`.only` 生效）→ `npm run test:e2e` → 删掉 `.only`。实测同一台机器连续两次：全量一次 **51s**，一个 `.only` 套件（3 用例）**18s**，其中构建 + Zotero 启动约 13s 是固定开销。**`.only` 不得进提交**：带 `.only` 的 e2e 只跑命中用例却仍以退出码 0 结束，`.githooks/pre-commit` 会拒绝暂存 `test/**/*.ts` 里的 `.only` 与静态 `it.skip` / `describe.skip` / `xit`（`this.skip()` 是运行时能力检测，不拦）。

## 盲区清单（2a 造不出、只能真机）

- **不能覆盖**真实重启、真实点击 header 标题/加号、真实系统粘贴板与文件选择对话框、真实 Enter 键与输入区回填后的 chip、真实附件切换/移动/重命名/重建、真实划选/点击、header 与真实 Reader 宽度、reduced-motion 与密钥库故障，也造不出磁盘满、目录只读、OSKeyStore 不可用这类系统级故障（`test/zotero/layout.test.ts` 只用离屏探针量排版溢出、跟随与键盘行为；`test/zotero/readerPane.test.ts` 打开真实 Reader tab，只量上下文面板里 section 与输入区的高度）。
- **测试作用域 ≠ 插件作用域**：`test/zotero` 跑在宿主的 mocha 作用域，那个作用域有 `AbortController` 等插件沙箱拿不到的 Web 全局（白名单见 `docs/adr/0001` 的「插件沙箱缺失的 Web 全局」）。因此涉及 Web 全局或宿主对象的改动，除 2a 全绿外还要么用摘除式用例（`test/zotero/sandbox-globals.test.ts` 在测试作用域里拿掉全局再断言），要么拿真机日志验证。
- **仍需手工、不得伪称已自动化**：真实系统粘贴板与文件选择对话框、OSKeyStore / 密钥库故障、真实重启恢复、磁盘满 / 目录只读、reduced-motion、真实点击 header 标题与加号、真实划选与
  Reader tab 图标、独立 Reader 窗口、扫描版 PDF。这些条件自动化造不出来，文中显式标注「需手工」，结果记入验收记录。

## 安全边界

- 只允许使用隔离目录：`.env` 里的 `ZOTERO_PLUGIN_PROFILE_PATH` / `ZOTERO_PLUGIN_DATA_DIR` 必须指向仓库外，绝不能指向用户主 profile 或主数据目录。`scripts/seam2/run.mjs` 会先校验 `.env` 存在且三个键齐全；三个键只服务于 2b 的 `npm run seam2`。假服务只监听 `127.0.0.1:8787`，不访问外网；默认测试不使用真实密钥，本文使用测试密钥 `seam2-test-key`。证据规则：截图只留本地（`.seam2/screens/`，已 gitignore），不入库，断言不做像素比对；失败时报告场景名、操作步骤、预期、实际、脱敏请求摘要、日志位置。

## 环境准备

`cp .env.example .env`（填写仓库外的隔离 profile / data 目录与 Zotero 可执行文件）→ `npm run build`（产物 `.scaffold/build/zotero-ai-helper.xpi`）→ `npm run test:e2e`（2a）→ `npm run seam2`（2b）。插件数据落在 `<DATA_DIR>/zotero-ai-helper/`：`profiles.json`、`conversations/<attachmentKey>.json` 与按内容 hash 平铺命名的 `images/<hash>`（只存实际发送的压缩版本，JSON 只存引用）。

## 测试材料

带文本层的多页 PDF 在**第 2 页正文**写标记句 `SEAM2-FULLTEXT-7Q`（第 1 页不要出现），只放隔离数据目录、不入库；「① 连接」选「自定义…」填 `http://127.0.0.1:8787/v1` 与测试密钥 `seam2-test-key` 后点「保存连接」（成功后「② 模型」区**自动拉取一次**），清单**默认全不选**，勾 `seam2-echo` 与 `seam2-text-only` 后「添加勾选的模型」（假服务不提供 `/models` 时在「③ 高级设置」手填 `seam2-echo`）；请求体写入 `.seam2/logs/requests.jsonl`（`Authorization` 已脱敏成 `Bearer ***`），回答正文回显「命中的材料标记：…」，命中项取自下表标记句是否出现在请求里。触发器：提问里包含 `SEAM2-TRIGGER-HTTP400` 时服务返回 HTTP 400；包含 `SEAM2-TRIGGER-SLOW` 时按 260ms/字推流，用来手工测试停止。

| 标记句               | 出现在哪里      | 用来证明                               |
| -------------------- | --------------- | -------------------------------------- |
| `SEAM2-PING-7Q`      | 首条提问正文    | 请求确实到达服务并能回传               |
| `SEAM2-FULLTEXT-7Q`  | PDF 第 2 页正文 | 携带全文真的附带了正文，而不是只有摘要 |
| `SEAM2-SELECTION-7Q` | 划选的文字      | 选段进入请求                           |

## 四个核心验收场景（需手工复核，完整步骤与证据见 `seam2/core.md`）

| 场景                         | 步骤                                                                                                                                                                | 预期                                                                                                                                                                                                                                                                                  | 证据                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1 · 通用提问                 | 打开主窗口里该 PDF 的 Reader tab，点右侧 sidenav 的 AI Helper（图标应出现；若仍不可见按入口缺陷上报，不要继续往下做）；输入 `请只回答这句：SEAM2-PING-7Q`，按 Enter | 回答逐字流式出现；出现思考条（`思考中…` → 完成后收起）；输入区底部状态行出现 token 数                                                                                                                                                                                                 | `.seam2/logs/requests.jsonl` 新增一条 `stream: true` 记录且 `hits.prompt` 为 `true`；`.scaffold/logs/` 中无错误行 |
| 2 · 划选后「问 AI」          | 在同一 PDF 的**第 2 页**划选一段含 `SEAM2-SELECTION-7Q` 的文字，点选择弹窗里的「问 AI」，再输入 `这段在讲什么` 按 Enter                                             | 右侧栏若收起则自动展开；AI Helper section 被激活；输入区出现 chip `选中文字 · 第 2 页`，输入框已聚焦且**没有自动发送**；请求的 user message 含选段与 `SEAM2-FULLTEXT-7Q` 且带 `第 2 页全文：` 字样，system 不带 `SEAM2-FULLTEXT-7Q`（整篇全文与页全文用同一个标记句，靠所在消息区分） | 该条 `messages`；线程里提问块下方的材料条可展开出选中原文                                                         |
| 3 · 携带全文                 | 打开对话级「携带全文」，提问「这篇文献第 2 页讲了什么」                                                                                                             | 回答含「全文第 2 页标记」，说明请求带上了整篇正文；此时 system 里**不含摘要**；首次打开开关后不再重复提取 PDF                                                                                                                                                                         | `hits.fullText` 为 `true` 且请求体 `messages[0].content` 含全文；第二次提问时 `.scaffold/logs/` 无新的提取日志    |
| 4 · 切换另一组模型配置后重问 | 在偏好面板把模型名改为 `seam2-text-only` 并保存，回到侧边栏重问 `SEAM2-PING-7Q`                                                                                     | 请求成功；新记录的 `model` 为 `seam2-text-only`，旧记录的模型名不被改写                                                                                                                                                                                                               | 同一日志文件里相邻两条记录的 `model` 字段                                                                         |

## 真机日志怎么取

2a 造不出的问题只能靠真机日志定性。贴日志前把密钥与密文替换成 `<REDACTED>`：**错误控制台**（工具 → 开发者 → 错误控制台，未捕获异常只在这里出现，只看 `zoteroaihelper.js` 开头的行）；**调试输出**（帮助 → 调试输出日志 → 启用，重现一次再「查看输出」，插件自己的行带 `zotero-ai-helper:` 前缀，如 `panel template missing`、`整篇全文提取`）；**文件日志**（只有 `npm start`（`server.debugOutputFile: true`）会把输出写进 `.scaffold/logs/`，`npm run test:e2e` 不写文件，e2e 期间只能靠断言消息定位）。本文与 `docs/agents/seam2/*.md` 里标注「需手工」的项保持手工；2a 的进程内注册 / 请求体 / 落盘断言**不等于**这些真机交互已通过。

## 各 ticket 验收表（按改动触发）

| 改哪里                                                | 读                                       |
| ----------------------------------------------------- | ---------------------------------------- |
| 划选「问 AI」、选中页上下文、跨页选段                 | `seam2/selection.md`                     |
| 携带全文、扫描版保护、全文引用计数                    | `seam2/fulltext.md`                      |
| 图片提问、压缩、多模态降级                            | `seam2/images.md`                        |
| 对话列表、新建对话、模型记忆                          | `seam2/conversations.md`                 |
| 思考条、usage 状态行、停止与出错文案                  | `seam2/reasoning.md`、`seam2/errors.md`  |
| AI 标题生成、`/retry`、历史回放与材料回填             | `seam2/title.md`、`seam2/retry.md`       |
| 回收站、清空全部、损坏隔离、附件移动/重命名、写盘失败 | `seam2/trash.md`、`seam2/persistence.md` |
| 排版、公式、跟随与回到最新、输入框焦点                | `seam2/layout.md`                        |
| 模型配置、拉取、连接测试、密钥与密钥库                | `seam2/models.md`                        |
