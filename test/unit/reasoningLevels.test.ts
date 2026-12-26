import { describe, expect, it } from "vitest";
import {
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  STANDARD_REASONING_LEVELS,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  addFromModelList,
  parseModelList,
} from "../../src/modules/prefs/modelTest";
import { reasoningLevelsFor } from "../../src/modules/prefs/reasoningLevels";

const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const DEEPSEEK_LEVELS = ["none", "low", "high", "max"];
const GLM_URL = "https://open.bigmodel.cn/api/paas/v4";
const GLM_CODING_URL = "https://open.bigmodel.cn/api/coding/paas/v4";
const MINIMAX_URL = "https://api.minimaxi.com/v1";
const MINIMAX_ALIAS_URL = "https://api.minimax.cn/v1";
const GLM_THREE_LEVELS = ["max", "high", "low"];
const MINIMAX_FIVE_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const MINIMAX_DEEPSEEK_LEVELS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "none",
];

describe("思考强度：内置表回退", () => {
  it("DeepSeek 在供模型按模型名给出四档", () => {
    expect(reasoningLevelsFor(DEEPSEEK_URL, "deepseek-flash")).toEqual(
      DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(DEEPSEEK_URL, "deepseek-v4-pro")).toEqual(
      DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(`${DEEPSEEK_URL}/`, "deepseek-flash")).toEqual(
      DEEPSEEK_LEVELS,
    );
  });

  it("GLM 标准 API：glm-5.2 给七档，5.3 / 5.4 系列给三档，flashx-legal 不进表", () => {
    expect(reasoningLevelsFor(GLM_URL, "glm-5.2")).toEqual(
      STANDARD_REASONING_LEVELS,
    );
    for (const modelName of [
      "glm-5.3",
      "glm-5.3-flash",
      "glm-5.3-flashx",
      "glm-5.4",
    ]) {
      expect(reasoningLevelsFor(GLM_URL, modelName)).toEqual(GLM_THREE_LEVELS);
    }
    expect(reasoningLevelsFor(GLM_URL, "GLM-5.4")).toEqual(GLM_THREE_LEVELS);
    expect(reasoningLevelsFor(GLM_URL, "glm-5.3-flashx-legal")).toEqual([]);
    expect(reasoningLevelsFor(GLM_URL, "glm-5.1")).toEqual([]);
  });

  it("GLM Coding Plan：glm-5.4 / glm-5.3 / glm-5.3-flash 给三档", () => {
    for (const modelName of ["glm-5.4", "glm-5.3", "glm-5.3-flash"]) {
      expect(reasoningLevelsFor(GLM_CODING_URL, modelName)).toEqual(
        GLM_THREE_LEVELS,
      );
    }
    expect(reasoningLevelsFor(GLM_CODING_URL, "glm-5.1")).toEqual([]);
  });

  it("MiniMax：M4 与 M3.1-Flash 给五档，M3 只有 none，DeepSeek-Flash 六档", () => {
    for (const modelName of [
      "MiniMax-M4",
      "MiniMax-M4-Highspeed",
      "MiniMax-M3.1-Flash",
    ]) {
      expect(reasoningLevelsFor(MINIMAX_URL, modelName)).toEqual(
        MINIMAX_FIVE_LEVELS,
      );
    }
    expect(reasoningLevelsFor(MINIMAX_URL, "minimax-m4")).toEqual(
      MINIMAX_FIVE_LEVELS,
    );
    expect(reasoningLevelsFor(MINIMAX_URL, "MiniMax-M3")).toEqual(["none"]);
    expect(reasoningLevelsFor(MINIMAX_URL, "DeepSeek-Flash")).toEqual(
      MINIMAX_DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(MINIMAX_URL, "MiniMax-M3.1")).toEqual([]);
  });

  it("MiniMax 的国内地址当同一供应商的别名，给出同样的档位", () => {
    expect(reasoningLevelsFor(MINIMAX_ALIAS_URL, "MiniMax-M4")).toEqual(
      MINIMAX_FIVE_LEVELS,
    );
    expect(reasoningLevelsFor(MINIMAX_ALIAS_URL, "MiniMax-M3")).toEqual([
      "none",
    ]);
    expect(reasoningLevelsFor(MINIMAX_ALIAS_URL, "DeepSeek-Flash")).toEqual(
      MINIMAX_DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(`${MINIMAX_ALIAS_URL}/`, "MiniMax-M4")).toEqual(
      MINIMAX_FIVE_LEVELS,
    );
  });

  it("官方地址仍走地址桶，自定义地址按模型名匹配", () => {
    expect(reasoningLevelsFor(MINIMAX_URL, "deepseek-flash")).toEqual(
      MINIMAX_DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(MINIMAX_URL, "gpt-6-astra")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(reasoningLevelsFor(GLM_CODING_URL, "glm-5.2")).toEqual(
      STANDARD_REASONING_LEVELS,
    );
    expect(
      reasoningLevelsFor("https://relay.example.test/v1", "MiniMax-M4"),
    ).toEqual(MINIMAX_FIVE_LEVELS);
    expect(
      reasoningLevelsFor("https://relay.example.test/v1", "deepseek-flash"),
    ).toEqual(DEEPSEEK_LEVELS);
  });

  it("跨地址匹配不收录 Claude 与过时旧代模型", () => {
    for (const modelName of [
      "claude-sonnet-4-5",
      "claude-opus-4-1",
      "gpt-5.4",
      "gpt-5",
      "o1",
      "o3",
      "o4-mini",
      "gemini-3-pro",
      "gemini-2.5-flash",
      "gpt-6.3-astra-mini",
      "gemini-4-unknown",
    ]) {
      expect(
        reasoningLevelsFor("https://relay.example.test/v1", modelName),
        modelName,
      ).toEqual([]);
    }
  });

  it("未收录地址或匹配不上的模型返回空", () => {
    expect(
      reasoningLevelsFor("https://example.test/v1", "deepseek-chat"),
    ).toEqual([]);
    expect(reasoningLevelsFor(DEEPSEEK_URL, "deepseek-chat")).toEqual([]);
    expect(reasoningLevelsFor("", "deepseek-chat")).toEqual([]);
  });

  it("添加模型时把档位算好存到模型上，匹配不上为空", () => {
    const profile = createProfile({ name: "DeepSeek", baseURL: DEEPSEEK_URL });
    const document = upsertProfile(emptyProfilesDocument(), profile);
    const outcome = addFromModelList(
      document,
      profile.id,
      parseModelList({
        data: [
          { id: "deepseek-flash" },
          { id: "deepseek-v4-pro" },
          { id: "deepseek-chat" },
        ],
      }),
    );

    const models = modelsOf(outcome.document, profile.id);
    expect(
      models.map((model) => [model.modelName, model.reasoningLevels]),
    ).toEqual([
      ["deepseek-flash", DEEPSEEK_LEVELS],
      ["deepseek-v4-pro", DEEPSEEK_LEVELS],
      ["deepseek-chat", []],
    ]);
    expect(models.every((model) => model.reasoningEffort === undefined)).toBe(
      true,
    );
  });
});

describe("思考强度：跨地址按模型名匹配", () => {
  const RELAY_URL = "https://relay.example.test/v1";
  const GPT6_ASTRA = ["low", "medium", "high", "xhigh"];
  const GPT6_SOL = ["low", "medium", "high", "xhigh", "max"];
  const GPT6_FULL = ["none", "low", "medium", "high", "xhigh", "max"];
  const GEMINI_CARBON = ["low", "medium", "high"];
  const GEMINI_FOUR_LEVELS = ["low", "medium", "high", "xhigh"];
  const GEMINI_HELIUM = ["minimal", "low", "medium", "high", "xhigh"];

  it("自定义地址下 DeepSeek、智谱 GLM 与 MiniMax 现役模型按名字给出档位", () => {
    expect(reasoningLevelsFor(RELAY_URL, "deepseek-flash")).toEqual(
      DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(RELAY_URL, "deepseek-v4-pro")).toEqual(
      DEEPSEEK_LEVELS,
    );
    expect(reasoningLevelsFor(RELAY_URL, "glm-5.2")).toEqual(
      STANDARD_REASONING_LEVELS,
    );
    for (const modelName of [
      "glm-5.3",
      "glm-5.3-flash",
      "glm-5.3-flashx",
      "glm-5.4",
    ]) {
      expect(reasoningLevelsFor(RELAY_URL, modelName), modelName).toEqual(
        GLM_THREE_LEVELS,
      );
    }
    for (const modelName of [
      "minimax-m4",
      "minimax-m4-highspeed",
      "minimax-m3.1-flash",
    ]) {
      expect(reasoningLevelsFor(RELAY_URL, modelName), modelName).toEqual(
        MINIMAX_FIVE_LEVELS,
      );
    }
    expect(reasoningLevelsFor(RELAY_URL, "minimax-m3")).toEqual(["none"]);
  });

  it("OpenAI GPT-6 系列：astra / sol / terra / luna 各自档位，版本号可带", () => {
    for (const modelName of [
      "gpt-6-astra",
      "gpt-6.3-astra",
      "GPT-6.12-Astra",
    ]) {
      expect(reasoningLevelsFor(RELAY_URL, modelName), modelName).toEqual(
        GPT6_ASTRA,
      );
    }
    expect(reasoningLevelsFor(RELAY_URL, "gpt-6-sol")).toEqual(GPT6_SOL);
    expect(reasoningLevelsFor(RELAY_URL, "gpt-6.2-sol")).toEqual(GPT6_SOL);
    expect(reasoningLevelsFor(RELAY_URL, "gpt-6-terra")).toEqual(GPT6_FULL);
    expect(reasoningLevelsFor(RELAY_URL, "gpt-6.4-terra")).toEqual(GPT6_FULL);
    expect(reasoningLevelsFor(RELAY_URL, "gpt-6-luna")).toEqual(GPT6_FULL);
    expect(reasoningLevelsFor(RELAY_URL, "gpt-6.1-luna")).toEqual(GPT6_FULL);
  });

  it("Gemini 4 系列与 gemini-helium 各自档位，全系不含 none", () => {
    expect(reasoningLevelsFor(RELAY_URL, "gemini-4-carbon")).toEqual(
      GEMINI_CARBON,
    );
    expect(reasoningLevelsFor(RELAY_URL, "gemini-4.2-carbon")).toEqual(
      GEMINI_CARBON,
    );
    for (const modelName of [
      "gemini-4-neon",
      "gemini-4.1-neon",
      "gemini-4-hydrogen",
      "gemini-4.3-hydrogen",
    ]) {
      expect(reasoningLevelsFor(RELAY_URL, modelName), modelName).toEqual(
        GEMINI_FOUR_LEVELS,
      );
    }
    expect(reasoningLevelsFor(RELAY_URL, "gemini-helium")).toEqual(
      GEMINI_HELIUM,
    );
  });

  it("厂商前缀与日期、预览、最新后缀归一后再匹配", () => {
    const deepseekSuffixed = [
      "deepseek/deepseek-flash",
      "deepseek/deepseek-v4-pro",
      "deepseek-flash-preview",
      "deepseek-flash-latest",
      "DeepSeek-Flash-PREVIEW",
      "deepseek-flash-20261201",
      "deepseek-flash-2026-12-01",
      "deepseek-flash-20261201-latest",
    ];
    for (const modelName of deepseekSuffixed) {
      expect(reasoningLevelsFor(RELAY_URL, modelName), modelName).toEqual(
        DEEPSEEK_LEVELS,
      );
    }
    expect(
      reasoningLevelsFor(RELAY_URL, "openai/gpt-6.3-astra-20261211"),
    ).toEqual(GPT6_ASTRA);
    expect(
      reasoningLevelsFor(RELAY_URL, "google/gemini-4-neon-preview"),
    ).toEqual(GEMINI_FOUR_LEVELS);
    expect(reasoningLevelsFor(RELAY_URL, "z-ai/glm-5.4-2026-12-01")).toEqual(
      GLM_THREE_LEVELS,
    );
  });

  it("MiniMax 的厂商前缀与日期、预览后缀归一后同样匹配", () => {
    expect(
      reasoningLevelsFor(
        RELAY_URL,
        "minimaxi/minimax-m4-highspeed-20261201-preview",
      ),
    ).toEqual(MINIMAX_FIVE_LEVELS);
    expect(
      reasoningLevelsFor(RELAY_URL, "minimax/minimax-m4-2026-12-01"),
    ).toEqual(MINIMAX_FIVE_LEVELS);
  });

  it("四位数字尾段不当日期剥离：不误配成同前缀的收录模型", () => {
    expect(reasoningLevelsFor(RELAY_URL, "minimax-m3-1000")).toEqual([]);
    expect(reasoningLevelsFor(RELAY_URL, "deepseek-flash-1214")).toEqual([]);
    expect(
      reasoningLevelsFor(
        RELAY_URL,
        "openrouter/deepseek/deepseek-flash-1214-preview",
      ),
    ).toEqual([]);
  });
});
