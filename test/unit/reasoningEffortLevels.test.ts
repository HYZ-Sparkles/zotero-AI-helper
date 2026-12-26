import { describe, expect, it } from "vitest";
import {
  buildModelPage,
  listEntryHint,
} from "../../src/modules/prefs/modelList";
import {
  addFromModelList,
  parseModelList,
  syncAddedModelReasoning,
} from "../../src/modules/prefs/modelTest";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import { STANDARD_REASONING_LEVELS } from "../../src/modules/prefs/reasoningLevels";

const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const GLM_URL = "https://open.bigmodel.cn/api/paas/v4";
const MINIMAX_URL = "https://api.minimaxi.com/v1";

function listOf(data: unknown[]): unknown {
  return { object: "list", data };
}

function addedModel(baseURL: string, entry: unknown) {
  const profile = createProfile({ name: "档位来源测试", baseURL });
  const document = upsertProfile(emptyProfilesDocument(), profile);
  const { added } = addFromModelList(
    document,
    profile.id,
    parseModelList(listOf([entry])),
  );
  expect(added, JSON.stringify(entry)).toHaveLength(1);
  return added[0];
}

describe("思考强度：档位来源以接口元数据优先", () => {
  it("内置表含 none 时把 none 补到元数据档位首位，其余档位原样采用", () => {
    const model = addedModel(DEEPSEEK_URL, {
      id: "deepseek-flash",
      effort: { supported_levels: ["minimal", "low"], default_level: "low" },
    });

    expect(model.reasoningLevels).toEqual(["none", "minimal", "low"]);
  });

  it("DeepSeek 元数据不含 none 时补 none，不并入内置表其余档位", () => {
    const model = addedModel(DEEPSEEK_URL, {
      id: "deepseek-flash",
      effort: { supported_levels: ["low", "medium", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["none", "low", "medium", "high"]);
  });

  it("内置表的 none 不在首位时也补到结果首位", () => {
    const model = addedModel(MINIMAX_URL, {
      id: "DeepSeek-Flash",
      effort: { supported_levels: ["low", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["none", "low", "high"]);
  });

  it("内置表不含 none 的模型不补 none", () => {
    const model = addedModel(GLM_URL, {
      id: "glm-5.4",
      effort: { supported_levels: ["low", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["low", "high"]);
  });

  it("元数据不含 none 且模型不在内置表时不补 none", () => {
    const model = addedModel(DEEPSEEK_URL, {
      id: "deepseek-chat",
      effort: { supported_levels: ["low", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["low", "high"]);
  });

  it("元数据已含 none 时不重复", () => {
    const model = addedModel(DEEPSEEK_URL, {
      id: "deepseek-flash",
      effort: { supported_levels: ["none", "low", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["none", "low", "high"]);
  });

  it("元数据档位对未收录的接口地址同样生效", () => {
    const model = addedModel("https://relay.example.test/v1", {
      id: "some-model",
      effort: { supported_levels: ["high", "max"] },
    });

    expect(model.reasoningLevels).toEqual(["high", "max"]);
  });

  it("清单条目没有 effort 元数据时回落到内置表", () => {
    const model = addedModel(DEEPSEEK_URL, { id: "deepseek-flash" });

    expect(model.reasoningLevels).toEqual(["none", "low", "high", "max"]);
  });

  it("effort 元数据格式非法时回落到内置表", () => {
    const invalidEfforts: unknown[] = [
      { supported_levels: "low" },
      { supported_levels: [] },
      { supported_levels: [1, null] },
      { default_level: "high" },
      "low",
      null,
    ];
    for (const effort of invalidEfforts) {
      const model = addedModel(DEEPSEEK_URL, {
        id: "deepseek-flash",
        effort,
      });

      expect(model.reasoningLevels, JSON.stringify(effort)).toEqual([
        "none",
        "low",
        "high",
        "max",
      ]);
    }
  });

  it("既没有元数据也匹配不上内置表时档位为空", () => {
    const model = addedModel("https://relay.example.test/v1", {
      id: "some-model",
    });

    expect(model.reasoningLevels).toEqual([]);
  });

  it("接口默认档位只用于清单提示，不预选到模型上", () => {
    const model = addedModel(DEEPSEEK_URL, {
      id: "deepseek-flash",
      effort: { supported_levels: ["low", "high"], default_level: "high" },
    });

    expect(model.reasoningEffort).toBeUndefined();
  });
});

describe("思考强度：模型清单提示文案", () => {
  it("提示用「思考强度」并带上接口默认档位", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "deepseek-flash",
          effort: {
            supported_levels: ["low", "high", "max"],
            default_level: "high",
          },
        },
      ]),
    );

    const hint = listEntryHint(entry);

    expect(hint).toContain("可用思考强度 low / high / max，接口默认 high");
    expect(hint).not.toContain("思考档位");
    expect(hint).not.toContain("接口只返回 ID");
  });

  it("没有接口默认档位时只列可用档位，没有元数据时不提思考强度", () => {
    const [withLevels, bare] = parseModelList(
      listOf([
        { id: "glm-5.4", effort: { supported_levels: ["low", "high"] } },
        { id: "bare-model" },
      ]),
    );

    const withLevelsHint = listEntryHint(withLevels);
    expect(withLevelsHint).toContain("可用思考强度 low / high");
    expect(withLevelsHint).not.toContain("接口默认");

    expect(listEntryHint(bare)).not.toContain("思考强度");
  });

  it("提示与添加后的档位一致：内置表含 none 时补 none", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "deepseek-flash",
          effort: {
            supported_levels: ["low", "medium", "high"],
            default_level: "medium",
          },
        },
      ]),
    );

    const hint = listEntryHint(entry, DEEPSEEK_URL);

    expect(hint).toContain(
      "可用思考强度 none / low / medium / high，接口默认 medium",
    );
  });

  it("没有服务商地址时提示保持原始元数据", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "deepseek-flash",
          effort: {
            supported_levels: ["low", "medium", "high"],
            default_level: "medium",
          },
        },
      ]),
    );

    const hint = listEntryHint(entry);

    expect(hint).toContain("可用思考强度 low / medium / high，接口默认 medium");
  });

  it("内置表不含 none 的模型提示里不补 none", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "glm-5.4",
          effort: { supported_levels: ["low", "high"] },
        },
      ]),
    );

    const hint = listEntryHint(entry, GLM_URL);

    expect(hint).toContain("可用思考强度 low / high");
    expect(hint).not.toContain("none");
  });

  it("清单页用服务商地址生成每行的悬停提示", () => {
    const models = parseModelList(
      listOf([
        {
          id: "deepseek-flash",
          effort: {
            supported_levels: ["low", "medium", "high"],
            default_level: "medium",
          },
        },
      ]),
    );

    const page = buildModelPage({
      models,
      baseURL: DEEPSEEK_URL,
      known: new Set<string>(),
      selected: new Set<string>(),
      query: "",
      page: 0,
      showAdded: false,
    });

    expect(page.rows[0].hover).toContain(
      "可用思考强度 none / low / medium / high，接口默认 medium",
    );
  });
});

describe("思考强度：OpenRouter 清单元数据", () => {
  const OPENROUTER_URL = "https://openrouter.ai/api/v1";
  const STANDARD_SEVEN = [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ];

  it("档位数组按接口给的顺序与写法采用，默认档位来自 default_effort", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "openai/gpt-6.3-sol",
          supported_parameters: ["temperature", "reasoning"],
          reasoning: {
            mandatory: true,
            default_enabled: true,
            persistent: true,
            supported_efforts: ["max", "xhigh", "high", "medium", "low"],
            default_effort: "medium",
          },
        },
      ]),
    );

    expect(entry.effort).toEqual({
      levels: ["max", "xhigh", "high", "medium", "low"],
      defaultLevel: "medium",
    });
  });

  it("supported_efforts 缺失或为空等于不限档位，取 7 档标准全集", () => {
    const [mandatoryOff, emptyArray] = parseModelList(
      listOf([
        {
          id: "deepseek/deepseek-flash",
          supported_parameters: ["reasoning"],
          reasoning: { mandatory: false },
        },
        {
          id: "google/gemini-4-neon",
          supported_parameters: ["reasoning"],
          reasoning: { mandatory: false, supported_efforts: [] },
        },
      ]),
    );

    expect(mandatoryOff.effort).toEqual({ levels: STANDARD_SEVEN });
    expect(emptyArray.effort).toEqual({ levels: STANDARD_SEVEN });
  });

  it("强制推理为真时排除 none，档位不限时只剩 6 档", () => {
    const [unlimited, listed] = parseModelList(
      listOf([
        {
          id: "z-ai/glm-5.2",
          supported_parameters: ["reasoning"],
          reasoning: { mandatory: true },
        },
        {
          id: "z-ai/glm-5.3",
          supported_parameters: ["reasoning"],
          reasoning: {
            mandatory: true,
            supported_efforts: ["none", "low", "high"],
          },
        },
      ]),
    );

    expect(unlimited.effort).toEqual({
      levels: ["minimal", "low", "medium", "high", "xhigh", "max"],
    });
    expect(listed.effort).toEqual({ levels: ["low", "high"] });
  });

  it("没有 reasoning 对象或 supported_parameters 不含 reasoning 时不认 OpenRouter 元数据", () => {
    const [noObject, notSupported] = parseModelList(
      listOf([
        { id: "bare-a", supported_parameters: ["temperature"] },
        {
          id: "bare-b",
          supported_parameters: ["temperature"],
          reasoning: { mandatory: false },
        },
      ]),
    );

    expect(noObject.effort).toBeUndefined();
    expect(notSupported.effort).toBeUndefined();
  });

  it("OpenRouter 地址返回元数据时不强补 none，添加与清单提示一致", () => {
    const raw = {
      id: "deepseek/deepseek-flash",
      supported_parameters: ["reasoning"],
      reasoning: {
        mandatory: false,
        supported_efforts: ["low", "high"],
        default_effort: "high",
      },
    };
    const [entry] = parseModelList(listOf([raw]));
    const model = addedModel(OPENROUTER_URL, raw);

    expect(model.reasoningLevels).toEqual(["low", "high"]);
    expect(listEntryHint(entry, OPENROUTER_URL)).toContain(
      "可用思考强度 low / high，接口默认 high",
    );
  });
});

describe("思考强度：LiteLLM 清单元数据", () => {
  const LITELLM_URL = "https://litellm.example.test/v1";

  it("顶层 supported_reasoning_levels 与 default_reasoning_level 直接用", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "deepseek-v4-pro",
          supported_reasoning_levels: ["none", "low", "high", "max"],
          default_reasoning_level: "low",
        },
      ]),
    );

    expect(entry.effort).toEqual({
      levels: ["none", "low", "high", "max"],
      defaultLevel: "low",
    });
    expect(
      addedModel(LITELLM_URL, {
        id: "deepseek-v4-pro",
        supported_reasoning_levels: ["none", "low", "high", "max"],
        default_reasoning_level: "low",
      }).reasoningLevels,
    ).toEqual(["none", "low", "high", "max"]);
  });

  it("model_info 子对象里的推理元数据同样识别", () => {
    const [entry] = parseModelList(
      listOf([
        {
          id: "glm-5.4",
          model_info: {
            supported_reasoning_levels: ["max", "high", "low"],
            default_reasoning_level: "high",
          },
        },
      ]),
    );

    expect(entry.effort).toEqual({
      levels: ["max", "high", "low"],
      defaultLevel: "high",
    });
    expect(listEntryHint(entry, LITELLM_URL)).toContain(
      "可用思考强度 max / high / low，接口默认 high",
    );
  });

  it("supported_reasoning_levels 为空或非字符串时不认元数据", () => {
    const [empty, invalid] = parseModelList(
      listOf([
        { id: "no-levels", supported_reasoning_levels: [] },
        {
          id: "bad-levels",
          model_info: { supported_reasoning_levels: [1, null, " "] },
        },
      ]),
    );

    expect(empty.effort).toBeUndefined();
    expect(invalid.effort).toBeUndefined();
  });
});

describe("思考强度：补 none 的内置与自定义分界", () => {
  const RELAY_URL = "https://relay.example.test/v1";

  it("内置供应商官方地址命中的规则含 none 时仍补到首位", () => {
    const model = addedModel(DEEPSEEK_URL, {
      id: "deepseek-flash",
      effort: { supported_levels: ["low", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["none", "low", "high"]);
  });

  it("内置供应商地址下跨地址表命中的规则含 none 时也补", () => {
    const model = addedModel(GLM_URL, {
      id: "glm-5.2",
      effort: { supported_levels: ["low", "high"] },
    });

    expect(model.reasoningLevels).toEqual(["none", "low", "high"]);
  });

  it("自定义地址命中的内置规则含 none 也不补，严格原样采用", () => {
    for (const [id, levels] of [
      ["deepseek-flash", ["low", "high"]],
      ["glm-5.2", ["low", "high"]],
      ["gpt-6-luna", ["low", "high"]],
    ] as Array<[string, string[]]>) {
      const model = addedModel(RELAY_URL, {
        id,
        effort: { supported_levels: levels },
      });

      expect(model.reasoningLevels, id).toEqual(["low", "high"]);
    }
  });

  it("自定义地址带厂商前缀时同样不强补 none，清单提示与添加一致", () => {
    const raw = {
      id: "openai/gpt-6-luna",
      effort: { supported_levels: ["low", "high"] },
    };
    const [entry] = parseModelList(listOf([raw]));
    const model = addedModel(RELAY_URL, raw);

    expect(model.reasoningLevels).toEqual(["low", "high"]);
    expect(listEntryHint(entry, RELAY_URL)).toContain(
      "可用思考强度 low / high",
    );
    expect(listEntryHint(entry, RELAY_URL)).not.toContain("none");
  });
});

describe("思考强度：重新拉取同步已添加的模型", () => {
  const RELAY_URL = "https://relay.example.test/v1";

  function seeded(levels: string[], effort?: string, manual?: boolean) {
    const profile = createProfile({ name: "同步测试", baseURL: RELAY_URL });
    const model = createModel({ modelName: "glm-5.4", multimodal: false });
    model.reasoningLevels = levels;
    if (effort) {
      model.reasoningEffort = effort;
    }
    if (manual) {
      model.manualReasoningEffort = true;
    }
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    return { document, profile, model };
  }

  it("条目有元数据时刷新档位，原选值仍在新档位里就保留", () => {
    const { document, profile, model } = seeded(["low", "high"], "high");
    const entries = parseModelList(
      listOf([
        {
          id: "glm-5.4",
          effort: { supported_levels: ["minimal", "low", "high"] },
        },
      ]),
    );

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(true);
    expect(result.clearedEffort).toEqual([]);
    const [synced] = modelsOf(result.document, profile.id);
    expect(synced.id).toBe(model.id);
    expect(synced.reasoningLevels).toEqual(["minimal", "low", "high"]);
    expect(synced.reasoningEffort).toBe("high");
  });

  it("原选值不在新档位里时清空并回报模型，供调用方作废验证状态", () => {
    const { document, profile, model } = seeded(["low", "xhigh"], "xhigh");
    const entries = parseModelList(
      listOf([
        { id: "glm-5.4", effort: { supported_levels: ["low", "high"] } },
      ]),
    );

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(true);
    expect(result.clearedEffort).toEqual([model.id]);
    const [synced] = modelsOf(result.document, profile.id);
    expect(synced.reasoningLevels).toEqual(["low", "high"]);
    expect(synced.reasoningEffort).toBeUndefined();
  });

  it("条目没有元数据或清单里没有该模型时，已添加的模型完全不动", () => {
    const { document, profile } = seeded(["low", "xhigh"], "xhigh");
    const withoutMetadata = parseModelList(
      listOf([{ id: "glm-5.4", display_name: "被接口改过的名字" }]),
    );
    const missing = parseModelList(listOf([{ id: "glm-5.2" }]));

    for (const entries of [withoutMetadata, missing]) {
      const result = syncAddedModelReasoning(document, profile.id, entries);
      expect(result.changed).toBe(false);
      expect(result.clearedEffort).toEqual([]);
      expect(result.document).toBe(document);
    }
  });

  it("重新拉取仅返回 ID 时，手动启用的标记、7 档与选值原样保留", () => {
    const { document, profile } = seeded(
      [...STANDARD_REASONING_LEVELS],
      "xhigh",
      true,
    );
    const entries = parseModelList(listOf([{ id: "glm-5.4" }]));

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(false);
    expect(result.clearedEffort).toEqual([]);
    expect(result.document).toBe(document);
    const [kept] = modelsOf(result.document, profile.id);
    expect(kept.manualReasoningEffort).toBe(true);
    expect(kept.reasoningLevels).toEqual([...STANDARD_REASONING_LEVELS]);
    expect(kept.reasoningEffort).toBe("xhigh");
  });

  it("清单条目带推理元数据时接管手动启用的模型，并清掉手动启用标记", () => {
    const { document, profile, model } = seeded(
      [...STANDARD_REASONING_LEVELS],
      "high",
      true,
    );
    const entries = parseModelList(
      listOf([
        { id: "glm-5.4", effort: { supported_levels: ["low", "high"] } },
      ]),
    );

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(true);
    expect(result.clearedEffort).toEqual([]);
    const [synced] = modelsOf(result.document, profile.id);
    expect(synced.id).toBe(model.id);
    expect(synced.reasoningLevels).toEqual(["low", "high"]);
    expect(synced.reasoningEffort).toBe("high");
    expect(synced).not.toHaveProperty("manualReasoningEffort");
  });

  it("接管后原选值不在元数据档位里时回退未设置并回报模型", () => {
    const { document, profile, model } = seeded(
      [...STANDARD_REASONING_LEVELS],
      "xhigh",
      true,
    );
    const entries = parseModelList(
      listOf([
        { id: "glm-5.4", effort: { supported_levels: ["low", "high"] } },
      ]),
    );

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(true);
    expect(result.clearedEffort).toEqual([model.id]);
    const [synced] = modelsOf(result.document, profile.id);
    expect(synced.reasoningLevels).toEqual(["low", "high"]);
    expect(synced.reasoningEffort).toBeUndefined();
    expect(synced).not.toHaveProperty("manualReasoningEffort");
  });

  it("元数据档位与标准 7 档完全一致时也清掉手动启用标记", () => {
    const { document, profile } = seeded(
      [...STANDARD_REASONING_LEVELS],
      undefined,
      true,
    );
    const entries = parseModelList(
      listOf([
        {
          id: "glm-5.4",
          supported_parameters: ["reasoning"],
          reasoning: { mandatory: false },
        },
      ]),
    );

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(true);
    const [synced] = modelsOf(result.document, profile.id);
    expect(synced.reasoningLevels).toEqual([...STANDARD_REASONING_LEVELS]);
    expect(synced).not.toHaveProperty("manualReasoningEffort");
  });

  it("档位与选值都没变时不产生新文档", () => {
    const { document, profile } = seeded(["low", "high"], "high");
    const entries = parseModelList(
      listOf([
        { id: "glm-5.4", effort: { supported_levels: ["low", "high"] } },
      ]),
    );

    const result = syncAddedModelReasoning(document, profile.id, entries);

    expect(result.changed).toBe(false);
    expect(result.document).toBe(document);
  });

  it("内置供应商地址同步时按补 none 后的档位比较，未命中的配置不受影响", () => {
    const official = createProfile({ name: "官方", baseURL: DEEPSEEK_URL });
    const relay = createProfile({ name: "中转", baseURL: RELAY_URL });
    const officialModel = createModel({
      modelName: "deepseek-flash",
      multimodal: false,
    });
    officialModel.reasoningLevels = ["low", "high"];
    const relayModel = createModel({
      modelName: "deepseek-flash",
      multimodal: false,
    });
    relayModel.reasoningLevels = ["low", "high"];
    relayModel.reasoningEffort = "high";
    let document = emptyProfilesDocument();
    document = upsertProfile(document, official);
    document = upsertProfile(document, relay);
    document = upsertModel(document, official.id, officialModel);
    document = upsertModel(document, relay.id, relayModel);
    const entries = parseModelList(
      listOf([
        { id: "deepseek-flash", effort: { supported_levels: ["low", "high"] } },
      ]),
    );

    const result = syncAddedModelReasoning(document, official.id, entries);

    expect(result.changed).toBe(true);
    expect(modelsOf(result.document, official.id)[0].reasoningLevels).toEqual([
      "none",
      "low",
      "high",
    ]);
    expect(modelsOf(result.document, relay.id)).toEqual(
      modelsOf(document, relay.id),
    );
  });
});
