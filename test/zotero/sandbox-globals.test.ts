// Seam 2a：插件沙箱（Cu.Sandbox 的 wantGlobalProperties 白名单）里没有 AbortController，
// 摘掉测试作用域的全局后，发送路径仍必须推进。依据见 docs/agents/zotero-host-constraints.md「插件沙箱缺失的 Web 全局」。
import type {
  Conversation,
  ConversationDocument,
} from "../../src/modules/conversation/schema";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import { conversationFilePath } from "../../src/modules/conversation/store";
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
import { createSidebarHost } from "./sidebarHost";

/** 关闭端口：连接立刻被拒，发送路径不必依赖任何本地服务。 */
const DEAD_BASE_URL = "http://127.0.0.1:9/v1";
const KEY_CIPHER = "seam2-sandbox-globals";

let profileId = "";
let modelId = "";

function documentOf(): ConversationDocument {
  const conversation: Conversation = {
    id: "conversation-sandbox",
    title: "沙箱全局",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    carryFullText: false,
    currentProfileId: profileId,
    modelByProfile: { [profileId]: modelId },
    turns: [],
  };
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID: 1,
    activeConversationId: conversation.id,
    conversations: [conversation],
  };
}

async function waitFor<T>(
  probe: () => T | null | undefined,
  timeout: number,
  label: string,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value) {
      return value;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`等待超时：${label}`);
    }
    await Zotero.Promise.delay(100);
  }
}

describe("插件沙箱缺 AbortController 时仍能发送（Seam 2a）", function () {
  this.timeout(40000);

  let win: any;
  let key = "";
  let original: ProfilesDocument;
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
      name: "Seam2 沙箱全局",
      baseURL: DEAD_BASE_URL,
      keyCipher: KEY_CIPHER,
    });
    profileId = profile.id;
    const model = createModel({ modelName: "seam2-sandbox" });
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
    if (key) {
      await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
      key = "";
    }
    const styles = win.document.querySelectorAll("link[data-zah-style]");
    for (const style of Array.from<Element>(styles)) {
      style.remove();
    }
  });

  it("发送不再依赖全局 AbortController，失败时提问退回输入区并给出危险通知", async function () {
    key = `ZAHABORT${Date.now().toString(36).toUpperCase()}`;

    const scope = globalThis as { AbortController?: unknown };
    const originalCtor = scope.AbortController;
    let globalUsed = false;
    scope.AbortController = function missingAbortController() {
      globalUsed = true;
      throw new ReferenceError("AbortController is not defined");
    };
    try {
      body = mountBody();
      handle = await mountSidebar({
        body,
        attachmentKey: key,
        libraryID: 1,
        title: "沙箱全局探针",
        abstract: "本文用来验证插件沙箱缺全局时的发送路径。",
        setHeaderTitle() {},
      });

      const textarea = body.querySelector<HTMLTextAreaElement>(".zah-textarea");
      expect(textarea, "输入区缺少 textarea").to.exist;
      textarea!.value = "沙箱全局探针";
      textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));

      const sendButton = body.querySelector<HTMLButtonElement>(".zah-send");
      expect(sendButton, "输入区缺少发送按钮").to.exist;
      expect(sendButton!.disabled, "有输入草稿后发送按钮仍禁用").to.equal(
        false,
      );
      sendButton!.click();

      const notice = await waitFor(
        () => {
          const element = body!.querySelector<HTMLElement>(".zah-notice");
          return element && !element.hidden && element.dataset.kind === "danger"
            ? element
            : null;
        },
        15000,
        "失败没有给出危险通知",
      );
      expect(notice.textContent, "通知没有给出可读摘要").to.contain(
        "请求未完成：",
      );

      // 一个字都没收到的失败不成一轮：提问退回输入区，对话区不留出错行。
      expect(body.querySelector(".zah-question"), "对话里多了出错的一轮").to.be
        .null;
      expect(
        body.querySelector<HTMLTextAreaElement>(".zah-textarea")?.value,
        "提问没有退回输入区",
      ).to.equal("沙箱全局探针");
      expect(globalUsed, "发送路径仍在用沙箱里不存在的全局").to.equal(false);
    } finally {
      scope.AbortController = originalCtor;
    }
  });
});
