# 调研：插件工具链、Zotero 10 兼容性与数据持久化方案（ticket #5）

> 方法论：仅以官方文档、Zotero / 插件源码、zotero-types 类型定义为一手来源；每条结论附来源 URL 与置信度，并明确区分「来源原话」与「推断」。未拿到一手证据的一律标「未核实」。

## 结论

**1. 工具链**：`windingwind/zotero-plugin-template`（当前 `package.json` 版本 3.1.0）+ `zotero-plugin-scaffold`（^0.9.4）+ `zotero-plugin-toolkit`（^6.0.0）+ `zotero-types`（^4.1.3）构成现成工具链；模板 `addon/manifest.json` 的 `strict_min_version: 8.0` / `strict_max_version: 11.*` 已把 Zotero 10 包含在内，无需改 manifest 即可运行，`npm start`（`zotero-plugin serve`）提供自动热重载。国内网络下 npm 依赖可切换到官方镜像站给出的 `https://registry.npmmirror.com`；GitHub/Gitee 仓库镜像没有找到一手背书，**未核实**，不建议作为必需路径。

**2. Zotero 10 破坏性变更的实际影响**：对「Reader 侧边栏 + 偏好面板」插件影响很小——官方明确说 Zotero 10 与 9 同为 Firefox 140 ESR 内核、Mozilla 平台无变化；多选 getter 抛错、`ItemTree#collectionTreeRow` 移除、`MenuManager` 上下文 `collectionTreeRow` 抛错都只影响主窗口列表/菜单代码，本插件不依赖这些。真正需要顺手处理的是 FTL 注册方式变化（如使用 `undoAction` 需 `Zotero.ftl.addResourceIds()`）、插件 `prefs.js` 现在禁用脚本缓存（改默认偏好无须重启），以及 Zotero 8 遗留的「偏好面板独立全局作用域」和 JSM→ESM 要求（模板已经是 ESM/esbuild，天然符合）。

**3. 侧载方式**：正式安装按官方文档把 `.xpi` 拖到「Tools → Plugins」窗口即可；开发期有两种路径——scaffold 的 `npm start` 自动完成构建、加载与热重载（推荐），或按官方「Setting Up a Plugin Development Environment」手工在 profile 的 `extensions/` 目录放以插件 ID 命名的 proxy 文件（内容为插件源码根绝对路径），首次删除 `prefs.js` 中的 `extensions.lastAppBuildId` / `extensions.lastAppVersion` 两行后重启。创建独立 dev profile 用 `zotero.exe -P` 打开 Profile Manager，之后用 `-p <Profile名>` 启动指定 profile；题目中提到的 `-profile <路径>` 形式在官方文档中**未核实**，勿直接写进文档当事实。

**4. 偏好面板注册**：`Zotero.PreferencePanes.register({ pluginID, src, ... })` 在 Zotero 10 仍可用，源码要求 `pluginID` 与 `src` 必填，`src` 是 XHTML 片段（默认 XUL 命名空间，HTML 用 `html:` 前缀），面板随插件 shutdown 自动注销，`register()` 返回 `Promise<string>` 面板 ID。zotero-types 对该 API 有完整类型（`types/xpcom/preferencePanes.d.ts`），模板也有可直接照抄的 `BasicExampleFactory.registerPrefs()` 示例；Zotero 8 起各面板脚本运行在自己的全局作用域，跨面板共享变量必须显式挂到 `window`。

**5. 对话持久化方案对比**：首选「Zotero 数据目录下插件自有 JSON 文件」——`Zotero.DataDirectory.dir` + `Zotero.File.putContentsAsync/getContentsAsync/createDirectoryIfMissingAsync` 均有类型定义，明文可读、随数据目录备份、便于调试；偏好设置用 `Zotero.Prefs`（少量标量），API Key 不要明文写偏好，参考第三方实现用 `Zotero.OSKeyStore` + login manager。IndexedDB 在 Zotero 10 的 reader iframe / `<browser type="content">` 中是否稳定可用，没有找到一手保证，**未核实**；`zotero.sqlite` 不允许插件建表（Zotero 独占 schema，官方只提供「插件自有数据库」相关 API），且 Zotero 同步只覆盖 library 数据与附件，**上述任何插件自有存储都不会被 Zotero 同步**。

## 发现

1. **模板版本与依赖**：`package.json` version `3.1.0`；scripts: `start = zotero-plugin serve`、`build = zotero-plugin build && tsc --noEmit`、`test = zotero-plugin test`、`release = zotero-plugin release`；dependencies `zotero-plugin-toolkit ^6.0.0`，devDependencies `zotero-plugin-scaffold ^0.9.4`、`zotero-types ^4.1.3`、`typescript ^7.0.2`。来源：<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/package.json>（high）。**来源原话**即上述字段值。
2. **manifest 兼容范围**：模板 `addon/manifest.json` 原文 `applications.zotero.strict_min_version: "8.0"`、`strict_max_version: "11.*"`。Zotero 10 落在该区间内。来源：<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/addon/manifest.json>（high）。
3. **官方兼容声明**：Zotero 10 开发者文档原文「After confirming that your plugin is compatible, update `strict_max_version` in your manifest.json to `10.0.*`. If no changes are required, you can simply update `strict_max_version` in your plugin’s update manifest without releasing a new version.」来源：<https://www.zotero.org/support/dev/zotero_10_for_developers>（high）。**推断**：模板的 `11.*` 比官方建议更宽，属可执行选择，但应在自身兼容性验证后再定稿。
4. **scaffold 仓库归属**：模板 README 仍链接 `github.com/northword/zotero-plugin-scaffold`，而 scaffold 自身 README 与 npm 包指向 `github.com/zotero-plugin-dev/zotero-plugin-scaffold`。来源：<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/README.md>、<https://raw.githubusercontent.com/zotero-plugin-dev/zotero-plugin-scaffold/main/README.md>（high，事实为「链接不一致」；「同一项目迁移组织」为 medium 推断）。
5. **热重载机制**：模板 README 原文「Run `npm start`…Prebuild the plugin in development mode; Start Zotero with plugin loaded from `build/`; Watch `src/**` and `addon/**`, rebuild and reload plugin in Zotero when source code changed.」来源：同 (4) 模板 README（high）。
6. **构建产物与编译目标**：`zotero-plugin.config.ts` 中 `dist: ".scaffold/build"`、esbuild `target: "firefox115"`、入口 `src/index.ts` → `.scaffold/build/addon/content/scripts/${addonRef}.js`；生产模式打包 `.xpi` 和 `update.json`/`update-beta.json`（模板 README）。来源：<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/zotero-plugin.config.ts>（high）。**推断**：target 为 firefox115 只是 esbuild 语法目标，不代表 Zotero 10 的内核版本（Zotero 10 实为 Firefox 140 ESR，见发现 9）。
7. **zotero-types 覆盖程度**：`types/xpcom/index.d.ts` 显式引用 `preferencePanes.d.ts`、`pluginAPI/itemPaneManager.d.ts`、`reader.d.ts`、`dataDirectory.d.ts`、`file.d.ts`、`db.d.ts`、`prefs.d.ts`；`types/reader/index.d.ts` 引用 `common`、`dom`、`pdf`（含 `pdf-view.d.ts`、`page.d.ts`）。`types/xpcom/reader.d.ts` 提供 `ReaderInstance`（含 `_iframe`、`_iframeWindow`、`setSidebarOpen()`）与 `ReaderEventMap`（`renderTextSelectionPopup`、`renderToolbar` 等 hook）。来源：<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/xpcom/index.d.ts>、<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/reader/index.d.ts>、<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/xpcom/reader.d.ts>（high）。但 README 原文「This type definition only contains frequently used typings and is not complete. Please check the source code of Zotero here」；`pdf-view.d.ts` 中 `pdfjsLib: pdfjs` 等仍偏弱（来源：<https://raw.githubusercontent.com/windingwind/zotero-types/master/README.md>、<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/reader/pdf/pdf-view.d.ts>，high）。**推断**：Reader 事件与 ItemPane 够用，PDF.js 深层操作仍需补声明或 `any`。
8. **zotero-types 入口环境**：`entries/sandbox` 是特权环境但不含 DOM/XUL，`xhtml` / `mainWindow` 才有 DOM/XUL 与主窗口 API。来源：<https://raw.githubusercontent.com/windingwind/zotero-types/master/README.md>（high）。**推断**：插件 bootstrap 沙箱与 Reader 侧栏 UI 代码可能需要不同 tsconfig entry 或 `/// <reference>`。
9. **Zotero 10 破坏性变更清单（一手原文要点）**：「Zotero 10 uses the same Firefox 140 ESR base as Zotero 9, so there are no changes to the Mozilla platform itself.」；单选 getter（`getCollectionTreeRow()`、`getSelectedCollection()` 等）「now throw」并由复数版本替代；`ItemTree#collectionTreeRow` 不再存在，改用 `viewMode`；`MenuManager` 的 `collectionTreeRow` 上下文属性读取会抛错，改用 `collectionTreeRows`；插件 FTL 注册重整；插件 `prefs.js` 脚本缓存禁用；`MenuManager` 现在会在插件 shutdown 时移除菜单 DOM；`Zotero.HTTP.download()` 返回 `Response`。来源：<https://www.zotero.org/support/dev/zotero_10_for_developers>（high）。
10. **数据库相关变更（一手原文要点）**：WAL mode 已启用，直接读 `zotero.sqlite` 必须处理 `-wal`/`-shm`，官方建议改用 local API；新增「APIs for plugins with their own databases: `Zotero.DB.loadExtension()`, `Zotero.DB.onIdle()`, `Zotero.DB.addCorruptionHandler()`」。来源：同 (9)（high）。**推断**：官方措辞是「插件自有数据库」，并未授权在 `zotero.sqlite` 内建表。
11. **Zotero 8 仍需遵守的变更**：JSM→ESM、Bluebird 移除（`Zotero.Promise.delay()/defer()` 保留）、「Preference panes now run in their own global scope, so a `var` defined in one preference pane's script won't automatically be accessible to other preference panes. Set variables on `window` explicitly」。来源：<https://www.zotero.org/support/dev/zotero_8_for_developers>（high）。
12. **XPI 正式安装**：官方插件页原文「download its .xpi file to your computer. Then, in Zotero, go to 'Tools → Plugins' and drag the .xpi onto the Plugins window.」来源：<https://www.zotero.org/support/plugins>（high）。
13. **proxy 文件开发加载（一手步骤）**：关闭 Zotero → 在 profile 的 `extensions/` 目录建以扩展 ID 命名的文本文件，内容为插件源码根目录绝对路径（含 `bootstrap.js`）→ 在 profile `prefs.js` 删除 `extensions.lastAppBuildId` 与 `extensions.lastAppVersion` 两行并重启（只需一次）→ 代码变更后用 `-purgecaches`（「This may no longer be necessary with Zotero 7.」）启动，并可加 `-ZoteroDebugText`（Zotero 11+ 为 `-debug-text`）与 `-jsconsole`、`-p <Profile>`。来源：<https://www.zotero.org/support/dev/client_coding/plugin_development>（high）。
14. **dev profile 创建与启动**：官方文档：`zotero.exe -P` 打开 Profile Manager；`-p Work` 打开指定 profile；新 profile 可能自动创建同名数据目录（文档自带 2023-06 注记「seems to currently not always happen」）。来源：<https://www.zotero.org/support/kb/multiple_profiles>（high）。
15. **scaffold 环境变量**：模板 `.env.example` 给出 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH`（Windows 路径分隔符需写成 `\\`）、`ZOTERO_PLUGIN_PROFILE_PATH`、`ZOTERO_PLUGIN_DATA_DIR`（留空则用默认数据目录）；注释写「Start the profile manager by `/path/to/zotero.exe -p`」。来源：<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/.env.example>（high）。
16. **`PreferencePanes.register` 源码签名**：`pluginID` 与 `src` 必填（否则 `throw new Error('pluginID and src must be provided')`）；可选 `id`、`parent`、`label`、`image`、`scripts`、`stylesheets`、`helpURL`；`src` 作为片段加载、默认 XUL 命名空间、`html:` 可用；面板在插件 shutdown 时自动注销，`register` 返回面板 ID 的 Promise。来源：<https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/preferencePanes.js>（high）。
17. **模板偏好面板示例**：`BasicExampleFactory.registerPrefs()` 原文 `Zotero.PreferencePanes.register({ pluginID: addon.data.config.addonID, src: rootURI + "content/preferences.xhtml", label: getString("prefs-title"), image: 'chrome://…/favicon.png' })`；`src/modules/preferenceScript.ts` 通过 `addon.data.prefs.window.document` 操作 DOM、绑定事件。来源：<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/src/modules/examples.ts>、<https://raw.githubusercontent.com/windingwind/zotero-plugin-template/main/src/modules/preferenceScript.ts>（high）。
18. **Reader 侧栏可用路径（模板一手示例）**：`registerReaderItemPaneSection()` 使用 `Zotero.ItemPaneManager.registerSection({...})`，`onItemChange` 中 `setEnabled(tabType === "reader")`，`bodyXHTML` 可放 `<browser type="content" …/>`，另有 `onRender`/`onAsyncRender`/`sectionButtons` 等 hook。来源：同 (17) 的 `examples.ts`（high）。
19. **JSON 持久化 API 有类型**：`Zotero.DataDirectory.dir: string`；`Zotero.File.putContentsAsync(path, data, charset?)`、同族 `getContentsAsync`、`createDirectoryIfMissingAsync`、`removeIfExists`、`copyDirectory` 均已声明。来源：<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/xpcom/dataDirectory.d.ts>、<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/xpcom/file.d.ts>（high）。
20. **数据目录位置与内容**：Windows 默认 `C:\Users\<User Name>\Zotero`；`zotero.sqlite` 存元数据/笔记/标签，`storage/` 存附件；备份应覆盖整个数据目录。来源：<https://www.zotero.org/support/zotero_data>（high）。
21. **同步范围**：「Data syncing merges library items, notes, links, tags, etc. — everything except attachment files」；文件同步另行使用 Zotero Storage 或 WebDAV。来源：<https://www.zotero.org/support/sync>（high）。**推断**：插件放在数据目录的自定义 JSON、profile 里的 `prefs.js`、IndexedDB 内容都不在 Zotero 同步范围内。
22. **偏好存储**：社区文档说明 Preference 存于 profile 的 `prefs.js`、值有长度限制、默认键写在插件 `prefs.js`；官方类型定义确认 `Zotero.Prefs` 存在。来源：<https://zotero-chinese.com/plugin-dev-guide/reference/preference.html>（medium，社区一手）、<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/xpcom/prefs.d.ts>（high，类型存在）。**推断**：适合端点、模型名、开关等少量标量，不适合整段对话历史。
23. **`Zotero.DB` 类型与免责**：类型包含 `queryAsync`、`queryTx`、`executeTransaction`、`tableExists`、`executeSQLFile`、`backupDatabase` 等，但没有「插件建表」的公开授权 API；官方开发页反而提醒外部工具不要直接读库。来源：<https://raw.githubusercontent.com/windingwind/zotero-types/master/types/xpcom/db.d.ts>、<https://www.zotero.org/support/dev/client_coding/plugin_development>、同 (9)（high 为「类型/文档内容」，medium 为「不允许插件建表」的判断）。zotero-dev 历史讨论也显示 Zotero 对库有独占锁、`CREATE TABLE` 会报锁错误：<https://groups.google.com/g/zotero-dev> 归档讨论「Adding a table to the zotero DB」（medium）。
24. **第三方同类实现（可作参考，不是官方规范）**：`zotero-ai-reader` 的 `ZoteroRepository` 明确写「Storage belongs to this add-on, never to the Zotero library database.」，使用 `PathUtils.join(Zotero.Profile.dir, 'ai-reader', 'state.json')` + `IOUtils.writeUTF8(..., { tmpPath, flush: true })` 原子写 + `0o600` 权限；API Key 用 `Zotero.OSKeyStore.encrypt/decrypt` + login manager，origin 为 `chrome://ai-reader`。来源：<https://raw.githubusercontent.com/kcodea516/zotero-ai-reader/main/src/platform.ts>（high 为「该源码确实这么写」，third-party 参考价值）。
25. **IndexedDB**：只找到间接证据——zotero-types 打包了 Gecko DOM 类型（`types/gecko/generated/lib.gecko.dom.d.ts`），第三方 zotero-better-notes 用 Dexie/IndexedDB 存关系数据（DeepWiki 索引，非一手）。**没有**一手文档保证 IndexedDB 在 Zotero 10 reader iframe 或 `<browser type="content">` 中可稳定使用/持久化位置。来源：<https://api.github.com/repos/windingwind/zotero-types/git/trees/master?recursive=1>、<https://deepwiki.com/windingwind/zotero-better-notes/9.1-relation-storage-and-indexing>（low，结论：未核实）。
26. **国内 npm 镜像**：npmmirror 官方站原文「npm config set registry https://registry.npmmirror.com」，并说明这是完整 npmjs.com 只读镜像。来源：<https://www.npmmirror.com/>（high）。GitHub/Gitee 仓库镜像没有一手来源，**未核实**（low）。

## 对本插件的建议

- **脚手架**：直接以模板 `main` 分支为基线（`npm start` 开发、`npm run build` 出包），修改 `package.json` 的 `addonID`/`addonRef`/`prefsPrefix`，并显式把 `strict_max_version` 定为 `10.0.*` 或保留模板的 `11.*`；把 README 的 Zotero 7 徽章改成实际支持范围，避免误导。
- **本机开发配置**：`.env` 中 `ZOTERO_PLUGIN_ZOTERO_BIN_PATH=D:\APPS\Zotero\zotero.exe`；用 `D:\APPS\Zotero\zotero.exe -P` 建独立 dev profile，填入 `ZOTERO_PLUGIN_PROFILE_PATH`，并让 `ZOTERO_PLUGIN_DATA_DIR` 指向独立数据目录；日常用 `npm start` 让 scaffold 负责加载与热重载，proxy 文件方案仅作为 scaffold 失效时的退路。不要在没有验证前把 `-profile <路径>` 写进文档。
- **Reader UI**：优先用 `Zotero.ItemPaneManager.registerSection` + `onItemChange` 的 `tabType === "reader"` 限定（模板示例已验证形态），配合 `Zotero.Reader` 的 `renderTextSelectionPopup` / `renderToolbar` 事件拿选中文本入口；避免依赖 `ReaderInstance._iframe*` 私有字段，除非干跑任务 #6 证明必要。
- **偏好面板**：用 `Zotero.PreferencePanes.register`，`src` 指向 `rootURI + "content/preferences.xhtml"`（XHTML 片段，`html:` 前缀写 HTML 控件）；面板脚本内的共享状态显式挂到 `window`；端点、模型名、reasoning 开关用 `Zotero.Prefs`，API Key 参考 `Zotero.OSKeyStore` + login manager，不写入 `prefs.js` 明文。
- **持久化**：对话按 PDF 附件 key 分文件存 JSON，目录用 `PathUtils.join(Zotero.DataDirectory.dir, "zotero-ai-helper", "conversations")` 或 profile 目录下的插件子目录（第三方同类实现采用后者）；写入用 `IOUtils.writeUTF8(..., { tmpPath, flush: true })` 原子替换并限制权限，读取失败时保留原文件、不要静默覆盖。提供「导出 JSON」按钮弥补 Zotero 同步覆盖不到的现实。
- **不采用**：不在 `zotero.sqlite` 建表；不把对话历史塞进 `Zotero.Prefs`；在 #6 干跑实测前，不把 IndexedDB 作为唯一存储。
- **给 #6 的核验点**：`-p` vs `-P` 的实际行为、热重载是否真的无需 `-purgecaches`、`Zotero.DataDirectory.dir` 返回值、Reader iframe 中 `indexedDB` 是否可用。

## 矛盾与未核实

1. 模板 README 徽章写 `Zotero-7`，但 manifest 是 `strict_min_version: 8.0` / `strict_max_version: 11.*`——文档徽章滞后于代码（high）。
2. 官方开发者页建议兼容 Zotero 10 后把 `strict_max_version` 设为 `10.0.*`，模板实际是 `11.*`；两者不冲突但口径不同，需项目内统一。
3. scaffold 文档站 <https://zotero-plugin-dev.github.io/zotero-plugin-scaffold/> 两次抓取均返回 `403 Forbidden: error code: 1003`，因此未能核对 `serve`/`dev` 命令的完整参数文档；改用 scaffold 仓库 README 与模板 `.env.example`/`zotero-plugin.config.ts` 作为一手替代。
4. 题目中的 `zotero.exe -profile <路径>`：官方多个 profile 页面只给出 `-P`（Profile Manager）和 `-p <名称>`，**`-profile` 用法未核实**。模板 `.env.example` 注释说 `-p` 打开 Profile Manager，与官方「`-P` 打开管理器、`-p Name` 打开具体 profile」的区分略有出入；两者可能都可用，但未实测。
5. IndexedDB 在 Zotero 10 reader iframe / `<browser type="content">` 中的可用性与持久化位置：无一手保证，**未核实**。
6. 「插件能否在 `zotero.sqlite` 建表」：未找到明确允许或禁止的官方条文；判断依据为官方「优先 local API / 插件自有数据库 API」的措辞与历史 zotero-dev 讨论，置信度 medium，需以不建表为安全默认。
7. GitHub/Gitee 仓库镜像（含 gitee 上的 zotero-mynote 等）多为第三方、版本陈旧，不能作为工具链获取方式的一手依据，**未核实**。
8. `zotero-ai-reader` 是第三方同类插件，其存储实现只能证明「有人这么做且能跑」，不构成官方 API 规范。

## 来源

**保留（一手）**
- Zotero 官方文档：Zotero 10 / 8 for Developers、Plugin Development、Plugins、Zotero Data Directory、Syncing、Multiple Profiles — 官方行为、破坏性变更、侧载与同步范围的权威依据。
- Zotero 源码 `chrome/content/zotero/xpcom/preferencePanes.js` — `PreferencePanes.register` 的真实签名与自动注销行为。
- `windingwind/zotero-plugin-template` 的 `README.md`、`package.json`、`addon/manifest.json`、`zotero-plugin.config.ts`、`.env.example`、`src/modules/examples.ts`、`src/modules/preferenceScript.ts` — 工具链版本、manifest、热重载、示例与环境变量。
- `zotero-plugin-dev/zotero-plugin-scaffold` 的 `README.md` — scaffold 身份与定位。
- `windingwind/zotero-types` 的 `README.md`、`types/xpcom/index.d.ts`、`preferencePanes.d.ts`、`pluginAPI/itemPaneManager.d.ts`、`reader.d.ts`、`dataDirectory.d.ts`、`file.d.ts`、`db.d.ts`、`types/reader/*`、GitHub tree API — 类型覆盖度与 API 存在性。
- `npmmirror.com` 官方站 — 国内 npm registry 配置。
- `kcodea516/zotero-ai-reader` 的 `src/platform.ts` — 明确标注为第三方参考实现。

**淘汰（非一手 / 失效 / 陈旧）**
- `zotero-plugin-dev.github.io/zotero-plugin-scaffold` — 403，无法读取。
- DeepWiki 页面（template/scaffold/better-notes 等）— 二手索引，仅在 Finding 25 作为「间接证据」提及，不作为结论依据。
- CSDN / 博客园 / php.cn / AtomGit GitCode 博客文章 — 二手解读，未用于任何结论。
- zotero-chinese 插件开发指南「首选项」页 — 社区文档，仅以 medium 置信度用于「prefs.js 位置与长度限制」补充，核心结论以官方/类型定义为准。
- `gitee.com/mingyangde/zotero-mynote` 等镜像仓库 — 3–4 年前快照，与当前版本无关。
- Zotero 论坛帖子（多选 getter 强制、DB 视图等）— 除作为 medium 佐证外不作为规范来源。