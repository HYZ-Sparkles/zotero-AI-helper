// e2e S2-3.3 / S2-3.4：/retry 撤回三种终态、材料回填后重发、不自动发送与首轮标题联动。
// 真实 Enter 键、输入区 chip 与内联提示见 stop-retry.test.ts 的侧边栏用例。
import {
  applyAiTitle,
  ask,
  beginTurn,
  removeLastTurn,
  rename,
} from "../../src/modules/conversation/service";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import type { Model, Profile } from "../../src/modules/profiles/schema";
import type { Transport } from "../../src/modules/pipeline/transport";
import { parseSlashCommand } from "../../src/modules/conversation/attachmentConversations";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const createdKeys: string[] = [];

function testKey(): string {
  let key = "RTY";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

const profile: Profile = {
  id: "profile-retry",
  name: "本地假服务",
  baseURL: "http://127.0.0.1:8787/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-retry",
  modelName: "seam2-echo",
  displayName: "撤回模型",
  contextWindow: 8192,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

const attachment = {
  title: "注意力机制综述",
  abstract: "本文综述注意力机制。",
};

function emptyConversation(
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id: "conversation-retry",
    title: "新对话",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    carryFullText: false,
    currentProfileId: profile.id,
    modelByProfile: { [profile.id]: model.id },
    turns: [],
    ...overrides,
  };
}

function documentOf(conversation: Conversation): ConversationDocument {
  return {
    ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
    activeConversationId: conversation.id,
    conversations: [conversation],
  };
}

function question(text: string): QuestionTurn {
  return {
    kind: "question",
    id: `question-${text}`,
    text,
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText: false },
    profileId: profile.id,
    modelId: model.id,
  };
}

function answer(content: string): AnswerTurn {
  return { kind: "answer", id: `answer-${content}`, content, status: "ok" };
}

function sseResponse(content: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller: ReadableStreamDefaultController) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content } }],
          })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/** 只在 signal 中止时结束的慢流，用来造出「已停止」的半截回答。 */
function slowResponse(signal: AbortSignal | undefined): Response {
  const encoder = new TextEncoder();
  const abort = () => new DOMException("aborted", "AbortError");
  const stream = new ReadableStream({
    start(controller: ReadableStreamDefaultController) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "半截回答" } }],
          })}\n\n`,
        ),
      );
      if (!signal) {
        return;
      }
      if (signal.aborted) {
        controller.error(abort());
        return;
      }
      signal.addEventListener(
        "abort",
        () => {
          try {
            controller.error(abort());
          } catch {
            return;
          }
        },
        { once: true },
      );
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function nonStreamingResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-title",
      object: "chat.completion",
      model: "seam2-echo",
      choices: [{ index: 0, message: { role: "assistant", content } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** 流式提问走脚本化 SSE，非流式标题请求单独应答。 */
function routedTransport(title: string) {
  const bodies: any[] = [];
  const transport: Transport = async (_url, init) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    if (body.stream === false) {
      return nonStreamingResponse(title);
    }
    const last = String(body.messages[body.messages.length - 1].content);
    return last.includes("SEAM2-TRIGGER-SLOW")
      ? slowResponse(init.signal as AbortSignal | undefined)
      : sseResponse("回答");
  };
  return { transport, bodies };
}

function send(input: {
  conversation: Conversation;
  question: string;
  transport: Transport;
  signal?: AbortSignal;
  onUpdate?: (progress: { content: string; reasoning: string }) => void;
}) {
  const begun = beginTurn({
    conversation: input.conversation,
    text: input.question,
    profile,
    model,
    now: () => 1_700_000_100_000,
  });
  return ask({
    conversation: begun.conversation,
    profile,
    model,
    apiKey: "test-key",
    attachment,
    transport: input.transport,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onUpdate ? { onUpdate: input.onUpdate } : {}),
  });
}

describe("S2-3.3 / 3.4 /retry 与所见即所得历史", function () {
  this.timeout(30000);

  afterEach(async function () {
    for (const key of createdKeys.splice(0)) {
      await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
    }
  });

  it("正常、停止与出错的最后一轮都能撤回，落盘后不再有该轮", async function () {
    const key = testKey();
    const okRun = routedTransport("注意力机制入门");
    const first = await send({
      conversation: emptyConversation(),
      question: "第一问",
      transport: okRun.transport,
    });
    expect(first.answer.status).to.equal("ok");

    const retractedOk = removeLastTurn({
      document: documentOf(first.conversation),
      conversation: first.conversation,
      now: () => 1_700_000_200_000,
    });
    expect(retractedOk.draft, "没有可回填的提问").not.to.be.null;
    expect(retractedOk.conversation.turns).to.have.length(0);
    expect(retractedOk.draft?.text).to.equal("第一问");
    await writeConversationDocument(key, documentOf(retractedOk.conversation));
    const afterOk = await loadConversationDocument(key);
    expect(afterOk.document!.conversations[0]!.turns).to.have.length(0);

    const controller = new AbortController();
    const slowRun = routedTransport("忽略");
    const stopped = await send({
      conversation: emptyConversation(),
      question: "SEAM2-TRIGGER-SLOW 问题",
      transport: slowRun.transport,
      signal: controller.signal,
      onUpdate: (progress) => {
        if (progress.content === "半截回答") {
          controller.abort();
        }
      },
    });
    expect(stopped.answer.status).to.equal("stopped");

    const errorRun = routedTransport("忽略");
    let errorRequests = 0;
    const errored = await send({
      conversation: stopped.conversation,
      question: "SEAM2-TRIGGER-HTTP400 问题",
      transport: async () => {
        errorRequests += 1;
        return new Response(
          JSON.stringify({ error: { message: "bad request" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      },
    });
    expect(errored.answer.status).to.equal("stopped");
    expect(errored.answer.errorText).to.equal("服务端返回 400");

    const retractedError = removeLastTurn({
      document: documentOf(errored.conversation),
      conversation: errored.conversation,
      now: () => 1_700_000_300_000,
    });
    expect(retractedError.draft, "没有可回填的提问").not.to.be.null;
    expect(retractedError.draft?.text).to.equal("SEAM2-TRIGGER-HTTP400 问题");
    expect(
      retractedError.conversation.turns.map((turn) => turn.kind),
    ).to.deep.equal(["question", "answer"]);

    await writeConversationDocument(
      key,
      documentOf(retractedError.conversation),
    );
    const afterStopped = await loadConversationDocument(key);
    const stored = afterStopped.document!.conversations[0]!;
    expect(stored.turns).to.have.length(2);
    expect(stored.turns[0]!.kind).to.equal("question");
    expect((stored.turns[0] as QuestionTurn).text).to.equal(
      "SEAM2-TRIGGER-SLOW 问题",
    );
    expect((stored.turns[1] as AnswerTurn).status).to.equal("stopped");
    expect(errorRequests).to.equal(1);
  });

  it("撤回后不自动发送，修改后重发才产生新请求", async function () {
    const conversation = emptyConversation({
      turns: [question("第一问"), answer("第一答")],
    });
    let requests = 0;
    const transport: Transport = async () => {
      requests += 1;
      return sseResponse("第二答");
    };

    const extended = {
      ...conversation,
      turns: [...conversation.turns, question("第二问"), answer("半截回答")],
    };
    const retracted = removeLastTurn({
      document: documentOf(extended),
      conversation: extended,
      now: () => 1_700_000_400_000,
    });
    expect(retracted.draft, "没有可回填的提问").not.to.be.null;
    expect(requests).to.equal(0);
    expect(parseSlashCommand("/retry")).to.deep.equal({ kind: "retry" });
    expect(parseSlashCommand(retracted.draft!.text)).to.deep.equal({
      kind: "text",
    });

    await send({
      conversation: retracted.conversation,
      question: "改过的第二问",
      transport,
    });
    expect(requests).to.equal(1);
  });

  it("撤回首轮且标题来自 AI 时恢复临时标题，重发后再次生成", async function () {
    const key = testKey();
    const firstRun = routedTransport("注意力机制入门");
    const first = await send({
      conversation: emptyConversation(),
      question: "注意力机制是什么？",
      transport: firstRun.transport,
    });
    const title = await first.titleTask;
    const titled = applyAiTitle({
      document: documentOf(first.conversation),
      conversationId: first.conversation.id,
      content: title ?? "",
      now: () => 1_700_000_500_000,
    });
    expect(titled?.conversation.titleSource).to.equal("ai");

    const retracted = removeLastTurn({
      document: documentOf(titled!.conversation),
      conversation: titled!.conversation,
      now: () => 1_700_000_600_000,
    });
    expect(retracted.conversation.turns).to.have.length(0);
    expect(retracted.conversation.titleSource).to.equal("temp");
    expect(retracted.conversation.title).to.equal("注意力机制是什么？");

    await writeConversationDocument(key, documentOf(retracted.conversation));
    const afterRetract = await loadConversationDocument(key);
    expect(afterRetract.document!.conversations[0]!.title).to.equal(
      "注意力机制是什么？",
    );

    const secondRun = routedTransport("第二次标题");
    const second = await send({
      conversation: retracted.conversation,
      question: "SEAM2-PING-7Q",
      transport: secondRun.transport,
    });
    expect(second.titleTask).not.to.be.null;
    const regenerated = applyAiTitle({
      document: documentOf(second.conversation),
      conversationId: second.conversation.id,
      content: (await second.titleTask) ?? "",
      now: () => 1_700_000_700_000,
    });
    expect(regenerated?.conversation.title).to.equal("第二次标题");
    expect(regenerated?.conversation.titleSource).to.equal("ai");
    expect(secondRun.bodies).to.have.length(2);
    expect(secondRun.bodies[1].stream).to.equal(false);
  });

  it("手动标题不因撤回被重置", async function () {
    const asked = emptyConversation({
      turns: [question("第一问"), answer("第一答")],
    });
    const renamed = rename({
      document: documentOf(asked),
      conversationId: asked.id,
      title: "我的标题",
      now: () => 1_700_000_800_000,
    });
    const manual = renamed.conversations[0]!;

    const retracted = removeLastTurn({
      document: renamed,
      conversation: manual,
      now: () => 1_700_000_900_000,
    });

    expect(retracted.draft, "没有可回填的提问").not.to.be.null;
    expect(retracted.conversation.title).to.equal("我的标题");
    expect(retracted.conversation.titleSource).to.equal("manual");
  });
});
