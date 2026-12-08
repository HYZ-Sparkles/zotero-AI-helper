// 两阶段重启的目录交接：阶段 A 的 Zotero 退出后由 scripts/e2e.mjs 快照隔离 profile 与数据目录，
// 阶段 B 的 test:init hook（scaffold 清空目录之后、构建与启动之前）恢复回来。
import { cpSync, existsSync, rmSync } from "node:fs";
import { basename } from "node:path";

export const TESTER_PROFILE_DIR = ".scaffold/test/profile";
export const TESTER_DATA_DIR = ".scaffold/test/data";
export const PHASE_SNAPSHOT_DIR = ".e2e/phase-a";

/** 锁文件与可再生缓存不跨实例复制：锁文件留着会让第二个 Zotero 以为 profile 仍被占用。 */
const SKIP_NAMES = new Set([
  "lock",
  ".parentlock",
  "parent.lock",
  "cache2",
  "startupCache",
  "crashes",
  "shaper-data",
]);

function copyTree(from, to) {
  cpSync(from, to, {
    recursive: true,
    // 保留 mtime：驱动脚本靠文件的 mtime 判断「Zotero 已自行退出」，
    // 复制后 mtime 变成「现在」就会让阶段 B 首次 poll 误报。
    preserveTimestamps: true,
    filter: (source) => !SKIP_NAMES.has(basename(source)),
  });
}

export function clearPhaseSnapshot() {
  rmSync(PHASE_SNAPSHOT_DIR, { recursive: true, force: true });
}

export function snapshotTesterState() {
  clearPhaseSnapshot();
  copyTree(TESTER_PROFILE_DIR, `${PHASE_SNAPSHOT_DIR}/profile`);
  copyTree(TESTER_DATA_DIR, `${PHASE_SNAPSHOT_DIR}/data`);
}

export function restoreTesterState() {
  const snapshotProfile = `${PHASE_SNAPSHOT_DIR}/profile`;
  if (!existsSync(snapshotProfile)) {
    throw new Error(
      `缺少阶段 A 的快照 ${PHASE_SNAPSHOT_DIR}：先完整跑一次 npm run test:e2e（两阶段），再单跑阶段 B。`,
    );
  }
  copyTree(snapshotProfile, TESTER_PROFILE_DIR);
  copyTree(`${PHASE_SNAPSHOT_DIR}/data`, TESTER_DATA_DIR);
}
