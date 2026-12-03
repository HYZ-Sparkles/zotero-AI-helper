# 接口地址预设下拉悬停闪动（#31）

真实宿主（Zotero 10.0.8 / Windows）里，「接口地址」预设下拉展开原生弹层后，鼠标在选项上移动或停留时灰高亮持续闪动。本文件记录诊断、修复与两侧证据。

## 最小复现（修复前）

1. 编辑 → 设置 → Zotero AI Helper → 「① 连接」。
2. 点「接口地址」下拉展开原生弹层（宿主节点：`menulist#ContentSelectDropdown` 里的 `menupopup#ContentSelectDropdownPopup`，选项是它下面的 `menuitem`）。
3. 鼠标在第 3 项上停留不动。

症状：选项行灰高亮与下拉本体的灰色 hover 背景持续闪动；指针静止时弹层仍在重建。

脚本版：`npm run build` → `PROBE_TAG=before node scripts/seam2/prefs-hover-probe.mjs`（非 headless 启动真实 Zotero，隔离 profile `.scaffold/probe/`，打开面板、点开弹层、把真实 OS 指针停到第 3 项上采样 1.2s）。

## 修复前证据

`.seam2/prefs-hover/before.json`（本地生成、已 gitignore、不入库）里 `stop watching` 一步：真实指针停在弹层第 3 项 1.2s 内 `transitionrun 438`（全部是 `background-color`）、`transitionend 220`、`transitioncancel 218`、弹层 DOM mutation `17380`、`select` 背景色采样出现 11 个不同值。

无头旁证（**不算**本 ticket 的完成判据）：`test/zotero/prefs-window.test.ts` 用 `windowUtils.sendMouseEvent` 合成悬停，同一路径即可观察到 `select` 播放 `background-color` 过渡。

## 根因

Gecko 的原生 `<select>` 弹层按 select 的计算样式同步选项：`actors/SelectParent.sys.mjs` 的 `populateChildren` 按 `SUPPORTED_SELECT_PROPERTIES`（含 `background-color`、`color`）重建 `menuitem`。插件 CSS 给 `.zah-pref-select` 加了 120ms 的 `background` / `color` 过渡，于是悬停弹层项时：宿主把 select 置为 `:hover` → 背景开始过渡 → 每帧样式变化触发弹层重建 → 新选项再次触发 hover → 过渡重启，形成自持循环；重建同时清掉 `_moz-menuactive`，灰高亮于是反复消失、出现。

对照实验（同一真实宿主、同一指针位置）：

- `prefers-reduced-motion: reduce`（本插件 CSS 把 `--zah-pref-dur` 设为 0ms）：1.2s 内 0 次过渡、0 次弹层重建、背景采样 1 个值。
- 只把过渡限制为 `border-color` / `box-shadow`：同上，全部稳定。

## 修复

`addon/content/preferences.css`：`.zah-pref-select` 单独一条过渡，只保留 `border-color` / `box-shadow`，不再过渡 `background` / `color`。悬停灰高亮仍在（`:hover` 立即生效），只是不再动画。

## 修复后证据（同一路径）

- `.seam2/prefs-hover/after.json`（本地不入库）：`transitionProperty = border-color, box-shadow`；真实指针停在弹层第 3 项 1.2s 内 `transitionrun 0`、`transitionend 0`、`transitioncancel 0`、弹层 DOM mutation `0`、背景采样 1 个值。
- 高亮仍在：对弹层项派发 `mouseover` 后 select 为 `:hover`，背景稳定在 `color(srgb 0.3608 0.34902 0.33726 / 0.17)`（连续 8 次采样不变）。
- 2a 自动化：`test/zotero/prefs-window.test.ts` 的「悬停接口地址下拉不处于过渡中，原生下拉不会逐帧重建选项」。旧 CSS 红（捕获 4 次 `background-color` 过渡），新 CSS 绿。
  - CI 的 Zotero beta 部分构建缺 `windowUtils.sendMouseEvent`（宿主依赖，非插件 API），该用例在此类宿主上运行时跳过（`this.skip()` 能力检测）；本地 release 10.0.8 仍真实执行。CI 上机制证据由本文件 + `scripts/seam2/prefs-hover-probe.mjs` 的宿主 A/B 采样承载。

## post-ac 复验（#30/#32/#33/#34/#35 全部合入后的新 DOM，2026-12-01）

`npm run build && PROBE_TAG=post-ac node scripts/seam2/prefs-hover-probe.mjs`（真实 Zotero 10.0.8、真实 OS 指针、真实弹层，`.seam2/prefs-hover/post-ac.json` 本地不入库）：

- select 计算样式 `transitionProperty = border-color, box-shadow`（仍无 background/color）。
- 悬停采样：`runProperties` 仅为 `box-shadow` + 四个方向的 `border-*-color`；`transitioncancel 0`；弹层 DOM mutation `1`（悬停本体的单次一次性反馈，非逐帧重建）；背景采样 `distinctBackgrounds 1`（修复前同一路径为 438 次 `background-color` 过渡 / 218 cancel / 17380 mutation / 11 个背景值）。
- 结论：单页重构后旧 CSS 未回退，机制证据与新 DOM 一致；背景不闪动、弹层不逐帧重建。

## 仍需手工

- **人眼观感**（悬停时确认不再闪动）按本 runbook 手工执行一次；上面的证据是真实 Zotero + 真实指针 + 真实弹层的采样，不等于人工观感验收。
- 若单页下拉结构改动（A #30 / C #32）落地，用同一脚本在同一路径复验一次再关闭相关 ticket。

## 证据位置与命令

- 采样证据：`.seam2/prefs-hover/<PROBE_TAG>.json`（本地、不入库）；Zotero 输出：`.seam2/prefs-hover/<PROBE_TAG>-zotero.log`。
- 复验命令：`npm run build && PROBE_TAG=<tag> node scripts/seam2/prefs-hover-probe.mjs`。
- 判据：`stop watching` 一步的 `runs` / `popupMut` / `distinctBackgrounds`；修复后应为 0 / 0 / 1。
