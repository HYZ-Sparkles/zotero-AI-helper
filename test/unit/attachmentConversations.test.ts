import { ReadableStream } from "node:stream/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openAttachmentConversations,
  resetSidebarsAfterClearAll,
  type AttachmentConversations,
  type ChangeMark,
} from "../../src/modules/conversation/attachmentConversations";
import type {
  AnswerTurn,
  ConversationDocument,
} from "../../src/modules/conversation/schema";
import * as conversationService from "../../src/modules/conversation/service";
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
import {
  installHostStorage,
  hostStorage,
} from "../../src/modules/storage/hostStorage";
import { imageFilePath, saveImage } from "../../src/modules/images/store";
import { deriveSidebarState } from "../../src/modules/ui/state";
import {
  answerChunk,
  DONE,
  defaultModel,
  defaultProfile,
  errorResponse,
  reasoningChunk,
  recordTransport,
  scriptedSSE,
  sseData,
  until,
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

/** 图片要先通过输入层才进得了输入草稿，非多模态模型会直接拒图。 */
function profilesWithMultimodalModel() {
  const profile = { ...defaultProfile, keyCipher: TEST_KEY };
  const model = { ...defaultModel, multimodal: true };
  let document = upsertProfile(emptyProfilesDocument(), profile);
  document = upsertModel(document, profile.id, model);
  return setDefaultModel(document, profile.id, model.id);
}

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);

/** 输入层要解码与重编码图片：假窗口把字节原样当 PNG 交回，不碰真 canvas。 */
function imageIntakeWindow(bytes: Uint8Array): Window {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {} }),
    toBlob: (callback: (blob: Blob | null) => void) =>
      callback(new Blob([bytes], { type: "image/png" })),
  };
  const image = {
    src: "",
    naturalWidth: 4,
    naturalHeight: 4,
    decode: () => Promise.resolve(),
  };
  return {
    document: {
      createElementNS: (_namespace: string, tagName: string) =>
        tagName === "img" ? image : canvas,
    },
    URL: { createObjectURL: () => "blob:fake", revokeObjectURL: () => {} },
  } as unknown as Window;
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
  options: {
    transport?: Transport;
    pages?: Record<number, string>;
    window?: () => Window | null;
  } = {},
): Promise<AttachmentConversations> {
  const pages = options.pages;
  return openAttachmentConversations({
    attachmentKey: ATTACHMENT_KEY,
    libraryID: 1,
    title: "注意力机制综述",
    abstract: "本文综述了注意力机制在自然语言处理中的研究进展。",
    transport: options.transport,
    window: options.window ?? (() => null),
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

describe("S2-3.3 / 6.3 / 6.4 一份 PDF 附件的对话 handle", () => {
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

  it("发送成功路径：首轮的 AI 标题落地并写盘", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    handle.setDraftText("什么是注意力机制？");
    await handle.ask();

    await until(
      () => handle.state().conversation.title === "注意力机制入门",
      "AI 标题没有落地",
      { attempts: 100 },
    );
    expect(handle.state().conversation.titleSource).toBe("ai");
    const stored = storedConversation(
      (await loadConversationDocument(ATTACHMENT_KEY)).document,
    );
    expect(stored?.title, "AI 标题没有写盘").toBe("注意力机制入门");
    expect(stored?.titleSource).toBe("ai");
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

  it("清空全部对话后已打开的 handle 回到空对话，之后的写盘不写回已清空的对话", async () => {
    const run = controlledTransport();
    const handle = await openHandle({ transport: run.transport });
    handle.setDraftText("被清空的一问");
    await handle.ask();
    const cleared = handle.state().conversation.id;
    await handle.rename(cleared, "被清空的对话");
    expect(
      (
        await loadConversationDocument(ATTACHMENT_KEY)
      ).document?.conversations.map((item) => item.id),
      "清空前没有落盘",
    ).toEqual([cleared]);

    resetSidebarsAfterClearAll();

    expect(
      handle.state().conversation.id,
      "handle 还停在已清空的对话",
    ).not.toBe(cleared);
    expect(handle.state().conversation.turns, "清空后对话里还有轮次").toEqual(
      [],
    );
    expect(handle.state().conversation.title, "标题没有回落").toBe("新对话");

    handle.setDraftText("清空后的新一问");
    await handle.ask();

    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(
      stored?.conversations.map((item) => item.id),
      "已清空的对话被写回",
    ).toEqual([handle.state().conversation.id]);
    expect(stored?.conversations[0]?.turns[0]).toMatchObject({
      kind: "question",
      text: "清空后的新一问",
    });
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
  it("一个字都没收到的失败不成一轮：材料退回输入草稿、引用回落、danger 通知", async () => {
    await writeProfiles(profilesWithMultimodalModel());
    const recorded = recordTransport(() => errorResponse(429, "rate limited"));
    const handle = await openHandle({
      transport: recorded.transport,
      window: () => imageIntakeWindow(PNG_BYTES),
      pages: { 2: "第 2 页正文" },
    });
    await handle.setCarryFullText(true);
    const cachedHash = Object.keys(
      (await loadConversationDocument(ATTACHMENT_KEY)).document?.fullTexts ??
        {},
    )[0];
    expect(cachedHash, "打开携带全文后应缓存一份全文").toBeTruthy();

    await handle.addDraftImages([
      new File([PNG_BYTES], "a.png", { type: "image/png" }),
    ]);
    const image = handle.state().draft.images[0];
    expect(image, "图片没有进入输入草稿").toBeTruthy();
    handle.setDraftSelection({
      text: "选中文字",
      pageNumbers: [2],
      pageTexts: { 2: "第 2 页正文" },
    });
    handle.setDraftText("限流的问题");

    await handle.ask();

    expect(
      handle.state().conversation.turns,
      "零内容失败在对话里留下了一轮",
    ).toEqual([]);
    expect(handle.state().draft.text, "提问没有退回输入草稿").toBe(
      "限流的问题",
    );
    expect(
      handle.state().draft.selection?.pageTexts,
      "选中文字没有按页重取页文本",
    ).toEqual({ 2: "第 2 页正文" });
    expect(
      handle.state().draft.images.map((entry) => entry.hash),
      "图片条目没有退回输入草稿",
    ).toEqual([image.hash]);
    expect(handle.state().notice).toEqual({
      text: "请求未完成：请求过于频繁",
      kind: "danger",
    });

    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(stored?.fullTexts?.[cachedHash], "全文引用没有回落").toBeUndefined();
    expect(
      stored?.images?.[image.hash],
      "图片引用没有回落到发送前",
    ).toBeUndefined();
    expect(
      await hostStorage().exists(imageFilePath(image.hash)),
      "退回输入草稿的图片文件被删了，重发时会被静默跳过",
    ).toBe(true);
  });

  it("网络错误同样不成一轮，提问退回输入草稿", async () => {
    const recorded = recordTransport(() => {
      throw new TypeError("NetworkError");
    });
    const handle = await openHandle({ transport: recorded.transport });
    handle.setDraftText("网络问题");

    await handle.ask();

    expect(
      handle.state().conversation.turns,
      "网络错误在对话里留下了一轮",
    ).toEqual([]);
    expect(handle.state().draft.text).toBe("网络问题");
    expect(handle.state().notice).toEqual({
      text: "请求未完成：网络请求失败",
      kind: "danger",
    });
  });

  it("askModel 抛错且一个字都没收到时不成一轮，提问退回输入草稿", async () => {
    const handle = await openHandle();
    const failing = vi
      .spyOn(conversationService, "ask")
      .mockRejectedValue(new Error("装配失败"));
    try {
      handle.setDraftText("抛错的问题");
      await handle.ask();
    } finally {
      failing.mockRestore();
    }

    expect(
      handle.state().conversation.turns,
      "askModel 抛错在对话里留下了一轮",
    ).toEqual([]);
    expect(handle.state().draft.text, "提问没有退回输入草稿").toBe(
      "抛错的问题",
    );
    expect(handle.state().notice).toEqual({
      text: "请求未能发出：请求失败",
      kind: "danger",
    });

    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(
      stored?.conversations ?? [],
      "落盘里留下了一条没有 errorText 的空 stopped 轮",
    ).toEqual([]);
  });

  it("danger 通知在 dismissNotice 之前一直存在", async () => {
    const recorded = recordTransport(() => errorResponse(429, "rate limited"));
    const handle = await openHandle({ transport: recorded.transport });
    handle.setDraftText("限流的问题");
    await handle.ask();
    const danger = handle.state().notice;
    expect(danger?.kind).toBe("danger");

    handle.setDraftText("又打了几个字");
    handle.setDraftSelection(null);

    expect(handle.state().notice, "danger 通知自己消失了").toEqual(danger);
    handle.dismissNotice();
    expect(handle.state().notice).toBeNull();
  });

  it("下一次发送清空 danger 通知", async () => {
    let calls = 0;
    const recorded = recordTransport((_url, init) => {
      const body =
        typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      if (body?.stream === false) {
        return nonStreamingResponse("注意力机制入门");
      }
      calls += 1;
      return calls === 1
        ? errorResponse(429, "rate limited")
        : scriptedSSE([sseData(answerChunk("回答")), DONE]);
    });
    const handle = await openHandle({ transport: recorded.transport });
    handle.setDraftText("限流的问题");
    await handle.ask();
    expect(handle.state().notice?.kind).toBe("danger");

    await handle.ask();

    expect(handle.state().notice, "发送后 danger 通知还在").toBeNull();
    expect(handle.state().conversation.turns).toHaveLength(2);
  });

  it("新建对话清空 danger 通知", async () => {
    let calls = 0;
    const recorded = recordTransport((_url, init) => {
      const body =
        typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      if (body?.stream === false) {
        return nonStreamingResponse("注意力机制入门");
      }
      calls += 1;
      return calls === 2
        ? errorResponse(429, "rate limited")
        : scriptedSSE([sseData(answerChunk("回答")), DONE]);
    });
    const handle = await openHandle({ transport: recorded.transport });
    handle.setDraftText("第一问");
    await handle.ask();
    handle.setDraftText("第二问");
    await handle.ask();
    expect(handle.state().notice?.kind).toBe("danger");

    await handle.newConversation();

    expect(handle.state().notice, "新建对话后 danger 通知还在").toBeNull();
  });

  it("切换对话清空 danger 通知", async () => {
    let calls = 0;
    const recorded = recordTransport((_url, init) => {
      const body =
        typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      if (body?.stream === false) {
        return nonStreamingResponse("注意力机制入门");
      }
      calls += 1;
      return calls === 3
        ? errorResponse(429, "rate limited")
        : scriptedSSE([sseData(answerChunk("回答")), DONE]);
    });
    const handle = await openHandle({ transport: recorded.transport });
    handle.setDraftText("第一问");
    await handle.ask();
    const first = handle.state().conversation.id;
    await handle.newConversation();
    handle.setDraftText("第二问");
    await handle.ask();
    handle.setDraftText("第三问");
    await handle.ask();
    expect(handle.state().notice?.kind).toBe("danger");

    await handle.switchTo(first);

    expect(handle.state().notice, "切换对话后 danger 通知还在").toBeNull();
  });

  it("/retry 撤回带图片与全文的末轮：引用回落、图片退回输入草稿、文件保留", async () => {
    const image = await saveImage({
      mimeType: "image/png",
      width: 4,
      height: 4,
      bytes: PNG_BYTES,
    });
    const fullTextHash = "full-text-hash";
    const seeded: ConversationDocument = {
      ...emptyConversationDocument(1),
      activeConversationId: "conversation-seeded",
      images: { [image.hash]: { ...image, referenceCount: 1 } },
      fullTexts: {
        [fullTextHash]: {
          hash: fullTextHash,
          text: "第 2 页正文",
          referenceCount: 1,
        },
      },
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
                imageHashes: [image.hash],
                carryFullText: false,
                selection: { text: "选中文字", pageNumbers: [2] },
                fullTextHash,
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
    const handle = await openHandle({ pages: { 2: "第 2 页正文" } });

    await handle.retry();

    expect(handle.state().conversation.turns, "撤回最后一轮").toEqual([]);
    expect(handle.state().draft.images.map((entry) => entry.hash)).toEqual([
      image.hash,
    ]);
    const stored = (await loadConversationDocument(ATTACHMENT_KEY)).document;
    expect(stored?.images?.[image.hash], "图片引用没有回落").toBeUndefined();
    expect(
      stored?.fullTexts?.[fullTextHash],
      "全文引用没有回落",
    ).toBeUndefined();
    expect(
      await hostStorage().exists(imageFilePath(image.hash)),
      "退回输入草稿的图片文件被删了，重发时会被静默跳过",
    ).toBe(true);
  });
});
