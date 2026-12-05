// Seam 2a：/retry 撤回三种终态、材料回填后重发、不自动发送与首轮标题联动。
// 真实 Enter 键、输入区 chip 与内联提示只能靠 `npm start` 人工检验。
import {
  applyAiTitle,
  ask,
  rename,
  retractLastTurn,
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
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { Model, Profile } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { Transport } from "../../src/modules/pipeline/transport";
import { selectionQuestionMaterial } from "../../src/modules/materials/materials";
import type { Selection } from "../../src/modules/draft/draft";
import { parseSlashCommand } from "../../src/modules/ui/composer";
import type { SidebarHandle } from "../../src/modules/ui/sidebar";
import { mountSidebar } from "../../src/modules/ui/sidebar";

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
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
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
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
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
  selection?: Selection;
  signal?: AbortSignal;
  onUpdate?: (progress: { content: string; reasoning: string }) => void;
}) {
  return ask({
    conversation: input.conversation,
    profile,
    model,
    apiKey: "test-key",
    question: input.question,
    attachment,
    transport: input.transport,
    ...(input.selection
      ? {
          pageTexts: input.selection.pageTexts,
          material: selectionQuestionMaterial(input.selection, false),
        }
      : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onUpdate ? { onUpdate: input.onUpdate } : {}),
    now: () => 1_700_000_100_000,
  });
}

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";
const PAGE_3_MARKER = "SEAM2-RETRY-PAGE";
const PAGE_3_TEXT = `${PAGE_3_MARKER} 第三页正文：注意力机制最早由机器翻译任务引入。`;

function fakePdfDocument(pages: Record<number, string>) {
  return {
    numPages: Math.max(0, ...Object.keys(pages).map((page) => Number(page))),
    getPage(pageNumber: number) {
      const text = pages[pageNumber];
      if (text === undefined) {
        return Promise.reject(new Error("page unavailable"));
      }
      return Promise.resolve({
        getTextContent() {
          return Promise.resolve({ items: [{ str: text, hasEOL: true }] });
        },
      });
    },
  };
}

/** 让主窗口当前阅读器指向假 `pdfDocument`；Zotero 不允许覆盖 `Zotero_Tabs` 时返回 null。 */
function stubReaderTab(win: any, pdfDocument: unknown): (() => void) | null {
  const tabID = "zah-retry-reader-tab";
  const originalTabs = Object.getOwnPropertyDescriptor(win, "Zotero_Tabs");
  try {
    Object.defineProperty(win, "Zotero_Tabs", {
      configurable: true,
      writable: true,
      value: { selectedID: tabID, selectedType: "reader" },
    });
  } catch {
    return null;
  }
  const readers = Zotero.Reader as unknown as {
    getByTabID(tabID: string): unknown;
  };
  const originalGetByTabID = readers.getByTabID;
  readers.getByTabID = (id: string) =>
    id === tabID
      ? { _iframeWindow: { PDFViewerApplication: { pdfDocument } } }
      : undefined;
  return () => {
    readers.getByTabID = originalGetByTabID;
    if (originalTabs) {
      Object.defineProperty(win, "Zotero_Tabs", originalTabs);
    } else {
      Reflect.deleteProperty(win, "Zotero_Tabs");
    }
  };
}

function mountBody(win: any): HTMLElement {
  const doc: Document = win.document;
  const host = doc.createElement("div");
  host.className = "zah-sidebar";
  host.style.cssText =
    "position:fixed;top:0;left:-2000px;width:372px;height:600px;";
  const wrap = doc.createElement("div");
  wrap.className = "zah-thread-wrap";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  wrap.append(thread);
  const composer = doc.createElement("div");
  composer.className = "zah-composer";
  composer.setAttribute("data-zah", "composer");
  host.append(wrap, composer);
  doc.documentElement.append(host);
  return host;
}

async function until(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (predicate()) {
      return;
    }
    await Zotero.Promise.delay(20);
  }
  throw new Error(message);
}

/** 等侧边栏发出提问请求，取回那条请求的 user 角色正文。 */
async function untilLastUserMessage(bodies: any[]): Promise<string> {
  const sent: any[] = [];
  await until(() => {
    sent.splice(
      0,
      sent.length,
      ...bodies.filter((body) => body.stream !== false),
    );
    return sent.length > 0;
  }, "侧边栏没有发出提问请求");
  const messages = sent[sent.length - 1].messages;
  return String(messages[messages.length - 1].content);
}

describe("/retry 与所见即所得历史（Seam 2a）", function () {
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

    const retractedOk = retractLastTurn({
      conversation: first.conversation,
      now: () => 1_700_000_200_000,
    });
    expect(retractedOk.retracted).to.equal(true);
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
    expect(errored.answer.status).to.equal("error");

    const retractedError = retractLastTurn({
      conversation: errored.conversation,
      now: () => 1_700_000_300_000,
    });
    expect(retractedError.retracted).to.equal(true);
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

    const retracted = retractLastTurn({
      conversation: {
        ...conversation,
        turns: [...conversation.turns, question("第二问"), answer("半截回答")],
      },
      now: () => 1_700_000_400_000,
    });
    expect(retracted.retracted).to.equal(true);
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

    const retracted = retractLastTurn({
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

    const retracted = retractLastTurn({
      conversation: manual,
      now: () => 1_700_000_900_000,
    });

    expect(retracted.retracted).to.equal(true);
    expect(retracted.conversation.title).to.equal("我的标题");
    expect(retracted.conversation.titleSource).to.equal("manual");
  });

  it("/retry 回填输入草稿时按所在页重取页文本", async function () {
    const key = testKey();
    const seeded = emptyConversation({
      turns: [
        {
          ...question("第二问"),
          material: {
            imageHashes: [],
            carryFullText: false,
            selection: { text: SELECTED_TEXT, pageNumbers: [3] },
          },
        },
        answer("半截回答"),
      ],
    });
    await writeConversationDocument(key, documentOf(seeded));

    const win = Zotero.getMainWindow() as any;
    expect(win, "未取到主窗口").to.exist;
    const hadAddonGlobal = Object.prototype.hasOwnProperty.call(
      globalThis,
      "addon",
    );
    if (!hadAddonGlobal) {
      Object.defineProperty(globalThis, "addon", {
        value: (Zotero as any).ZoteroAIHelper,
        configurable: true,
        writable: true,
      });
    }
    const originalProfiles: ProfilesDocument = await readProfiles();
    const originalLastProfileId = readLastProfileId();
    const restoreReader = stubReaderTab(
      win,
      fakePdfDocument({ 3: PAGE_3_TEXT }),
    );
    if (!restoreReader) {
      this.skip();
    }
    const body = mountBody(win);
    let handle: SidebarHandle | null = null;
    try {
      const profile = createProfile({
        name: "Seam2 撤回页全文",
        baseURL: "http://127.0.0.1:8787/v1",
        keyCipher: "seam2-retry-page",
      });
      const model = createModel({
        modelName: "seam2-echo",
        displayName: "Seam2 Echo",
      });
      let profiles = upsertProfile(emptyProfilesDocument(), profile);
      profiles = upsertModel(profiles, profile.id, model);
      profiles = setDefaultModel(profiles, profile.id, model.id);
      await writeProfiles(profiles);
      writeLastProfileId(profile.id);

      const run = routedTransport("忽略");
      handle = await mountSidebar({
        body,
        attachmentKey: key,
        libraryID: Zotero.Libraries.userLibraryID,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
        transport: run.transport,
      });

      const textarea = body.querySelector<HTMLTextAreaElement>(".zah-textarea");
      expect(textarea, "输入区缺少 textarea").to.exist;
      const sendButton = body.querySelector<HTMLButtonElement>(".zah-send");
      expect(sendButton, "输入区缺少发送按钮").to.exist;
      textarea!.value = "/retry";
      textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
      sendButton!.click();

      await until(
        () => textarea!.value === "第二问",
        "输入草稿没有回填撤回的提问",
      );
      expect(
        body.querySelector(".zah-selection-chip-label")?.textContent,
        "回填输入草稿丢了选中文字 chip",
      ).to.contain("选中文字 · 第 3 页");

      sendButton!.click();

      const lastUser = await untilLastUserMessage(run.bodies);
      expect(lastUser, "重发的请求体没有页全文块").to.contain("第 3 页全文：");
      expect(lastUser).to.contain(PAGE_3_MARKER);
      expect(lastUser).to.contain(SELECTED_TEXT);
    } finally {
      handle?.dispose();
      body.remove();
      restoreReader();
      await writeProfiles(originalProfiles);
      writeLastProfileId(originalLastProfileId);
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    }
  });
});
