// e2e 假 OpenAI 兼容服务的应答契约：脚本侧（scripts/e2e.mjs）按它应答，
// 测试侧（test/e2e/fakeServer.test.ts）按同一份断言，两边不各写一遍字面量。

/** `GET /v1/models` 的清单，字段形状对齐产品侧 `parseModelList` 读的 `payload.data[]`。 */
export const MODEL_LIST_DATA = [
  {
    id: "fake-alpha",
    object: "model",
    display_name: "Alpha",
    context_window: 128000,
    modalities: { input: ["text", "image"] },
  },
  { id: "fake-beta", object: "model", display_name: "Beta" },
  { id: "fake-gamma", object: "model" },
];

/** 既没命中标记句、也没命中模型的流式正文。 */
export const DEFAULT_ANSWER_TEXT = "注意力机制是一种加权求和方法。";

/** 请求体 `model` 为该 id 时的专属回答：回答文本本身就是请求体 model 字段的证据。 */
export const MODEL_ANSWERS = {
  "fake-alpha": "模型 Alpha 的回答：注意力机制把查询与键做加权求和。",
  "fake-beta": "模型 Beta 的回答：注意力机制把查询与键做点积归一化。",
};

/**
 * 请求体（含 system）里出现该标记句时的回答，优先于 model 分派；
 * 用来断言回答来自全文的哪一处——全文进的是 system，所以按全部消息匹配。
 */
export const MARKER_ANSWERS = {
  "标记句·结论": "标记句命中：本文的结论是注意力机制有效。",
  "ZAH fulltext marker sentence":
    "全文标记句命中：这篇文献的结论是注意力机制有效。",
  "ZAH selection marker sentence":
    "选中文字标记句命中：划选入口把这段文字交给了模型。",
};

/**
 * 发思考过程的两条路径：字段名与文案都按路径区分，
 * 用例据此断言真的命中了 `reasoning_content` / `reasoning` 那条归一化分支。
 */
export const REASONING_CONTENT_ROUTE = {
  prefix: "/reasoning_content/",
  field: "reasoning_content",
  text: "思考过程（reasoning_content）：先拆解问题，再给结论。",
};

export const REASONING_ROUTE = {
  prefix: "/reasoning/",
  field: "reasoning",
  text: "思考过程（reasoning）：先拆解问题，再给结论。",
};

export const REASONING_ROUTES = [REASONING_CONTENT_ROUTE, REASONING_ROUTE];

/**
 * `/chain/` 路由：停止、HTTP 400 与 `/retry` 重发这条链路的服务端行为。
 * 按提问里的标记句分派——慢流（供真实点击停止）与 400；其余请求正常回答，
 * 回答里回显服务端在请求体里看到的材料与本路由收到的第几次流式请求。
 */
export const CHAIN_ROUTE_PREFIX = "/chain/";
export const CHAIN_SLOW_MARKER = "【慢流】";
export const CHAIN_BAD_REQUEST_MARKER = "【四百】";
export const CHAIN_SLOW_CHUNKS = [
  "慢流第一块",
  "慢流第二块",
  "慢流第三块",
  "慢流第四块",
];
export const CHAIN_SLOW_CHUNK_DELAY_MS = 400;
export const CHAIN_BAD_REQUEST_BODY = { error: { message: "bad request" } };

/**
 * `/ime/` 路由：输入法组合用例专用。`/chain/` 的计数是全进程共享的，别的用例按绝对序号
 * 断言，两边互相顶号；这里另起一个计数器，回答里回显本路由收到的第几次流式请求。
 */
export const IME_ROUTE_PREFIX = "/ime/";
export const IME_ANSWER_DELAY_MS = 200;

export function imeAnswerText(requests) {
  return `输入法用例第 ${requests} 次请求。`;
}

/**
 * `/selection/` 路由：划选全链路专用。第一块报序号与请求体里所在页页文本的证据——序号是 1
 * 就说明点击「问 AI」与写入输入草稿都没有发请求，页文本证据说明划选提问带上了所在页的页文本；
 * 第二块是标记句分派的回答。慢流留出「流式中再次划选」的窗口。
 * 不复用 `/chain/`：那边的计数被停止 / `/retry` 用例按绝对序号断言。
 */
export const SELECTION_ROUTE_PREFIX = "/selection/";
export const SELECTION_CHUNK_DELAY_MS = 900;

/** 只写在第二页正文、不在选中文字里：请求体带上它只能是所在页的页文本。 */
export const SELECTION_PAGE_TEXT_MARKER = "ZAH page two tail";
export const SELECTION_PAGE_TEXT_PRESENT = `页文本命中 ${SELECTION_PAGE_TEXT_MARKER}`;
export const SELECTION_PAGE_TEXT_MISSING = "没有页文本";

/** 请求体里所在页页文本的证据：`第 N 页全文：` 块只在本轮真的取到页文本时才拼进请求。 */
export function selectionPageTextEvidence(userText) {
  const block = userText.match(/第 \d+ 页全文：([\s\S]*?)(?:\n\n|$)/);
  return block?.[1].includes(SELECTION_PAGE_TEXT_MARKER)
    ? SELECTION_PAGE_TEXT_PRESENT
    : SELECTION_PAGE_TEXT_MISSING;
}

export function selectionAnswerChunks(requests, answer, pageTextEvidence) {
  return [`第 ${requests} 次请求：${pageTextEvidence}`, answer];
}

/**
 * `/chain/` 的正常回答：请求序号与材料都来自服务端看到的请求体，
 * 用例据此断言「改字后恰好一条新请求」与「请求体带上了回填的选中文字与图片」。
 */
export function chainAnswerText({ requests, selectionPage, imageCount }) {
  const selection = selectionPage
    ? `选中文字在第 ${selectionPage} 页`
    : "没有选中文字";
  return `链路第 ${requests} 次请求；${selection}；图片 ${imageCount} 张。`;
}

/**
 * `/wide/` 路由：侧边栏宽度用例专用。分块推一张列数很多的长表格，单元格是 nowrap，
 * 整表的最小内容宽度远大于上下文面板宽度——用来复现「回答把侧边栏撑得比面板宽」。
 */
export const WIDE_ROUTE_PREFIX = "/wide/";
export const WIDE_CHUNK_DELAY_MS = 300;
/** 最后一块的收尾句：用例等它上屏才算回答结束。 */
export const WIDE_TABLE_DONE = "宽表回答结束：这张表应在回答框内横向滚动。";
export const WIDE_TABLE_CHUNKS = [
  "下面按机制、复杂度与鲁棒性对比六类方法：\n\n",
  "| 方法 | 提出年份 | 核心机制 | 计算复杂度 | 对噪声的态度 | 是否容易受影响 | 适用场景 |\n| --- | --- | --- | --- | --- | --- | --- |\n",
  "| 自注意力 | 2017 | 查询与键加权求和 | O(n^2 d) | 对噪声不敏感 | 不容易受局部扰动影响 | 长序列建模 |\n" +
    "| 卷积网络 | 2014 | 局部感受野滑窗 | O(n k d) | 对高频噪声敏感 | 容易被边缘纹理影响 | 图像识别 |\n" +
    "| 循环网络 | 1997 | 隐状态递推 | O(n d^2) | 对长程噪声累积 | 容易受初始状态影响 | 时序预测 |\n",
  "| 图网络 | 2018 | 邻接矩阵聚合 | O(n^2 d) | 对结构噪声不敏感 | 不容易受孤立点影响 | 分子建模 |\n" +
    "| 混合专家 | 2021 | 稀疏路由激活 | O(n d^2 / k) | 对路由噪声敏感 | 容易受负载不均影响 | 大规模预训练 |\n" +
    "| 状态空间 | 2022 | 线性递推扫描 | O(n d) | 对噪声有选择性 | 不容易受短程扰动影响 | 超长序列 |\n",
  `\n${WIDE_TABLE_DONE}\n`,
];
