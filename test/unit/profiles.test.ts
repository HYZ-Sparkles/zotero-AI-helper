import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createModel,
  createProfile,
  defaultModelOf,
  emptyProfilesDocument,
  findModel,
  insertModelAt,
  modelsOf,
  newModelId,
  newProfileId,
  normalizeProfilesDocument,
  PROFILES_SCHEMA_VERSION,
  removeModel,
  removeProfile,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type {
  GenerationParams,
  Model,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import type { QuestionTurn } from "../../src/modules/conversation/schema";
import {
  fallbackProfileId,
  resolveModel,
} from "../../src/modules/profiles/resolve";
import {
  decryptKey,
  encryptKey,
  isEncryptedKey,
} from "../../src/modules/profiles/secrets";
import { modelMenuGroups } from "../../src/modules/ui/modelMenu";
import {
  describeKeyDecryptFailure,
  logKeyDecryptFailure,
  redact,
} from "../../src/modules/pipeline/errors";
import { buildRequestBody } from "../../src/modules/pipeline/requestBuilder";
import { STANDARD_REASONING_LEVELS } from "../../src/modules/prefs/reasoningLevels";
import { installHostStorage } from "../../src/modules/storage/hostStorage";
import { writeJSONFileAtomic } from "../../src/modules/storage/file";
import { profilesPath, readProfiles } from "../../src/modules/profiles/store";
import { createMemoryHostStorage } from "./hostStorage";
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

const TEST_KEY = "sk-live-{{SECRET_e74f21c9}}";

function questionTurn(text: string): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text,
    createdAt: 1,
    material: { imageHashes: [], carryFullText: false },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
  };
}

function okTransport() {
  return recordTransport(() => scriptedSSE([sseData(answerChunk("好")), DONE]));
}

function twoProfiles(): {
  document: ProfilesDocument;
  magpie: string;
  kimi: string;
  glm4: Model;
  glm5: Model;
} {
  let document = emptyProfilesDocument();
  const magpie = createProfile({
    name: "Magpie",
    baseURL: "https://magpie/v1",
  });
  const kimi = createProfile({ name: "Kimi", baseURL: "https://kimi/v1" });
  document = upsertProfile(document, magpie);
  document = upsertProfile(document, kimi);
  const glm4 = createModel({ modelName: "glm-4" });
  const glm5 = createModel({ modelName: "glm-5", displayName: "GLM-5.4" });
  document = upsertModel(document, magpie.id, glm4);
  document = upsertModel(document, magpie.id, glm5);
  document = upsertModel(
    document,
    kimi.id,
    createModel({ modelName: "kimi-k2" }),
  );
  document = upsertModel(
    document,
    kimi.id,
    createModel({ modelName: "kimi-k3" }),
  );
  return { document, magpie: magpie.id, kimi: kimi.id, glm4, glm5 };
}

afterEach(() => {
  installHostStorage(null);
  vi.unstubAllGlobals();
});

describe("S1-1 参数合并顺序", () => {
  it("请求体由模型生成参数、思考强度与核心字段组成", () => {
    const body = buildRequestBody({
      model: {
        ...defaultModel,
        generationParams: { temperature: 0.1, max_tokens: 512, top_p: 0.5 },
        reasoningEffort: "medium",
      },
      system: "固定指令",
      priorTurns: [],
      question: questionTurn("问题"),
    });

    expect(body).toEqual({
      temperature: 0.1,
      max_tokens: 512,
      top_p: 0.5,
      reasoning_effort: "medium",
      model: "test-model",
      messages: [
        { role: "system", content: "固定指令" },
        { role: "user", content: "问题" },
      ],
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("生成参数与思考强度为空时完全不发送", async () => {
    const recorded = okTransport();
    await runAsk({ transport: recorded.transport });

    expect(Object.keys(recorded.requests[0].body).sort()).toEqual([
      "messages",
      "model",
      "stream",
      "stream_options",
    ]);
  });

  it("非对象的参数字段被忽略，不展开成垃圾键", async () => {
    const recorded = okTransport();
    await runAsk({
      transport: recorded.transport,
      model: {
        ...defaultModel,
        generationParams: "oops" as unknown as GenerationParams,
        reasoningEffort: ["oops"] as unknown as string,
      },
    });

    expect(Object.keys(recorded.requests[0].body).sort()).toEqual([
      "messages",
      "model",
      "stream",
      "stream_options",
    ]);
  });

  it("旧配置文档残留的 extraParams 读盘被忽略，不进入请求体", async () => {
    installHostStorage(createMemoryHostStorage());
    await writeJSONFileAtomic(profilesPath(), {
      schemaVersion: PROFILES_SCHEMA_VERSION,
      profiles: [
        {
          id: "profile-legacy",
          name: "旧配置",
          baseURL: "https://example.test/v1",
          keyCipher: "oskv1:placeholder",
          extraParams: { top_k: 5 },
        },
      ],
      models: {},
    });

    const document = await readProfiles();
    const profile = document.profiles[0];
    expect(profile, "旧版本文档被丢弃").toBeDefined();
    expect(profile).not.toHaveProperty("extraParams");

    const recorded = okTransport();
    await runAsk({ profile, transport: recorded.transport });

    const body = recorded.requests[0].body;
    expect(body).not.toHaveProperty("top_k");
    expect(Object.keys(body).sort()).toEqual([
      "messages",
      "model",
      "stream",
      "stream_options",
    ]);
  });
});

describe("S2-7.1 / 7.3 配置与模型 CRUD", () => {
  it("稳定 id 每次新建都不同，创建后不复用", () => {
    const first = newProfileId();
    const second = newProfileId();
    expect(first).not.toBe(second);
    expect(first.startsWith("profile-")).toBe(true);
    expect(newModelId()).not.toBe(newModelId());
  });

  it("新增配置与模型后每组恰有一个默认模型", () => {
    const { document, magpie, glm4 } = twoProfiles();

    expect(modelsOf(document, magpie)).toHaveLength(2);
    expect(
      modelsOf(document, magpie).filter((model) => model.isDefault),
    ).toEqual([expect.objectContaining({ id: glm4.id })]);
    expect(defaultModelOf(document, magpie)?.id).toBe(glm4.id);
  });

  it("改配置名、显示名与模型名不影响已有 id 引用", () => {
    const { document, magpie, glm5 } = twoProfiles();
    const profile = document.profiles.find((item) => item.id === magpie)!;

    let next = upsertProfile(document, { ...profile, name: "Magpie 改名" });
    next = upsertModel(next, magpie, {
      ...glm5,
      modelName: "glm-5.4-air",
      displayName: "GLM-5.4 Air",
    });

    expect(findModel(next, magpie, glm5.id)?.modelName).toBe("glm-5.4-air");
    expect(resolveModel(next, magpie, glm5.id)?.model.id).toBe(glm5.id);
    expect(resolveModel(next, magpie, glm5.id)?.profile.name).toBe(
      "Magpie 改名",
    );
  });

  it("删除默认模型后由第一个模型补位", () => {
    const { document, magpie, kimi } = twoProfiles();
    const kimiModels = modelsOf(document, kimi);
    expect(kimiModels.filter((model) => model.isDefault)).toHaveLength(1);

    const withoutFirst = removeModel(document, kimi, kimiModels[0].id);
    expect(modelsOf(withoutFirst, kimi)).toHaveLength(1);
    expect(modelsOf(withoutFirst, kimi)[0].isDefault).toBe(true);
    expect(defaultModelOf(withoutFirst, kimi)?.id).toBe(kimiModels[1].id);
    expect(modelsOf(withoutFirst, magpie)).toHaveLength(2);
  });

  it("撤销移除按原位置放回模型，恢复的默认由调用方指定", () => {
    const { document, magpie, glm4, glm5 } = twoProfiles();
    const middle = createModel({ modelName: "glm-4.5" });
    const withMiddle = upsertModel(document, magpie, middle);
    expect(modelsOf(withMiddle, magpie).map((model) => model.id)).toEqual([
      glm4.id,
      glm5.id,
      middle.id,
    ]);

    const removed = removeModel(withMiddle, magpie, glm4.id);
    const restored = insertModelAt(removed, magpie, glm4, 0);

    expect(modelsOf(restored, magpie).map((model) => model.id)).toEqual([
      glm4.id,
      glm5.id,
      middle.id,
    ]);
    expect(
      modelsOf(restored, magpie).filter((model) => model.isDefault),
    ).toEqual(modelsOf(removed, magpie).filter((model) => model.isDefault));
    expect(
      modelsOf(setDefaultModel(restored, magpie, glm4.id), magpie)
        .filter((model) => model.isDefault)
        .map((model) => model.id),
    ).toEqual([glm4.id]);
  });

  it("撤销移除时越界索引夹到末尾，重复 id 不重复插入", () => {
    const { document, magpie, glm4 } = twoProfiles();
    const removed = removeModel(document, magpie, glm4.id);
    const restored = insertModelAt(removed, magpie, glm4, 99);
    expect(modelsOf(restored, magpie).map((model) => model.id)).toEqual([
      modelsOf(removed, magpie)[0].id,
      glm4.id,
    ]);
    expect(insertModelAt(restored, magpie, glm4, 0)).toBe(restored);
  });

  it("设为默认只保留一个默认模型", () => {
    const { document, magpie, glm5 } = twoProfiles();
    const next = setDefaultModel(document, magpie, glm5.id);

    expect(
      modelsOf(next, magpie)
        .filter((model) => model.isDefault)
        .map((model) => model.id),
    ).toEqual([glm5.id]);
  });

  it("删除配置后其模型一并移除", () => {
    const { document, magpie, kimi } = twoProfiles();
    const next = removeProfile(document, magpie);

    expect(next.profiles.map((profile) => profile.id)).toEqual([kimi]);
    expect(modelsOf(next, magpie)).toEqual([]);
    expect(modelsOf(next, kimi)).toHaveLength(2);
  });
});

describe("S2-7.1 模型字段与配置版本", () => {
  it("新建模型不预填思考强度与档位", () => {
    const model = createModel({ modelName: "any" });
    expect(model.reasoningLevels).toEqual([]);
    expect(model).not.toHaveProperty("reasoningEffort");
    expect(model).not.toHaveProperty("reasoningParams");
    expect(model.showReasoning).toBe(true);
    expect(createProfile({ name: "任意" })).not.toHaveProperty("extraParams");
  });

  it("新建配置与新建模型都不预填生成参数：默认三项都不发送", () => {
    expect(createProfile({ name: "任意" })).not.toHaveProperty("advanced");
    expect(createModel({ modelName: "任意" }).generationParams).toBeUndefined();
  });

  it("读盘保留思考强度与只读档位，忽略非法类型", () => {
    const normalized = normalizeProfilesDocument({
      schemaVersion: PROFILES_SCHEMA_VERSION,
      profiles: [defaultProfile],
      models: {
        [defaultProfile.id]: [
          {
            ...defaultModel,
            reasoningEffort: "high",
            reasoningLevels: ["none", "low", "high", "max"],
          },
          {
            ...defaultModel,
            id: "model-bad",
            reasoningEffort: 1 as unknown as string,
            reasoningLevels: ["low", 2, ""] as unknown as string[],
          },
          {
            ...defaultModel,
            id: "model-outside",
            reasoningEffort: "max",
            reasoningLevels: ["low", "high"],
          },
        ],
      },
    });

    const [kept, cleaned, outside] = modelsOf(normalized, defaultProfile.id);
    expect(kept.reasoningEffort).toBe("high");
    expect(kept.reasoningLevels).toEqual(["none", "low", "high", "max"]);
    expect(cleaned).not.toHaveProperty("reasoningEffort");
    expect(cleaned.reasoningLevels).toEqual(["low"]);
    expect(outside).not.toHaveProperty("reasoningEffort");
    expect(outside.reasoningLevels).toEqual(["low", "high"]);
  });

  it("读盘保留手动启用标记，并把档位强制为标准 7 档", () => {
    const normalized = normalizeProfilesDocument({
      schemaVersion: PROFILES_SCHEMA_VERSION,
      profiles: [defaultProfile],
      models: {
        [defaultProfile.id]: [
          {
            ...defaultModel,
            manualReasoningEffort: true,
            reasoningEffort: "xhigh",
            reasoningLevels: ["low", "high"],
          },
          {
            ...defaultModel,
            id: "model-reordered",
            manualReasoningEffort: true,
            reasoningLevels: [
              "max",
              "xhigh",
              "high",
              "medium",
              "low",
              "minimal",
              "none",
            ],
          },
          {
            ...defaultModel,
            id: "model-no-levels",
            manualReasoningEffort: true,
          },
        ],
      },
    });

    const [stale, reordered, noLevels] = modelsOf(
      normalized,
      defaultProfile.id,
    );
    expect(stale.manualReasoningEffort).toBe(true);
    expect(stale.reasoningLevels).toEqual(STANDARD_REASONING_LEVELS);
    expect(stale.reasoningEffort).toBe("xhigh");
    expect(reordered.reasoningLevels).toEqual(STANDARD_REASONING_LEVELS);
    expect(noLevels.manualReasoningEffort).toBe(true);
    expect(noLevels.reasoningLevels).toEqual(STANDARD_REASONING_LEVELS);
    expect(noLevels).not.toHaveProperty("reasoningEffort");
  });

  it("手动启用的模型选了标准档位之外的强度时被清掉，标记仍保留", () => {
    const normalized = normalizeProfilesDocument({
      schemaVersion: PROFILES_SCHEMA_VERSION,
      profiles: [defaultProfile],
      models: {
        [defaultProfile.id]: [
          {
            ...defaultModel,
            manualReasoningEffort: true,
            reasoningEffort: "ultra",
          },
        ],
      },
    });

    const [model] = modelsOf(normalized, defaultProfile.id);
    expect(model).not.toHaveProperty("reasoningEffort");
    expect(model.manualReasoningEffort).toBe(true);
  });

  it("手动启用标记不为 true 时档位与选值照旧清洗，也不写回标记", () => {
    const normalized = normalizeProfilesDocument({
      schemaVersion: PROFILES_SCHEMA_VERSION,
      profiles: [defaultProfile],
      models: {
        [defaultProfile.id]: [
          {
            ...defaultModel,
            manualReasoningEffort: false,
            reasoningEffort: "high",
            reasoningLevels: ["low", "high"],
          },
          {
            ...defaultModel,
            id: "model-absent",
            reasoningEffort: "high",
            reasoningLevels: ["low", "high"],
          },
        ],
      },
    });

    const [off, absent] = modelsOf(normalized, defaultProfile.id);
    expect(off.reasoningLevels).toEqual(["low", "high"]);
    expect(off.reasoningEffort).toBe("high");
    expect(off).not.toHaveProperty("manualReasoningEffort");
    expect(absent.reasoningLevels).toEqual(["low", "high"]);
    expect(absent).not.toHaveProperty("manualReasoningEffort");
  });

  it("配置 schema 版本为 3", () => {
    expect(PROFILES_SCHEMA_VERSION).toBe(3);
  });
});

describe("S2-7.6 配置回退", () => {
  it("记住的配置失效时回退到全局上次使用配置", () => {
    const { document, magpie, kimi } = twoProfiles();
    expect(
      resolveModel(document, "profile-deleted", undefined, kimi)?.profile.id,
    ).toBe(kimi);
    expect(fallbackProfileId(document, kimi)).toBe(kimi);
    expect(fallbackProfileId(document, "profile-deleted")).toBe(magpie);
  });

  it("全局上次使用配置也失效时回退到第一个有效配置", () => {
    const { document, magpie } = twoProfiles();
    expect(resolveModel(document, "gone", "gone", "gone")?.profile.id).toBe(
      magpie,
    );
  });

  it("记住的模型失效时回退到该配置的默认模型", () => {
    const { document, magpie, glm4 } = twoProfiles();
    expect(resolveModel(document, magpie, "model-gone")?.model.id).toBe(
      glm4.id,
    );
  });

  it("没有任何配置时返回空，供界面显示偏好设置引导", () => {
    expect(resolveModel(emptyProfilesDocument())).toBeNull();
    expect(fallbackProfileId(emptyProfilesDocument(), "")).toBe("");
  });
});

describe("S2-5.3 密钥保护", () => {
  it("加密成功时写入 oskv1: 版本前缀密文", async () => {
    vi.stubGlobal("Zotero", {
      OSKeyStore: {
        encrypt: async () => "ZmFrZS1jaXBoZXItMDAy",
        decrypt: async () => TEST_KEY,
      },
    });

    const result = await encryptKey(TEST_KEY);
    expect(result.encrypted).toBe(true);
    expect(isEncryptedKey(result.keyCipher)).toBe(true);
    expect(result.keyCipher.startsWith("oskv1:")).toBe(true);
    expect(result.keyCipher).not.toContain(TEST_KEY);
    expect(await decryptKey(result.keyCipher)).toBe(TEST_KEY);
  });

  it("系统密钥库不可用时明文降级并明确标记", async () => {
    vi.stubGlobal("Zotero", {
      OSKeyStore: {
        encrypt: async () => {
          throw new Error("no keyring");
        },
        decrypt: async () => {
          throw new Error("no keyring");
        },
      },
    });

    const result = await encryptKey(TEST_KEY);
    expect(result.encrypted).toBe(false);
    expect(isEncryptedKey(result.keyCipher)).toBe(false);
    expect(result.keyCipher).toBe(TEST_KEY);
    expect(await decryptKey(result.keyCipher)).toBe(TEST_KEY);
  });

  it("解密失败给出的可读提示不含明文或完整密文", async () => {
    const cipher = "oskv1:ZmFrZS1jaXBoZXItMDAx";
    vi.stubGlobal("Zotero", {
      OSKeyStore: {
        encrypt: async () => "ZmFrZS1jaXBoZXItMDAy",
        decrypt: async () => {
          throw new Error(`failed to decrypt ${cipher} for ${TEST_KEY}`);
        },
      },
    });

    let described: { summary: string; detail: string } | null = null;
    try {
      await decryptKey(cipher);
    } catch (error) {
      described = describeKeyDecryptFailure(error);
    }

    expect(described?.summary).toContain("重新输入");
    expect(JSON.stringify(described)).not.toContain(cipher);
    expect(JSON.stringify(described)).not.toContain(TEST_KEY);
    expect(JSON.stringify(described)).not.toContain("ZmFrZS1jaXBoZXItMDAx");
  });

  it("解密失败的日志里没有明文密钥与完整密文", () => {
    const cipher = "oskv1:ZmFrZS1jaXBoZXItMDAz";
    const logged: string[] = [];
    vi.stubGlobal("Zotero", {
      debug: (message: string) => logged.push(message),
      OSKeyStore: {
        encrypt: async () => "ZmFrZS1jaXBoZXItMDAz",
        decrypt: async () => {
          throw new Error(`${cipher} ${TEST_KEY}`);
        },
      },
    });

    return decryptKey(cipher)
      .then(() => {
        throw new Error("解密不应成功");
      })
      .catch((error) => {
        logKeyDecryptFailure(error);
        const output = logged.join("|");
        expect(output).not.toContain(TEST_KEY);
        expect(output).not.toContain("ZmFrZS1jaXBoZXItMDAz");
      });
  });

  it("日志脱敏同时抹掉明文密钥与完整密文", () => {
    const text = `Authorization: Bearer ${TEST_KEY} | cipher ${"oskv1:ZmFrZS1jaXBoZXItMDAx"}`;
    const redacted = redact(text, [TEST_KEY]);

    expect(redacted).not.toContain(TEST_KEY);
    expect(redacted).not.toContain("ZmFrZS1jaXBoZXItMDAx");
    expect(redacted).toContain("***");
  });
});

describe("模型选择分组", () => {
  it("按配置分组，用显示名标识当前项", () => {
    const { document, magpie, glm5 } = twoProfiles();
    const groups = modelMenuGroups(document, {
      profileId: magpie,
      modelId: glm5.id,
    });

    expect(groups.map((group) => group.profileName)).toEqual([
      "Magpie",
      "Kimi",
    ]);
    expect(groups[0].models.map((model) => model.label)).toEqual([
      "glm-4",
      "GLM-5.4",
    ]);
    expect(
      groups[0].models.filter((model) => model.current).map((m) => m.modelId),
    ).toEqual([glm5.id]);
    expect(groups[1].models[0].current).toBe(false);
  });

  it("没有配置时没有分组：空态引导改由侧边栏按钮直接给配置入口", () => {
    expect(modelMenuGroups(emptyProfilesDocument(), {})).toEqual([]);
  });
});
