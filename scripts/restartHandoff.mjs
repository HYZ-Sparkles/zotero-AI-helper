// 两阶段重启的阶段文件契约：阶段 A 的用例写入，阶段 B 的用例读回，
// 驱动脚本（scripts/e2e.mjs）只负责开跑前删掉旧文件、阶段 A 之后确认它存在。

/**
 * 相对仓库根：脚本在仓库根启动，测试侧从测试数据目录上溯（见 test/e2e-restart/handoff.ts）。
 * 拆成两段是因为 `PathUtils.join` 把含分隔符的组件当非法叶子名拒绝。
 */
export const RESTART_HANDOFF_DIR = ".e2e";
export const RESTART_HANDOFF_FILE = "restart-handoff.json";

/** 阶段名经这个环境变量传给 `zotero-plugin test`，由 zotero-plugin.config.ts 换算成 test.entries。 */
export const RESTART_PHASE_ENV = "ZAH_E2E_PHASE";

export const RESTART_PHASE_A = "a";
export const RESTART_PHASE_B = "b";
