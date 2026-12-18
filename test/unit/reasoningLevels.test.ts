import { describe, expect, it } from "vitest";
import {
  createProfile,
  emptyProfilesDocument,
  modelsOf,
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
const GLM_SEVEN_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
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

describe("思考强度：内置兜底档位", () => {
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
    expect(reasoningLevelsFor(GLM_URL, "glm-5.2")).toEqual(GLM_SEVEN_LEVELS);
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

  it("GLM Coding Plan：glm-5.4 / glm-5.3 / glm-5.3-flash 给三档，没有 flashx", () => {
    for (const modelName of ["glm-5.4", "glm-5.3", "glm-5.3-flash"]) {
      expect(reasoningLevelsFor(GLM_CODING_URL, modelName)).toEqual(
        GLM_THREE_LEVELS,
      );
    }
    expect(reasoningLevelsFor(GLM_CODING_URL, "glm-5.3-flashx")).toEqual([]);
    expect(reasoningLevelsFor(GLM_CODING_URL, "glm-5.2")).toEqual([]);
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

  it("档位表按供应商隔离：一家的模型名在另一家地址下为空", () => {
    expect(reasoningLevelsFor(MINIMAX_URL, "glm-5.2")).toEqual([]);
    expect(reasoningLevelsFor(GLM_URL, "MiniMax-M4")).toEqual([]);
    expect(reasoningLevelsFor(GLM_CODING_URL, "deepseek-flash")).toEqual([]);
    expect(reasoningLevelsFor(DEEPSEEK_URL, "MiniMax-M4")).toEqual([]);
  });

  it("未收录地址或匹配不上的模型返回空", () => {
    expect(
      reasoningLevelsFor("https://example.test/v1", "deepseek-flash"),
    ).toEqual([]);
    expect(reasoningLevelsFor(DEEPSEEK_URL, "deepseek-chat")).toEqual([]);
    expect(reasoningLevelsFor("", "deepseek-flash")).toEqual([]);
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
