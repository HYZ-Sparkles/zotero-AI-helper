import { describe, expect, it } from "vitest";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { deriveSidebarState } from "../../src/modules/ui/state";
import type { SidebarState } from "../../src/modules/ui/state";
import type { Conversation } from "../../src/modules/conversation/schema";
import { emptyDraft } from "../../src/modules/draft/draft";
import {
  DONE,
  answerChunk,
  defaultModel,
  defaultProfile,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
  usageOnlyChunk,
} from "./harness";

const QUESTION = "什么是注意力机制？";

function profilesOf(contextWindow: number | undefined): ProfilesDocument {
  const model = { ...defaultModel, contextWindow };
  if (contextWindow === undefined) {
    delete (model as { contextWindow?: number }).contextWindow;
  }
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [defaultProfile],
    models: { [defaultProfile.id]: [model] },
  };
}

function statusOf(
  conversation: Conversation,
  contextWindow: number | undefined,
): SidebarState["usage"] {
  return deriveSidebarState({
    conversation,
    profiles: profilesOf(contextWindow),
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts: {},
  }).usage;
}

const FULL_USAGE = {
  prompt_tokens: 1200,
  completion_tokens: 34,
  total_tokens: 1234,
  prompt_tokens_details: { cached_tokens: 1024 },
};

describe("S1-7 逐 chunk 顶层 usage", () => {
  it("usage 与 finish_reason 同 chunk 时被记录", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData({
          choices: [
            {
              index: 0,
              delta: { content: "回答" },
              finish_reason: "stop",
            },
          ],
          usage: FULL_USAGE,
        }),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(result.answer.usage).toEqual({
      prompt: 1200,
      completion: 34,
      total: 1234,
      cached: 1024,
      contextWindow: 128000,
    });
  });

  it("usage 多次出现时保留最后一个非 null 值", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(
          answerChunk("回答", {
            usage: {
              prompt_tokens: 100,
              completion_tokens: 1,
              total_tokens: 101,
            },
          }),
        ),
        sseData(
          answerChunk("", {
            usage: {
              prompt_tokens: 200,
              completion_tokens: 2,
              total_tokens: 202,
            },
          }),
        ),
        sseData(
          answerChunk("", {
            usage: {
              prompt_tokens: 300,
              completion_tokens: 3,
              total_tokens: 303,
            },
          }),
        ),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(result.answer.usage?.prompt).toBe(300);
    expect(result.answer.usage?.completion).toBe(3);
  });

  it("usage 出现在 choices 为空数组的尾 chunk 时同样被记录", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(answerChunk("回答")),
        sseData({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        sseData(usageOnlyChunk(FULL_USAGE)),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(result.answer.usage?.total).toBe(1234);
  });

  it("usage: null 的 chunk 不覆盖已有的真实值", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(answerChunk("回答", { usage: FULL_USAGE })),
        sseData(answerChunk("", { usage: null })),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(result.answer.usage?.prompt).toBe(1200);
  });

  it("完全无 usage 时不写入估算值", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("回答")), DONE]),
    );

    const result = await runAsk({ transport, question: QUESTION });
    const status = statusOf(result.conversation, 128000);

    expect(result.answer.usage).toBeUndefined();
    expect(status.hasUsage).toBe(false);
    expect(status.tokensText).toBe("");
    expect(status.cachedPercent).toBeNull();
    expect(status.contextPercent).toBeNull();
  });

  it("全 0 的 usage 仍算有数据，不被当成缺失", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(
          answerChunk("回答", {
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          }),
        ),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });
    const status = statusOf(result.conversation, 128000);

    expect(result.answer.usage).toEqual({
      prompt: 0,
      completion: 0,
      total: 0,
      contextWindow: 128000,
    });
    expect(status.hasUsage).toBe(true);
    expect(status.contextPercent).toBe(0);
    expect(status.tokensText).toBe("0/128K");
  });
});

describe("S1-9 状态行按真实 usage 计算", () => {
  it("缓存命中率取 cached 占输入比例，占用率取输入加输出占窗口比例", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("回答", { usage: FULL_USAGE })), DONE]),
    );

    const result = await runAsk({ transport, question: QUESTION });
    const status = statusOf(result.conversation, 128000);

    expect(status.hasUsage).toBe(true);
    expect(status.cachedPercent).toBe(85);
    expect(status.contextPercent).toBe(1);
    expect(status.tokensText).toBe("1K/128K");
  });

  it("窗口未知时只显示可得的绝对数", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("回答", { usage: FULL_USAGE })), DONE]),
    );

    const result = await runAsk({
      transport,
      question: QUESTION,
      model: { ...defaultModel, contextWindow: undefined },
    });
    const status = statusOf(result.conversation, undefined);

    expect(result.answer.usage?.contextWindow).toBeUndefined();
    expect(status.contextPercent).toBeNull();
    expect(status.tokensText).toBe("1K");
    expect(status.tokensText).not.toContain("?");
  });

  it("没有 cached 字段时缓存命中率留空而不是 0%", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(
          answerChunk("回答", {
            usage: {
              prompt_tokens: 800,
              completion_tokens: 20,
              total_tokens: 820,
            },
          }),
        ),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });
    const status = statusOf(result.conversation, 128000);

    expect(status.cachedPercent).toBeNull();
    expect(status.contextPercent).toBe(0.6);
  });
});
