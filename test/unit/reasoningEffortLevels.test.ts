import { describe, expect, it } from "vitest";
import {
  buildModelPage,
  listEntryHint,
} from "../../src/modules/prefs/modelList";
import {
  addFromModelList,
  parseModelList,
} from "../../src/modules/prefs/modelTest";
import {
  createProfile,
  emptyProfilesDocument,
  upsertProfile,
} from "../../src/modules/profiles/schema";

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
