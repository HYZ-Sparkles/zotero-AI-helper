// e2e：真实 Zotero 里的 AI 标题请求与落地（成功、失败、手动改名竞态、落盘读回）。
// 重启后 AI 标题仍在没有独立用例：`test/e2e/conversations.test.ts`「S2-5.1 模型记忆随 PDF 附件文件恢复（重启前状态）」
// 只断言手动标题的读回；真实点击标题打开列表由 `test/e2e/header-entry.test.ts`「S2-6.3 / 9.2 section 头部的入口」覆盖。
import {
  ask,
  applyAiTitle,
  beginTurn,
  rename,
} from "../../src/modules/conversation/service";
import type {
  Conversation,
  ConversationDocument,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import type { Model, Profile } from "../../src/modules/profiles/schema";
import type { Transport } from "../../src/modules/pipeline/transport";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const createdKeys: string[] = [];

function testKey(): string {
  let key = "TTL";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

const profile: Profile = {
  id: "profile-title",
  name: "本地假服务",
  baseURL: "http://127.0.0.1:8787/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-title",
  modelName: "seam2-echo",
  displayName: "标题模型",
  contextWindow: 8192,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

function emptyConversation(): Conversation {
  return {
    id: "conversation-title",
    title: "新对话",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    carryFullText: false,
    currentProfileId: profile.id,
    modelByProfile: { [profile.id]: model.id },
    turns: [],
  };
}

function documentOf(conversation: Conversation): ConversationDocument {
  return {
    ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
    activeConversationId: conversation.id,
    conversations: [conversation],
  };
}

function streamResponse(): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller: ReadableStreamDefaultController) {
      for (const payload of [
        {
          choices: [{ index: 0, delta: { content: "注意力机制是加权求和。" } }],
        },
        {
          choices: [],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 9,
            total_tokens: 129,
          },
        },
      ]) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
        );
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function titleResponse(content: string, status = 200): Response {
  if (status !== 200) {
    return new Response(
      JSON.stringify({ error: { message: "simulated failure" } }),
      { status, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(
    JSON.stringify({
      id: "chatcmpl-title",
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content,
            reasoning_content: "标题请求的思考过程应被丢弃",
          },
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

interface Routed {
  transport: Transport;
  bodies: any[];
}

/** 流式提问走脚本化 SSE，非流式标题请求交给 `title` 应答。 */
function routedTransport(title: () => Response | Promise<Response>): Routed {
  const bodies: any[] = [];
  return {
    bodies,
    transport: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      return body.stream === false ? title() : streamResponse();
    },
  };
}

function askFirstTurn(routed: Routed) {
  const begun = beginTurn({
    conversation: emptyConversation(),
    text: "什么是注意力机制？",
    profile,
    model,
    now: () => 1_700_000_100_000,
  });
  return ask({
    conversation: begun.conversation,
    profile,
    model,
    apiKey: "test-key",
    attachment: { title: "注意力机制综述", abstract: "本文综述注意力机制。" },
    transport: routed.transport,
  });
}

describe("AI 对话标题", function () {
  afterEach(async function () {
    for (const key of createdKeys.splice(0)) {
      await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
    }
  });

  it("首轮正常完成后的标题落到对话文件，来源为 ai 且读回不变", async function () {
    const key = testKey();
    const routed = routedTransport(() => titleResponse("注意力机制入门"));

    const result = await askFirstTurn(routed);
    const content = await result.titleTask;
    const applied = applyAiTitle({
      document: documentOf(result.conversation),
      conversationId: result.conversation.id,
      content: content ?? "",
      now: () => 1_700_000_200_000,
    });

    expect(applied).not.to.be.null;
    await writeConversationDocument(key, applied!.document);
    const read = await loadConversationDocument(key);

    expect(read.status).to.equal("loaded");
    const stored = read.document!.conversations[0];
    expect(stored.title).to.equal("注意力机制入门");
    expect(stored.titleSource).to.equal("ai");
    expect(stored.turns).to.have.length(2);

    expect(routed.bodies).to.have.length(2);
    const titleBody = routed.bodies[1];
    expect(titleBody.stream).to.equal(false);
    expect(titleBody.messages).to.have.length(1);
    expect(titleBody.messages[0].content).to.contain("什么是注意力机制？");
    expect(titleBody.messages[0].content).not.to.contain("注意力机制综述");
    expect(titleBody.messages[0].content).not.to.contain("本文综述注意力机制");
    expect(result.answer.usage).to.deep.equal({
      prompt: 120,
      completion: 9,
      total: 129,
      contextWindow: 8192,
    });
  });

  it("标题请求失败时保留临时标题，落盘的仍是临时标题", async function () {
    const key = testKey();
    const routed = routedTransport(() => titleResponse("", 400));

    const result = await askFirstTurn(routed);
    expect(await result.titleTask).to.be.null;
    expect(
      applyAiTitle({
        document: documentOf(result.conversation),
        conversationId: result.conversation.id,
        content: "",
      }),
    ).to.be.null;

    const document = documentOf(result.conversation);
    await writeConversationDocument(key, document);
    const read = await loadConversationDocument(key);

    expect(read.document!.conversations[0].title).to.equal(
      "什么是注意力机制？",
    );
    expect(read.document!.conversations[0].titleSource).to.equal("temp");
  });

  it("标题在途时手动改名，晚到的 AI 标题被丢弃且文件仍是手动标题", async function () {
    const key = testKey();
    let release: (() => void) | undefined;
    const routed = routedTransport(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(titleResponse("注意力机制入门"));
        }),
    );

    const result = await askFirstTurn(routed);
    const renamed = rename({
      document: documentOf(result.conversation),
      conversationId: result.conversation.id,
      title: "我的标题",
      now: () => 1_700_000_300_000,
    });

    release?.();
    const content = await result.titleTask;
    expect(
      applyAiTitle({
        document: renamed,
        conversationId: result.conversation.id,
        content: content ?? "",
      }),
    ).to.be.null;

    await writeConversationDocument(key, renamed);
    const read = await loadConversationDocument(key);

    expect(read.document!.conversations[0].title).to.equal("我的标题");
    expect(read.document!.conversations[0].titleSource).to.equal("manual");
  });
});
