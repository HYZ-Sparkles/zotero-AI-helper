import { describe, expect, it } from "vitest";
import { createModel } from "../../src/modules/profiles/schema";
import {
  generationEditFromParams,
  generationEditIsDirty,
  generationParamSummary,
  generationParamsFromEdit,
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

describe("S1-1 模型级生成参数进入请求体", () => {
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

  it("模型思考强度排在生成参数之后，只写 reasoning_effort", async () => {
    const recorded = answered();
    await runAsk({
      transport: recorded.transport,
      model: {
        ...defaultModel,
        generationParams: { temperature: 0.2, max_tokens: 512 },
        reasoningEffort: "medium",
      },
    });

    const body = recorded.requests[0].body;
    expect(body.temperature).toBe(0.2);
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

function editOf(
  items: Partial<
    Record<"temperature" | "top_p" | "max_tokens", [boolean, string]>
  >,
) {
  const edit = generationEditFromParams({});
  for (const [key, item] of Object.entries(items)) {
    edit[key as "temperature"] = { enabled: item[0], value: item[1] };
  }
  return edit;
}

describe("S2-7.1 模型生成参数的数值校验与摘要", () => {
  it("摘要按启用项数量表达，未启用时说使用接口默认", () => {
    expect(generationParamSummary({})).toBe("未自定义（使用接口默认）");
    expect(generationParamSummary({ temperature: 0.2 })).toBe("已启用 1 项");
    expect(
      generationParamSummary({ temperature: 0.2, max_tokens: 4096, top_p: 1 }),
    ).toBe("已启用 3 项");
  });

  it("未启用的项不发送，启用但为空或非数字时留在对应项报错", () => {
    expect(generationParamsFromEdit(editOf({}))).toEqual({
      params: {},
      errors: {},
    });
    expect(
      generationParamsFromEdit(
        editOf({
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
      generationParamsFromEdit(
        editOf({
          temperature: [true, "0"],
          top_p: [true, "1"],
          max_tokens: [true, "1"],
        }),
      ),
    ).toEqual({
      params: { temperature: 0, top_p: 1, max_tokens: 1 },
      errors: {},
    });

    const rejected = generationParamsFromEdit(
      editOf({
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
      generationParamsFromEdit(editOf({ max_tokens: [true, "0"] })).errors,
    ).toEqual({ max_tokens: "max_tokens 需要大于 0 的整数" });
  });

  it("未保存修改与已保存参数一致时不脏；改值或改开关才算改动", () => {
    const saved = { temperature: 0.2, max_tokens: 4096 };
    const edit = generationEditFromParams(saved);
    expect(edit.temperature).toEqual({ enabled: true, value: "0.2" });
    expect(edit.top_p).toEqual({ enabled: false, value: "" });
    expect(generationEditIsDirty(edit, saved)).toBe(false);
    expect(
      generationEditIsDirty(
        { ...edit, top_p: { enabled: false, value: "1" } },
        saved,
      ),
      "未启用项里写值不该算改动",
    ).toBe(false);
    expect(
      generationEditIsDirty(
        { ...edit, temperature: { enabled: true, value: "0.3" } },
        saved,
      ),
    ).toBe(true);
    expect(
      generationEditIsDirty(
        { ...edit, max_tokens: { enabled: false, value: "4096" } },
        saved,
      ),
    ).toBe(true);
  });
});
