# 测试

两类测试各有边界：能放进 seam1 的断言不要拖进 e2e。

## 分工

|      | seam1                          | e2e                                                    |
| ---- | ------------------------------ | ------------------------------------------------------ |
| 命令 | `npm run test:seam1`（vitest） | `npm run test:e2e`                                     |
| 环境 | node，不启动 Zotero            | 隔离的 Zotero dev 实例（`.scaffold/test`），跑两遍     |
| 规模 | 340 用例，实测 3 秒            | 213 + 4 用例，实测 95 秒（阶段 A 87 秒 / 阶段 B 8 秒） |

seam1 管纯逻辑与可离线构造的 DOM；e2e 管只有真 Zotero 里才成立的：Web 全局、Zotero API、原生窗口与弹层、布局与几何。

## e2e 的两个阶段

`npm run test:e2e` 在**同一条命令里启动两次隔离 Zotero**，「重启后恢复」因此是真的进程重启：

| 阶段 | `test.entries` | 做什么                                                                   |
| ---- | -------------- | ------------------------------------------------------------------------ |
| a    | `test/zotero`  | 跑现有套件；最后的 `twoPhaseHandoff.test.ts` 把交接状态写进阶段文件      |
| b    | `test/restart` | 只跑重启用例，读回阶段文件后断言对话 / 回答 / 图片 / 全文开关 / 模型记忆 |

- 阶段选择：`zotero-plugin.config.ts` 按环境变量 `ZAH_E2E_PHASE`（`a` / `b`）切 `test.entries`，驱动脚本每次 spawn 一个新进程，env 天然隔离。
- 跨阶段状态：阶段 A 的 Zotero 退出后，驱动脚本把 `.scaffold/test/{profile,data}` 快照到 `.e2e/phase-a`；阶段 B 的 `test:init` hook（scaffold 清空目录**之后**、构建与启动之前）恢复回来。锁文件与可再生缓存不复制。
- 交接文件：`.e2e/restart-handoff.json`（阶段 A 写、阶段 B 读），形状见 `scripts/restartHandoff.mjs` 与 `test/restart/handoff.ts`。
- 阶段 A 开跑前会删掉旧的阶段文件与快照：阶段 A 没写出新文件时阶段 B 必须红。
- 迭代时只想跑一个阶段：`ZAH_E2E_PHASE=a npm run test:e2e`；`ZAH_E2E_PHASE=b` 需要上一次两阶段留下的快照与阶段文件。

## 跑法

一条前台阻塞命令，等它自己返回：

- `npm run test:e2e`，bash 工具的 `timeout` 给 1500 秒（两阶段各自 10 分钟上限，最坏 20 分钟）。
- 脚本自带运行上限 `ZAH_E2E_TIMEOUT_MS`，**每个阶段各自**默认 10 分钟；到点它自己杀掉当前阶段的进程树并写结果文件。
- 不要 `nohup ... &` 加 `sleep` 轮询：每次轮询都是一次工具调用，而结果文件已经回答了「跑完了吗」。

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

- 顶层 `ok` / `passed` / `elapsedMs` 仍是整轮（两阶段合计）的口径，退出码只看它。
- `phases` 是各阶段自己的通过 / 失败 / 耗时 / 首条用例输出时间；`failed` 是输出里 `✖` 开头的行。
- 超时、Zotero 自行退出这类没跑到汇总的失败会留空数组、`ok` 为 `false`；需要上下文时再看脚本失败时自动打印的尾部 30 行。

## 指针

- 变异验证（回退实现必须先看到红）：`AGENTS.md`「子代理委派」。
- 布局 / 几何探针的环境对齐断言：`docs/agents/code-style.md`「布局/几何探针的忠实性」。
