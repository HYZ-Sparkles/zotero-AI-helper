import { describe, expect, it } from "vitest";
import {
  reasoningFieldState,
  STANDARD_REASONING_LEVELS,
} from "../../src/modules/prefs/reasoningLevels";
import { modelTestBody } from "../../src/modules/pipeline/nonStreaming";
import {
  answerChunk,
  DONE,
  defaultModel,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const SEVEN_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function answered() {
  return recordTransport(() => scriptedSSE([sseData(answerChunk("好")), DONE]));
}

describe("思考强度：手动启用 7 档的编辑页字段状态", () => {
  it("标准 7 档全集按固定顺序排列", () => {
    expect([...STANDARD_REASONING_LEVELS]).toEqual(SEVEN_LEVELS);
  });

  it("自动识别出档位时只有下拉，没有手动启用开关", () => {
    expect(reasoningFieldState({ reasoningLevels: ["low", "high"] })).toEqual({
      manual: false,
      checked: false,
      showSelect: true,
      levels: ["low", "high"],
    });
  });

  it("自动识别无档位时显示未勾选的手动启用开关，不展示下拉", () => {
    expect(reasoningFieldState({ reasoningLevels: [] })).toEqual({
      manual: true,
      checked: false,
      showSelect: false,
      levels: SEVEN_LEVELS,
    });
  });

  it("已手动启用的模型再次打开时开关勾选，下拉固定为标准 7 档", () => {
    expect(
      reasoningFieldState({
        manualReasoningEffort: true,
        reasoningLevels: ["low"],
      }),
    ).toEqual({
      manual: true,
      checked: true,
      showSelect: true,
      levels: SEVEN_LEVELS,
    });
  });
});

describe("思考强度：手动启用的模型进入请求体", () => {
  const manualModel = {
    ...defaultModel,
    manualReasoningEffort: true,
    reasoningLevels: SEVEN_LEVELS,
    reasoningEffort: "xhigh",
  };

  it("手动启用并选定档位：对话与非流式探测请求都按顶层 reasoning_effort 发送", async () => {
    const recorded = answered();
    await runAsk({ transport: recorded.transport, model: manualModel });

    const body = recorded.requests[0].body;
    expect(body.reasoning_effort).toBe("xhigh");
    expect("reasoning" in body, "手动启用的档位按厂商私有对象发送了").toBe(
      false,
    );
    expect(modelTestBody(manualModel).reasoning_effort).toBe("xhigh");
  });

  it("未勾选手动启用或选未设置时都不发 reasoning_effort", async () => {
    for (const model of [
      defaultModel,
      {
        ...defaultModel,
        manualReasoningEffort: true,
        reasoningLevels: SEVEN_LEVELS,
      },
    ]) {
      const recorded = answered();
      await runAsk({ transport: recorded.transport, model });

      expect(
        "reasoning_effort" in recorded.requests[0].body,
        JSON.stringify(model),
      ).toBe(false);
      expect("reasoning_effort" in modelTestBody(model)).toBe(false);
    }
  });
});
