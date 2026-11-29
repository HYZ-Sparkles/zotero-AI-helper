# 调研笔记：独立 Reader 窗口与右侧面板状态

> 对应 ticket：Wayfinder research #11「调研：独立 Reader 窗口与右侧面板状态」
> 调研对象：**Zotero 10.0.8**，tag `10.0.8`，commit `3b17983092c48dba35588ae088d09ea360252a34`（[tags](https://github.com/zotero/zotero/tags)、[10.0.8 tree](https://github.com/zotero/zotero/tree/10.0.8)）。Reader 子模块固定为 `zotero/reader@c3d467bfcb9e3a8cacfbbe04c5c7fd1369030a36`（见 10.0.8 根 tree）。
> 方法：只做源码 / 官方文档调研，**未做 Zotero 10.0.8 实机运行验证**。所有“源码事实”均给出可点击 URL；“推断”单独标注；抓取失败项列在最后。

## 结论

1. `Zotero.ItemPaneManager.registerSection()` 是全局注册 API，但实际 section DOM / sidenav / 生命周期钩子只在**主窗口**的 `context-pane` → `item-details` 体系中实例化；10.0.8 的独立 Reader 窗口 DOM 没有 `context-pane` / `item-details` / sidenav，因此不会在该窗口内出现注册 section，也不会为该窗口触发 `onRender / onItemChange / onToggle` 等实例钩子。
2. 右侧面板的宿主级开关在主窗口对象 `ZoteroContextPane` 上：`collapsed` 与 `togglePane()` 是可见 API；`contextPane.update()` 内部会调用 tab content 的 `setContextPaneOpen(...)` 做状态同步，但官方文档/类型包都没有把 `reader.setContextPaneOpen(true)` 作为插件 API。独立 Reader 窗口没有可展开的宿主 context pane，地图 fog 里“先 `reader.setContextPaneOpen(true)`”不能当成既定事实。
3. 右侧面板宽度由**主窗口 DOM 上 `#zotero-context-pane` 的 `width` 属性 / style**驱动；Stacked 布局强制 `width: auto`，Standard 布局取该 attribute；`layout` pref 决定布局模式。`registerSection()` 没有宽度配置项，插件不应 / 不能通过它设置宿主面板默认宽度。

---

## 发现

### 问题 1：独立 Reader 窗口是否同样支持注册的右侧 section、sidenav 与 context pane？生命周期有何差异？

#### 1.1 10.0.8 源码事实：section 只能在主窗口 context pane 体系中实例化

- **官方 API 事实**：Zotero 7 for Developers 明确说明插件应通过 `Zotero.ItemPaneManager.registerSection()` 创建 item pane custom section，示例参数包括 `paneID / pluginID / header / sidenav / onRender`，回调参数含 `item / editable / tabType`；卸载 / 禁用时按 `pluginID` 自动清理，也可 `unregisterSection()`。Zotero 10 for Developers 未列出此项变更。[来源：Zotero 7 for Developers「Custom Item Pane Sections」](https://www.zotero.org/support/dev/zotero_7_for_developers)；[Zotero 10 for Developers](https://www.zotero.org/support/dev/zotero_10_for_developers)。**置信度：high**。
- **10.0.8 源码事实**：`itemDetails.js` 的 `renderCustomSections()` 从全局 `Zotero.ItemPaneManager.customSectionData` 读取所有已注册 section，对每个新 section 创建 `item-pane-custom-section` 元素，并把 `onInit / onDestroy / onItemChange / onRender / onAsyncRender / onToggle` 注册到该元素，同时 `sidenav.addPane(paneID)`。[来源：10.0.8 `chrome/content/zotero/elements/itemDetails.js#L320-L365`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/elements/itemDetails.js#L320-L365)；blame 原文：[itemDetails.js](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/elements/itemDetails.js)。**置信度：high**。
- **10.0.8 源码事实**：`elements/contextPane.js` 的 `_addItemContext(tabID, itemID, tabType)` 为每个 tab 创建 `item-details`，设置 `dataset.tabId`、`tabID`、`tabType = Zotero_Tabs.parseTabType(tabType).tabContentType`、`item`、`sidenav`。也就是说 custom section 依附于“主窗口 tab → item-details → context pane”的体系。[来源：10.0.8 `elements/contextPane.js#L291-L359`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/elements/contextPane.js#L291-L359)；blame 原文：[contextPane.js CE](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/elements/contextPane.js)。**置信度：high**。
- **10.0.8 源码事实**：独立 Reader 窗口模板 `reader.xhtml` 的主体只有 `<vbox id="zotero-reader"><browser id="reader" src="resource://zotero/reader/reader.html" .../></vbox>` 与 popupset；没有 `zotero-context-pane`、`zotero-context-pane-inner`、`zotero-context-pane-sidenav`、`item-details` 等节点。脚本列表加载 `include.js / platformKeys.js / browserWindowShim.js / globalOverlay.js / contentAreaUtils.js / editMenuOverlay.js / customElements.js`，没有 `tabs.js` 或 `contextPane.js`。[来源：10.0.8 `chrome/content/zotero/reader.xhtml`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/reader.xhtml)；blame 原文：[reader.xhtml](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/reader.xhtml)。**置信度：high**。
- **10.0.8 源码事实**：`ZoteroContextPane` 是主窗口级对象，`init()` 通过 `document.getElementById('zotero-context-pane')` 等 ID 取节点，`sidenav` getter 依赖 `Zotero_Tabs.selectedType`。[来源：10.0.8 `chrome/content/zotero/contextPane.js#L26-L94`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L26-L94)；blame 原文：[contextPane.js](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/contextPane.js)。**置信度：high**。
- **10.0.8 源码事实**：`ReaderInstance` 构造器把 `_showContextPaneToggle` 默认设为 `false`，对应 commit message 为 “Don't show context pane toggle in standalone reader window”；初始化 internal reader 时传入 `showContextPaneToggle: this._showContextPaneToggle`。[来源：10.0.8 `xpcom/reader.js#L71`、`#L256`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/xpcom/reader.js#L71)；blame 原文：[reader.js](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/xpcom/reader.js)。**置信度：high**。

#### 1.2 生命周期差异

- **源码事实**：`registerSection()` / `unregisterSection()` 是全局 API；section 的 `onInit` / `onDestroy` 由 `item-pane-custom-section` 元素生命周期触发，而该元素由 `ItemDetails.renderCustomSections()` 在主窗口 context pane 中创建 / 删除。10.0.8 的独立 Reader 窗口没有这些元素，所以没有该窗口级的 `onInit / onDestroy / onRender / onAsyncRender / onItemChange / onToggle`。[来源：itemDetails.js 同上；contextPane.js 同上]。**置信度：high**。
- **源码事实**：`onToggle` 是 section 自身的展开 / 折叠事件（注册到 `item-pane-custom-section` 的 hook type `"toggle"`），不是“右侧 context pane 整体展开/收起”。[来源：itemDetails.js#L346-L351](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/elements/itemDetails.js#L346-L351)；类型定义 [itemPaneManager.d.ts §SectionHook](https://app.unpkg.com/zotero-types@4.1.3/files/types/xpcom/pluginAPI/itemPaneManager.d.ts)。**置信度：high**。
- **推断**：插件仍可在独立 Reader 窗口中运行全局注册逻辑（例如 `startup()` 调 `registerSection()`），注册结果对主窗口 tab 生效；但这不等于“独立窗口也有 section”。`tabType === 'reader'` 判断只适用于主窗口 Reader tab 对应的 `item-details`，不能作为独立窗口已挂载的证据。**置信度：high**（由上述 DOM / 生命周期事实直接推出，未实机验证）。

#### 1.3 对 #2 背景的更正 / 收敛

- #2 已确认的挂载路径仍成立，但其适用范围应写成：**主窗口 item pane / Reader tab 的 context pane**；独立 Reader 窗口没有宿主 context pane。10.0.8 源码没有显示“独立 Reader 窗口也能显示注册 section + sidenav”的路径。**置信度：high**。

---

### 问题 2：右侧 context pane 的展开 / 收起 API 与调用对象

#### 2.1 可用 API（主窗口）

- **源码事实**：`ZoteroContextPane` 暴露 `collapsed` getter/setter 和 `togglePane()`；`collapsed` setter 设置 `_contextPane` / `_contextPaneInner` 的 `collapsed` attribute、splitter `state`，并调用 `this.update()`。[来源：10.0.8 `contextPane.js#L51-L62`、`#L202-L204`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L51-L62)；blame 原文：[contextPane.js](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/contextPane.js)。**置信度：high**。
- **类型事实**：社区维护的 `zotero-types@4.1.3` 中 `ZoteroContextPane` 声明包含 `collapsed: boolean`、`togglePane(): void`、`update(): void`，但没有 `setContextPaneOpen`。[来源：zoteroContextPane.d.ts](https://app.unpkg.com/zotero-types@4.1.3/files/types/zoteroContextPane.d.ts)。**置信度：medium**（类型包非官方，但与 10.0.8 源码一致）。
- **源码事实**：`ZoteroContextPane.update()` 末尾调用 `tabContent.setBottomPlaceholderHeight(height)` 与 `tabContent.setContextPaneOpen(!this.collapsed)`，其中 `tabContent` 来自 `_getTabContent()`，默认读 `Zotero_Tabs.selectedID`。[来源：10.0.8 `contextPane.js#L139-L194`、`#L206-L210`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L139-L194)。**置信度：high**。
- **源码事实**：`ReaderInstance.onToggleContextPane` 的官方内部实现是 `let win = Zotero.getMainWindow(); win.ZoteroContextPane.togglePane();`。[来源：10.0.8 `xpcom/reader.js#L578-L582`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/xpcom/reader.js#L578-L582)。**置信度：high**。

#### 2.2 关于 `reader.setContextPaneOpen(true)`

- **结论**：没有找到官方文档或类型定义把 `reader.setContextPaneOpen(true)` 暴露为插件 API。10.0.8 源码只在 `ZoteroContextPane.update()` 里调用 tab content 的同名方法，方向是**宿主面板 → tab content 状态同步**。因此它不应被当作“打开右侧面板”的通用入口。
- **推断**：在主窗口 Reader tab 中，`reader` 若指 `Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)` 返回的 `ReaderInstance`，该方法可能存在（因为源码确实调用了 `tabContent.setContextPaneOpen(...)`），但直接调用它只会更新 reader / tab content 一侧的状态，不会替代宿主 `ZoteroContextPane.collapsed` 的切换。更稳妥的宿主级调用对象是 `Zotero.getMainWindow().ZoteroContextPane`（`collapsed = false` 或 `togglePane()`）。**置信度：medium**：方法名和调用方向有源码证据，但方法体未在 10.0.8 原文中完整核到（见“未核实”）。
- **独立 Reader 窗口**：`ReaderWindow` 没有 `tabID`，`reader.xhtml` 没有 `context-pane`，`showContextPaneToggle` 默认 false；`ZoteroContextPane` 属于主窗口。故 `reader.setContextPaneOpen(true)` 在独立窗口无法打开一个不存在的宿主右侧面板；即使方法存在，也没有可见的宿主 context pane 可供展开。**置信度：high**。
- **对地图 fog 的结论**：划选「问 AI」若依赖“先 `reader.setContextPaneOpen(true)` 再显示答案”，在独立 Reader 窗口不成立；在主窗口也应改用 `ZoteroContextPane` 作为宿主开关，或通过 Reader toolbar event 调 `onToggleContextPane` 对应的宿主逻辑。不要把它写成既定事实。**置信度：high**。

---

### 问题 3：右侧面板默认宽度由哪里决定？宽度持久化用哪些 pref？插件能否 / 应否设置默认值？

#### 3.1 宽度来源（10.0.8 源码事实）

- **Standard 布局**：`ZoteroContextPane.update()` 执行 `_contextPane.style.width = \`${_contextPane.getAttribute("width")}px\``；`updateLayout()` 在未传入数值 width 时也读取 `_contextPane.getAttribute("width")`，且仅在 `_contextPane.style.width` 为空时设置 style。[来源：10.0.8 `contextPane.js#L114-L121`、`#L161-L174`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L114-L121)。**置信度：high**。
- **Stacked 布局**：`contextPane.update()` 执行 `_contextPane.style.width = 'auto'`；布局模式由 `_isStacked()` 判断，即 `Zotero.Prefs.get('layout') == 'stacked'`。[来源：10.0.8 `contextPane.js#L143-L156`、`#L213-L215`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L143-L156)。**置信度：high**。
- **默认数值**：10.0.8 的 `zoteroPane.xhtml` 中 `#zotero-context-pane` 的初始 `width` / `persist` 属性未能在本次抓取中核到（GitHub blame 只输出到 source line 1000，布局区在其后）。因此**不能编造默认像素值**。**置信度：high（对“未核实”这一状态）**。
- **持久化 pref 候选**：10.0.8 `defaults/preferences/zotero.js` 有 `pref("extensions.zotero.pane.persist", "")`，注释为 `// Zotero pane persistent data`；另有 `pref("extensions.zotero.openReaderInNewWindow", false)` 与 `reader.*` 相关 pref。[来源：10.0.8 `defaults/preferences/zotero.js#L207-L214`、`#L243-L254`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/defaults/preferences/zotero.js#L207-L214)；blame 原文：[zotero.js defaults](https://github.com/zotero/zotero/blame/10.0.8/defaults/preferences/zotero.js)。**置信度：high（pref 存在）；medium（它是否具体保存 context pane width 未逐行核实）**。
- **不要混淆左侧 Reader sidebar**：`reader.sidebarWidth` / `reader.lastSidebarTab` 等是 Reader 左侧栏 / 侧栏 tab 状态，不是右侧 context pane 宽度。10.0.8 默认 pref 中有 `extensions.zotero.reader.lastSidebarTab`，但没有名为 `contextPaneWidth` / `itemPaneWidth` 的 pref；官方隐藏偏好文档也未列出右侧 pane 宽度 pref。[来源：10.0.8 defaults prefs 同上；[Hidden Preferences](https://www.zotero.org/support/preferences/hidden_preferences/)]。**置信度：medium-high**（“未找到”只能说明本次检索范围内未找到）。

#### 3.2 插件能否 / 应否设置默认值

- **源码 / 类型事实**：`ItemPaneManager.registerSection()` 的选项只有 `paneID / pluginID / header / sidenav / onRender / onAsyncRender / onInit / onDestroy / onItemChange / onToggle / bodyXHTML / sectionButtons`；没有 width / height / defaultExpanded 等宿主布局字段。[来源：zotero-types itemPaneManager.d.ts](https://app.unpkg.com/zotero-types@4.1.3/files/types/xpcom/pluginAPI/itemPaneManager.d.ts)；[Zotero 7 for Developers 官方示例](https://www.zotero.org/support/dev/zotero_7_for_developers)。**置信度：high**。
- **结论**：插件不应写 Zotero 的宿主宽度 pref 来“设默认宽度”；那会覆盖用户布局状态。若插件自己的 UI 需要宽度 / 高度默认值，应放在插件自己的 `extensions.zotero.<plugin-id>.*` pref / 设置面板中，并只控制插件自己的 DOM。**置信度：high（规范建议，基于宿主所有权与 API 边界）**。

---

## 对 #12「侧边栏高度模型与宿主面板展开行为」的事实输入

以下只给事实，不替用户决定高度模型：

1. **宿主计算高度**：`ZoteroContextPane.update()` 在 `height` 变量上只在 `_isStacked()` 时取 `_contextPaneInner.getBoundingClientRect().height`；非 stacked 时保持 `null`。随后调用 `tabContent.setBottomPlaceholderHeight(height)`。[来源：10.0.8 `contextPane.js#L180-L193`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L180-L193)。**置信度：high**。
2. **Standard vs Stacked**：`layout` pref 为 `stacked` 时，context pane 宽度是 `auto`，sidenav 移入 `_contextPaneInner`；standard 时宽度取 `#zotero-context-pane` 的 `width` attribute，sidenav 移到 `_contextPane`。[来源：10.0.8 `contextPane.js#L139-L177`、`#L213-L215`](https://github.com/zotero/zotero/blob/10.0.8/chrome/content/zotero/contextPane.js#L139-L177)。**置信度：high**。
3. **展开状态源**：宿主用 `ZoteroContextPane.collapsed` / splitter `state` 表示 context pane 整体展开/收起；`onToggle` 只是单个 custom section 的 toggle hook，不能替代 pane 展开状态。[来源：10.0.8 `contextPane.js#L51-L62`、`#L202-L204`；itemDetails.js#L346-L351]。**置信度：high**。
4. **独立 Reader 窗口**：没有宿主 context pane，也没有 `setBottomPlaceholderHeight` 的目标宿主 UI；把“主窗口 stacked 高度”模型套到独立窗口缺少源码依据。[来源：reader.xhtml、contextPane.js、reader.js 同上]。**置信度：high**。
5. **宽度不是 section 的 height**：custom section API 不提供 width/height 默认值；右侧 pane 的宽度与 stacked 高度都是宿主布局属性，插件只能在此容器内自适应。**置信度：high**。

---

## 矛盾与未核实

1. **未做 10.0.8 实机验证**：本轮只做源码 / 文档核查。没有运行 Zotero 10.0.8 去观察独立 Reader 窗口的实际 DOM 或实际调用返回值。
2. **`reader.setContextPaneOpen` 方法体未完整核到**：10.0.8 `contextPane.js#L193` 证明 `tabContent.setContextPaneOpen(...)` 被调用；但 `xpcom/reader.js` 的 GitHub blame 页面只返回前 1000 行，方法定义可能在其后，未能逐行核对。因此“调用它会怎样改变 reader 内部状态”只标为推断。
3. **`#zotero-context-pane` 的默认像素宽度未核到**：`zoteroPane.xhtml` 的 blame 抓取只输出到 source line 1000，布局定义位于后续行；没有取得初始 `width` / `persist` 属性，故不写具体数值。
4. **`extensions.zotero.pane.persist` 与 context pane width 的映射未逐行核实**：default pref 存在且注释为 “Zotero pane persistent data”，但 10.0.8 `zoteroPane.js` 抓取失败，未能确认它是否保存 `#zotero-context-pane` 的 width。不要据此断言“宽度一定存在该 pref 字段 X”。
5. **抓取失败 / 限制**：
   - `raw.githubusercontent.com`（含 GitHub Raw 链接）不可达，属于已知环境限制；未重试。
   - `raw.githack.com` 镜像不可达；未再重试。
   - `grep.app/api/search?q=setContextPaneOpen` 返回 429 Vercel browser check；改用 GitHub / 类型包交叉验证。
   - `blame/.../zoteroPane.xhtml`、`.../zoteroPane.js`、`.../pluginAPI/itemPaneManager.js`、`.../standalone.js` 多次出现连接失败或超时；按规则换源，未能取得原文。
6. **未发现矛盾证据**：本次查到的官方文档、类型定义与 10.0.8 源码在“注册 section 属于主窗口 item pane 体系”“独立 Reader 窗口无宿主 context pane”“`ZoteroContextPane` 才有 collapse/toggle”三点上一致。
7. **版本范围**：未把 main / 相邻版本结论混入 10.0.8 已核实事实。`zotero-types@4.1.3` 与 DeepWiki 仅作辅助，不替代 10.0.8 源码。

---

## 来源

### 保留（一手优先）

| 来源 | 用途 | 版本 / 置信度 |
| --- | --- | --- |
| [Zotero tags](https://github.com/zotero/zotero/tags) | 锁定 10.0.8 tag 与 commit | 10.0.8 / high |
| [10.0.8 root tree](https://github.com/zotero/zotero/tree/10.0.8) | 锁定 reader 子模块 commit `c3d467b` | 10.0.8 / high |
| [Zotero 7 for Developers: Custom Item Pane Sections](https://www.zotero.org/support/dev/zotero_7_for_developers) | `registerSection()` 官方用法、自动清理 | 官方文档 / high |
| [Zotero 10 for Developers](https://www.zotero.org/support/dev/zotero_10_for_developers) | 10 对插件 API 变更；无相关改动 | 官方文档 / high |
| [10.0.8 itemDetails.js blame](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/elements/itemDetails.js) | `renderCustomSections()`、hook 注册、sidenav 添加 | 10.0.8 / high |
| [10.0.8 elements/contextPane.js blame](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/elements/contextPane.js) | 每 tab 创建 `item-details`，传 tabType/item/sidenav | 10.0.8 / high |
| [10.0.8 contextPane.js blame](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/contextPane.js) | collapsed/togglePane、update/setContextPaneOpen、width/layout/height 逻辑 | 10.0.8 / high |
| [10.0.8 reader.xhtml blame](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/reader.xhtml) | 独立 Reader 窗口无 context pane DOM | 10.0.8 / high |
| [10.0.8 xpcom/reader.js blame](https://github.com/zotero/zotero/blame/10.0.8/chrome/content/zotero/xpcom/reader.js) | `_showContextPaneToggle`、`onToggleContextPane`、ReaderWindow 分支 | 10.0.8 / high（前 1000 行） |
| [10.0.8 defaults/preferences/zotero.js blame](https://github.com/zotero/zotero/blame/10.0.8/defaults/preferences/zotero.js) | `pane.persist`、`openReaderInNewWindow`、`reader.*` pref | 10.0.8 / high |
| [Hidden Preferences](https://www.zotero.org/support/preferences/hidden_preferences/) | 未发现公开的 context pane width pref | 官方文档 / medium |
| [zotero-types itemPaneManager.d.ts](https://app.unpkg.com/zotero-types@4.1.3/files/types/xpcom/pluginAPI/itemPaneManager.d.ts) | section 选项与 hook 类型，无 width/height | 社区类型 / medium |
| [zotero-types zoteroContextPane.d.ts](https://app.unpkg.com/zotero-types@4.1.3/files/types/zoteroContextPane.d.ts) | `collapsed` / `togglePane` 类型，无 `setContextPaneOpen` | 社区类型 / medium |
| [zotero-types reader.d.ts](https://app.unpkg.com/zotero-types@4.1.3/files/types/xpcom/reader.d.ts) | `ReaderInstance` 类型未列 `setContextPaneOpen` | 社区类型 / medium |

### 淘汰 / 降级

| 来源 | 淘汰理由 |
| --- | --- |
| CSDN / 博客园等二手教程 | 只作背景线索；与 10.0.8 源码相比不可靠，未用作结论依据。 |
| DeepWiki `zotero/zotero` 页面 | 索引时间晚于本任务且非 pin 版本；只在搜索阶段辅助定位文件，结论均回到 10.0.8 源码。 |
| `raw.githubusercontent.com` / GitHub Raw 链接 | 环境已知不可达，未取得内容；不作为来源。 |
| `raw.githack.com` 镜像 | 连接失败；不作为来源。 |
| grep.app 搜索 | 429 browser check；未取得结果。 |
| `zoteroPane.xhtml` / `zoteroPane.js` / `pluginAPI/itemPaneManager.js` / `standalone.js` blame | 多次超时 / 连接失败或只取到部分内容；相关未核实项已显式记录。 |
