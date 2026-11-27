# 工具链干跑记录：模板 hello-world 在 Zotero 10.0.8 上跑通

执行者：worker 子代理（wayfinder ticket #6，地图 #1）  
日期：2026-11-27  
结论：**跑通了**。`windingwind/zotero-plugin-template` v3.1.0（内含 `zotero-plugin-scaffold` v0.9.4）在 Windows 11 + Zotero 10.0.8 上完成「安装依赖 → 构建 .xpi → 独立 dev profile 启动 Zotero → 插件加载并生效」。模板 manifest 的 `strict_max_version` 是 `11.*`，原生覆盖 Zotero 10，**无需改版本区间**。

---

## 1. 环境信息

| 项目 | 实际值 |
| --- | --- |
| 系统 | Windows 11（`WINNT_x86_64-msvc`） |
| Node / npm | v26.13.1 / npm 11.20.0 |
| gh | 2.105.0 |
| Zotero | `D:\APPS\Zotero\zotero.exe`，10.0.8（dev profile 的 `prefs.js` 里 `extensions.lastAppVersion = 10.0.8`） |
| 脚手架目录（repo 外） | `E:\git_program\zotero-ai-helper-dryrun\template` |
| 独立 dev profile | `E:\git_program\zotero-ai-helper-dryrun\dev-profile` |
| 独立 dev 数据目录 | `E:\git_program\zotero-ai-helper-dryrun\dev-data` |
| 构建产物 | `E:\git_program\zotero-ai-helper-dryrun\template\.scaffold\build\zotero-ai-helper-dry-run.xpi`（27.1 KB） |

**隔离确认**：全程未读写用户主 profile（`%APPDATA%\Zotero\Profiles\7m2sq0nc.default`，`extensions.json` mtime 仍为 11:33）与主数据目录（`C:\Users\HYZ\Zotero`，mtime 仍为 13:20）。dev profile 的 `extensions.json` 为 `{"schemaVersion":37,"addons":[]}`（临时 add-on 不落盘，正常现象）。

---

## 2. 实际执行的命令（可复制）

```bash
# 0) 目录（repo 外）
mkdir -p "E:/git_program/zotero-ai-helper-dryrun"
cd "E:/git_program/zotero-ai-helper-dryrun"

# 1) 拉模板（国内网络直连 GitHub 可用）
git clone --depth 1 https://github.com/windingwind/zotero-plugin-template.git template
cd template

# 2) 项目级 npm 配置：国内镜像 + 允许 git 依赖（zotero-types 依赖 epub.js/pdfjs-dist）
cat > .npmrc <<'EOF'
registry=https://registry.npmmirror.com/
allow-git=all
fund=false
audit=false
EOF

# 3) 安装依赖
npm install
# npm 11.20 默认不跑 install scripts，需批准（否则 esbuild 二进制可能缺失）
npm install-scripts approve esbuild @swc/core es5-ext
node -e "console.log(require('esbuild').version)"   # => 0.28.2

# 4) 改 package.json 的 config（唯一 ID，避免与用户已装插件冲突）
#    addonName = "Zotero AI Helper Dry-Run"
#    addonID   = "zotero-ai-helper-dryrun@local.invalid"
#    addonRef  = "zoteroaihelperdryrun"
#    addonInstance = "ZoteroAIHelperDryRun"
#    prefsPrefix   = "extensions.zotero.zoteroaihelperdryrun"

# 5) .env：指向独立 profile / data dir，绝不碰主 profile
cat > .env <<'EOF'
ZOTERO_PLUGIN_ZOTERO_BIN_PATH = D:/APPS/Zotero/zotero.exe
ZOTERO_PLUGIN_PROFILE_PATH = E:/git_program/zotero-ai-helper-dryrun/dev-profile
ZOTERO_PLUGIN_DATA_DIR = E:/git_program/zotero-ai-helper-dryrun/dev-data
EOF

# 6) zotero-plugin.config.ts 打开落盘调试日志（默认 false）
#    server: { debugOutputFile: true, logLevel: "trace" }

# 7) 为验收在 src/hooks.ts 的 onStartup 末尾加一行
#    Zotero.debug("ZOTERO-AI-HELPER-DRYRUN: startup completed, plugin loaded OK");

# 8) 构建
npm run build
# => .scaffold/build/zotero-ai-helper-dry-run.xpi

# 9) 启动（会弹出 Zotero 窗口；本次后台运行 150s 后手动收尾）
timeout 150 npm start
# => 自动构建 + 安装临时 add-on + 启动 Zotero + 打开调试端口
```

收尾命令（本次执行，确认启动前无 Zotero 进程，所以可安全全杀）：

```bash
taskkill //IM zotero.exe //F
# 并结束命令行含 "zotero-plugin serve" 的 node/npm 进程
```

---

## 3. 耗时

| 步骤 | 实测 |
| --- | --- |
| `git clone --depth 1` | 11.4 s |
| `npm install`（镜像） | 67.7 s |
| `npm install-scripts approve ...` | < 2 s |
| `npm run build`（含 `tsc --noEmit`） | 12.2 s（其中 scaffold build 0.45 s） |
| `npm start` 从执行到 `Server Ready!` | < 35 s（观察点 35 s 时已就绪） |

---

## 4. 验收证据

1. **构建产物**：`template/.scaffold/build/zotero-ai-helper-dry-run.xpi`，27.1 KB，`unzip -l` 可见 `manifest.json`、`bootstrap.js`、`content/scripts/zoteroaihelperdryrun.js` 等 20 个条目。
2. **Zotero 10 兼容**：产物内 `manifest.json` 为 `strict_min_version: 8.0`、`strict_max_version: 11.*`，覆盖 10.0.8。
3. **临时侧载成功**：`template/serve.log`
   - 第 9 行：`ℹ Zotero output logs: .scaffold\logs\zotero-...log / ...-stderr.log`
   - 第 10 行：`ℹ Installed E:\...\template\.scaffold\build\addon as a temporary add-on`
   - 第 12 行：`✔ Server Ready!`
4. **bootstrap / 启动证据**：`template/.scaffold/logs/zotero-20261127-203026.log`
   - 第 872 行：`Calling bootstrap method 'startup' for plugin zotero-ai-helper-dryrun@local.invalid version 3.1.0 with reason APP_STARTUP`
   - 第 971 行：`Plugin zotero-ai-helper-dryrun@local.invalid registered preference pane ...`
   - 第 1248 行：`ZOTERO-AI-HELPER-DRYRUN: startup completed, plugin loaded OK`
   - 另有大量 `[Zotero AI Helper Dry-Run] Calling example ...` 日志，证明模板示例 UI（列、条目面板 section、阅读器 section、右键菜单、偏好面板、启动进度窗）均已注册执行。
5. **独立数据目录生效**：日志中出现 `Getting contents of E:\git_program\zotero-ai-helper-dryrun\dev-data\styles\...`，说明 Zotero 用的是 dev-data，不是主数据目录。
6. **辅助截图**：`E:\git_program\zotero-ai-helper-dryrun\screenshot-startup.png`（桌面还有其它窗口，仅作辅证；关键证据以上述日志为准）。
7. **收尾**：验证后 `tasklist | grep -i zotero` 为空，无遗留 Zotero 进程。

---

## 5. 坑与解决办法

1. **npm registry 默认 npmjs.org**：在项目 `.npmrc` 写 `registry=https://registry.npmmirror.com/`，不改全局配置，速度可用。
2. **npm ≥ 12 屏蔽 git 依赖**：`zotero-types` 依赖 git-hosted 的 `epubjs` / `pdfjs-dist`；模板自带 `.npmrc` 的 `allow-git=all` 必须保留（我把它和镜像合并写进同一文件）。
3. **npm 11.20 的 install-scripts 白名单**：`npm install` 后提示 3 个包的 postinstall 未运行。执行 `npm install-scripts approve esbuild @swc/core es5-ext` 后 `require('esbuild').version` 正常（0.28.2）。这是 npm 11 的新行为，模板 README 未提到。
4. **GitHub clone 本次可达**（11 s）；国内网络不稳定时可改用 ghproxy / gitee 镜像，本次未实测。
5. **dev profile 不用手动 GUI 建**：模板 README 建议 `zotero.exe -p` 手建；实测 scaffold 的 `createProfileIfMissing` 默认为真，会自动 `ensureDir` 指定的 profile 路径，省掉 GUI 步骤。
6. **调试日志默认不落盘**：`zotero-plugin.config.ts` 需显式加 `server: { debugOutputFile: true, logLevel: "trace" }`，否则只能看 Zotero 的 Debug Output 窗口。
7. **版本提示**：模板 README 写「Install a beta version of Zotero」，但本次用正式版 10.0.8 完全跑通；spec 不必要求 beta。

---

## 6. 给 spec 的「开发环境搭建步骤」初稿

1. 安装 Node.js LTS（本机已有 v26.13.1）与 Git；确认 `D:\APPS\Zotero\zotero.exe` 存在。
2. `git clone` `windingwind/zotero-plugin-template`，进入目录。
3. 改 `package.json#config`：唯一 `addonID` / `addonRef` / `addonInstance` / `prefsPrefix`（避免与已装插件冲突）。
4. 写项目 `.npmrc`：`registry=https://registry.npmmirror.com/` + `allow-git=all`。
5. `cp .env.example .env`，填 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH`、`ZOTERO_PLUGIN_PROFILE_PATH`、`ZOTERO_PLUGIN_DATA_DIR`，后两者指向独立目录（不碰用户主 profile / 主数据目录）。
6. `npm install`；若提示 install scripts 未批准，执行 `npm install-scripts approve esbuild @swc/core es5-ext`。
7. `npm run build` → `.scaffold/build/<name>.xpi`。
8. `npm start` → 自动构建、临时安装插件、启动 Zotero、热重载；调试日志在 `.scaffold/logs/`。
9. 正式侧载：`npm run build` 后在 Zotero「工具 → 插件 → 齿轮 → 从文件安装插件」选择该 `.xpi`，重启验证（见未完成项）。

---

## 7. 未完成项 / 残差

- **未在 GUI 里肉眼确认插件列表**：运行期截图被其它窗口遮挡；临时 add-on 不写入 dev profile 的 `extensions.json`（scaffold 的正常行为）。已用 bootstrap / 偏好面板注册 / startup 日志作为加载证据。若 spec 的验收要求「插件列表可见」，请人工在 dev profile 的 Zotero 中打开「工具 → 插件」确认一次。
- **未实测「从文件安装 .xpi」GUI 路径**：scaffold 的 `npm start` 用 `build/addon` 目录做临时 add-on 加载。这条路径在 spec 中保留为人工验收步骤；.xpi 本身已构建并验证 zip 内容与 manifest。
- **未做热重载改写测试**：scaffold 文档明确支持（watch `src/**` 与 `addon/**`），本次只做了启动观察。实现阶段可实测。
- **分支 / 提交**：ticket 正文提到把 notes 放到 `research/toolchain-dry-run` branch；按父会话 brief「repo 内只允许新增一个文件；不要 commit、不要改其它文件」，本次只在工作区新增本文件，未建分支、未提交。需要时由父会话决定如何归档。
