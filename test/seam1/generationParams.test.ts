import { describe, expect, it } from "vitest";
import {
  createModel,
  modelsOf,
  normalizeProfilesDocument,
  PROFILES_SCHEMA_VERSION,
  upsertModel,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  generationDraftFromParams,
  generationDraftIsDirty,
  generationParamSummary,
  generationParamsFromDraft,
} from "../../src/modules/prefs/generationParams";
import {
  answerChunk,
  DONE,
  defaultModel,
  defaultProfile,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

function answered() {
  return recordTransport(() => scriptedSSE([sseData(answerChunk("好")), DONE]));
}

describe("模型级生成参数进入请求体", () => {
  it("只有启用的项进入请求体，未启用项完全不出现", async () => {
    const recorded = answered();
    await runAsk({
      transport: recorded.transport,
      model: { ...defaultModel, generationParams: { temperature: 0.2 } },
    });

    const body = recorded.requests[0].body;
    expect(body.temperature).toBe(0.2);
    expect("max_tokens" in body).toBe(false);
    expect("top_p" in body).toBe(false);
  });

  it("公共参数里的同名键不会盖住模型自己的值，也不单独进入请求体", async () => {
    const recorded = answered();
    await runAsk({
      transport: recorded.transport,
      profile: {
        ...defaultProfile,
        extraParams: { temperature: 0.7, top_p: 0.9, top_k: 5 },
      },
      model: { ...defaultModel, generationParams: { temperature: 0.2 } },
    });

    const body = recorded.requests[0].body;
    expect(body.temperature).toBe(0.2);
    expect("top_p" in body).toBe(false);
    expect(body.top_k).toBe(5);
  });

  it("模型思考参数里的同名键排在生成参数之后", async () => {
    const recorded = answered();
    await runAsk({
      transport: recorded.transport,
      model: {
        ...defaultModel,
        generationParams: { temperature: 0.2, max_tokens: 512 },
        reasoningParams: { temperature: 0.4, reasoning_effort: "medium" },
      },
    });

    const body = recorded.requests[0].body;
    expect(body.temperature).toBe(0.4);
    expect(body.max_tokens).toBe(512);
    expect(body.reasoning_effort).toBe("medium");
  });

  it("非有限数值等同于未启用，不进请求体", async () => {
    const recorded = answered();
    await runAsk({
      transport: recorded.transport,
      model: {
        ...defaultModel,
        generationParams: { temperature: Number.NaN, top_p: 0.5 },
      },
    });

    const body = recorded.requests[0].body;
    expect("temperature" in body).toBe(false);
    expect(body.top_p).toBe(0.5);
  });
});

interface LegacyDocument {
  schemaVersion: number;
  profiles: Array<Record<string, unknown>>;
  models: Record<string, Array<Record<string, unknown>>>;
}

function legacyModel(id: string, modelName: string): Record<string, unknown> {
  return {
    id,
    modelName,
    multimodal: false,
    showReasoning: true,
    reasoningParams: {},
    isDefault: false,
  };
}

function legacyDocument(advanced: Record<string, unknown>): LegacyDocument {
  return {
    schemaVersion: 1,
    profiles: [
      {
        id: "profile-legacy",
        name: "Magpie",
        baseURL: "https://magpie/v1",
        keyCipher: "oskv1:old",
        advanced,
        extraParams: {},
      },
    ],
    models: {
      "profile-legacy": [
        { ...legacyModel("model-a", "glm-4"), isDefault: true },
        legacyModel("model-b", "glm-5"),
      ],
    },
  };
}

describe("一次性迁移：配置级生成参数复制给当时已有的模型", () => {
  it("升级老文档时每个已有模型各复制一份，配置侧不再保留 advanced", () => {
    const upgraded = normalizeProfilesDocument(
      legacyDocument({
        temperature: 0.2,
        max_tokens: 4096,
      }) as unknown as ProfilesDocument,
    );

    expect(upgraded.schemaVersion).toBe(PROFILES_SCHEMA_VERSION);
    expect(PROFILES_SCHEMA_VERSION).toBe(2);
    expect(upgraded.profiles[0]).not.toHaveProperty("advanced");
    for (const model of modelsOf(upgraded, "profile-legacy")) {
      expect(model.generationParams, model.modelName).toEqual({
        temperature: 0.2,
        max_tokens: 4096,
      });
    }
  });

  it("只复制已启用的项：占位文本与非数字不进模型", () => {
    const upgraded = normalizeProfilesDocument(
      legacyDocument({
        temperature: 0.2,
        top_p: "1",
        max_tokens: null,
      }) as unknown as ProfilesDocument,
    );

    expect(modelsOf(upgraded, "profile-legacy")[0].generationParams).toEqual({
      temperature: 0.2,
    });
  });

  it("旧值超出编辑范围也照原样复制，迁移不做二次取舍", () => {
    const upgraded = normalizeProfilesDocument(
      legacyDocument({ temperature: 3 }) as unknown as ProfilesDocument,
    );

    expect(modelsOf(upgraded, "profile-legacy")[1].generationParams).toEqual({
      temperature: 3,
    });
  });

  it("升级后新添加的模型不受旧值影响，三项都不发送", () => {
    const upgraded = normalizeProfilesDocument(
      legacyDocument({
        temperature: 0.2,
        max_tokens: 4096,
        top_p: 1,
      }) as unknown as ProfilesDocument,
    );
    const fresh = createModel({ modelName: "glm-6" });
    const next = upsertModel(upgraded, "profile-legacy", fresh);

    expect(fresh.generationParams).toBeUndefined();
    expect(
      modelsOf(next, "profile-legacy")[2].generationParams,
    ).toBeUndefined();
  });

  it("已是新版本文档时不再迁移，各模型自己的值原样保留", () => {
    const current = normalizeProfilesDocument(
      legacyDocument({ temperature: 0.2 }) as unknown as ProfilesDocument,
    );
    const edited = upsertModel(current, "profile-legacy", {
      ...modelsOf(current, "profile-legacy")[0],
      generationParams: { top_p: 0.3 },
    });
    const again = normalizeProfilesDocument(edited);

    expect(modelsOf(again, "profile-legacy")[0].generationParams).toEqual({
      top_p: 0.3,
    });
    expect(modelsOf(again, "profile-legacy")[1].generationParams).toEqual({
      temperature: 0.2,
    });
  });

  it("重复读盘是幂等的：同一个老文档读两次结果一致", () => {
    const once = normalizeProfilesDocument(
      legacyDocument({
        temperature: 0.2,
        top_p: 0.9,
      }) as unknown as ProfilesDocument,
    );
    const twice = normalizeProfilesDocument(once);

    expect(twice).toEqual(once);
  });
});

function draftOf(
  items: Partial<
    Record<"temperature" | "top_p" | "max_tokens", [boolean, string]>
  >,
) {
  const draft = generationDraftFromParams({});
  for (const [key, item] of Object.entries(items)) {
    draft[key as "temperature"] = { enabled: item[0], value: item[1] };
  }
  return draft;
}

describe("模型生成参数的数值校验与摘要", () => {
  it("摘要按启用项数量表达，未启用时说使用接口默认", () => {
    expect(generationParamSummary({})).toBe("未自定义（使用接口默认）");
    expect(generationParamSummary({ temperature: 0.2 })).toBe("已启用 1 项");
    expect(
      generationParamSummary({ temperature: 0.2, max_tokens: 4096, top_p: 1 }),
    ).toBe("已启用 3 项");
  });

  it("未启用的项不发送，启用但为空或非数字时留在对应项报错", () => {
    expect(generationParamsFromDraft(draftOf({}))).toEqual({
      params: {},
      errors: {},
    });
    expect(
      generationParamsFromDraft(
        draftOf({
          temperature: [true, "  "],
          top_p: [true, "abc"],
          max_tokens: [false, "4096"],
        }),
      ),
    ).toEqual({
      params: {},
      errors: {
        temperature: "temperature 需要 0 到 2 之间的数字",
        top_p: "top_p 需要 0 到 1 之间的数字",
      },
    });
  });

  it("范围与整数边界：temperature 0–2、top_p 0–1、max_tokens 正整数", () => {
    expect(
      generationParamsFromDraft(
        draftOf({
          temperature: [true, "0"],
          top_p: [true, "1"],
          max_tokens: [true, "1"],
        }),
      ),
    ).toEqual({
      params: { temperature: 0, top_p: 1, max_tokens: 1 },
      errors: {},
    });

    const rejected = generationParamsFromDraft(
      draftOf({
        temperature: [true, "2.5"],
        top_p: [true, "-0.1"],
        max_tokens: [true, "4096.5"],
      }),
    );
    expect(rejected.params).toEqual({});
    expect(rejected.errors).toEqual({
      temperature: "temperature 需要 0 到 2 之间的数字",
      top_p: "top_p 需要 0 到 1 之间的数字",
      max_tokens: "max_tokens 需要大于 0 的整数",
    });

    expect(
      generationParamsFromDraft(draftOf({ max_tokens: [true, "0"] })).errors,
    ).toEqual({ max_tokens: "max_tokens 需要大于 0 的整数" });
  });

  it("草稿与已保存参数一致时不脏；改值或改开关才算改动", () => {
    const saved = { temperature: 0.2, max_tokens: 4096 };
    const draft = generationDraftFromParams(saved);
    expect(draft.temperature).toEqual({ enabled: true, value: "0.2" });
    expect(draft.top_p).toEqual({ enabled: false, value: "" });
    expect(generationDraftIsDirty(draft, saved)).toBe(false);
    expect(
      generationDraftIsDirty(
        { ...draft, top_p: { enabled: false, value: "1" } },
        saved,
      ),
      "未启用项里写值不该算改动",
    ).toBe(false);
    expect(
      generationDraftIsDirty(
        { ...draft, temperature: { enabled: true, value: "0.3" } },
        saved,
      ),
    ).toBe(true);
    expect(
      generationDraftIsDirty(
        { ...draft, max_tokens: { enabled: false, value: "4096" } },
        saved,
      ),
    ).toBe(true);
  });
});
