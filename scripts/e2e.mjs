#!/usr/bin/env node
// MOZ_HEADLESS 让 Zotero 保留窗口对象但不绘制；Windows CI 下跳过 scaffold 的 Linux Xvfb 准备。
import { spawnSync } from "node:child_process";

const env = { ...process.env, MOZ_HEADLESS: "1" };
if (process.platform === "win32") {
  env.ZOTERO_SETUP_COMPLETE = "1";
}

const result = spawnSync("npm", ["test"], {
  stdio: "inherit",
  env,
  shell: true,
});
process.exit(result.status ?? 1);
