#!/usr/bin/env node
// MOZ_HEADLESS 让 Zotero 保留窗口对象但不绘制；Windows CI 下跳过 scaffold 的 Linux Xvfb 准备。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// worktree 不带 gitignored 的 .env，回退到主 checkout 只取二进制路径，不注入其它键。
function zoteroBinPath() {
  if (process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH) {
    return process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH;
  }
  const candidates = [resolve(process.cwd(), ".env")];
  const common = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    encoding: "utf8",
  });
  if (common.status === 0 && common.stdout.trim()) {
    const gitDir = resolve(process.cwd(), common.stdout.trim());
    candidates.push(join(dirname(gitDir), ".env"));
  }
  for (const file of new Set(candidates)) {
    if (!existsSync(file)) continue;
    const match = readFileSync(file, "utf8").match(
      /^\s*ZOTERO_PLUGIN_ZOTERO_BIN_PATH\s*=\s*(.+?)\s*$/m,
    );
    if (match) return match[1].replace(/^["']|["']$/g, "");
  }
  return undefined;
}

const env = { ...process.env, MOZ_HEADLESS: "1" };
if (process.platform === "win32") {
  env.ZOTERO_SETUP_COMPLETE = "1";
}
const bin = zoteroBinPath();
if (bin) {
  env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH = bin;
}

const result = spawnSync("npm", ["test"], {
  stdio: "inherit",
  env,
  shell: true,
});
process.exit(result.status ?? 1);
