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
