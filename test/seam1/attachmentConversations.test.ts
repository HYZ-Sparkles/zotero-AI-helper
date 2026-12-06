import { ReadableStream } from "node:stream/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openAttachmentConversations,
  type AttachmentConversations,
  type ChangeMark,
} from "../../src/modules/conversation/attachmentConversations";
import type {
  AnswerTurn,
  ConversationDocument,
} from "../../src/modules/conversation/schema";
import {
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import type { PdfDocumentLike } from "../../src/modules/materials/pageText";
import type { Transport } from "../../src/modules/pipeline/transport";
import {
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import { writeProfiles } from "../../src/modules/profiles/store";
import { installHostStorage } from "../../src/modules/storage/hostStorage";
import { deriveSidebarState } from "../../src/modules/ui/state";
import {
  answerChunk,
  DONE,
  defaultModel,
  defaultProfile,
  reasoningChunk,
  recordTransport,
  scriptedSSE,
  sseData,
} from "./harness";
import { createMemoryHostStorage } from "./hostStorage";

const ATTACHMENT_KEY = "ATTACH0001";
const TEST_KEY = "seam1-handle-key";

const pdfDocument: PdfDocumentLike = {
  numPages: 1,
  getPage: () =>
    Promise.resolve({
      getTextContent: () =>
        Promise.resolve({ items: [{ str: "第 1 页正文", hasEOL: true }] }),
    }),
};

function profilesWithDefaultModel() {
  const profile = { ...defaultProfile, keyCipher: TEST_KEY };
  let document = upsertProfile(emptyProfilesDocument(), profile);
  document = upsertModel(document, profile.id, defaultModel);
  return setDefaultModel(document, profile.id, defaultModel.id);
}

function nonStreamingResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-title",
      object: "chat.completion",
      model: defaultModel.modelName,
      choices: [{ index: 0, message: { role: "assistant", content } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/**
 * 先交付首块，之后每调一次 `release()` 放行一段（先是剩余正文，再是 DONE）；
 * 信号中止时以 AbortError 结束，与真实停止一致。
 */
function pausableSSE(signal: AbortSignal | undefined) {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let waiting: (() => void) | null = null;
  let credits = 0;

  const gate = () => {
    if (credits > 0) {
      credits -= 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      waiting = () => {
        waiting = null;
        resolve();
      };
    });
  };

  const release = () => {
    if (waiting) {
      waiting();
      return;
    }
    credits += 1;
  };

  const aborted = new Promise<void>((resolve) => {
    if (!signal) {
      return;
    }
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

  const pass = async (emit: () => void): Promise<boolean> => {
    await Promise.race([gate(), aborted]);
    if (signal?.aborted) {
      try {
        controller?.error(new DOMException("aborted", "AbortError"));
      } catch {
        // 已结束的流没有接收方。
      }
      return false;
    }
    try {
      emit();
    } catch {
      return false;
    }
    return true;
  };

  const run = async () => {
    if (
      !(await pass(() =>
        controller?.enqueue(encoder.encode(sseData(answerChunk("接着说完。")))),
      ))
    ) {
      return;
    }
    await pass(() => {
      controller?.enqueue(encoder.encode(DONE));
      controller?.close();
    });
  };

  const stream = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
      controller.enqueue(
        encoder.encode(
          sseData(reasoningChunk({ reasoning_content: "第一段思考过程" })),
        ),
      );
      controller.enqueue(encoder.encode(sseData(answerChunk("半截回答"))));
      void run();
    },
  });
  return {
    response: new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
    release,
  };
}

/**
 * 默认一次答完；`hold()` 之后的下一个流式请求停在首块，等 `release()` 放行。
 * 标题请求（`stream: false`）一律回固定正文。
 */
function controlledTransport() {
  let held = false;
  let release = () => {};
  const recorded = recordTransport((_url, init) => {
    const body =
      typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    if (body?.stream === false) {
      return nonStreamingResponse("注意力机制入门");
    }
    if (!held) {
      return scriptedSSE([sseData(answerChunk("回答")), DONE]);
    }
    held = false;
    const stream = pausableSSE(init.signal as AbortSignal | undefined);
    release = stream.release;
    return stream.response;
  });
  return {
    transport: recorded.transport,
    requests: recorded.requests,
    hold: () => {
      held = true;
    },
    release: () => release(),
  };
}

function openHandle(
  options: { transport?: Transport; pages?: Record<number, string> } = {},
): Promise<AttachmentConversations> {
  const pages = options.pages;
  return openAttachmentConversations({
    attachmentKey: ATTACHMENT_KEY,
    libraryID: 1,
    title: "注意力机制综述",
    abstract: "本文综述了注意力机制在自然语言处理中的研究进展。",
    transport: options.transport,
    window: () => null,
    pdfDocument: () =>
      pages
        ? {
            numPages: Math.max(...Object.keys(pages).map(Number)),
            getPage: (pageNumber: number) => {
              const text = pages[pageNumber];
              if (text === undefined) {
                return Promise.reject(new Error("page unavailable"));
              }
              return Promise.resolve({
                getTextContent: () =>
                  Promise.resolve({ items: [{ str: text, hasEOL: true }] }),
              });
            },
          }
        : pdfDocument,
  });
}

async function until(
  predicate: () => boolean | Promise<boolean>,
  message: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(message);
}

/** 放行剩余全部：先剩余正文，再 DONE。 */
function finish(run: { release: () => void }): void {
  run.release();
  run.release();
}

/**
 * 活动指针在别的对话上时，只能借一次写盘把原对话的流式内容读出来；
 * 落盘是投影，没说完的回答写成 `stopped`。
 */
async function storedAnswerContent(
  handle: AttachmentConversations,
  conversationId: string,
  index: number,
): Promise<string> {
  await handle.rename(conversationId, "原对话改名");
  const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
  const turn = stored?.conversations.find((item) => item.id === conversationId)
    ?.turns[index];
  return turn?.kind === "answer" ? turn.content : "";
}

function turnsOf(handle: AttachmentConversations) {
  return handle.state().conversation.turns;
}

function lastAnswer(handle: AttachmentConversations): AnswerTurn {
  const turn = turnsOf(handle).at(-1);
  if (turn?.kind !== "answer") {
    throw new Error("对话末轮不是回答");
  }
  return turn;
}

function answerContent(handle: AttachmentConversations): string {
  const turn = turnsOf(handle).at(-1);
  return turn?.kind === "answer" ? turn.content : "";
}

function storedConversation(document: ConversationDocument | null | undefined) {
  return document?.conversations[0];
}

describe("一份 PDF 附件的对话 handle", () => {
  beforeEach(async () => {
    installHostStorage(createMemoryHostStorage());
    vi.stubGlobal("Zotero", {
      debug: () => {},
      Items: { getByLibraryAndKeyAsync: async () => false },
    });
    await writeProfiles(profilesWithDefaultModel());
  });

  afterEach(() => {
    installHostStorage(null);
    vi.unstubAllGlobals();
  });

  it("改名后落盘，对同一 key 重开仍是新标题", async () => {
    const recorded = controlledTransport();
    let handle = await openHandle({ transport: recorded.transport });
    handle.setDraftText("什么是注意力机制？");
    await handle.ask();
    const conversationId = handle.state().conversation.id;

    await handle.rename(conversationId, "改过的标题");
    expect(handle.state().conversation.title).toBe("改过的标题");

    const stored = await loadConversationDocument(ATTACHMENT_KEY);
    expect(
      stored.document?.conversations.find((item) => item.id === conversationId)
        ?.title,
    ).toBe("改过的标题");

    handle.dispose();
    handle = await openHandle({ transport: recorded.transport });
    expect(handle.state().conversation.title, "重开后看不到改过的标题").toBe(
      "改过的标题",
    );
    handle.dispose();
  });

  it("输入草稿编辑只推 draft 标记，不推 conversation", async () => {
    const handle = await openHandle();
    const marks: ChangeMark[][] = [];
    handle.subscribe((changed) => marks.push(changed));

    handle.setDraftText("什么是注意力机制？");

    expect(marks).toEqual([["draft"]]);
    expect(handle.state().draft.text).toBe("什么是注意力机制？");
    handle.dispose();
  });

  it("发送后对话里立刻有提问与流式回答，delta 更新末轮，完成后落盘终态", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    run.hold();
    handle.setDraftText("什么是注意力机制？");
    const sending = handle.ask();

    await until(
      () => turnsOf(handle).length === 2,
      "发送后对话里没有立刻出现提问与回答",
    );
    const [question, answer] = turnsOf(handle);
    expect(question).toMatchObject({
      kind: "question",
      text: "什么是注意力机制？",
    });
    expect(answer, "发送即入对话的是一条流式回答").toMatchObject({
      kind: "answer",
      status: "streaming",
    });
    expect(
      deriveSidebarState(handle.state()).composer.streaming,
      "末轮在流式中，视图状态就该是流式中",
    ).toBe(true);

    await until(
      () => answerContent(handle) === "半截回答",
      "delta 没有更新末轮正文",
    );
    expect(lastAnswer(handle)).toMatchObject({
      id: answer?.id,
      reasoning: "第一段思考过程",
    });

    finish(run);
    await sending;

    expect(deriveSidebarState(handle.state()).composer.streaming).toBe(false);
    expect(lastAnswer(handle)).toMatchObject({
      id: answer?.id,
      status: "ok",
      content: "半截回答接着说完。",
      reasoning: "第一段思考过程",
    });
    const stored = await loadConversationDocument(ATTACHMENT_KEY);
    expect(storedConversation(stored.document)?.turns[1]).toMatchObject({
      status: "ok",
      content: "半截回答接着说完。",
    });
  });

  it("流式中的回答与完成后是同一条 id，视图状态的流式与否由末轮推出", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    run.hold();
    handle.setDraftText("什么是注意力机制？");
    const sending = handle.ask();
    await until(
      () => answerContent(handle) === "半截回答",
      "没有收到首个 delta",
    );

    const streaming = lastAnswer(handle);
    const streamingView = deriveSidebarState(handle.state());
    expect(streamingView.turns.at(-1)).toMatchObject({
      id: streaming.id,
      reasoning: { state: "streaming" },
    });
    expect(
      streamingView.composer.streaming,
      "快照里没有 streaming 字段，末轮在流式中时视图状态要推出来",
    ).toBe(true);

    finish(run);
    await sending;

    expect(
      lastAnswer(handle).id,
      "回答完成后换了 id，手动折叠的思考过程会跟着丢",
    ).toBe(streaming.id);
    const doneView = deriveSidebarState(handle.state());
    expect(doneView.turns.at(-1)).toMatchObject({
      id: streaming.id,
      reasoning: { state: "done" },
    });
    expect(doneView.composer.streaming).toBe(false);
    handle.dispose();
  });

  it("流式中改名时落盘把末轮投影为 stopped，内存仍是 streaming", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    run.hold();
    handle.setDraftText("什么是注意力机制？");
    const sending = handle.ask();
    await until(
      () => answerContent(handle) === "半截回答",
      "没有收到首个 delta",
    );

    await handle.rename(handle.state().conversation.id, "流式中改的名字");

    const stored = storedConversation(
      (await loadConversationDocument(ATTACHMENT_KEY)).document,
    );
    expect(stored?.turns[1], "盘上仍是 streaming").toMatchObject({
      status: "stopped",
      content: "半截回答",
    });
    expect(
      (stored?.turns[1] as AnswerTurn).errorText,
      "投影落盘时 errorText 留空",
    ).toBeUndefined();
    expect(lastAnswer(handle).status, "内存里应仍是 streaming").toBe(
      "streaming",
    );

    finish(run);
    await sending;

    const settled = storedConversation(
      (await loadConversationDocument(ATTACHMENT_KEY)).document,
    );
    expect(settled?.turns[1]).toMatchObject({
      status: "ok",
      content: "半截回答接着说完。",
    });
    expect(settled?.title, "流式中的改名不被终态覆盖").toBe("流式中改的名字");
  });

  it("流式中切换对话：完成后活动指针不变，回答落在原对话", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    handle.setDraftText("第一问");
    await handle.ask();
    const original = handle.state().conversation.id;
    await handle.newConversation();
    handle.setDraftText("第二问");
    await handle.ask();
    const other = handle.state().conversation.id;
    await handle.switchTo(original);

    run.hold();
    handle.setDraftText("流式中的第三问");
    const sending = handle.ask();
    await until(
      () => answerContent(handle) === "半截回答",
      "没有收到首个 delta",
    );

    await handle.switchTo(other);
    run.release();

    await until(
      async () =>
        (await storedAnswerContent(handle, original, 3)) ===
        "半截回答接着说完。",
      "切换对话后到达的 delta 没有落回它自己的对话",
    );

    finish(run);
    await sending;

    expect(handle.state().conversation.id, "活动指针应停在切换后的对话").toBe(
      other,
    );
    expect(turnsOf(handle), "另一对话不该多出一轮").toHaveLength(2);

    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    const originalTurns = stored?.conversations.find(
      (item) => item.id === original,
    )?.turns;
    expect(originalTurns, "回答应落回它自己的对话").toHaveLength(4);
    expect(originalTurns?.[3]).toMatchObject({
      status: "ok",
      content: "半截回答接着说完。",
    });
    expect(stored?.activeConversationId, "盘上的活动指针也不跳回").toBe(other);
  });

  it("流式中移入回收站先停止：被删的对话带 stopped 末轮且不复活成活动对话", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    handle.setDraftText("第一问");
    await handle.ask();
    const trashed = handle.state().conversation.id;

    run.hold();
    handle.setDraftText("流式中的第二问");
    const sending = handle.ask();
    await until(
      () => answerContent(handle) === "半截回答",
      "没有收到首个 delta",
    );

    await handle.trash(trashed);
    await sending;

    expect(handle.state().conversation.id).not.toBe(trashed);
    expect(handle.overview().items.map((item) => item.id)).not.toContain(
      trashed,
    );
    expect(handle.overview().trashCount).toBe(1);

    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    const deleted = stored?.conversations.find((item) => item.id === trashed);
    expect(deleted?.deletedAt, "被删对话应留在盘上").toBeGreaterThan(0);
    expect(deleted?.turns[3]).toMatchObject({
      status: "stopped",
      content: "半截回答",
    });
    expect((deleted?.turns[3] as AnswerTurn).errorText).toBeUndefined();
  });

  it("/retry 按所在页重取页文本回填输入草稿", async () => {
    const seeded: ConversationDocument = {
      ...emptyConversationDocument(1),
      activeConversationId: "conversation-seeded",
      conversations: [
        {
          id: "conversation-seeded",
          title: "第二问",
          titleSource: "temp",
          createdAt: 1,
          updatedAt: 2,
          carryFullText: false,
          currentProfileId: defaultProfile.id,
          modelByProfile: { [defaultProfile.id]: defaultModel.id },
          turns: [
            {
              kind: "question",
              id: "question-seeded",
              text: "第二问",
              createdAt: 1,
              material: {
                imageHashes: [],
                carryFullText: false,
                selection: { text: "选中文字", pageNumbers: [3] },
              },
              profileId: defaultProfile.id,
              modelId: defaultModel.id,
            },
            {
              kind: "answer",
              id: "answer-seeded",
              content: "半截回答",
              status: "stopped",
            },
          ],
        },
      ],
    };
    await writeConversationDocument(ATTACHMENT_KEY, seeded);
    const handle = await openHandle({ pages: { 3: "第 3 页正文" } });

    await handle.retry();

    expect(handle.state().conversation.turns, "撤回最后一轮").toEqual([]);
    expect(handle.state().draft.text).toBe("第二问");
    expect(handle.state().draft.selection?.pageTexts).toEqual({
      3: "第 3 页正文",
    });
  });

  it("空对话不落盘：没有轮次的对话不进写盘", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    expect(
      (await loadConversationDocument(ATTACHMENT_KEY)).status,
      "打开时不写盘",
    ).toBe("absent");

    handle.setDraftText("什么是注意力机制？");
    await handle.ask();
    const first = handle.state().conversation.id;
    await handle.newConversation();
    const empty = handle.state().conversation.id;
    expect(empty).not.toBe(first);
    await handle.rename(empty, "空对话改名");

    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(stored?.conversations.map((item) => item.id)).toEqual([first]);
  });

  it("携带全文的引用在发送时登记，流式中改名触发的写盘里已计入", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    await handle.setCarryFullText(true);
    const cached = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    const hash = Object.keys(cached?.fullTexts ?? {})[0];
    expect(hash, "打开携带全文后应缓存一份全文").toBeTruthy();

    run.hold();
    handle.setDraftText("什么是注意力机制？");
    const sending = handle.ask();
    await until(
      () => answerContent(handle) === "半截回答",
      "没有收到首个 delta",
    );
    await handle.rename(handle.state().conversation.id, "流式中改的名字");

    const midStream = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(
      midStream?.fullTexts?.[hash as string]?.referenceCount,
      "发送时应登记全文引用",
    ).toBe(1);
    expect(storedConversation(midStream)?.turns[0]).toMatchObject({
      material: { fullTextHash: hash },
    });

    finish(run);
    await sending;

    const settled = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(settled?.fullTexts?.[hash as string]?.referenceCount).toBe(1);
  });
});
