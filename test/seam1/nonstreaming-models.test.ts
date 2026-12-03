import { describe, expect, it } from "vitest";
import {
  buildNonStreamingBody,
  completeOnce,
  CONNECTION_TEST_PROMPT,
  connectionTestBody,
} from "../../src/modules/pipeline/nonStreaming";
import { titleRequestBody } from "../../src/modules/pipeline/title";
import type { Model, Profile } from "../../src/modules/profiles/schema";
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
  addRemoteModels,
  connectionTest,
  DIAGNOSTICS_GUIDANCE,
  fetchModelsForProfile,
  formatAddReport,
  formatConnectionSuccess,
  formatFailure,
  formatFetchReport,
  modelsURL,
  NO_KEY_REPORT,
  parseModelList,
} from "../../src/modules/prefs/diagnostics";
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

describe("非流式请求（标题生成与连接测试共用）", () => {
  it("核心字段最后写入，沿用模型生成参数与思考参数且不额外设置 max_tokens", async () => {
    const profile: Profile = {
      ...defaultProfile,
      extraParams: { top_k: 5, stream: true, model: "被覆盖的模型" },
    };
    const model: Model = {
      ...defaultModel,
      generationParams: { temperature: 0.3 },
      reasoningParams: { reasoning_effort: "medium" },
    };
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );

    const outcome = await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: connectionTestBody(profile, model),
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
      top_k: 5,
      reasoning_effort: "medium",
      model: "test-model",
      messages: [{ role: "user", content: CONNECTION_TEST_PROMPT }],
      stream: false,
    });
    expect(request.body.stream_options).toBeUndefined();
    expect(request.body.max_tokens).toBeUndefined();
    expect(CONNECTION_TEST_PROMPT).toContain("OK");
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
      body: buildNonStreamingBody(defaultProfile, model, [
        { role: "user", content: CONNECTION_TEST_PROMPT },
      ]),
      transport: recorded.transport,
    });

    expect(recorded.requests[0].body.max_tokens).toBe(512);
    expect(recorded.requests[0].body.top_p).toBe(0.9);
  });

  it("返回的思考直接丢弃，正文只取 content", async () => {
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
      body: connectionTestBody(defaultProfile, defaultModel),
      transport: recorded.transport,
    });

    expect(outcome).toEqual({ status: "ok", content: "OK" });
    expect(JSON.stringify(outcome)).not.toContain("推理过程");
  });

  it("标题式非流式请求不进入对话历史、不返回用量", async () => {
    const conversation = deepFreeze(emptyConversation());
    const snapshot = JSON.parse(JSON.stringify(conversation));
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "注意力机制入门" }),
    );

    const outcome = await completeOnce({
      url: "https://example.test/v1/chat/completions",
      apiKey: TEST_KEY,
      body: buildNonStreamingBody(defaultProfile, defaultModel, [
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
      body: connectionTestBody(defaultProfile, defaultModel),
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
        body: connectionTestBody(defaultProfile, defaultModel),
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
        body: connectionTestBody(defaultProfile, defaultModel),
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
          body: connectionTestBody(defaultProfile, defaultModel),
          transport: notJSON.transport,
        })
      ).status,
    ).toBe("error");

    const empty = recordTransport(() => nonStreamingResponse({ content: "" }));
    expect(
      await completeOnce({
        url: "https://example.test/v1/chat/completions",
        apiKey: TEST_KEY,
        body: connectionTestBody(defaultProfile, defaultModel),
        transport: empty.transport,
      }),
    ).toEqual({ status: "error", errorText: "响应为空" });
  });
});

describe("探针请求不发送 max_tokens", () => {
  const modelWithMaxTokens: Model = {
    ...defaultModel,
    generationParams: { max_tokens: 512, top_p: 0.9 },
  };

  it("模型启用了 max_tokens 时连接测试仍不发送，并保留其它生成参数", () => {
    const body = connectionTestBody(defaultProfile, modelWithMaxTokens);

    expect(body.max_tokens).toBeUndefined();
    expect(body.top_p).toBe(0.9);
    expect(body.model).toBe("test-model");
  });

  it("模型启用了 max_tokens 时标题生成仍不发送，并保留其它生成参数", () => {
    const body = titleRequestBody(
      defaultProfile,
      modelWithMaxTokens,
      "问题",
      "回答",
    );

    expect(body.max_tokens).toBeUndefined();
    expect(body.top_p).toBe(0.9);
  });
});

const REMOTE_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "seam2-echo",
      object: "model",
      display_name: "Seam2 Echo",
      context_window: 8192,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      reasoning_levels: ["low", "medium", "high"],
    },
    { id: "seam2-text-only", context_window: 4096 },
    { object: "model" },
  ],
};

const REMOTE_METADATA = {
  object: "list",
  data: [
    {
      id: "seam2-echo",
      display_name: "Seam2 Echo",
      context_window: 8192,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      reasoning_levels: ["low", "medium"],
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

describe("模型拉取与元数据映射", () => {
  it("按配置接口地址取标准 models 列表并携带 Bearer 密钥", async () => {
    const recorded = recordTransport(() => jsonResponse(REMOTE_PAYLOAD));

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

  it("显示名、上下文窗口、多模态、思考能力与可用档位按元数据填充", () => {
    const [echo, bare, noThinking] = parseModelList(REMOTE_METADATA);

    expect(echo).toEqual({
      id: "seam2-echo",
      displayName: "Seam2 Echo",
      contextWindow: 8192,
      multimodal: true,
      showReasoning: true,
      reasoningLevels: ["low", "medium"],
    });
    expect(bare).toEqual({
      id: "bare-model",
      multimodal: false,
      showReasoning: true,
      reasoningLevels: [],
    });
    expect(noThinking.showReasoning).toBe(false);
    expect(noThinking.contextWindow).toBeUndefined();
  });

  it("只返回 id 的模型用保守默认值，且不预填思考参数", () => {
    const { document, profile } = profileWithModels();
    const {
      document: next,
      added,
      skipped,
    } = addRemoteModels(document, profile.id, parseModelList(REMOTE_METADATA));

    expect(skipped).toEqual([]);
    expect(added.map((model) => model.modelName)).toEqual([
      "seam2-echo",
      "bare-model",
      "no-thinking",
    ]);
    const models = modelsOf(next, profile.id);
    const echo = models.find((model) => model.modelName === "seam2-echo");
    expect(echo?.displayName).toBe("Seam2 Echo");
    expect(echo?.contextWindow).toBe(8192);
    expect(echo?.multimodal).toBe(true);
    expect(echo?.showReasoning).toBe(true);
    expect(echo?.reasoningParams).toEqual({});

    const bare = models.find((model) => model.modelName === "bare-model");
    expect(bare?.multimodal).toBe(false);
    expect(bare?.showReasoning).toBe(true);
    expect(bare?.displayName).toBeUndefined();
    expect(bare?.contextWindow).toBeUndefined();
    expect(bare?.reasoningParams).toEqual({});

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
    existing.reasoningParams = { reasoning_effort: "high" };
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, existing);

    const remotes = parseModelList(REMOTE_PAYLOAD);
    const first = addRemoteModels(document, profile.id, remotes);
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
    // 重拉/重复添加都不许覆盖已添加模型的显示名、能力与思考参数。
    const kept = modelsOf(first.document, profile.id).find(
      (model) => model.modelName === "seam2-echo",
    );
    expect(kept?.id).toBe(existing.id);
    expect(kept?.displayName).toBe("我自己起的名字");
    expect(kept?.contextWindow).toBe(128000);
    expect(kept?.multimodal).toBe(false);
    expect(kept?.reasoningParams).toEqual({ reasoning_effort: "high" });

    const second = addRemoteModels(first.document, profile.id, remotes);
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

  it("配置被删除后回退到上次使用配置的接口地址", async () => {
    const { document, profile } = profileWithModels();
    const recorded = recordTransport(() => jsonResponse(REMOTE_PAYLOAD));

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
      transport: recordTransport(() => jsonResponse(REMOTE_PAYLOAD)).transport,
    });
    expect(noProfile).toEqual({ status: "error", text: DIAGNOSTICS_GUIDANCE });

    const { document, profile } = profileWithModels();
    const noKey = await fetchModelsForProfile({
      document,
      profileId: profile.id,
      lastProfileId: "",
      apiKey: "",
      transport: recordTransport(() => jsonResponse(REMOTE_PAYLOAD)).transport,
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

describe("连接测试", () => {
  it("用配置默认模型发非流式的只回复 OK 请求，成功显示模型名与耗时", async () => {
    const { document, profile, second } = profileWithModels();
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );
    let clock = 1_000;

    const report = await connectionTest({
      document,
      profileId: profile.id,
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
    expect(recorded.requests[0].body.model).toBe(second.modelName);
    expect(recorded.requests[0].body.stream).toBe(false);
    expect(recorded.requests[0].body.stream_options).toBeUndefined();
    expect(recorded.requests[0].body.max_tokens).toBeUndefined();
    expect(report).toEqual({
      ok: true,
      text: formatConnectionSuccess("GLM-5.4", 420),
      parameterIncompatible: false,
    });
    expect(report.text).toBe("连接成功：GLM-5.4，耗时 420 ms");
  });

  it("失败显示 HTTP 状态与接口错误摘要", async () => {
    const { document, profile } = profileWithModels();
    const report = await connectionTest({
      document,
      profileId: profile.id,
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recordTransport(() => errorResponse(400, "invalid_request"))
        .transport,
    });

    expect(report).toEqual({
      ok: false,
      text: "连接失败：服务端返回 400",
      parameterIncompatible: false,
    });
  });

  it("没有模型配置时引导配置，不发请求", async () => {
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );
    const report = await connectionTest({
      document: emptyProfilesDocument(),
      profileId: "",
      lastProfileId: "",
      apiKey: TEST_KEY,
      transport: recorded.transport,
    });

    expect(report).toEqual({
      ok: false,
      text: DIAGNOSTICS_GUIDANCE,
      parameterIncompatible: false,
    });
    expect(recorded.requests).toHaveLength(0);
  });

  it("配置被删除后回退到可用配置的默认模型", async () => {
    const profile = createProfile({
      name: "回退配置",
      baseURL: "https://fallback.test/v1",
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(
      document,
      profile.id,
      createModel({ modelName: "fallback-model" }),
    );
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "OK" }),
    );

    const report = await connectionTest({
      document,
      profileId: "profile-已删除",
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

describe("偏好面板反馈文案", () => {
  it("失败文案只在摘要没写状态时补 HTTP 状态", () => {
    expect(formatFailure("拉取失败", "密钥无效或无权限", 401)).toBe(
      "拉取失败：密钥无效或无权限（HTTP 401）",
    );
    expect(formatFailure("连接失败", "服务端返回 400", 400)).toBe(
      "连接失败：服务端返回 400",
    );
    expect(formatFailure("连接失败", "网络请求失败")).toBe(
      "连接失败：网络请求失败",
    );
  });
});

describe("参数不兼容的测试反馈", () => {
  const incompatibleMessages = [
    "unsupported parameter: temperature",
    "Unrecognized request argument supplied: top_p",
    "invalid value for max_tokens",
    "该模型不支持 temperature 参数",
    "invalid parameter: temperature",
  ];

  it("4xx 且错误指向生成参数时标记为参数不兼容，不删参也不重试", async () => {
    const { document, profile } = profileWithModels();
    for (const message of incompatibleMessages) {
      const recorded = recordTransport(() => errorResponse(400, message));
      const report = await connectionTest({
        document,
        profileId: profile.id,
        lastProfileId: "",
        apiKey: TEST_KEY,
        transport: recorded.transport,
      });

      expect(report.ok, message).toBe(false);
      expect(report.parameterIncompatible, message).toBe(true);
      expect(recorded.requests, message).toHaveLength(1);
    }
  });

  it("密钥、地址与上下文类 4xx 不算参数不兼容", async () => {
    const { document, profile } = profileWithModels();
    const cases: Array<[number, string]> = [
      [401, "invalid api key"],
      [404, "not found"],
      [400, "This model's maximum context length is 8192 tokens"],
      [400, "invalid_request"],
      [400, "invalid parameter: messages"],
      [400, "unsupported parameter: tools"],
      [500, "internal error"],
    ];
    for (const [status, message] of cases) {
      const report = await connectionTest({
        document,
        profileId: profile.id,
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
