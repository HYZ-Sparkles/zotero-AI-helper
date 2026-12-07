# 测试

两类测试各有边界：能放进 seam1 的断言不要拖进 e2e。

## 分工

|      | seam1                          | e2e                                                      |
| ---- | ------------------------------ | -------------------------------------------------------- |
| 命令 | `npm run test:seam1`（vitest） | `npm run test:e2e`                                       |
| 环境 | node，不启动 Zotero            | 隔离的 Zotero dev 实例（`.scaffold/test`）               |
| 规模 | 340 用例，实测 3 秒            | 190 用例，实测约 1 分钟（56–79 秒），首条用例输出 5–7 秒 |

seam1 管纯逻辑与可离线构造的 DOM；e2e 管只有真 Zotero 里才成立的：Web 全局、Zotero API、原生窗口与弹层、布局与几何。

## 跑法

一条前台阻塞命令，等它自己返回：

- `npm run test:e2e`，bash 工具的 `timeout` 给 660 秒。
- 脚本自带运行上限 `ZAH_E2E_TIMEOUT_MS`，默认 10 分钟；到点它自己杀掉整个进程树并写结果文件。
- 不要 `nohup ... &` 加 `sleep` 轮询：每次轮询都是一次工具调用，而结果文件已经回答了「跑完了吗」。

## 看结果

先读 `.e2e/last-run.json`（gitignored，每次跑完重写）：

```json
{
  "ok": true,
  "passed": 190,
  "failed": [],
  "elapsedMs": 79191,
  "firstTestOutputMs": 6305,
  "finishedAt": "2026-01-01T00:00:00.000Z"
}
```

`failed` 是输出里 `✖` 开头的行；超时、Zotero 自行退出这类没跑到汇总的失败会留空数组、`ok` 为 `false`。需要上下文时再看脚本失败时自动打印的尾部 30 行。

## 指针

- 变异验证（回退实现必须先看到红）：`AGENTS.md`「子代理委派」。
- 布局 / 几何探针的环境对齐断言：`docs/agents/code-style.md`「布局/几何探针的忠实性」。
