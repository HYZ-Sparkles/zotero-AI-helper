// Seam 2a：在真实主窗口里确认输入草稿不重建对话区（每次按键的对话区重建量 = 0）。
// 长对话下的流式增量与截图级卡顿观感仍靠 `npm start` 人工检验。
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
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
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { SidebarHandle } from "../../src/modules/ui/sidebar";
import { mountSidebar } from "../../src/modules/ui/sidebar";

const MODEL_NAME = "seam2-echo";
const ROUNDS = 3;

let profileId = "";
let modelId = "";

function question(index: number): QuestionTurn {
  return {
    kind: "question",
    id: `question-${index}`,
    text: `第 ${index} 个问题：这篇文献的结论是什么？`,
    createdAt: 1_700_000_000_000 + index,
    material: { imageHashes: [], carryFullText: false },
    profileId,
    modelId,
  };
}

function answer(index: number): AnswerTurn {
  return {
    kind: "answer",
    id: `answer-${index}`,
    content: `第 ${index} 个回答：注意力机制综述的结论如下。`,
    status: "ok",
  };
}

function conversation(): Conversation {
  const turns: Array<QuestionTurn | AnswerTurn> = [];
  for (let index = 1; index <= ROUNDS; index++) {
    turns.push(question(index), answer(index));
  }
  return {
    id: "conversation-draft",
    title: "输入草稿",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: false,
    currentProfileId: profileId,
    modelByProfile: { [profileId]: modelId },
    turns,
  };
}

function documentOf(item: Conversation): ConversationDocument {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID: 1,
    activeConversationId: item.id,
    conversations: [item],
  };
}

describe("输入草稿不重建对话区（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let conversationKey = "";
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let handle: SidebarHandle | null = null;
  let body: HTMLElement | null = null;
  let hadAddonGlobal = false;

  function mountBody(): HTMLElement {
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

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    const instance = (Zotero as any).ZoteroAIHelper;
    expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
    hadAddonGlobal = Object.prototype.hasOwnProperty.call(globalThis, "addon");
    if (!hadAddonGlobal) {
      Object.defineProperty(globalThis, "addon", {
        value: instance,
        configurable: true,
        writable: true,
      });
    }
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: "Seam2 输入草稿验证",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: "oskv1:seam2-draft-typing",
    });
    profileId = profile.id;
    const model = createModel({
      modelName: MODEL_NAME,
      displayName: "Seam2 Echo",
    });
    modelId = model.id;
    let profiles = upsertProfile(emptyProfilesDocument(), profile);
    profiles = upsertModel(profiles, profile.id, model);
    profiles = setDefaultModel(profiles, profile.id, model.id);
    await writeProfiles(profiles);
    writeLastProfileId(profile.id);
  });

  after(async function () {
    await writeProfiles(original);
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
    if (conversationKey) {
      await IOUtils.remove(conversationFilePath(conversationKey), {
        ignoreAbsent: true,
      });
    }
  });

  it("连续输入十次按键不产生对话区 DOM 变更", async function () {
    conversationKey = `ZAHDRAFT${Date.now().toString(36).toUpperCase()}`;
    await writeConversationDocument(
      conversationKey,
      documentOf(conversation()),
    );

    body = mountBody();
    handle = await mountSidebar({
      body,
      attachmentKey: conversationKey,
      libraryID: 1,
      title: "注意力机制综述",
      abstract: "本文综述注意力机制。",
      setHeaderTitle() {},
    });

    const threadRoot = body.querySelector<HTMLElement>(".zah-thread");
    expect(threadRoot, "侧边栏缺少对话区容器").to.exist;
    expect(
      threadRoot!.querySelectorAll(".zah-question"),
      "种子对话没有渲染出来",
    ).to.have.length(ROUNDS);

    const textarea = body.querySelector<HTMLTextAreaElement>(".zah-textarea");
    expect(textarea, "输入区缺少 textarea").to.exist;
    const sendButton = body.querySelector<HTMLButtonElement>(".zah-send");
    expect(sendButton, "输入区缺少发送按钮").to.exist;
    expect(sendButton!.disabled, "空输入草稿时发送按钮可用").to.equal(true);

    const before = Array.from(threadRoot!.children);
    const threadMutations: MutationRecord[] = [];
    const observer = new win.MutationObserver((records: MutationRecord[]) => {
      threadMutations.push(...records);
    });
    observer.observe(threadRoot!, { childList: true, subtree: true });
    try {
      for (let index = 1; index <= 10; index++) {
        textarea!.value = "这篇文献".slice(0, index);
        textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
      }
      await Zotero.Promise.delay(20);
    } finally {
      observer.disconnect();
    }

    expect(
      threadMutations.length,
      "输入草稿时对话区被重建（每次按键的 childList 记录数应恒为 0）",
    ).to.equal(0);
    expect(
      Array.from(threadRoot!.children).every(
        (node, index) => node === before[index],
      ),
      "输入草稿后对话区子节点被替换",
    ).to.equal(true);
    expect(Array.from(threadRoot!.children)).to.have.length(before.length);

    expect(textarea!.value, "输入草稿没有留在输入框里").to.equal("这篇文献");
    expect(sendButton!.disabled, "有输入草稿后发送按钮仍禁用").to.equal(false);
  });
});
