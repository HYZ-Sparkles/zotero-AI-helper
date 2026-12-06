// Seam 2a：真实 Zotero 里的对话区材料条与出错行文案。
// 真实划选、真实失败请求与 /retry 的现场操作用 `npm start` 人工检验。
import type {
  AnswerTurn,
  Conversation,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import type {
  Model,
  Profile,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import {
  PROFILES_SCHEMA_VERSION,
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { SidebarState } from "../../src/modules/ui/state";
import { emptyDraft } from "../../src/modules/draft/draft";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import { createThread } from "../../src/modules/ui/thread";
import { createSidebarHost } from "./sidebarHost";

const profile: Profile = {
  id: "profile-thread",
  name: "本地假服务",
  baseURL: "http://127.0.0.1:8787/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-thread",
  modelName: "seam2-echo",
  displayName: "思考过程模型",
  contextWindow: 128000,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

function profilesOf(): ProfilesDocument {
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [profile],
    models: { [profile.id]: [model] },
  };
}

function questionTurn(carryFullText: boolean): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text: "这篇文献的结论是什么？",
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText },
    profileId: profile.id,
    modelId: model.id,
  };
}

function conversationOf(
  question: QuestionTurn,
  answer: AnswerTurn | null,
): Conversation {
  return {
    id: "conversation-thread",
    title: "结论",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: question.material.carryFullText,
    currentProfileId: profile.id,
    modelByProfile: { [profile.id]: model.id },
    turns: answer ? [question, answer] : [question],
  };
}

function stateOf(conversation: Conversation): SidebarState {
  return deriveSidebarState({
    conversation,
    profiles: profilesOf(),
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
  });
}

interface Probe {
  thread: HTMLElement;
  render(state: SidebarState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const wrap = doc.createElement("div");
  wrap.className = "zah-thread-wrap";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  wrap.append(thread);
  doc.documentElement!.append(wrap);

  const renderThread = createThread(thread);
  return {
    thread,
    render(state: SidebarState) {
      renderThread(state);
    },
    remove() {
      wrap.remove();
    },
  };
}

describe("对话区材料条与出错行（Seam 2a）", function () {
  let probe: Probe;

  beforeEach(function () {
    probe = mountProbe(Zotero.getMainWindow());
  });

  afterEach(function () {
    probe.remove();
  });

  it("携带全文的那一轮在材料条里显示纯文字状态", function () {
    probe.render(stateOf(conversationOf(questionTurn(true), null)));

    const note = probe.thread.querySelector<HTMLElement>(".zah-materials-note");
    expect(note, "未渲染携带全文状态").to.exist;
    expect(note?.textContent).to.equal("携带全文");
  });

  it("没有携带全文的那一轮不显示该状态", function () {
    probe.render(stateOf(conversationOf(questionTurn(false), null)));

    expect(probe.thread.querySelector(".zah-materials-note")).to.equal(null);
  });

  it("流式中的提问块排在思考过程条与回答之前", function () {
    const question = questionTurn(false);
    const streamingState = deriveSidebarState({
      conversation: {
        ...conversationOf(question, null),
        turns: [
          question,
          {
            kind: "answer",
            id: "answer-streaming",
            content: "正在生成的回答",
            reasoning: "正在生成的思考过程",
            status: "streaming",
          },
        ],
      },
      profiles: profilesOf(),
      draft: emptyDraft(),
      notice: null,
      unknownCommand: null,
      images: {},
    });

    probe.render(streamingState);

    expect(
      Array.from(probe.thread.children).map((child) => child.className),
      "提问块必须排在流式回答之前",
    ).to.deep.equal(["zah-question", "zah-answer"]);
    expect(
      probe.thread.querySelector(".zah-question-text")?.textContent,
    ).to.equal(question.text);
    expect(
      probe.thread
        .querySelector(".zah-answer")
        ?.firstElementChild?.classList.contains("zah-reasoning"),
      "思考过程条在回答正文之上",
    ).to.equal(true);
    expect(probe.thread.textContent).to.contain("思考中…");
  });

  it("出错行给出可读摘要，并提示 /retry 可以撤回这一轮", function () {
    const answer: AnswerTurn = {
      kind: "answer",
      id: "answer-1",
      content: "",
      status: "error",
      errorText: "超过模型的上下文窗口，建议关闭携带全文或新建对话后重试",
    };
    probe.render(stateOf(conversationOf(questionTurn(false), answer)));

    const row = probe.thread.querySelector<HTMLElement>(".zah-error");
    expect(row, "未渲染出错行").to.exist;
    expect(row?.textContent).to.contain("回答失败：");
    expect(row?.textContent).to.contain("超过模型的上下文窗口");

    const hint = row?.querySelector<HTMLElement>(".zah-error-hint");
    expect(hint, "出错行缺少 /retry 提示").to.exist;
    expect(hint?.textContent).to.contain("/retry");
    expect(row?.textContent).to.contain(
      "该模型可能不接受 temperature，可在模型详情里关闭",
    );
  });

  describe("经真侧边栏发送一轮（Seam 2a）", function () {
    this.timeout(30000);

    const ANSWER = "注意力机制是一种加权求和方法。";
    let win: any;
    let body: HTMLElement | null = null;
    let handle: SidebarHandle | null = null;
    let key = "";
    let originalProfiles: ProfilesDocument;
    let originalLastProfileId: string;
    let hadAddonGlobal = false;

    function testKey(): string {
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      let value = "THR";
      while (value.length < 12) {
        value += chars[Math.floor(Math.random() * chars.length)];
      }
      return value;
    }

    /**
     * 真 `fetch` 打真 HTTP：`scripts/e2e.mjs` 在同一端口起了应答服务，先挂 400ms
     * 再发 SSE。脚本化 transport 返回的 promise 在插件侧不会兑现，所以这里不注入。
     */
    const ANSWER_BASE_URL = "http://127.0.0.1:8977/v1";

    function mountBody(doc: Document): HTMLElement {
      const host = createSidebarHost(doc);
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
      doc.documentElement!.append(host);
      return host;
    }

    async function until(
      predicate: () => boolean | Promise<boolean>,
      message: string,
    ): Promise<void> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (await predicate()) {
          return;
        }
        await Zotero.Promise.delay(20);
      }
      throw new Error(message);
    }

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      const instance = (Zotero as any).ZoteroAIHelper;
      expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
      hadAddonGlobal = Object.prototype.hasOwnProperty.call(
        globalThis,
        "addon",
      );
      if (!hadAddonGlobal) {
        Object.defineProperty(globalThis, "addon", {
          value: instance,
          configurable: true,
          writable: true,
        });
      }
      originalProfiles = await readProfiles();
      originalLastProfileId = readLastProfileId();

      const sentProfile = createProfile({
        name: "Seam2 对话区发送",
        baseURL: ANSWER_BASE_URL,
        keyCipher: "seam2-thread-send",
      });
      const sentModel = createModel({
        modelName: "seam2-echo",
        displayName: "Seam2 Echo",
      });
      let document = upsertProfile(emptyProfilesDocument(), sentProfile);
      document = upsertModel(document, sentProfile.id, sentModel);
      document = setDefaultModel(document, sentProfile.id, sentModel.id);
      await writeProfiles(document);
      writeLastProfileId(sentProfile.id);
    });

    after(async function () {
      await writeProfiles(originalProfiles);
      writeLastProfileId(originalLastProfileId);
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    });

    afterEach(async function () {
      handle?.dispose();
      handle = null;
      body?.remove();
      body = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
      for (const style of Array.from<Element>(
        win.document.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
    });

    it("提问块先于回答上屏，回答完整落盘", async function () {
      key = testKey();
      body = mountBody(win.document as Document);
      handle = await mountSidebar({
        body,
        attachmentKey: key,
        libraryID: Zotero.Libraries.userLibraryID,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });

      const textarea = body.querySelector<HTMLTextAreaElement>(".zah-textarea");
      expect(textarea, "输入区缺少 textarea").to.exist;
      const sendButton = body.querySelector<HTMLButtonElement>(".zah-send");
      expect(sendButton, "输入区缺少发送按钮").to.exist;
      textarea!.value = "什么是注意力机制？";
      textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
      sendButton!.click();

      await until(
        () => body!.querySelector(".zah-question") !== null,
        "提问没有先进入对话区",
      );
      const threadRoot = body.querySelector<HTMLElement>(".zah-thread");
      expect(
        Array.from(threadRoot!.children).map((child) => child.className),
        "提问块必须排在流式回答之前",
      ).to.deep.equal(["zah-question", "zah-answer"]);
      expect(
        body.querySelector(".zah-question-text")?.textContent,
        "提问正文没有进入对话区",
      ).to.equal("什么是注意力机制？");
      expect(
        body.querySelector(".zah-answer-body")?.textContent?.trim(),
        "回答在提问之后才该到齐",
      ).to.equal("");

      let answerOnScreen = false;
      for (let attempt = 0; attempt < 200 && !answerOnScreen; attempt += 1) {
        answerOnScreen =
          body!.querySelector(".zah-answer-body")?.textContent?.trim() ===
          ANSWER;
        if (!answerOnScreen) {
          await Zotero.Promise.delay(20);
        }
      }
      if (!answerOnScreen) {
        const stored = await loadConversationDocument(key);
        const turns = stored.document?.conversations[0]?.turns ?? [];
        expect.fail(
          `回答没有完整上屏：回答块 ${
            body.querySelector(".zah-answer")?.outerHTML ?? "（无）"
          } / 盘上 ${JSON.stringify(turns[turns.length - 1])}`,
        );
      }

      await until(async () => {
        const stored = await loadConversationDocument(key);
        const turns = stored.document?.conversations[0]?.turns ?? [];
        const answer = turns[turns.length - 1];
        return answer?.kind === "answer" && answer.status === "ok";
      }, "回答没有完整落盘");
      const stored = await loadConversationDocument(key);
      const conversation = stored.document?.conversations[0];
      expect(conversation?.turns[0]).to.deep.include({
        kind: "question",
        text: "什么是注意力机制？",
      });
      expect(conversation?.turns[1]).to.deep.include({
        kind: "answer",
        status: "ok",
        content: ANSWER,
      });
    });
  });
});
