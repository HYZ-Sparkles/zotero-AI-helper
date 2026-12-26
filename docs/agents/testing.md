# 测试

## 两层

|      | unit                          | e2e                                                      |
| ---- | ----------------------------- | -------------------------------------------------------- |
| 命令 | `npm run test:unit`（vitest） | `npm run test:e2e`                                       |
| 环境 | node，不启动 Zotero           | 隔离的 Zotero dev 实例（`.scaffold/test`），跑两阶段     |
| 规模 | 450 用例，实测 1.8 秒         | 283 + 5 用例，实测 116 秒（阶段 A 107 秒 / 阶段 B 8 秒） |

unit 是**不启动 Zotero 的全部用例**：纯逻辑、离线构造的 DOM，以及少量模块间集成（对话 handle 配真文件系统、请求装配配假 transport、偏好面板编辑器配探针 DOM）。e2e 管只有真 Zotero 里才成立的：Web 全局、Zotero API、原生窗口与弹层、布局与几何、真 PDF 阅读器、真系统剪贴板与真 pref。

判断规则：一条断言要真 Zotero 才成立才进 e2e，否则进 unit——unit 跑一次 1.8 秒，e2e 跑一次 116 秒。

`npm start` 是开发工具（起一个带界面的 Zotero 看效果、试手感），**不是验收手段**：验收只认 `npm run test:all` 与 CI 的 `e2e` job。

## 目录与共享装置

```text
test/
├── unit/          40 个用例文件 + harness.ts（记录请求的 transport、SSE 分块
│                   构造器、默认配置与对话夹具、until）
│                   + hostStorage.ts（内存存储后端）
├── e2e/           39 个用例文件 + harness.ts（until、setContextPaneCollapsed）
│                   + fixtures.ts（三份内联 PDF、waitForPdfJs、几何量测）
│                   + sidebarHost.ts（离屏侧边栏根元素）
│                   + probe.ts（产品样式表加载、探针环境对齐断言）
│                   + modelWorkspaceProbe.ts（模型工作区探针：挂载、注入的
│                     transport、行操作与编辑页字段查找、配置夹具）
└── e2e-restart/   restart.test.ts + handoff.ts（阶段文件形状）
                   + readerSection.ts（重启后的 section 探针）

scripts/
├── e2e.mjs                   两阶段驱动、node 侧假 OpenAI 服务、结果文件
├── answerServerPort.mjs      假服务端口 8977（脚本与测试同源）
├── answerServerFixtures.mjs  假服务的文案与分派表
├── restartHandoff.mjs        阶段名、阶段文件常量
└── restartPhase.mjs          profile 与数据目录的快照 / 恢复
```

scaffold 只把 `*.test.ts` 当用例，同目录的非 `test.ts` 文件是共享装置、不会自成一组测试。

## 用例清单

### unit（40 文件）

| 文件                            | 锁什么                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `abort.test.ts`                 | 插件沙箱没有全局 `AbortController` 时取窗口作用域的那一个                                              |
| `attachmentConversations`       | 一份 PDF 附件的对话 handle：改名、输入草稿标记、发送即入对话、流式中操作、回收站、零内容失败、引用回落 |
| `builtInProviders.test.ts`      | 内置供应商只留 DeepSeek、智谱 GLM、GLM Coding Plan 与 MiniMax，按接口地址匹配、别名地址不单列          |
| `checkTerms.test.ts`            | `GLOSSARY.md` 解析与禁词扫描工具本身                                                                   |
| `conversations.test.ts`         | 新建对话、手动重命名、切换与模型记忆、移入回收站                                                       |
| `draft.test.ts`                 | 输入草稿的值转移：文本、选中文字、图片各自独立                                                         |
| `fulltext.test.ts`              | 携带全文进前部 system、不重复页文本、空提取不发送、对话级开关、按页提取与缓存引用                      |
| `generationParams.test.ts`      | 模型级生成参数只发启用的项，思考强度排在生成参数之后                                                   |
| `hostStorage.test.ts`           | 原子写、移动、删除、prefs 往返，以及注入失败时的行为                                                   |
| `images.test.ts`                | 按文件头识别格式、拒绝格式的可读提示                                                                   |
| `locale.test.ts`                | 两种语言的 `.ftl` 文件名与消息 id 集合一致                                                             |
| `manualEffort.test.ts`          | 手动启用思考强度：编辑页字段状态，以及已选档位只按顶层 `reasoning_effort` 进入请求体                   |
| `markdown.test.ts`              | 回答排版：段落、强调、列表、代码块、引用                                                               |
| `modelList.test.ts`             | 模型清单分页边界与越界夹紧                                                                             |
| `nonstreaming-models.test.ts`   | 非流式请求（标题生成与模型测试共用）的参数策略                                                         |
| `notice.test.ts`                | 通知自动消失：danger 不自动消失，info / warning 4 秒                                                   |
| `persistence.test.ts`           | 发送即入对话、临时标题、终态与流式投影落盘、旧 schema 隔离                                             |
| `priorTurns.test.ts`            | 先前轮次原样回放、断开的一轮发半截内容、每轮只带自己的材料                                             |
| `profiles.test.ts`              | 参数合并顺序、配置与模型 CRUD、密钥保护、配置回退                                                      |
| `profilesEditor.test.ts`        | 偏好面板编辑器：名称、未保存修改、内置供应商联动、自动拉取                                             |
| `readerSection.test.ts`         | 阅读器条目面板传父条目时启用 section、按 PDF 附件 key 存对话                                           |
| `reasoning.test.ts`             | 两类 reasoning 字段归一化、思考过程不混入正文、不回放                                                  |
| `reasoningEffortLevels.test.ts` | 思考强度档位来源：接口元数据优先，内置表含关时补关，回落内置表，匹配不上为空，接口默认档位只进清单提示 |
| `reasoningLevels.test.ts`       | 思考强度内置档位表：DeepSeek 两个模型、地址归一化、匹配不上为空与添加时落盘                            |
| `renderKey.test.ts`             | 侧边栏渲染键：无关配置写盘不变、当前配置变了必变、全文正文不进键而指纹进键                             |
| `request.test.ts`               | 请求装配与参数浅合并、流式回答的分块与思考过程与 usage、停止与 HTTP 错误、携带全文的 system            |
| `retry.test.ts`                 | `/retry` 识别、撤回末轮、引用释放、撤回后重发                                                          |
| `savedConfig.test.ts`           | 保存修订号与已保存配置指纹                                                                             |
| `selection.test.ts`             | 选中文字的请求材料：单页、跨页、按页提取文本                                                           |
| `sidebarRefresh.test.ts`        | 配置写盘后的快照与渲染键                                                                               |
| `sse.test.ts`                   | SSE 任意字节切块、UTF-8 多字节边界、失败路径                                                           |
| `streamingTurn.test.ts`         | 流式中一轮的渲染顺序，停止与断开靠 `errorText` 区分                                                    |
| `systemPrompt.test.ts`          | 固定指令整段等值、分段顺序、「只有指令」边界                                                           |
| `title.test.ts`                 | AI 标题请求、落地、失败与超时降级                                                                      |
| `trash.test.ts`                 | 回收站视图、恢复、彻底删除、30 天懒清理                                                                |
| `threadStructure.test.ts`       | 对话区的结构签名：正文增长不改签名，轮数、状态、材料条、思考过程开关、流式光标与对话切换都改签名       |
| `turnMaterials.test.ts`         | 回答支从紧邻前一轮提问取材料、全文按指纹取回、条目缺失不带全文、孤儿回答、材料不外溢到后面的回答       |
| `turnReasoningEffort.test.ts`   | 每轮提问记录所用思考强度：请求体与本轮记录同值、未设置时不发、落盘重载后仍在                           |
| `usage.test.ts`                 | 逐 chunk 顶层 usage、状态行按真实 usage 计算                                                           |

### e2e（39 文件）

| 文件                         | 锁什么                                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `clear-all.test.ts`          | 清空全部对话后已挂载侧边栏回到空状态                                                                     |
| `conversations.test.ts`      | 对话列表 popover、新建对话与快捷命令、模型记忆随 PDF 附件文件恢复                                        |
| `draft-typing.test.ts`       | 输入草稿不重建对话区（每次按键重建量 = 0）                                                               |
| `fakeServer.test.ts`         | 偏好面板与侧边栏打同一个假服务；切换配置后重问；真流思考过程条                                           |
| `fulltext.test.ts`           | 携带全文开关、整篇提取、缓存与引用计数                                                                   |
| `fulltextReader.test.ts`     | 真实阅读器经生产入口提取全文、`getPage` 计数、纯图片页拒绝                                               |
| `header-entry.test.ts`       | section 头部入口的 paneID 命名空间与标题节点                                                             |
| `iconRegistration.test.ts`   | 注册给 Zotero 的图标地址：header / sidenav 是 16 / 20 浅深两套 SVG、偏好面板是单色 SVG，地址都读得出 SVG |
| `images.test.ts`             | 图片压缩、输入区校验、图片区落盘、chip 与未发送遮罩                                                      |
| `inputEvents.test.ts`        | 真系统剪贴板粘贴、输入法组合序列、reduced-motion                                                         |
| `layout-entries.test.ts`     | 输入区贴底的几何、header 加号、独立阅读器没有入口                                                        |
| `layout.test.ts`             | 三档宽度布局、跟随、键盘行为                                                                             |
| `manualEffort.test.ts`       | 手动启用 7 档：编辑页开关与下拉、落盘与重开回填、行内测试请求体、重新拉取时元数据接管                    |
| `modelListSync.test.ts`      | OpenRouter / LiteLLM 清单元数据进清单提示与下拉、仅 ID 清单按模型名匹配、重新拉取作废失效选值的验证状态  |
| `models.test.ts`             | 模型拉取与添加模型工作区                                                                                 |
| `persistence.test.ts`        | 对话按 PDF 附件 key 落盘、损坏隔离                                                                       |
| `prefs-flow.test.ts`         | 偏好面板供应商配置流程、模型清单搜索与分页、思考强度选择与测试作废                                       |
| `prefs-layout.test.ts`       | 偏好面板布局与真实视口下的视觉方向                                                                       |
| `prefs-window.test.ts`       | 真实偏好面板窗口里的完整配置路径（进程内回环 socket 假服务）                                             |
| `profiles.test.ts`           | 供应商配置、默认模型、回退、密钥落盘                                                                     |
| `readerPane.test.ts`         | 上下文面板里 section 的高度、折叠几何、标题入口与环境对齐                                                |
| `reasoning.test.ts`          | 折叠条统一样式、本轮携带全文条、思考过程条、状态行、持久化、两类字段                                     |
| `retry.test.ts`              | `/retry` 与所见即所得历史                                                                                |
| `sandbox-globals.test.ts`    | 沙箱缺 `AbortController` 时仍能发送                                                                      |
| `section.test.ts`            | Reader section 的父条目场景                                                                              |
| `selection.test.ts`          | 划选「问 AI」的输入草稿材料                                                                              |
| `selectionChain.test.ts`     | 划选全链路：收起 → 展开 → 页码 → 聚焦 → 提问 → 流式中再划选；折叠时展开并占满一屏                        |
| `sidebar-width.test.ts`      | 上下文面板 320 / 372 两档：长表格流式灌入后侧边栏不越界、表格在框内横向滚动                              |
| `sidebar-mount-race.test.ts` | 同一 body 两次挂载不互相清空 DOM                                                                         |
| `sidebar-refresh.test.ts`    | 无关配置写盘不动已挂载侧边栏的 DOM                                                                       |
| `smoke.test.ts`              | 侧载冒烟：插件初始化、section 与 pane 已注册                                                             |
| `stop-retry.test.ts`         | 真实点击停止、HTTP 400 的零内容失败、`/retry` 回填、改字重发                                             |
| `storage-faults.test.ts`     | 损坏文件提示、密钥落盘原文、密钥库不可用、写盘失败的可见结果                                             |
| `themeTokens.test.ts`        | 侧边栏 tokens 样式表在浅色与深色下的计算值（含 `--zah-on-accent`），带环境对齐断言                       |
| `thread.test.ts`             | 材料条与页脚、携带全文条、经真侧边栏发送一轮、断流、零内容失败、监听器注销配对                           |
| `threadIncremental.test.ts`  | 流式增量更新：节点身份、滚动、文本选中、跟随与结构变化时的重建                                           |
| `title.test.ts`              | AI 标题在真实对话里的落地与降级                                                                          |
| `trash-recovery.test.ts`     | 回收站、数据清理、损坏恢复、PDF 附件删除后的清理                                                         |
| `twoPhaseHandoff.test.ts`    | 阶段 A：写交接状态（**必须排在本目录最后**）                                                             |

### e2e-restart（1 文件）

`restart.test.ts`：重启后当前对话、回答、图片、携带全文开关、模型记忆恢复，携带全文那一轮仍能展开看到原文，另一个 PDF 附件仍看不到该对话。

## 写一条 e2e 用例

```ts
describe("S2-9.4 输入区贴在侧边栏底部", function () {
  this.timeout(60000);
  let win: any;

  before(async () => {
    win = Zotero.getMainWindow();
    // 备份要改的东西（profiles.json、pref、偏好面板状态）
  });
  after(async () => {
    // 逐项还原，并等界面真的回到原状
  });

  it("…", async () => {
    // 建条目链 → 开真阅读器 → 挂载侧边栏 → 断言
  });
});
```

六条硬要求：

1. **文件级隔离**：改过 `profiles.json` / pref / 临时条目 / 打开的窗口，在 `after` 里逐项还原并等到真的生效。用例之间共享同一个 mocha 页面，残留会污染后面的文件。
2. **走生产路径**：真 HTTP 打假服务（不经 `Transport` 注入）、真点击、真阅读器、真 `installHostStorage()` 注入。绕过入口直接调内部函数不算覆盖。
3. **等待用 `until`**：`test/e2e/harness.ts` 的 `until(check, message, { timeoutMs })`，超时消息写清「在等什么」。禁止裸 `setTimeout` 与轮询 sleep。
4. **几何断言要有可失败的环境对齐断言**：渲染模式、Zotero 基础样式表已载入、上方原生 section 总高超过条目面板等，规则见 `docs/agents/code-style.md`「布局/几何探针的忠实性」。
5. **真红验证**：临时破坏被测路径 → 该用例失败且失败信息指向症状 → 恢复 → 再跑绿。破坏后仍绿说明数据没触发路径或断言太松。
6. **不留静态跳过**：`it.skip` / `describe.skip` 会被 pre-commit 拦；条件跳过用 `this.skip()` 并在消息里说明原因。

## 假服务

node 侧假 OpenAI 兼容服务由 `scripts/e2e.mjs` 的 `startAnswerServer` 起在 `127.0.0.1:8977`，偏好面板与侧边栏打的是同一个服务。路由按 URL 前缀分派：

| 路由                                      | 行为                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| `GET …/models`（`endsWith`）              | 模型清单（偏好面板拉取）                                                       |
| `stream: false`                           | 固定非流式正文（标题生成与模型测试）                                           |
| `/fail/`                                  | 429 + OpenAI 形状的错误体                                                      |
| `/broken/`                                | 推两块后销毁连接（不发 `[DONE]`）                                              |
| `/reasoning_content/`、`/reasoning/`      | 先发思考过程、后发正文                                                         |
| `/chain/`                                 | 按请求序号回显材料；最后一条 user 含 `【慢流】` 时慢发，含 `【四百】` 时回 400 |
| `/ime/`                                   | 回请求序号                                                                     |
| `/selection/`                             | 回划选证据与标记句回答                                                         |
| `/wide/`                                  | 分块推一张列数很多的长表格（侧边栏宽度用例）                                   |
| 标记句命中 / `model` 字段命中（默认路由） | 返回对应专属文案                                                               |

- 文案与分派表集中在 `scripts/answerServerFixtures.mjs`：断言用的字面量从那里 import，不要在测试里重写一遍。
- 加一条行为：先在 fixtures 里加常量，再在 `startAnswerServer` 里加前缀分支（分支顺序即优先级，插在 `stream === false` 之前）。
- **请求侧证据**用路由回显：`/chain/` 把请求序号与读到的材料写进回答，`/ime/` 回序号；需要看请求体时脚本会打 `e2e: 应答服务收到 …` 到 stdout。测试侧读不到请求体，不要试图断言它。
- 端口固定，同一时间只能有一个 e2e 在跑；`EADDRINUSE` 说明上一次的 Zotero 或脚本还活着。

## 真实 / 模拟的边界

| 环节                                                          | 现状                                                                                                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP + SSE                                                    | 真 `fetch` 打真 node 服务，服务端真发分块 SSE                                                                                                                     |
| 落盘                                                          | 真文件系统（`.scaffold/test/data`），断言读原文                                                                                                                   |
| PDF 全文提取                                                  | 真阅读器 + 真 pdf.js，页对象经 Xray 解包                                                                                                                          |
| 系统剪贴板（文字）                                            | 真写系统剪贴板 + 可信 Ctrl+V，由平台发出 trusted `paste`                                                                                                          |
| 系统剪贴板（图片）                                            | **写不进去**（六种 flavor 全被丢弃）→ 真 `ClipboardEvent` + 真 `DataTransfer` + 真 `File`，只把 `clipboardData` 绑到那个 `DataTransfer`                           |
| 平滑滚动                                                      | 帧序列在本地与 CI 不一致（CI 关掉系统动画）→ 只锁向平台请求的参数                                                                                                 |
| 密钥库故障 / 写盘故障                                         | 参数注入与 monkeypatch，用完还原                                                                                                                                  |
| 模型工作区 e2e（`models` / `manualEffort` / `modelListSync`） | DOM、点击与落盘是真的，挂的是产品 `mountModelWorkspace`；HTTP 走注入的 `Transport` 并直接断言请求体，`/models` 清单由用例给定。这是 `models.test.ts` 起的既有约定 |
| 真实文献 PDF                                                  | 不进仓库；夹具是三份内联 base64                                                                                                                                   |

为什么这么选、踩过哪些坑，见 `docs/agents/zotero-host-constraints.md`。

## 两阶段重启

`npm run test:e2e` 在**同一条命令里启动两次隔离 Zotero**，「重启后恢复」因此是真的进程重启：

| 阶段 | `test.entries`     | 做什么                                                  |
| ---- | ------------------ | ------------------------------------------------------- |
| a    | `test/e2e`         | 跑现有套件；最后的 `twoPhaseHandoff.test.ts` 写交接状态 |
| b    | `test/e2e-restart` | 只跑重启用例，读回阶段文件后断言恢复                    |

- 阶段选择：`zotero-plugin.config.ts` 按 `ZAH_E2E_PHASE`（`a` / `b`）切 `test.entries`；驱动脚本每次 spawn 一个新进程，env 天然隔离。
- 跨阶段状态：阶段 A 的 Zotero 退出后，驱动脚本把 `.scaffold/test/{profile,data}` 快照到 `.e2e/phase-a`；阶段 B 的 `test:init` hook（scaffold 清空目录**之后**、构建与启动之前）恢复回来。锁文件与可再生缓存不复制。
- 交接文件 `.e2e/restart-handoff.json`：形状见 `scripts/restartHandoff.mjs` 与 `test/e2e-restart/handoff.ts`。
- 阶段 A 开跑前会删掉旧阶段文件与快照：阶段 A 没写出新文件时阶段 B 必须红。
- **新增一条重启用例**：在 `test/e2e-restart/restart.test.ts` 里加 `it`，阶段 A 需要的新状态加到 `test/e2e/twoPhaseHandoff.test.ts` 的交接写入里；后者必须仍排在 `test/e2e` 的最后（按文件名排序）。

## 迭代与预算

- 只跑一条：在目标用例上加临时 `.only`（mocha 的 `.only` 全局生效，整轮只跑它，约 20–30 秒）。提交前必须删掉，pre-commit 会拦。
- 只跑一个阶段：`ZAH_E2E_PHASE=a npm run test:e2e`；`ZAH_E2E_PHASE=b` 需要上一次两阶段留下的快照与阶段文件。全量跑完后直接单跑阶段 B 也行。
- `npm run test:e2e` 一条前台阻塞命令，bash `timeout` 给 1500 秒；脚本自带 `ZAH_E2E_TIMEOUT_MS`，**每个阶段各自**默认 10 分钟。不要 `nohup … &` 加 `sleep` 轮询。

## CI

- `e2e` job 跑在 `pull_request`、push 到 `master` 与手动 `workflow_dispatch` 上，同一提交只跑一次。
- Zotero 固定安装 `10.0.11`（与本地一致），不跟随最新 release；安装后断言实际版本等于 `10.0.11`（`.github/workflows/ci.yml`）。
- 本次实际版本看 job summary 与 e2e 日志首行 `e2e: Zotero 版本 <版本>（<zotero.exe 路径>）`；本地 `npm run test:e2e` 打同一行，版本读自本机 `application.ini`。
- 升级本地 Zotero 时同步改 `.github/workflows/ci.yml` 的 `ZOTERO_VERSION` 与本节版本号，并在 PR 里写明实测结果。

## 看结果

先读 `.e2e/last-run.json`（gitignored，每次跑完重写）：

```json
{
  "ok": true,
  "passed": 217,
  "failed": [],
  "elapsedMs": 95120,
  "firstTestOutputMs": 5173,
  "finishedAt": "2026-01-01T00:00:00.000Z",
  "phases": [
    {
      "name": "a",
      "ok": true,
      "passed": 213,
      "failed": [],
      "elapsedMs": 86719,
      "firstTestOutputMs": 5173
    },
    {
      "name": "b",
      "ok": true,
      "passed": 4,
      "failed": [],
      "elapsedMs": 7696,
      "firstTestOutputMs": 5312
    }
  ]
}
```

顶层 `ok` / `passed` / `elapsedMs` 是两阶段合计，退出码只看 `ok`；`phases` 是各阶段自己的。`failed` 是输出里 `✖` 开头的行；超时、Zotero 自行退出这类没跑到汇总的失败会留空数组、`ok` 为 `false`，脚本会自己打印尾部 30 行。

常见失败：

| 现象                                              | 原因与处置                                                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Plugin awaiting timeout` + 「Zotero 已自行退出」 | tester 等插件初始化超时后自退；刚升级或数据目录需要升级时首跑偶发，重跑一次                                      |
| 已打印完成标记但阶段不结束                        | 看驱动脚本输出的那一行：Zotero 已退出则宽限 30 秒后按测试结果收尾；未退出则看 `.scaffold/logs/zotero-*.log` 尾部 |
| Zotero 已退出但 `npm test` 未结束                 | 宽限收尾已触发，按测试结果判定，不是失败                                                                         |
| 「缺少阶段 A 的快照」                             | 单跑了阶段 B；先完整跑一次两阶段                                                                                 |
| `EADDRINUSE 127.0.0.1:8977`                       | 上一次的 Zotero 或脚本还活着，结束它再跑                                                                         |
| 首条用例输出很慢                                  | 首次构建 + 装 addon + 开窗口，5–18 秒都正常                                                                      |
| 某条用例偶发红                                    | 先确认是不是自己用例的等待口径问题（`until` 超时预算、异步平台动作），别先怀疑产品                               |

## 编号

describe 标题前的 `S1-n` / `S2-n` 只是查找用的前缀（`S1` 请求流水线、`S2` 真实 Zotero 使用场景），与层名无关：`rg -n 'S2-6\.5' test/` 就能捞出某场景的全部用例。编号不覆盖全部用例——locale、术语工具、AI 标题、偏好面板视觉、挂载竞态、清空全部对话这些行为不带编号。不带编号的用例与带编号的守同一套规则。

## 已知空白

- 视觉与动效的像素级断言、macOS / Linux 实机。
- headless Gecko 的滚动条不占宽度：`overflow-y: scroll` 对照元素的 `offsetWidth - clientWidth` 恒为 0，`widget.non-native-theme.enabled=true` 与 `widget.non-native-theme.scrollbar.style=1/2/3` 都不改变它。因此「纵向滚动条出现 / 消失时内容宽度不变」这类几何断言在 headless 下不可观测，`test/e2e/layout.test.ts` 的「对话区预留稳定的滚动条槽位」按量到的滚动条宽度分两支：`> 0` 时锁几何（`.zah-answer-body` / `.zah-question` 的 `clientWidth` 前后差 ≤ 0.5px），`= 0` 时锁 `getComputedStyle(.zah-thread).scrollbarGutter === "stable"`。环境一旦能占宽度，几何那支自动接管。
- 图片粘贴里「系统剪贴板 → Gecko 造出 paste 事件」这一段（文字那条已真覆盖）。
- 真实文献 PDF（仓库不进二进制）；`test/e2e/fulltextReader.test.ts` 可当本地复现工具。
- 阅读器刚打开、`webviewerloaded` 未触发时的全文提取时序（用例显式等就绪）。

## 指针

- 变异验证（回退实现必须先看到红）：`AGENTS.md`「子代理委派」。
- 布局 / 几何探针的环境对齐断言：`docs/agents/code-style.md`「布局/几何探针的忠实性」。
- Zotero / Gecko 侧的坑与规避：`docs/agents/zotero-host-constraints.md`。
