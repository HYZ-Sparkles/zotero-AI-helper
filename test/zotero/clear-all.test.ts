// Seam 2a：清空全部对话后已挂载的侧边栏回到空状态，后续写盘不再把已删对话写回。
// 真实重启后的现场核对用 `npm start` 人工检验（偏好面板的清空入口已由 #29 移除）。
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import { clearAllConversations } from "../../src/modules/conversation/trash";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument as Profiles } from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import { resetSidebarsAfterClearAll } from "../../src/modules/conversation/attachmentConversations";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import { createSidebarHost } from "./sidebarHost";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

function testKey(): string {
  let key = "CLR";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  return key;
}

function question(): QuestionTurn {
  return {
    kind: "question",
    id: "question-clear",
    text: "清空前提出的问题",
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText: false },
    profileId: "profile-clear",
    modelId: "model-clear",
  };
}

function answer(): AnswerTurn {
  return {
    kind: "answer",
    id: "answer-clear",
    content: "清空前得到的回答",
    status: "ok",
  };
}

function conversation(): Conversation {
  return {
    id: "conversation-clear",
    title: "清空前",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: false,
    currentProfileId: "profile-clear",
    modelByProfile: { "profile-clear": "model-clear" },
    turns: [question(), answer()],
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

async function until(
  check: () => boolean | Promise<boolean>,
  message: string,
): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${message}`);
    }
    await Zotero.Promise.delay(20);
  }
}

describe("清空全部对话后的侧边栏（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let key = "";
  let original: Profiles;
  let originalLastProfileId = "";
  let handle: SidebarHandle | null = null;
  let body: HTMLElement | null = null;
  let hadAddonGlobal = false;

  function mountBody(): HTMLElement {
    const doc: Document = win.document;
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
      name: "Seam2 清空验证",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: "oskv1:seam2-clear-all",
    });
    const model = createModel({
      modelName: "seam2-echo",
      displayName: "Seam2 Echo",
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    document = setDefaultModel(document, profile.id, model.id);
    await writeProfiles(document);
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
    await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
    const styles = win.document.querySelectorAll("link[data-zah-style]");
    for (const style of Array.from<Element>(styles)) {
      style.remove();
    }
  });

  it("回到空对话，之后的写盘不把已清空的对话写回", async function () {
    key = testKey();
    await writeConversationDocument(key, documentOf(conversation()));

    body = mountBody();
    handle = await mountSidebar({
      body,
      attachmentKey: key,
      libraryID: 1,
      title: "注意力机制综述",
      abstract: "本文综述注意力机制。",
      setHeaderTitle() {},
    });

    expect(body.querySelectorAll(".zah-question")).to.have.length(1);

    await clearAllConversations();
    resetSidebarsAfterClearAll();

    expect(body.querySelectorAll(".zah-question")).to.have.length(0);
    expect(body.querySelector(".zah-empty"), "未回到空对话").to.exist;
    expect((await loadConversationDocument(key)).status).to.equal("absent");

    const modelButton =
      body.querySelector<HTMLButtonElement>(".zah-model-button");
    expect(modelButton, "输入区缺少模型按钮").to.exist;
    modelButton?.click();
    const menuItem = (win.document as Document).querySelector<HTMLElement>(
      ".zah-model-menu .zah-menu-item",
    );
    expect(menuItem, "模型菜单没有可选项").to.exist;
    menuItem?.click();

    await until(
      async () => (await loadConversationDocument(key)).status === "loaded",
      "写盘完成",
    );
    const written = await loadConversationDocument(key);
    expect(
      written.document?.conversations ?? [],
      "清空后侧边栏把已删对话写回",
    ).to.have.length(0);
  });
});
