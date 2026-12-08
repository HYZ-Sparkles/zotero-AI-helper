// e2e 假 OpenAI 兼容服务的应答契约：脚本侧（scripts/e2e.mjs）按它应答，
// 测试侧（test/zotero/fakeServer.test.ts）按同一份断言，两边不各写一遍字面量。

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

/** user 内容含该标记句时的回答，优先于 model 分派；用来断言回答来自全文的哪一处。 */
export const MARKER_ANSWERS = {
  "标记句·结论": "标记句命中：本文的结论是注意力机制有效。",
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
