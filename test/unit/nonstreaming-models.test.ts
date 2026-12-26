import { describe, expect, it } from "vitest";
import {
  buildNonStreamingBody,
  completeOnce,
  MODEL_TEST_PROMPT,
  modelTestBody,
} from "../../src/modules/pipeline/nonStreaming";
import { titleRequestBody } from "../../src/modules/pipeline/title";
import type { Model } from "../../src/modules/profiles/schema";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  addFromModelList,
  modelTest,
  MODEL_TEST_GUIDANCE,
  fetchModelsForProfile,
  formatAddReport,
  formatModelTestSuccess,
  formatFailure,
  formatFetchReport,
  modelsURL,
  NO_KEY_REPORT,
  parseModelList,
} from "../../src/modules/prefs/modelTest";
import {
  defaultModel,
  defaultProfile,
  emptyConversation,
  errorResponse,
  recordTransport,
} from "./harness";

const TEST_KEY = "sk-live-{{SECRET_e74f21c9}}";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function nonStreamingResponse(message: Record<string, unknown>): Response {
  return jsonResponse({
    id: "chatcmpl-test",
    object: "chat.completion",
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", ...message } }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

describe("S1-10 非流式请求（标题生成与模型测试共用）", () => {
  it("沿用模型生成参数与思考强度，且不额外设置 max_tokens", async () => {
    const model: Model = {
      ...defaultModel,
      generationParams: { temperature: 0.3 },
      reasoningEffort: "medium",
    };
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );

    const outcome = await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: modelTestBody(model),
      transport: recorded.transport,
    });

    expect(outcome).toEqual({ status: "ok", content: "OK" });
    const [request] = recorded.requests;
    expect(request.url).toBe("https://example.test/v1/chat/completions");
    expect(request.init.method).toBe("POST");
    expect((request.init.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${TEST_KEY}`,
    );

    expect(request.body).toEqual({
      temperature: 0.3,
      reasoning_effort: "medium",
      model: "test-model",
      messages: [{ role: "user", content: MODEL_TEST_PROMPT }],
      stream: false,
    });
    expect(request.body.stream_options).toBeUndefined();
    expect(request.body.max_tokens).toBeUndefined();
    expect(MODEL_TEST_PROMPT).toContain("OK");
  });

  it("模型启用的 max_tokens 原样沿用，不被非流式请求改写", async () => {
    const model: Model = {
      ...defaultModel,
      generationParams: { max_tokens: 512, top_p: 0.9 },
    };
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );

    await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: buildNonStreamingBody(model, [
        { role: "user", content: MODEL_TEST_PROMPT },
      ]),
      transport: recorded.transport,
    });

    expect(recorded.requests[0].body.max_tokens).toBe(512);
    expect(recorded.requests[0].body.top_p).toBe(0.9);
  });

  it("返回的思考过程直接丢弃，正文只取 content", async () => {
    const recorded = recordTransport(() =>
      nonStreamingResponse({
        content: "OK",
        reasoning_content: "推理过程不应出现",
        reasoning: "第二字段也不应出现",
      }),
    );

    const outcome = await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: modelTestBody(defaultModel),
      transport: recorded.transport,
    });

    expect(outcome).toEqual({ status: "ok", content: "OK" });
    expect(JSON.stringify(outcome)).not.toContain("推理过程");
  });

  it("标题式非流式请求不进入对话、不返回用量", async () => {
    const conversation = deepFreeze(emptyConversation());
    const snapshot = JSON.parse(JSON.stringify(conversation));
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "注意力机制入门" }),
    );

    const outcome = await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: buildNonStreamingBody(defaultModel, [
        {
          role: "user",
          content:
            "首条提问：什么是注意力机制？\n回答开头：注意力机制是一种加权求和方法。",
        },
      ]),
      transport: recorded.transport,
    });

    expect(outcome).toEqual({ status: "ok", content: "注意力机制入门" });
    expect(Object.keys(outcome).sort()).toEqual(["content", "status"]);
    expect(conversation).toEqual(snapshot);
    expect(recorded.requests[0].body.messages).toHaveLength(1);
  });

  it("HTTP 错误归一化成可读摘要并带状态，不泄露密钥", async () => {
    const forbidden = recordTransport(() =>
      errorResponse(401, "invalid api key"),
    );
    const unauthorized = await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: modelTestBody(defaultModel),
      transport: forbidden.transport,
    });
    expect(unauthorized).toEqual({
      status: "error",
      errorText: "密钥无效或无权限",
      httpStatus: 401,
    });
    expect(JSON.stringify(unauthorized)).not.toContain(TEST_KEY);

    const badRequest = recordTransport(() =>
      errorResponse(400, "invalid_request_error"),
    );
    expect(
      await completeOnce({
        url: "https://example.test/v1/chat/completions",
        apiKey: TEST_KEY,
        body: modelTestBody(defaultModel),
        transport: badRequest.transport,
      }),
    ).toEqual({
      status: "error",
      errorText: "服务端返回 400",
      httpStatus: 400,
    });
  });

  it("网络失败、非 JSON 与空正文都归为可读错误", async () => {
    const network = recordTransport(() => {
      throw new TypeError("fetch failed");
    });
    expect(
      await completeOnce({
        url: "https://example.test/v1/chat/completions",
        apiKey: TEST_KEY,
        body: modelTestBody(defaultModel),
        transport: network.transport,
      }),
    ).toEqual({ status: "error", errorText: "网络请求失败" });

    const notJSON = recordTransport(
      () => new Response("<html>gateway</html>", { status: 200 }),
    );
    expect(
      (
        await completeOnce({
          url: "https://example.test/v1/chat/completions",
          apiKey: TEST_KEY,
          body: modelTestBody(defaultModel),
          transport: notJSON.transport,
        })
      ).status,
    ).toBe("error");

    const empty = recordTransport(() => nonStreamingResponse({ content: "" }));
    expect(
      await completeOnce({
        url: "https://example.test/v1/chat/completions",
        apiKey: TEST_KEY,
        body: modelTestBody(defaultModel),
        transport: empty.transport,
      }),
    ).toEqual({ status: "error", errorText: "响应为空" });
  });
});

describe("S1-10 探针请求不发送 max_tokens", () => {
  const modelWithMaxTokens: Model = {
    ...defaultModel,
    generationParams: { max_tokens: 512, top_p: 0.9 },
  };

  it("模型启用了 max_tokens 时模型测试仍不发送，并保留其它生成参数", () => {
    const body = modelTestBody(modelWithMaxTokens);

    expect(body.max_tokens).toBeUndefined();
    expect(body.top_p).toBe(0.9);
    expect(body.model).toBe("test-model");
  });

  it("模型启用了 max_tokens 时标题生成仍不发送，并保留其它生成参数", () => {
    const body = titleRequestBody(modelWithMaxTokens, "问题", "回答");

    expect(body.max_tokens).toBeUndefined();
    expect(body.top_p).toBe(0.9);
  });
});

const MODEL_LIST_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "seam2-echo",
      object: "model",
      display_name: "unit Echo",
      context_window: 8192,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      effort: { supported_levels: ["low", "medium", "high"] },
    },
    { id: "seam2-text-only", context_window: 4096 },
    { object: "model" },
  ],
};

const MODEL_LIST_METADATA = {
  object: "list",
  data: [
    {
      id: "seam2-echo",
      display_name: "unit Echo",
      context_window: 8192,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      effort: { supported_levels: ["low", "medium"] },
    },
    { id: "bare-model" },
    { id: "no-thinking", reasoning: false, context_window: 0 },
  ],
};

function profileWithModels() {
  const profile = createProfile({
    name: "本地假服务",
    baseURL: "https://example.test/v1",
  });
  let document = upsertProfile(emptyProfilesDocument(), profile);
  const first = createModel({ modelName: "glm-4" });
  const second = createModel({ modelName: "glm-5", displayName: "GLM-5.4" });
  document = upsertModel(document, profile.id, first);
  document = upsertModel(document, profile.id, second);
  document = setDefaultModel(document, profile.id, second.id);
  return { document, profile, first, second };
}

describe("S2-7.2 模型拉取与元数据映射", () => {
  it("按配置接口地址取标准 models 列表并携带 Bearer 密钥", async () => {
    const recorded = recordTransport(() => jsonResponse(MODEL_LIST_PAYLOAD));

    const report = await fetchModelsForProfile({
      document: profileWithModels().document,
      profileId: "",
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recorded.transport,
    });

    expect(recorded.requests[0].url).toBe("https://example.test/v1/models");
    expect(recorded.requests[0].init.method).toBe("GET");
    expect(recorded.requests[0].init.body).toBeUndefined();
    expect(
      (recorded.requests[0].init.headers as Record<string, string>)
        .Authorization,
    ).toBe(`Bearer ${TEST_KEY}`);
    expect(report.status).toBe("ok");
    if (report.status !== "ok") {
      return;
    }
    expect(report.models.map((model) => model.id)).toEqual([
      "seam2-echo",
      "seam2-text-only",
    ]);
    expect(report.existing).toEqual([]);
    expect(formatFetchReport(report.models.length, 0)).toBe(
      "拉取到 2 个模型，可勾选添加",
    );
  });

  it("显示名、上下文窗口、多模态、思考过程与可用档位按元数据填充", () => {
    const [echo, bare, noThinking] = parseModelList(MODEL_LIST_METADATA);

    expect(echo).toEqual({
      id: "seam2-echo",
      displayName: "unit Echo",
      contextWindow: 8192,
      multimodal: true,
      showReasoning: true,
      effort: { levels: ["low", "medium"] },
    });
    expect(bare).toEqual({
      id: "bare-model",
      multimodal: false,
      showReasoning: true,
    });
    expect(noThinking.showReasoning).toBe(false);
    expect(noThinking.contextWindow).toBeUndefined();
  });

  it("只返回 id 的模型用保守默认值，档位按元数据填充且不预选思考强度", () => {
    const { document, profile } = profileWithModels();
    const {
      document: next,
      added,
      skipped,
    } = addFromModelList(
      document,
      profile.id,
      parseModelList(MODEL_LIST_METADATA),
    );

    expect(skipped).toEqual([]);
    expect(added.map((model) => model.modelName)).toEqual([
      "seam2-echo",
      "bare-model",
      "no-thinking",
    ]);
    const models = modelsOf(next, profile.id);
    const echo = models.find((model) => model.modelName === "seam2-echo");
    expect(echo?.displayName).toBe("unit Echo");
    expect(echo?.contextWindow).toBe(8192);
    expect(echo?.multimodal).toBe(true);
    expect(echo?.showReasoning).toBe(true);
    expect(echo?.reasoningLevels).toEqual(["low", "medium"]);
    expect(echo?.reasoningEffort).toBeUndefined();

    const bare = models.find((model) => model.modelName === "bare-model");
    expect(bare?.multimodal).toBe(false);
    expect(bare?.showReasoning).toBe(true);
    expect(bare?.displayName).toBeUndefined();
    expect(bare?.contextWindow).toBeUndefined();
    expect(bare?.reasoningLevels).toEqual([]);
    expect(bare?.reasoningEffort).toBeUndefined();

    expect(
      models.find((model) => model.modelName === "no-thinking")?.showReasoning,
    ).toBe(false);
    expect(models.find((model) => model.modelName === "glm-5")?.isDefault).toBe(
      true,
    );
  });

  it("已有稳定模型不重复创建，重复勾选直接跳过", async () => {
    const profile = createProfile({
      name: "本地假服务",
      baseURL: "https://example.test/v1/",
    });
    const existing = createModel({
      modelName: "seam2-echo",
      displayName: "我自己起的名字",
      contextWindow: 128000,
      multimodal: false,
    });
    existing.reasoningEffort = "high";
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, existing);

    const entries = parseModelList(MODEL_LIST_PAYLOAD);
    const first = addFromModelList(document, profile.id, entries);
    expect(first.skipped).toEqual(["seam2-echo"]);
    expect(first.added.map((model) => model.modelName)).toEqual([
      "seam2-text-only",
    ]);
    expect(formatAddReport(first.added.length, first.skipped.length)).toBe(
      "已添加 1 个模型，跳过 1 个已存在",
    );
    expect(
      modelsOf(first.document, profile.id).map((model) => model.modelName),
    ).toEqual(["seam2-echo", "seam2-text-only"]);
    // 拉取与重复添加都不许覆盖已有模型的显示名、能力与思考强度。
    const kept = modelsOf(first.document, profile.id).find(
      (model) => model.modelName === "seam2-echo",
    );
    expect(kept?.id).toBe(existing.id);
    expect(kept?.displayName).toBe("我自己起的名字");
    expect(kept?.contextWindow).toBe(128000);
    expect(kept?.multimodal).toBe(false);
    expect(kept?.reasoningEffort).toBe("high");

    const second = addFromModelList(first.document, profile.id, entries);
    expect(second.added).toEqual([]);
    expect(second.skipped).toEqual(["seam2-echo", "seam2-text-only"]);
    expect(formatAddReport(second.added.length, second.skipped.length)).toBe(
      "没有新增模型，2 个已存在",
    );
    expect(modelsOf(second.document, profile.id)).toHaveLength(2);
  });

  it("接口地址末尾带斜杠也落到标准 /v1/models", () => {
    expect(
      modelsURL({
        ...defaultProfile,
        baseURL: "https://example.test/v1/",
      }),
    ).toBe("https://example.test/v1/models");
    expect(
      modelsURL({ ...defaultProfile, baseURL: " https://e.test/v1 " }),
    ).toBe("https://e.test/v1/models");
  });

  it("配置被删除后回退到全局上次使用配置的接口地址", async () => {
    const { document, profile } = profileWithModels();
    const recorded = recordTransport(() => jsonResponse(MODEL_LIST_PAYLOAD));

    const report = await fetchModelsForProfile({
      document,
      profileId: "profile-已删除",
      lastProfileId: profile.id,
      apiKey: TEST_KEY,
      transport: recorded.transport,
    });

    expect(report.status).toBe("ok");
    expect(recorded.requests[0].url).toBe("https://example.test/v1/models");
  });

  it("没有配置、没有密钥或接口返回空列表时给出可读引导", async () => {
    const noProfile = await fetchModelsForProfile({
      document: emptyProfilesDocument(),
      profileId: "",
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recordTransport(() => jsonResponse(MODEL_LIST_PAYLOAD))
        .transport,
    });
    expect(noProfile).toEqual({ status: "error", text: MODEL_TEST_GUIDANCE });

    const { document, profile } = profileWithModels();
    const noKey = await fetchModelsForProfile({
      document,
      profileId: profile.id,
      lastProfileId: "",
      apiKey: "",
      transport: recordTransport(() => jsonResponse(MODEL_LIST_PAYLOAD))
        .transport,
    });
    expect(noKey).toEqual({ status: "error", text: NO_KEY_REPORT });

    const emptyList = await fetchModelsForProfile({
      document,
      profileId: profile.id,
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recordTransport(() => jsonResponse({ object: "list" }))
        .transport,
    });
    expect(emptyList).toEqual({
      status: "error",
      text: "拉取失败：接口没有返回可用模型",
    });
  });

  it("拉取失败给出 HTTP 状态或接口错误摘要，不泄露密钥", async () => {
    const { document, profile } = profileWithModels();
    const report = await fetchModelsForProfile({
      document,
      profileId: profile.id,
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recordTransport(() =>
        errorResponse(401, `bad key ${TEST_KEY}`),
      ).transport,
    });

    expect(report).toEqual({
      status: "error",
      text: "拉取失败：密钥无效或无权限（HTTP 401）",
    });
    expect(JSON.stringify(report)).not.toContain(TEST_KEY);
  });
});

describe("S2-7.4 模型测试", () => {
  it("测试指定模型而不是默认模型：发该模型自己的思考强度与生成参数，成功显示模型名与耗时", async () => {
    const { document, profile, first, second } = profileWithModels();
    const chosen = {
      ...first,
      reasoningLevels: ["low", "high"],
      reasoningEffort: "low",
      generationParams: { temperature: 0.3, top_p: 0.9, max_tokens: 64 },
    };
    const withParams = upsertModel(document, profile.id, chosen);
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );
    let clock = 1_000;

    const report = await modelTest({
      document: withParams,
      profileId: profile.id,
      modelId: first.id,
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recorded.transport,
      now: () => {
        clock += 420;
        return clock;
      },
    });

    expect(recorded.requests[0].url).toBe(
      "https://example.test/v1/chat/completions",
    );
    expect(recorded.requests[0].body.model, "测试没有打到指定的模型").toBe(
      "glm-4",
    );
    expect(recorded.requests[0].body.model).not.toBe(second.modelName);
    expect(recorded.requests[0].body.reasoning_effort).toBe("low");
    expect(recorded.requests[0].body.temperature).toBe(0.3);
    expect(recorded.requests[0].body.top_p).toBe(0.9);
    expect(recorded.requests[0].body.stream).toBe(false);
    expect(recorded.requests[0].body.stream_options).toBeUndefined();
    expect(recorded.requests[0].body.max_tokens).toBeUndefined();
    expect(report).toEqual({
      ok: true,
      text: formatModelTestSuccess("glm-4", 420),
      parameterIncompatible: false,
      elapsedMs: 420,
    });
    expect(report.text).toBe("测试通过：glm-4，耗时 420 ms");
  });

  it("默认模型不带思考强度时请求体里没有 reasoning_effort", async () => {
    const { document, profile, second } = profileWithModels();
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );

    const report = await modelTest({
      document,
      profileId: profile.id,
      modelId: second.id,
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recorded.transport,
      now: () => 5,
    });

    expect(recorded.requests[0].body.model).toBe(second.modelName);
    expect(recorded.requests[0].body.reasoning_effort).toBeUndefined();
    expect(report).toEqual({
      ok: true,
      text: formatModelTestSuccess("GLM-5.4", 0),
      parameterIncompatible: false,
      elapsedMs: 0,
    });
  });

  it("失败显示 HTTP 状态与接口错误摘要", async () => {
    const { document, profile, second } = profileWithModels();
    const report = await modelTest({
      document,
      profileId: profile.id,
      modelId: second.id,
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recordTransport(() => errorResponse(400, "invalid_request"))
        .transport,
    });

    expect(report).toEqual({
      ok: false,
      text: "测试失败：服务端返回 400",
      parameterIncompatible: false,
    });
  });

  it("没有供应商配置时引导配置，不发请求", async () => {
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );
    const report = await modelTest({
      document: emptyProfilesDocument(),
      profileId: "",
      modelId: "",
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recorded.transport,
    });

    expect(report).toEqual({
      ok: false,
      text: MODEL_TEST_GUIDANCE,
      parameterIncompatible: false,
    });
    expect(recorded.requests).toHaveLength(0);
  });

  it("配置被删除后回退到可用配置的默认模型", async () => {
    const profile = createProfile({
      name: "回退配置",
      baseURL: "https://fallback.test/v1",
    });
    const fallback = createModel({ modelName: "fallback-model" });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, fallback);
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );

    const report = await modelTest({
      document,
      profileId: "profile-已删除",
      modelId: fallback.id,
      lastProfileId: profile.id,
      apiKey: TEST_KEY,
      transport: recorded.transport,
      now: () => 5,
    });

    expect(report.ok).toBe(true);
    expect(recorded.requests[0].url).toBe(
      "https://fallback.test/v1/chat/completions",
    );
    expect(recorded.requests[0].body.model).toBe("fallback-model");
  });
});

describe("S2-7.4 偏好面板反馈文案", () => {
  it("失败文案只在摘要没写状态时补 HTTP 状态", () => {
    expect(formatFailure("拉取失败", "密钥无效或无权限", 401)).toBe(
      "拉取失败：密钥无效或无权限（HTTP 401）",
    );
    expect(formatFailure("测试失败", "服务端返回 400", 400)).toBe(
      "测试失败：服务端返回 400",
    );
    expect(formatFailure("测试失败", "网络请求失败")).toBe(
      "测试失败：网络请求失败",
    );
  });
});

describe("S2-7.4 参数不兼容的测试反馈", () => {
  const incompatibleMessages = [
    "unsupported parameter: temperature",
    "Unrecognized request argument supplied: top_p",
    "invalid value for max_tokens",
    "该模型不支持 temperature 参数",
    "invalid parameter: temperature",
  ];

  const effortMessages = [
    "unsupported parameter: reasoning_effort",
    "Invalid reasoning effort: minimal",
    "invalid value for reasoning.effort",
    "reasoning-effort is not supported by this model",
  ];

  it("4xx 且错误指向生成参数时标记为参数不兼容，不删参也不重试", async () => {
    const { document, profile, second } = profileWithModels();
    for (const message of incompatibleMessages) {
      const recorded = recordTransport(() => errorResponse(400, message));
      const report = await modelTest({
        document,
        profileId: profile.id,
        modelId: second.id,
        lastProfileId: "",
        apiKey: TEST_KEY,
        transport: recorded.transport,
      });

      expect(report.ok, message).toBe(false);
      expect(report.parameterIncompatible, message).toBe(true);
      expect(recorded.requests, message).toHaveLength(1);
    }
  });

  it("400 与 422 拒绝思考强度时同样标记为参数不兼容", async () => {
    const { document, profile, second } = profileWithModels();
    for (const status of [400, 422]) {
      for (const message of effortMessages) {
        const recorded = recordTransport(() => errorResponse(status, message));
        const report = await modelTest({
          document,
          profileId: profile.id,
          modelId: second.id,
          lastProfileId: "",
          apiKey: TEST_KEY,
          transport: recorded.transport,
        });

        expect(report.ok, `${status} ${message}`).toBe(false);
        expect(report.parameterIncompatible, `${status} ${message}`).toBe(true);
        expect(recorded.requests, `${status} ${message}`).toHaveLength(1);
      }
    }
  });

  it("密钥、地址与上下文窗口类 4xx 不算参数不兼容", async () => {
    const { document, profile, second } = profileWithModels();
    const cases: Array<[number, string]> = [
      [401, "invalid api key"],
      [404, "not found"],
      [400, "This model's maximum context length is 8192 tokens"],
      [400, "invalid_request"],
      [400, "invalid parameter: messages"],
      [400, "unsupported parameter: tools"],
      [400, "invalid reasoning_content in message"],
      [400, "reasoning_content is not allowed in input"],
      [422, "invalid parameter: messages"],
      [500, "internal error"],
    ];
    for (const [status, message] of cases) {
      const report = await modelTest({
        document,
        profileId: profile.id,
        modelId: second.id,
        lastProfileId: "",
        apiKey: TEST_KEY,
        transport: recordTransport(() => errorResponse(status, message))
          .transport,
      });

      expect(report.ok, message).toBe(false);
      expect(report.parameterIncompatible, message).toBe(false);
    }
  });
});

describe("S2-7.2 清单推理元数据映射到新添加模型", () => {
  it("OpenRouter 与 LiteLLM 元数据解析出的档位落到新添加模型上", () => {
    const profile = createProfile({
      name: "中转站",
      baseURL: "https://relay.example.test/v1",
    });
    const document = upsertProfile(emptyProfilesDocument(), profile);
    const { added } = addFromModelList(
      document,
      profile.id,
      parseModelList({
        object: "list",
        data: [
          {
            id: "openai/gpt-6.3-sol",
            supported_parameters: ["reasoning"],
            reasoning: {
              mandatory: true,
              supported_efforts: ["max", "high", "low"],
              default_effort: "high",
            },
          },
          {
            id: "google/gemini-4-neon",
            supported_parameters: ["reasoning"],
            reasoning: { mandatory: false },
          },
          {
            id: "z-ai/glm-5.4",
            model_info: {
              supported_reasoning_levels: ["max", "high", "low"],
              default_reasoning_level: "max",
            },
          },
        ],
      }),
    );

    expect(
      added.map((model) => [model.modelName, model.reasoningLevels]),
    ).toEqual([
      ["openai/gpt-6.3-sol", ["max", "high", "low"]],
      [
        "google/gemini-4-neon",
        ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
      ],
      ["z-ai/glm-5.4", ["max", "high", "low"]],
    ]);
    expect(added.every((model) => model.reasoningEffort === undefined)).toBe(
      true,
    );
  });
});
