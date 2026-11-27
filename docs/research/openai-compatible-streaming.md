# OpenAI 兼容流式请求与 reasoning / 图片消息格式调研（ticket #4）

> 调研范围：仅一手来源（Zotero 源码、官方 API 文档、规范、Magpie 官方仓库）。未寻找、未使用任何 API key。
> 说明：GitHub issue #4 页面返回 404（见「矛盾与未核实」），本文件按任务 brief 给定问题作答。
> 源码引用规则：给出 GitHub 永久链接与文件路径；**未核验到的行号一律不写**，以免编造。

## 结论

1. **流式 HTTP 可行路径是「chrome 作用域 fetch + ReadableStream」，不要在 reader iframe 内发网络请求。** Zotero 10 自身的 `HTTP.download()` 已在插件可访问的 chrome 作用域用 `fetch()` + `AbortController` + `response.body.getReader()` 逐块读取，证明该环境原生支持；而 Zotero reader 源码给 iframe 注册了 `BlockingObserver`，会拦截 `http:` / `https:` URI，因此把请求放在主窗口/后台作用域、只把结果桥接回阅读器 UI 更稳妥。`Zotero.HTTP.request()` 本质是 XHR 包装并等到 `onloadend` 才 resolve，不是流式 API；XHR `onprogress` 规范上可在 LOADING 状态读取累积的 `responseText`，但拿不到增量 delta，只能自行 diff，优先级低。SSE 必须按「字节 chunk → UTF-8 解码（stream: true）→ 缓冲区按空行分帧 → 逐行解析 `data:`」处理，同时容忍 `\r\n`、`:` 注释/keep-alive、跨 chunk 切分和 `data: [DONE]`。

2. **reasoning 没有单一标准字段，必须做适配器归一化。** DeepSeek、智谱 GLM、DashScope/Qwen、Moonshot Kimi 的 OpenAI 兼容 Chat Completions 都用 `reasoning_content`（流式在 `choices[0].delta.reasoning_content`）；OpenRouter 在 Chat Completions 归一化成 `reasoning` 字段，在 Responses API 里是 `output` 中的 `reasoning` item；OpenAI 自家推理模型的原始思维链通常不返回（OpenRouter 明确指出 o-series 等不返回 reasoning token），只能拿到摘要/无思考文本。开关参数也分裂：DeepSeek/GLM 用 `thinking: {type: "enabled"|"disabled"}`（GLM 新模型禁用会报错），DashScope 用 `enable_thinking: true`，Kimi 新思考模型强制思考并用 `reasoning_effort` 调档；默认状态按模型/部署方而异，不能写死。

3. **图片消息用 OpenAI 风格 `image_url` + base64 data URL 是目前跨家兼容性最好的写法，但限制差异极大。** OpenAI、DeepSeek 官方文档都给出 `{"type":"image_url","image_url":{"url":"data:image/...;base64,..."}}`；OpenAI 官方上限为单请求 512 MB / 1500 张图，DeepSeek 官方为请求体 48 MiB、单图 32 MiB、最多 600 张、单边 8192 px（≥15 张时 4096 px）。智谱/DashScope/Kimi 的一手文档确认支持 data URL 或 OpenAI 兼容图片输入，但具体大小/数量上限本次未逐家核实，应按最保守值做前端预压缩。

4. **用量可用 `stream_options: {include_usage: true}`，但它是「尽力而为」的。** OpenAI 官方定义：启用后 `[DONE]` 前多返回一个 chunk，`choices: []`、带完整 `usage`，其余 chunk 的 `usage` 为 `null`；流被中断可能收不到该 chunk。阿里云百炼的 OpenAI 兼容示例与此一致，并展示 `usage.completion_tokens_details.reasoning_tokens`；OpenRouter 示例同样在最后一个 chunk 读 `usage.completionTokensDetails.reasoningTokens`。因此插件应把「真实 usage」与「上下文 token 估算」分开显示，收不到就标未上报。

5. **`AbortController` 可用于「停止生成」，但要同时处理 fetch 与 reader。** MDN 的一手用法是给 `fetch(..., {signal})` 传 signal，点击停止时 `abort()`；Zotero 10 源码自身在 `HTTP.download()` 中就是这样取消请求和超时的。实际取消时建议 `controller.abort()` 并对已获取的 `response.body` 调 `reader.cancel()`/`releaseLock()`，捕获 `AbortError` 后显示「已停止」而非报错；若未来退回 `Zotero.HTTP.request()`，可用其 `cancellerReceiver` 回调（内部调用 `xmlhttp.abort()`）。

---

## 发现

1. **Zotero 10 的 chrome 作用域原生支持 fetch 流式读取与 AbortController。** 源码原话：`Zotero.HTTP.download()` 注释称 “Uses fetch() + ReadableStream instead of XMLHttpRequest so that the response body is streamed to disk chunk by chunk”；实现含 `let controller = new AbortController()`、`fetch(url, fetchOptions)`、`let reader = response.body.getReader()`、`await reader.read()`。对应提交说明明确 “HTTP.download() switched to fetch() in 10.0”。来源：https://github.com/zotero/zotero/blob/d85ec125bec287b7dcf6f6c4dd28fdd579c7db1e/chrome/content/zotero/xpcom/http.js ；置信度 **high**。

2. **`Zotero.HTTP.request()` 不是流式接口。** 同一文件的文档列出 `body/headers/responseType/requestObserver/cancellerReceiver/timeout` 等选项，没有 stream / onprogress / onchunk；实现是 `new XMLHttpRequest()` → `xmlhttp.open()` → `options.requestObserver(xmlhttp)` → `xmlhttp.send(body)`，`onloadend` 中判定成功并 resolve promise。来源：同上；置信度 **high**。

3. **`requestObserver` 与 `cancellerReceiver` 是 XHR 路线的两个可用钩子（推断：可挂 onprogress，但非官方流式承诺）。** 源码原话：“Pass the request to a callback” 处调用 `options.requestObserver(xmlhttp)`；取消处为 `options.cancellerReceiver(() => { ... deferred.reject(new Zotero.HTTP.CancelledException); xmlhttp.abort(); })`。**我的推断**：可在 `requestObserver` 里自行 `xmlhttp.onprogress = ...`；但没有官方流式语义保证。来源：同发现 1；置信度 **high**（源码事实）/ **medium**（推断）。

4. **XHR `onprogress` 规范上可读取累积文本，但不提供 delta。** XHR 标准 §3.6.10：`responseText` getter 第 2 步 “If this's state is not loading or done, then return the empty string”，第 3 步返回已解码文本；`ProgressEvent` 只有 `loaded/total/lengthComputable`。规范原文：https://xhr.spec.whatwg.org/#the-responsetext-getter ；置信度 **high**。

5. **reader iframe 内 http(s) 被 Zotero 主动拦截，网络请求应放在 chrome 作用域（这是本次最关键的架构约束）。** `chrome/content/zotero/xpcom/reader.js` 中：`this._blockingObserver = new BlockingObserver({ shouldBlock(uri) { return uri.scheme === 'http' || uri.scheme === 'https'; } }); this._blockingObserver.register(this._iframe);`，且 iframe 通过 `this._iframeWindow.wrappedJSObject` 暴露 `createReader` 与 `customEvent` 桥。来源：https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/reader.js ；置信度 **high**（拦截事实）；**medium**（「因此 iframe 内 fetch 会被拦」的推论——BlockingObserver 直接拦的是 URI 加载，fetch 是否同样受拦未做运行时验证）。

6. **Firefox/Gecko 的 fetch 流与 AbortController 是一等公民。** MDN《Using readable streams》给出 `fetch(url, {signal})` + `for await (const chunk of response.body)`，并说明 `aborter.abort()` 可取消；AbortController 文档称自 2019 年起跨浏览器广泛可用。来源：https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams 、https://developer.mozilla.org/en-US/docs/Web/API/AbortController ；置信度 **high**。

7. **SSE 帧解析必须自己做缓冲。** HTML 标准 §9.2.5 规定事件流按行处理、空行分派事件、以 `data:` 前缀累积数据、以 `:` 开头的行为注释；流固定 UTF-8 解码。来源：https://html.spec.whatwg.org/multipage/server-sent-events.html ；置信度 **high**。`[DONE]` 不是 SSE 标准的一部分，而是 OpenAI 的约定（见发现 8）。

8. **OpenAI Chat Completions 的流结束标记与 usage 语义有官方定义。** API 参考原话：`stream_options.include_usage` 会在 `data: [DONE]` 前多发一个 chunk，“The `usage` field on this chunk shows the token usage statistics for the entire request, and the `choices` field will always be an empty array”；“All other chunks will also include a `usage` field, but with a null value”；“If the stream is interrupted, you may not receive the final usage chunk”。来源：https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create.md ；置信度 **high**。

9. **OpenAI 建议使用 SSE 语义事件流，但第三方兼容服务多数仍只实现 Chat Completions 的 delta 块。** 官方流式指南说明 Responses API 用 `response.output_text.delta` 等类型化事件。来源：https://developers.openai.com/api/docs/guides/streaming-responses ；置信度 **high**（OpenAI 自身）；「多数网关仍用 Chat Completions」为**推断 medium**。

10. **DeepSeek：思考内容在 `reasoning_content`；开关是 `thinking: {type: enabled/disabled}`（需放在 SDK 的 extra_body）。** 官方原话：“在思考模式下，思维链内容通过 `reasoning_content` 参数返回，与 `content` 同级”；“思考模式默认打开，且 effort 默认为 high”。流式示例读 `chunk.choices[0].delta.reasoning_content`。来源：https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/ 、https://api-docs.deepseek.com/zh-cn/guides/thinking_mode_api_example_streaming ；置信度 **high**。

11. **智谱 GLM：同为 `reasoning_content`；`thinking.type` 默认 enabled，GLM-5.3/Flash 传 disabled 会报错。** 官方文档原话：“GLM-5.3 GLM-5.3-FLASH 不再支持关闭思考（API 请求中 thinking.type 传 disabled 将会报错）”；示例 `delta.reasoning_content` 与 `delta.content` 分流；`reasoning_effort` 支持 max/high/low（GLM-5.2 另有 none/minimal 等等级映射）。来源：https://docs.bigmodel.cn/cn/guide/capabilities/thinking ；置信度 **high**。

12. **DashScope/Qwen：OpenAI 兼容接口用 `enable_thinking`（非标准参数，放 extra_body 或直接写 JSON），思考字段仍是 `reasoning_content`。** 官方示例含 `stream: true`、`stream_options: {"include_usage": true}`、`enable_thinking: true`，并展示最后 `choices: []` 的 usage chunk（含 `completion_tokens_details.reasoning_tokens`）和 `data: [DONE]`；文档还列出大量「默认不开启思考」的模型（如 qwen-plus、qwen-flash 及若干第三方部署的 DeepSeek）。来源：https://help.aliyun.com/zh/model-studio/deep-thinking ；置信度 **high**。

13. **Moonshot Kimi：思考字段为 `reasoning_content`，且流式时一定先于 `content` 出现。** 官方文档原话：“在流式输出（stream=True）的场合，`reasoning_content` 字段一定会先于 `content` 字段出现”；`kimi-k2-thinking` 强制思考，`kimi-k2.6/kimi-k2.5` 默认启用、可用 `thinking: {type: "disabled"}` 关闭；新 K3 系列不支持 `thinking`，用顶层 `reasoning_effort`。来源：https://platform.kimi.com/docs/guide/use-thinking-models 、https://platform.moonshot.cn/docs/guide/use-kimi-k2-thinking-model ；置信度 **high**。

14. **OpenRouter：Chat Completions 归一化到 `reasoning` 字段；Responses API 是 `output` 中的 `reasoning` item；部分模型不返回原始思考。** 官方原话：“On Chat Completions they appear in the `reasoning` field of each message, and `reasoning.exclude` can omit them”；“some (like the OpenAI o-series) do not [return their reasoning tokens]”。统一开关为 `reasoning: {effort|max_tokens|enabled|exclude}`；usage 里用 `completion_tokens_details.reasoning_tokens`。来源：https://openrouter.ai/docs/guides/best-practices/reasoning-tokens.md ；置信度 **high**。

15. **OpenAI 自家推理模型的原始 thinking 不应被插件当作可得内容。** 官方 reasoning 指南主要引导用 Responses API 与 `reasoning.effort`，并说明默认值因模型而异（如 GPT-6.2 拒绝 `none`）；结合发现 14 可判定「展示 reasoning」对 OpenAI 官方模型不能保证。来源：https://developers.openai.com/api/docs/guides/reasoning.md 、https://openrouter.ai/docs/guides/best-practices/reasoning-tokens.md ；置信度 **high**（OpenRouter 明确说明）/ **medium**（对 OpenAI 官方模型行为的通用化推断）。

16. **OpenAI 图片输入：data URL 是官方支持方式之一，限制为 512 MB/请求、最多 1500 张。** 官方 vision 指南：“By providing an image as a Base64-encoded data URL”；Chat Completions 的 `image_url` 参数允许 URL 或 base64 数据，`detail` 默认 `auto`。来源：https://developers.openai.com/api/docs/guides/images-vision 、https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create.md ；置信度 **high**。

17. **DeepSeek 图像理解同样接受 OpenAI 风格 `image_url` data URL，限制明确。** 官方限制表：请求体 48 MiB、单图（base64/URL）32 MiB、最多 600 张、单边 8192 px（≥15 张降 4096 px）、支持 JPEG/PNG/GIF/WebP；并明确图片 token 上限与缩放规则。来源：https://api-docs.deepseek.com/zh-cn/guides/vision/ ；置信度 **high**。

18. **用户实际使用的 Magpie 网关官方声明支持流式与 reasoning 翻译，但字段映射未逐项核实。** 官方 README 原话：“The gateway at `127.0.0.1:3425` speaks OpenAI Chat, OpenAI Responses, Anthropic Messages and Gemini, and translates between them, streaming, tool calls and reasoning included.”；并给出 `OPENAI_BASE_URL=http://127.0.0.1:3425/v1`。来源：https://github.com/yetone/magpie/blob/main/README.md ；置信度 **high**（README 声明）；具体 `reasoning` vs `reasoning_content` 映射 **未核实**。

19. **XHR 路线可作为降级方案，但不是首选。** 基于发现 2/3/4：`Zotero.HTTP.request()` 默认等待完成，XHR 虽有 `onprogress` 与 LOADING 期 `responseText`，但要手动 diff 且没有 ReadableStream 的背压/增量语义。置信度 **medium**（规范层面成立，Gecko 实际分块刷新粒度未实测）。

20. **取消请求时要区分「fetch 尚未 resolve」和「已在读流」。** MDN 示例直接在 `fetch` 的 signal 上 abort；Zotero 源码的 fetch 实现也用同一 controller 做取消与超时。**我的推断**：拿到 Response 后仅 abort 不足以释放 reader，应显式 `reader.cancel()`；此细节未在所抓一手来源中直接写明。来源：https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams 、https://github.com/zotero/zotero/blob/d85ec125bec287b7dcf6f6c4dd28fdd579c7db1e/chrome/content/zotero/xpcom/http.js ；置信度 **high**（abort 本身）/ **medium**（reader.cancel 推断）。

---

## 对本插件的建议

- **网络层放在 chrome 作用域**：`src/modules/ai/client.ts` 用 `fetch(baseUrl + '/chat/completions', {method:'POST', headers, body, signal})`，不要从 reader iframe 的 `contentWindow` 内发请求（发现 5）。阅读器内 UI 用 `customEvent`/Zotero.Reader 桥接拿数据与发送「停止」指令。
- **统一的 SSE 解析器**：`TextDecoder('utf-8')` 必须 `decode(chunk, {stream:true})`；字符串缓冲只保留最后一个不完整事件；按 `\r?\n\r?\n` 切帧；逐行取 `data:`（去掉一个前导空格），忽略 `:` 注释/`event:`/`id:`；遇到 `[DONE]` 停止。把每个 chunk JSON 解析成 `{reasoning?, content?, usage?, error?}` 事件流。
- **reasoning 归一化函数按优先级探测**：`delta.reasoning_content` → `delta.reasoning`（string 或对象）→ `message.reasoning_content` → `message.reasoning` → `output` 中 `type==='reasoning'` 的 item（Responses API）。不要依赖 OpenAI SDK 的 TS 类型（Kimi 文档明确提醒 `ChoiceDelta` 类型里没有该字段）。
- **请求参数用 provider adapter**：默认只发 `{model, messages, stream:true, stream_options:{include_usage:true}}`； thinking 相关参数按 provider 配置注入：DeepSeek/GLM `thinking:{type:'enabled'}`，DashScope `enable_thinking:true`，OpenRouter `reasoning:{effort:'medium'}`，Kimi 新模型用 `reasoning_effort`。未知 provider 不猜参数，提供「高级参数 JSON」让用户填写。
- **图片上下文**：构造 `content` 数组，文本块 + `{type:'image_url', image_url:{url:'data:image/png;base64,...'}}`；发送前做尺寸/体积上限（建议保守到单图 ≤ 5 MB、单次 ≤ 4 张，并按最长边 ~2048 px 缩放），避免撞上各家差异极大的限制（发现 16/17）。MIME 必须与实际格式一致。
- **token 透明**：保存最后一条 `choices: []` 的 usage chunk；有 `completion_tokens_details.reasoning_tokens` 就单独展示「思考 token」。收不到时显示「网关未上报 usage，以下为本地估算」，不要把估算标成精确用量。
- **停止生成**：每次请求持有 `AbortController`；停止按钮调用 `controller.abort()`，并对 reader 调 `cancel()`；`catch` 中判断 `e.name === 'AbortError'` 显示「已停止」，保留已生成文本并写入按附件归属的持久化记录。
- **测试矩阵**：至少对 Magpie 网关下 1 个 DeepSeek 系、1 个 GLM 系、1 个 Qwen 系、1 个 Kimi 系模型做「流式 + thinking + 图片 + usage + 中途停止」 smoke test；用假 SSE 流（含跨 chunk 切分、`[DONE]`、`: keep-alive`）做单元测试。

---

## 矛盾与未核实

- **GitHub issue #4 无法访问**：`https://api.github.com/repos/HYZ-Sparkles/zotero-AI-helper/issues/4` 与网页均返回 404；本文件完全按任务 brief 的问题列表作答，未核对 issue 正文是否另有要求。
- **Kimi 默认思考状态矛盾**：Moonshot 官方称 `kimi-k2.6/kimi-k2.5` 默认启用思考；阿里云百炼文档把其部署的 `kimi-k2.6/kimi-k2.5` 列为「默认关闭」。结论：**按部署方/网关而异，必须可配置，不要写死默认值**。
- **reader iframe 内 fetch 是否被 BlockingObserver 拦截未做运行时验证**：一手源码证明 `http(s)` URI 被 shouldBlock，但 `fetch` 是否走同一拦截路径未核实；架构建议采用「chrome 作用域请求 + UI 桥接」以规避风险。
- **Magpie 网关字段映射未核实**：README 只声明流式与 reasoning 翻译「included」，未给出 `reasoning_content`/`reasoning`/`thinking` 的具体转换规则；需在运行环境用假模型响应或真实请求（由用户自行配置 key）验证。
- **智谱 / DashScope / Kimi 的图片大小与数量限制未逐家核实**：本次只确认它们支持 OpenAI 兼容图片/data URL，未抓到与 DeepSeek 同粒度的一手限制表。
- **文档时间线**：抓取到的官方文档（OpenAI、DeepSeek、智谱、阿里、Kimi）内容显示 2026 年前后的模型代号；本项目运行环境为 Zotero 10.0.8，模型列表与网关行为以用户实际配置为准。
- **未给行号的源码引用**：为避免编造，Zotero 源码链接只到提交 SHA + 文件路径，未标 `#L`。

---

## 来源

**保留（一手）**

| 来源 | 理由 |
| --- | --- |
| https://github.com/zotero/zotero/blob/d85ec125bec287b7dcf6f6c4dd28fdd579c7db1e/chrome/content/zotero/xpcom/http.js | Zotero 10 真实源码，`fetch`/`AbortController`/XHR 包装的直接证据 |
| https://github.com/zotero/zotero/blob/main/chrome/content/zotero/xpcom/reader.js | Zotero 官方 reader 源码，iframe 与 BlockingObserver 证据 |
| https://xhr.spec.whatwg.org/#the-responsetext-getter | XHR 标准，`responseText` LOADING 期可读 |
| https://html.spec.whatwg.org/multipage/server-sent-events.html | SSE 解析规则的一手规范 |
| https://developer.mozilla.org/en-US/docs/Web/API/Streams_API/Using_readable_streams | Mozilla 官方 Web 文档，fetch 流 + AbortController 示例 |
| https://developer.mozilla.org/en-US/docs/Web/API/AbortController | Mozilla 官方 Web 文档，取消语义 |
| https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create.md | OpenAI 官方 API 参考，`stream_options.include_usage` 与 `[DONE]` |
| https://developers.openai.com/api/docs/guides/streaming-responses | OpenAI 官方流式指南 |
| https://developers.openai.com/api/docs/guides/reasoning.md | OpenAI 官方推理模型指南 |
| https://developers.openai.com/api/docs/guides/images-vision | OpenAI 官方视觉输入指南与限制 |
| https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/ | DeepSeek 官方思考模式字段与开关 |
| https://api-docs.deepseek.com/zh-cn/guides/vision/ | DeepSeek 官方图片输入与限制表 |
| https://docs.bigmodel.cn/cn/guide/capabilities/thinking | 智谱官方深度思考字段/开关 |
| https://help.aliyun.com/zh/model-studio/deep-thinking | 阿里云百炼官方（Qwen/DashScope、usage、默认开关） |
| https://platform.kimi.com/docs/guide/use-thinking-models | Kimi 官方思考模型文档 |
| https://openrouter.ai/docs/guides/best-practices/reasoning-tokens.md | OpenRouter 官方 reasoning 归一化与 usage |
| https://github.com/yetone/magpie/blob/main/README.md | Magpie 官方仓库，网关协议与流式/reasoning 声明 |

**淘汰（非一手或未核实）**

| 来源 | 理由 |
| --- | --- |
| https://zotero-chinese.github.io/plugin-dev-guide/reference/more | 社区插件开发指南，内容有用但非一手；仅用于定位 reader 概念，未作为结论依据 |
| https://deepwiki.com/windingwind/zotero-plugin-template/3-plugin-architecture | 第三方对模板的解读，非官方源码；未用于结论 |
| https://gongke.net/tools/magpie 、https://toolin.ai/en/tools/magpie 等 | 二手工具介绍，字段映射传言未采信；已改用官方 README |
| https://cloud.tencent.cn/developer/article/2737155 等转载 | 转载 DeepSeek 限制表，已用官方 vision 页替代 |
| https://dev.to/... 、https://segmentfault.com/... 等 SSE/fetch 教程 | 二手教程，已用 WHATWG/MDN/OpenAI 一手来源替代 |