# Reader 内容获取调研：全文文本、划选文本与图片上下文

> 调研对象：wayfinder 地图 #1 / research ticket #3。  
> 方法：只读一手来源；引用以 Zotero 10.0.8 标签源码为优先，其次为 Zotero 官方源码仓库、Zotero 官方 API 文档、Mozilla 官方 API/类型定义、MDN、Zotero 团队官方论坛回复。当前仓库 `main/master` 源码只用于补充未在 10.0.8 标签中直接确认的实现细节，并已标注。

## 结论

1. **全文**：Zotero 10.0.8 中可从 Reader 取到 PDF.js 实例：外层 reader iframe 是 `resource://zotero/reader/reader.html`，PDF viewer 在更内层的 `_internalReader._primaryView._iframeWindow`，其 `PDFViewerApplication.pdfViewer` / `pdfDocument` 可用；页数来自 `pdfDocument.numPages`（PDF.js 官方类型定义中明确为 “Total number of pages”），每页文本来自 `pdfDocument.getPage(pageNumber)` 后调用 `getTextContent()`，返回 `items[].str`。**未核实**：一手来源没有给出“典型论文页数/字符量级/提取耗时”的固定数值；这些必须在目标机器与样本 PDF 上实测，设计上应按页数线性增长并做分页、缓存和进度提示。
2. **不依赖 Reader 的替代方案**：可先从附件项拿路径（`item.getFilePathAsync()`，Zotero 自身 reader 源码也用它读取附件），再把 PDF 字节交给打包进插件的 pdf.js `getDocument(data)`；PDF.js 官方类型定义允许 `ArrayBuffer`/`Uint8Array`。不要使用 `Zotero.File.getContentsAsync()` 读二进制 PDF；Zotero 源码中的 `getBinaryContentsAsync()` 虽可用，但原注释明确写着 “quite slow and should only be used in tests”。
3. **选中文字与位置**：最稳妥的一手 API 是 `Zotero.Reader.registerEventListener('renderTextSelectionPopup', ...)`，事件参数含 `params.annotation.text`；Zotero 10.0.8 源码示例就是读取 `params.annotation.text`。页面/位置可取自同一 annotation 数据的 `pageLabel` 与 `position.rects`（plugin-toolkit 的 `ReaderTool` 源码直接暴露这两个字段）；若要做“selectionchange 即更新”，需在 viewer iframe 的 document 上监听标准 DOM `selectionchange`，但把裸 DOM selection 转成 PDF 页码/矩形应使用 Zotero reader 的 `selection.js` 映射逻辑，不能只靠 `window.getSelection().toString()`。
4. **图片**：在 Zotero 主 chrome 窗口的侧栏/面板中，`input[type=file]` + `HTMLInputElement.files` + `FileReader.readAsDataURL()` 与 `paste` 事件 + `clipboardData.items`/`getAsFile()` 都是 Gecko 标准 Web API，MDN 明确给出图像粘贴转 data URL 的示例；读取事件里的 `clipboardData` 不需要 `navigator.clipboard.read()` 的主动读剪贴板权限/安全上下文条件。**推断**：建议把粘贴/选择控件放在主 chrome 面板，而不是注入 reader 内层 iframe；Zotero 10.0.8 对 reader iframe 注册了 `BlockingObserver` 阻止 http/https 请求，且 iframe 与 chrome 窗口的 JS 隔离/XRay 包装会更复杂。
5. **扫描版 PDF**：纯扫描 PDF 没有文本层时，pdf.js 的 `getTextContent().items` 通常为空或极少，拼出的全文为空/近空；Zotero 团队原话是 “Preview has on-the-fly OCR, but Zotero doesn't”，要用文本需先用外部 OCR 添加文本层。UI 应明确提示“未检测到文本层/可能是扫描版，请 OCR 或改用图片上传”，不要静默发送空上下文；“乱码”更可能来自文本层编码/ToUnicode 问题，不是扫描版无文本层的必然结果。

## 发现

1. **Zotero 10.0.8 的 Reader 有两层 iframe；PDFViewerApplication 在内层 viewer window。**  
   来源原话（Zotero 10.0.8 标签源码 `ReaderPreview._open()`）：`let win = this._internalReader._primaryView._iframeWindow;`、`let viewer = win?.PDFViewerApplication?.pdfViewer;`、`await viewer?.firstPagePromise;`。`getPageWidthHeightRatio()` 又使用 `this._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer._pages[0].viewport`。  
   来源：https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/reader.js  
   置信度：**high**。

2. **外层 reader tab 是 `browser type="content"`，其源是 `resource://zotero/reader/reader.html`。**  
   来源原话（`ReaderTab` 构造）：`browser.setAttribute('type', 'content');`、`browser.setAttribute('src', 'resource://zotero/reader/reader.html');`。同一文件中 reader 注册 `BlockingObserver`，`shouldBlock(uri) { return uri.scheme === 'http' || uri.scheme === 'https'; }`。  
   推断：插件 UI 应放主 chrome 侧栏；若注入 reader iframe，不应依赖远程资源，并需处理跨 compartment 访问。  
   来源：https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/reader.js  
   置信度：**high**。

3. **获取可见 Reader 实例的推荐入口是 `Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)`，并等待 `_initPromise`。**  
   来源原话（windingwind/zotero-plugin-toolkit `ReaderTool.getReader()`）：先检查 `Zotero_Tabs.selectedType !== "reader"`，再 `Zotero.Reader.getByTabID(Zotero_Tabs.selectedID)`，最后 `await reader?._initPromise`。  
   来源：https://github.com/windingwind/zotero-plugin-toolkit/blob/master/src/tools/reader.ts  
   置信度：**high**。

4. **PDF.js 官方类型定义确认 `numPages`、`getPage(pageNumber)`（第一页为 1）与 `TextContent.items[].str`。**  
   来源原话：`get numPages(): number;` 注释为 “Total number of pages in the PDF file.”；`getPage(pageNumber: number): Promise<PDFPageProxy>` 注释为 “The first page is 1.”；`TextContent` 含 `items: Array<TextItem | TextMarkedContent>`，`TextItem.str` 注释为 “Text content.”；`getDocument()` 接受 `string | URL | TypedArray | ArrayBuffer | DocumentInitParameters`。  
   来源（Mozilla 发布的 pdfjs-dist 类型定义）：https://app.unpkg.com/pdfjs-dist@4.2.67/files/types/src/display/api.d.ts  
   置信度：**high**。

5. **页数/字符量/耗时没有官方固定值；可确定的是按页提取、字符量由 `str` 累加、页数由 `numPages` 给出。**  
   来源原话：Zotero Web API 文档说明 PDF 返回 `indexedPages` 与 `totalPages`，文本文档返回 `indexedChars` 与 `totalChars`；这是 Zotero 自己记录页数/字符量的字段，但文档没有给“普通论文典型值”。PDF.js 类型定义也没有性能数据。  
   推断：本 ticket 中的“字符量级、提取耗时”必须以本插件样本集实测并写入实现说明；不能把博客/论坛经验当一手事实。  
   来源：https://www.zotero.org/support/dev/web_api/v3/fulltext_content ；https://app.unpkg.com/pdfjs-dist@4.2.67/files/types/src/display/api.d.ts  
   置信度：**high**（“无官方数值”这一判断），**low**（任何具体数值估计均未核实）。

6. **Zotero 官方 JS API 文档支持读取附件全文和文件 I/O，但不提供完整 PDF.js 提取包装。**  
   来源原话：文档中 `attachment.attachmentContentType == 'application/pdf'` 后 `fulltext.push(await attachment.attachmentText);`；File I/O 示例 `var data = await Zotero.File.getContentsAsync(path);`。  
   推断：`attachmentText` 适合拿 Zotero 已索引的全文，但如果需要分块、保留页码、按阅读器当前文档状态取文本，仍应走 PDF.js/Reader 路径。  
   来源：https://www.zotero.org/support/dev/client_coding/javascript_api  
   置信度：**medium**（文档明确但较简略，且未说明 PDF 文本质量/页码保真）。

7. **Zotero 自身用附件路径读文件；`Zotero.File.getBinaryContentsAsync` 存在但官方源码不推荐常规使用。**  
   来源原话（`file.js`）：`getBinaryContentsAsync` 注释 “This is quite slow and should only be used in tests.”；`getContentsAsync()` 使用 `new TextDecoder(charset || 'utf-8').decode(arr)`，是文本解码。Zotero reader 的导入逻辑中使用 `IOUtils.read(path)` 读取附件字节。  
   推断：独立解析路径时优先 `await item.getFilePathAsync()` + `IOUtils.read()`（Uint8Array）再传给 `pdfjsLib.getDocument()`。  
   来源：https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/file.js ；https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/reader.js  
   置信度：**high**。

8. **Zotero 10.0.8 官方 Reader 事件 API 已给出划选文本读取方式。**  
   来源原话（JSDoc 示例）：`Zotero.Reader.registerEventListener('renderTextSelectionPopup', (event) => { let { reader, doc, params, append } = event; ... params.annotation.text ... }, 'my-plugin@my-namespace.com');`。事件类型包括 `renderTextSelectionPopup`、`renderSidebarAnnotationHeader`、`renderToolbar` 等；host 侧通过 `customEvent` 调用 `Zotero.Reader._dispatchEvent(data)`。  
   来源：https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/reader.js  
   置信度：**high**。

9. **Zotero PDF Translate 已在生产插件中采用上述划选事件。**  
   来源原话（`src/modules/reader.ts`）：`Zotero.Reader.registerEventListener("renderTextSelectionPopup", (event) => { ... addon.data.translate.selectedText = params.annotation.text.trim(); ... })`。  
   来源：https://github.com/windingwind/zotero-pdf-translate/blob/4e3edb955fe20ff7a2f9a7595cd0264e39b13a29/src/modules/reader.ts  
   置信度：**high**。

10. **plugin-toolkit 暴露划选文本和 annotation 页面/位置数据。**  
    来源原话：`getSelectedAnnotationData(reader)` 读取 `reader?._internalReader._lastView._selectionPopup?.annotation`；`getSelectedText(reader)` 返回 `this.getSelectedAnnotationData(reader)?.text ?? ""`；`AnnotationData` 接口含 `pageLabel: string`、`position: Record<string, any>`、`text: string`。  
    推断：本插件可直接使用这些字段作为“选中文字 + 页码 + 矩形位置”的上下文元数据，但 `_internalReader._lastView._selectionPopup` 是内部字段，需做可选链与降级。  
    来源：https://github.com/windingwind/zotero-plugin-toolkit/blob/master/src/tools/reader.ts  
    置信度：**medium-high**（第一方工具源码，但内部字段稳定性低于注册事件）。

11. **Zotero reader 的划选不是简单 DOM 字符串，而是字符/矩形/页码映射。**  
    来源原话（`src/pdf/selection.js`）：`extractRange()` 生成 `range.position = { pageIndex, rects }`；`getTextFromSelectionRanges()` 把多个 range 的 `text` 用 `\n` 连接；`setTextLayerSelection()` 使用 `[data-page-number="..."] .textLayer` 与 `win.getSelection()`。  
    推断：若要捕获“划选变化”而非弹出式事件，监听 viewer document 的 `selectionchange` 后最好复用/移植 Zotero 的 selection-range 映射，避免跨页/旋转/双栏误判。  
    来源：https://github.com/zotero/reader/blob/604955563ff46ea1812e9fff07f1317c29a17382/src/pdf/selection.js  
    置信度：**medium-high**（源码来自 Zotero reader 仓库 master；未逐行核对为 10.0.8 内嵌 reader 的同一提交）。

12. **标准 DOM Selection API 支持 `selectionchange`，可监听文档选择变化。**  
    来源原话（MDN）：`Window.getSelection()` / `Document.getSelection()` 返回 `Selection`；`selectionchange` 在当前 Document 的 Selection 改变时触发。  
    推断：这是补充方案；PDF 页码仍需由 Zotero 内部 selection range 或 page 元素映射得到。  
    来源：https://developer.mozilla.org/en-US/docs/Web/API/Selection_API  
    置信度：**high**。

13. **粘贴图片：事件 `paste` 由用户发起，`clipboardData` 是 `DataTransfer`。**  
    来源原话（MDN）：`paste` event “is fired when the user has initiated a 'paste' action through the browser's user interface”；handler 可通过 `event.clipboardData` 取数据；MDN 示例直接写 `const items = (event.clipboardData || window.clipboardData).items; const blob = items[0].getAsFile(); ... reader.readAsDataURL(blob);`。  
    来源：https://developer.mozilla.org/en-US/docs/Web/API/Element/paste_event ；https://developer.mozilla.org/en-US/docs/Web/API/ClipboardEvent/clipboardData ；https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/write  
    置信度：**high**。

14. **文件选择与 base64：`HTMLInputElement.files` + `FileReader.readAsDataURL()` 是标准路径。**  
    来源原话（MDN）：`HTMLInputElement.files` “allows you to access the FileList selected with the <input type="file"> element”；`readAsDataURL()` 完成后 `result` 是 data URL 的 base64 字符串，且 “cannot be directly decoded as Base64 without first removing the Data-URL declaration”。  
    来源：https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/files ；https://developer.mozilla.org/en-US/docs/Web/API/FileReader/readAsDataURL  
    置信度：**high**。

15. **权限边界：事件内读 `clipboardData` 与文件选择不需要主动剪贴板读取权限；`navigator.clipboard.read*()` 才有安全上下文/权限/用户激活限制。**  
    来源原话（MDN Clipboard API）：`Clipboard API` 的异步读写在 secure contexts 且满足 Security considerations；`paste` 事件由用户发起并暴露 `clipboardData`。`DataTransferItem.getAsFile()` 返回文件项。  
    推断：不要调用 `navigator.clipboard.read()` 去“主动抓图”；用可见输入框的 `paste` 和 `<input type=file>` 即可。  
    来源：https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API ；https://developer.mozilla.org/en-US/docs/Web/API/Element/paste_event ；https://developer.mozilla.org/en-US/docs/Web/API/DataTransferItem/getAsFile  
    置信度：**high**（通用 Web/Gecko 标准），**medium**（Zotero chrome 特权环境的最终实机粘贴行为仍需冒烟测试）。

16. **扫描版 PDF：Zotero 不做即时 OCR。**  
    来源原话（Zotero Team martynas_b，2025-03-14）： “Preview has on-the-fly OCR, but Zotero doesn't.”；“if you want to interact with text in Zotero, you need to do OCR and add a text layer to that PDF file with another software.”  
    推断：无文本层时 pdf.js 文本项为空/近空；UI 应提示 OCR/上传图片。  
    来源：https://forums.zotero.org/discussion/comment/487800/  
    置信度：**high**。

## 对本插件的建议

1. **全文上下文主路径**：`ztoolkit.Reader.getReader()` → `await reader._initPromise` → 取 `innerWin = reader._internalReader?._primaryView?._iframeWindow` → 等 `innerWin.PDFViewerApplication.pdfLoadingTask.promise` 与 `pdfViewer.pagesPromise` → `const pdf = innerWin.PDFViewerApplication.pdfDocument; for (let p = 1; p <= pdf.numPages; p++) { const tc = await (await pdf.getPage(p)).getTextContent(); ... }`。拼接时至少利用 `item.hasEOL` 和 `transform[5]`/`transform[4]` 做换行与简单阅读顺序；每页加 `--- page N ---` 标记，便于模型引用。
2. **成本与稳定性**：不要一次性把整篇论文塞入请求；按页/段落分块，统计 `text.length` 与 `performance.now()` 实测耗时，按附件 key + 修改时间做内存/磁盘缓存。首次全文提取显示进度和取消按钮；超过 token 预算时优先保留题名、摘要、当前页、用户划选与图注，而不是盲目截断开头。
3. **选中文字主路径**：注册 `Zotero.Reader.registerEventListener('renderTextSelectionPopup', ...)`，保存 `params.annotation.text.trim()`、`pageLabel`、`position` 和 `reader.itemID`；显示“加入上下文”按钮。降级路径用 `ztoolkit.Reader.getSelectedText(reader)`，但注意它读的是内部 `_selectionPopup`，需做空值保护。
4. **实时划选变化**：如产品要求“划完即更新”而非等待 popup，可在 inner viewer document 上加 `selectionchange` 监听器并在卸载 reader 时移除；但页码/矩形应通过 Zotero reader 的 selection-range 逻辑映射，不能只把 DOM `getSelection().toString()` 当作最终上下文。
5. **图片上下文**：把输入框放在主 chrome 侧栏面板；`paste` 事件里遍历 `clipboardData.items`，筛 `item.kind === 'file' && item.type.startsWith('image/')`，`getAsFile()` 后 `FileReader.readAsDataURL()`。发送 OpenAI 兼容 API 前去掉 `data:image/...;base64,` 前缀；限制 MIME 与大小，避免超大截图把请求撑爆。
6. **扫描版提示**：页面 `items` 为空或全文字符数低于阈值时，在侧栏显示“未检测到文本层，可能是扫描版；请 OCR 后重试或上传图片”；不要把空字符串当有效正文送入模型。对编码异常导致的乱码，提供“重新提取/仅用当前划选/图片识别”的降级选项。
7. **Reader 外解析备选**：实现 `extractFromFile(item)`，使用 `item.getFilePathAsync()` + `IOUtils.read()` 得到 Uint8Array，再用插件内打包的 pdf.js `getDocument({ data })`；只在 Reader 未打开或用户显式选择“全文重新解析”时使用，并明确 worker/CMaps/字体资源配置路径。

## 矛盾与未核实

- **Source 路径矛盾**：社区文档/博客常说 `reader._iframeWindow.wrappedJSObject.PDFViewerApplication`，但 Zotero 10.0.8 标签源码显示可直接在 `_internalReader._primaryView._iframeWindow` 上访问 `PDFViewerApplication`。以 10.0.8 源码为准；导入模板时仍需运行时能力检测（同时尝试两层路径）。
- **未核实**：普通论文典型页数、平均字符量、完整 PDF 提取耗时。没有找到一手固定数值，不能编造；需实测。
- **未核实**：Zotero 10.0.8 内嵌 reader 子模块的精确提交与 zotero/reader master 的 `selection.js` 是否逐字一致；因此划选映射结论置信度标为 medium-high。
- **未核实**：Windows 11 + Firefox 140 ESR 内核下，paste 事件在 Zotero 自定义 chrome 面板中的实际焦点/`clipboardData.items` 行为；标准 API 支持明确，但建议上线前做一次真机冒烟测试。
- **未核实**：“扫描版 PDF 一定会乱码”的说法不成立；无文本层主要是空文本，乱码更依赖文本层编码质量。

## 来源

### 保留

- Zotero 10.0.8 标签源码 `chrome/content/zotero/xpcom/reader.js`：确认 reader iframe 结构、PDFViewerApplication 位置、Reader 事件 API、BlockingObserver。https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/reader.js
- Zotero 10.0.8 标签源码 `chrome/content/zotero/xpcom/file.js`：确认 File I/O API 与二进制读取性能警告。https://github.com/zotero/zotero/blob/3b17983092c48dba35588ae088d09ea360252a34/chrome/content/zotero/xpcom/file.js
- Zotero 官方 JS API 文档：确认附件全文与 File I/O 公共 API。https://www.zotero.org/support/dev/client_coding/javascript_api
- Zotero 官方 Web API Full-Text 文档：确认 `indexedPages/totalPages/indexedChars/totalChars` 字段存在，但没有典型数值。https://www.zotero.org/support/dev/web_api/v3/fulltext_content
- zotero/reader master `src/pdf/selection.js`、`src/pdf/pdf-view.js`：补充划选范围、页码/矩形、viewer iframe 实现。https://github.com/zotero/reader/blob/604955563ff46ea1812e9fff07f1317c29a17382/src/pdf/selection.js ；https://github.com/zotero/reader/blob/604955563ff46ea1812e9fff07f1317c29a17382/src/pdf/pdf-view.js
- windingwind/zotero-plugin-toolkit `src/tools/reader.ts`：第一方工具源码，确认 `getReader/getSelectedText` 与 annotation 字段。https://github.com/windingwind/zotero-plugin-toolkit/blob/master/src/tools/reader.ts
- windingwind/zotero-pdf-translate `src/modules/reader.ts`：生产插件源码，确认 `renderTextSelectionPopup` 的实际用法。https://github.com/windingwind/zotero-pdf-translate/blob/4e3edb955fe20ff7a2f9a7595cd0264e39b13a29/src/modules/reader.ts
- pdfjs-dist 官方发布包类型定义：确认 `numPages/getPage/getTextContent/TextContent.items` 与 ArrayBuffer 输入。https://app.unpkg.com/pdfjs-dist@4.2.67/files/types/src/display/api.d.ts
- MDN Clipboard/Selection/File API：确认 `paste/clipboardData/items/getAsFile/FileReader.readAsDataURL/HTMLInputElement.files/selectionchange` 的 Web 标准行为。https://developer.mozilla.org/en-US/docs/Web/API/Element/paste_event ；https://developer.mozilla.org/en-US/docs/Web/API/ClipboardEvent/clipboardData ；https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API ；https://developer.mozilla.org/en-US/docs/Web/API/DataTransferItem/getAsFile ；https://developer.mozilla.org/en-US/docs/Web/API/FileReader/readAsDataURL ；https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/files ；https://developer.mozilla.org/en-US/docs/Web/API/Selection_API
- Zotero 团队论坛回复：确认 Zotero 不做即时 OCR。https://forums.zotero.org/discussion/comment/487800/

### 淘汰

- zotero-chinese plugin-dev-guide `更多接口`：内容有用但为社区二手文档，且提到的 `_iframeWindow.wrappedJSObject.PDFViewerApplication` 与 10.0.8 源码层级不完全一致；仅用于发现线索，不作为结论依据。https://zotero-chinese.github.io/plugin-dev-guide/reference/more
- DeepWiki/CSDN/GitCode/SourcePulse 等页面：二手解读或自动生成摘要，可能过时；未用于事实结论。
- Mozilla 官方 API 草稿页 `PDFPageProxy.html`：抓取返回 404；改用 pdfjs-dist 发布包类型定义作为一手来源。
- Zotero GPT 相关博客/镜像：二手资料且代码片段版本不明；未用于事实结论。