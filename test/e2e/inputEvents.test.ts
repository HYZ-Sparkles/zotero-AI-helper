// S2-8 / S2-9：真实输入事件——系统剪贴板与可信 Ctrl+V、输入法组合序列、可信滚轮下的滚动隔离、
// 强制 reduced-motion 后的「回到最新」。
// 剪贴板与可信按键的平台限制见 `docs/agents/zotero-host-constraints.md`「可信输入事件与系统剪贴板」：
// 图片写不进系统剪贴板，图片那半条走真 `ClipboardEvent` + 真 `DataTransfer`，文字那半条走真 Ctrl+V。
import type { ConversationDocument } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import {
  imageFilePath,
  removeImageFiles,
} from "../../src/modules/images/store";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
  type ProfilesDocument,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import { emptyDraft, withText } from "../../src/modules/draft/draft";
import { createComposer } from "../../src/modules/ui/composer";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import type { SidebarState } from "../../src/modules/ui/state";
import { createThread } from "../../src/modules/ui/thread";
import { imeAnswerText } from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { box, decodeBase64, PLAIN_PDF_BASE64 } from "./fixtures";
import { setContextPaneCollapsed, until } from "./harness";
import { createSidebarHost } from "./sidebarHost";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** 把上方原生 section 撑到超过上下文面板高度，滚轮用例才有可滚动的外层。 */
const ABSTRACT = Array.from(
  { length: 40 },
  (_, index) => `第 ${index + 1} 句摘要，用来撑出上下文面板的滚动高度。`,
).join("");

const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;
const IME_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/ime/v1`;

const PASTED_TEXT = "系统剪贴板里的这段文字";
const COMPOSED_TEXT = "组合中的文字";
const FOLLOW_UP_TEXT = "组合结束之后的对照提问";

const STYLE_SHEETS = [
  "tokens.css",
  "base.css",
  "thread.css",
  "composer.css",
  "menus.css",
  "answer.css",
];

async function waitFor<T>(
  probe: () => T | null | undefined,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) {
      return value as T;
    }
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${label}`);
    }
    await Zotero.Promise.delay(50);
  }
}

interface PasteRecord {
  trusted: boolean;
  types: string[];
  files: Array<{ name: string; type: string; size: number }>;
  defaultPrevented: boolean;
}

function recordPastes(win: any, textarea: HTMLTextAreaElement): PasteRecord[] {
  const records: PasteRecord[] = [];
  textarea.addEventListener("paste", (event: ClipboardEvent) => {
    records.push({
      trusted: event.isTrusted,
      types: Array.from(event.clipboardData?.types ?? []),
      files: Array.from(event.clipboardData?.files ?? []).map((file) => ({
        name: file.name,
        type: file.type,
        size: file.size,
      })),
      defaultPrevented: event.defaultPrevented,
    });
  });
  return records;
}

/**
 * 真 Ctrl+V。`windowUtils.sendKeyEvent` 在本版本已不存在，可信按键改由 `nsITextInputProcessor` 派发；
 * 修饰键要单独按下再抬起，否则 TIP 只看到一次普通 `v` 按键（见台账「可信输入事件与系统剪贴板」）。
 */
function pressCtrlV(win: any): void {
  const processor = (Components.classes as any)[
    "@mozilla.org/text-input-processor;1"
  ].createInstance((Components.interfaces as any).nsITextInputProcessor);
  expect(
    processor.beginInputTransactionForTests(win),
    "可信按键事务没有建立",
  ).to.equal(true);
  const control = { key: "Control", code: "ControlLeft", keyCode: 17 };
  const v = {
    key: "v",
    code: "KeyV",
    keyCode: 86,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  };
  processor.keydown(new win.KeyboardEvent("keydown", control));
  processor.keydown(new win.KeyboardEvent("keydown", v));
  processor.keyup(new win.KeyboardEvent("keyup", v));
  processor.keyup(new win.KeyboardEvent("keyup", control));
}

/** `windowUtils.sendWheelEvent(x, y, deltaX, deltaY, deltaZ, deltaMode, scrollMode, overflowX, overflowY, allowSwipe)`。 */
function sendWheel(win: any, x: number, y: number, deltaY: number): void {
  win.windowUtils.sendWheelEvent(x, y, 0, deltaY, 0, 0, 0, 0, 0, false);
}

async function pngBlob(win: any, width: number, height: number): Promise<Blob> {
  const doc: Document = win.document;
  const canvas = doc.createElementNS(XHTML_NS, "canvas") as HTMLCanvasElement;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.fillStyle = "#2f5ec4";
  context.fillRect(0, 0, width, height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (value) => (value ? resolve(value) : reject(new Error("PNG 编码失败"))),
      "image/png",
    );
  });
}

async function readClipboardText(win: any): Promise<string> {
  try {
    return await win.navigator.clipboard.readText();
  } catch {
    return "";
  }
}

interface SidebarProbe {
  host: HTMLElement;
  handle: SidebarHandle;
  textarea: HTMLTextAreaElement;
  thread: HTMLElement;
  composer: HTMLElement;
  remove(): Promise<void>;
}

interface ProfileFixture {
  restore(): Promise<void>;
}

/** 每个 describe 自己建一份指向假服务的供应商配置，结束后还原。 */
async function installProfileFixture(
  name: string,
  baseURL: string,
  keySuffix: string,
): Promise<ProfileFixture> {
  const original: ProfilesDocument = await readProfiles();
  const originalLastProfileId = readLastProfileId();
  const profile = createProfile({
    name,
    baseURL,
    keyCipher: `seam2-input-events-${keySuffix}`,
  });
  const model = createModel({
    modelName: "seam2-echo",
    displayName: "e2e 输入事件",
    multimodal: true,
  });
  let document = upsertProfile(emptyProfilesDocument(), profile);
  document = upsertModel(document, profile.id, model);
  document = setDefaultModel(document, profile.id, model.id);
  await writeProfiles(document);
  writeLastProfileId(profile.id);
  return {
    async restore() {
      await writeProfiles(original);
      writeLastProfileId(originalLastProfileId);
    },
  };
}

function addonGlobal(): void {
  const instance = (Zotero as any).ZoteroAIHelper;
  expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
  if (!Object.prototype.hasOwnProperty.call(globalThis, "addon")) {
    Object.defineProperty(globalThis, "addon", {
      value: instance,
      configurable: true,
      writable: true,
    });
  }
}

function dropAddonGlobal(): void {
  if (Object.prototype.hasOwnProperty.call(globalThis, "addon")) {
    Reflect.deleteProperty(globalThis, "addon");
  }
}

/** 真实侧边栏（真 `mountSidebar`），输入区是产品自己的那个 textarea。 */
async function mountRealSidebar(
  win: any,
  attachmentKey: string,
): Promise<SidebarProbe> {
  const doc: Document = win.document as Document;
  const host = createSidebarHost(doc, { unstyled: true });
  host.style.cssText =
    "position:fixed;top:0;left:0;width:372px;height:600px;display:flex;flex-direction:column;";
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

  const handle = await mountSidebar({
    body: host,
    attachmentKey,
    libraryID: Zotero.Libraries.userLibraryID,
    title: "输入事件探针",
    abstract: "用于真实输入事件的探针文献。",
    setHeaderTitle() {},
  });
  const textarea = await waitFor(
    () => host.querySelector<HTMLTextAreaElement>(".zah-textarea"),
    10000,
    "输入区 textarea",
  );
  return {
    host,
    handle,
    textarea,
    thread,
    composer,
    async remove() {
      handle.dispose();
      host.remove();
      for (const style of Array.from<Element>(
        doc.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
    },
  };
}

async function storedConversation(
  key: string,
): Promise<ConversationDocument | null> {
  const loaded = await loadConversationDocument(key);
  return loaded.status === "loaded"
    ? (loaded.document as ConversationDocument)
    : null;
}

/** `/ime/` 路由在回答里回显本路由收到的第几次流式请求。 */
function imeRequestNumber(answerText: string): number | null {
  const match = answerText.match(/输入法用例第 (\d+) 次请求/);
  return match ? Number(match[1]) : null;
}

/** 把对话区撑到可滚动的长度，reduced-motion 用例才有「回到最新」可点。 */
const LONG_ANSWER = Array.from(
  { length: 24 },
  (_, index) => `第 ${index + 1} 段回答，用来把对话区撑到可滚动的长度。`,
).join("\n\n");

describe("S2-8 / 9 真实输入事件", function () {
  this.timeout(120000);

  describe("S2-8.1 真实剪贴板与粘贴", function () {
    this.timeout(60000);

    let win: any;
    let fixture: ProfileFixture;
    let probe: SidebarProbe | null = null;
    let key = "";

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      addonGlobal();
      fixture = await installProfileFixture(
        "输入事件剪贴板",
        ANSWER_BASE_URL,
        "clipboard",
      );
    });

    after(async function () {
      await fixture.restore();
      dropAddonGlobal();
    });

    afterEach(async function () {
      await probe?.remove();
      probe = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
    });

    it("真 Ctrl+V 把系统剪贴板里的文字粘进输入区", async function () {
      const previous = await readClipboardText(win);
      try {
        await win.navigator.clipboard.writeText(PASTED_TEXT);
        expect(
          await win.navigator.clipboard.readText(),
          "系统剪贴板里读不到刚写入的文字",
        ).to.equal(PASTED_TEXT);

        key = `INPUTCV${Date.now()}`;
        probe = await mountRealSidebar(win, key);
        const pastes = recordPastes(win, probe.textarea);
        probe.textarea.focus();
        expect(
          (win.document as Document).activeElement === probe.textarea,
          "输入区没有拿到焦点",
        ).to.equal(true);

        pressCtrlV(win);
        await until(
          () => probe!.textarea.value === PASTED_TEXT,
          "真 Ctrl+V 没有把系统剪贴板里的文字粘进输入区",
          { timeoutMs: 5000 },
        );
        expect(pastes.length, "没有收到平台派发的 paste 事件").to.equal(1);
        expect(pastes[0].trusted, "paste 事件不是平台派发的可信事件").to.equal(
          true,
        );
        expect(pastes[0].types, "paste 事件里没有 text/plain").to.include(
          "text/plain",
        );
        expect(
          probe.composer.querySelectorAll(".zah-image-chip").length,
          "文字粘贴不该产出图片 chip",
        ).to.equal(0);

        probe.textarea.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
        await until(
          () => probe!.thread.querySelector(".zah-question-text") !== null,
          "粘贴进来的文字没有作为提问发出",
          { timeoutMs: 8000 },
        );
        expect(
          probe.thread.querySelector(".zah-question-text")?.textContent?.trim(),
          "提问正文不是粘贴进来的那段文字",
        ).to.equal(PASTED_TEXT);
      } finally {
        await win.navigator.clipboard.writeText(previous);
        expect(
          await win.navigator.clipboard.readText(),
          "剪贴板原内容没有还原",
        ).to.equal(previous);
      }
    });

    it("真 ClipboardEvent 里的图片经真 DataTransfer 进入输入区并落盘", async function () {
      key = `INPUTPASTE${Date.now()}`;
      probe = await mountRealSidebar(win, key);

      const blob = await pngBlob(win, 24, 16);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const file = new win.File([bytes], "clipboard.png", {
        type: "image/png",
      });
      const dataTransfer = new win.DataTransfer();
      dataTransfer.items.add(file);
      expect(
        Array.from(dataTransfer.files as unknown as File[]).map(
          (entry) => entry.type,
        ),
        "真 DataTransfer 里没有装进图片",
      ).to.deep.equal(["image/png"]);

      const event = new win.ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
      });
      // Gecko 的 ClipboardEvent 构造器忽略 clipboardData 初始化（实测：init 里的 DataTransfer
      // 不会出现在 event.clipboardData 上，files 恒为空），只能把真 DataTransfer 绑到事件上。
      Object.defineProperty(event, "clipboardData", { value: dataTransfer });
      const pastes = recordPastes(win, probe.textarea);
      probe.textarea.focus();
      probe.textarea.dispatchEvent(event);

      const chip = await waitFor(
        () => probe!.composer.querySelector<HTMLElement>(".zah-image-chip"),
        5000,
        "粘贴的图片没有进入输入区",
      );
      const hash = chip.dataset.hash ?? "";
      expect(hash, "图片 chip 没有 hash").to.not.equal("");
      expect(pastes.length, "paste 事件没有到达输入区").to.equal(1);
      expect(
        pastes[0].files.map((entry) => entry.type),
        "paste 事件里带的不是图片文件",
      ).to.deep.equal(["image/png"]);
      expect(
        pastes[0].defaultPrevented,
        "图片粘贴没有拦下默认行为，图片会同时当文字粘进输入区",
      ).to.equal(true);
      expect(probe.textarea.value, "图片粘贴不该往输入区写文字").to.equal("");

      probe.textarea.value = "贴进来的图片是什么？";
      probe.textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
      probe.composer.querySelector<HTMLButtonElement>(".zah-send")!.click();
      await until(
        async () => {
          const document = await storedConversation(key);
          return (document?.conversations[0]?.turns.length ?? 0) >= 2;
        },
        "带图片的一轮没有落盘",
        { timeoutMs: 8000 },
      );
      const stored = await storedConversation(key);
      const question = stored?.conversations[0]?.turns[0];
      expect(question?.kind, "第一条不是提问").to.equal("question");
      expect(
        (question as any)?.material?.imageHashes,
        "提问材料里没有这张粘贴进来的图片",
      ).to.deep.equal([hash]);
      expect(
        await IOUtils.exists(imageFilePath(hash)),
        "粘贴进来的图片没有落到数据目录",
      ).to.equal(true);
      await removeImageFiles([hash]);
    });
  });

  describe("S2-8.6 输入法组合序列", function () {
    this.timeout(60000);

    let win: any;
    let fixture: ProfileFixture;
    let probe: SidebarProbe | null = null;
    let key = "";

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      addonGlobal();
      fixture = await installProfileFixture(
        "输入事件输入法",
        IME_BASE_URL,
        "ime",
      );
    });

    after(async function () {
      await fixture.restore();
      dropAddonGlobal();
    });

    afterEach(async function () {
      await probe?.remove();
      probe = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
    });

    function compose(
      win: any,
      textarea: HTMLTextAreaElement,
      type: string,
      data: string,
    ): void {
      textarea.dispatchEvent(
        new win.CompositionEvent(type, {
          data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }

    function enter(
      win: any,
      textarea: HTMLTextAreaElement,
      isComposing: boolean,
    ): void {
      textarea.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Enter",
          keyCode: 13,
          isComposing,
          bubbles: true,
          cancelable: true,
        }),
      );
    }

    it("组合期间 Enter 不发送、组合结束后恰好一条请求且组合文字进输入区", async function () {
      key = `INPUTIME${Date.now()}`;
      probe = await mountRealSidebar(win, key);
      const textarea = probe.textarea;
      textarea.focus();

      // 组合开始 → 组合更新（编辑器把组合文字写进 textarea 并发 input）。
      compose(win, textarea, "compositionstart", "");
      for (const piece of ["组", "组合", COMPOSED_TEXT]) {
        compose(win, textarea, "compositionupdate", piece);
        textarea.value = piece;
        textarea.dispatchEvent(
          new win.CompositionEvent("input", {
            data: piece,
            isComposing: true,
            bubbles: true,
          }),
        );
      }
      expect(textarea.value, "组合文字没有进入输入区").to.equal(COMPOSED_TEXT);

      // 组合中的 Enter：一次带 isComposing，一次只靠 compositionstart 立起的标志。
      enter(win, textarea, true);
      enter(win, textarea, false);
      await Zotero.Promise.delay(800);
      expect(
        probe.thread.querySelectorAll(".zah-question").length,
        "组合期间按 Enter 发出了请求",
      ).to.equal(0);
      expect(
        await storedConversation(key),
        "组合期间已经建了对话文件，说明请求发出去了",
      ).to.equal(null);
      expect(
        textarea.value,
        "组合期间的 Enter 清掉了输入区里的组合文字",
      ).to.equal(COMPOSED_TEXT);

      // 组合结束 + Enter：恰好一条请求。
      compose(win, textarea, "compositionend", COMPOSED_TEXT);
      enter(win, textarea, false);
      await until(
        () =>
          imeRequestNumber(
            probe!.thread.querySelector(".zah-answer-body")?.textContent ?? "",
          ) !== null,
        "组合结束后的 Enter 没有发出请求（回答里没有服务端请求序号）",
        { timeoutMs: 8000 },
      );
      const firstAnswer =
        probe.thread.querySelector(".zah-answer-body")?.textContent ?? "";
      const firstNumber = imeRequestNumber(firstAnswer);
      expect(firstNumber, `回答里没有请求序号：${firstAnswer}`).to.be.a(
        "number",
      );
      expect(
        probe.thread.querySelector(".zah-question-text")?.textContent?.trim(),
        "发出去的提问不是组合出来的文字",
      ).to.equal(COMPOSED_TEXT);
      expect(
        probe.thread.querySelectorAll(".zah-question").length,
        "组合结束后发出了不止一条请求",
      ).to.equal(1);

      // 对照：再发一问，服务端序号恰好 +1（组合那一轮只贡献一条请求）。
      textarea.value = FOLLOW_UP_TEXT;
      textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
      enter(win, textarea, false);
      await until(
        () => {
          const answers = Array.from<Element>(
            probe!.thread.querySelectorAll(".zah-answer-body"),
          );
          return (
            answers.length >= 2 &&
            imeRequestNumber(answers[answers.length - 1].textContent ?? "") !==
              null
          );
        },
        "对照提问没有得到回答",
        { timeoutMs: 8000 },
      );
      const answers = Array.from<Element>(
        probe.thread.querySelectorAll(".zah-answer-body"),
      );
      const secondNumber = imeRequestNumber(
        answers[answers.length - 1].textContent ?? "",
      );
      expect(
        secondNumber,
        `对照提问的请求序号不是 +1（${String(firstNumber)} → ${String(
          secondNumber,
        )}）`,
      ).to.equal((firstNumber as number) + 1);
    });
  });

  describe("S2-9.4 / 9.5 可信滚轮下的滚动隔离", function () {
    this.timeout(120000);

    let win: any;
    let doc: Document;
    let fixture: ProfileFixture;
    let parent: any = null;
    let attachment: any = null;
    let filePath = "";
    let reader: any = null;

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      doc = win.document as Document;
      addonGlobal();
      fixture = await installProfileFixture(
        "输入事件滚轮",
        ANSWER_BASE_URL,
        "wheel",
      );
    });

    after(async function () {
      await fixture.restore();
      dropAddonGlobal();
    });

    afterEach(async function () {
      try {
        reader?.close();
      } catch {
        // 阅读器已被用例自己关掉
      }
      reader = null;
      if (attachment) {
        await IOUtils.remove(conversationFilePath(attachment.key), {
          ignoreAbsent: true,
        });
        await attachment.eraseTx();
      }
      if (parent) {
        await parent.eraseTx();
      }
      attachment = null;
      parent = null;
      if (filePath) {
        await IOUtils.remove(filePath, { ignoreAbsent: true });
        filePath = "";
      }
      for (const style of Array.from<Element>(
        doc.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
    });

    function scrollableAncestor(
      element: Element,
      win: any,
    ): HTMLElement | null {
      let node: HTMLElement | null =
        element.parentElement as HTMLElement | null;
      while (node) {
        const style = win.getComputedStyle(node);
        const overflow = style.overflowY;
        if (
          (overflow === "auto" || overflow === "scroll") &&
          node.scrollHeight > node.clientHeight + 1
        ) {
          return node;
        }
        node = node.parentElement as HTMLElement | null;
      }
      return null;
    }

    async function openReaderPanel(label: string): Promise<HTMLElement> {
      parent = new Zotero.Item("journalArticle");
      parent.libraryID = Zotero.Libraries.userLibraryID;
      parent.setField("title", label);
      parent.setField("abstractNote", ABSTRACT);
      await parent.saveTx();

      filePath = PathUtils.join(
        (PathUtils as any).tempDir,
        `zah-input-events-${Date.now()}.pdf`,
      );
      await IOUtils.write(filePath, decodeBase64(win, PLAIN_PDF_BASE64));
      attachment = await Zotero.Attachments.linkFromFile({
        file: filePath,
        parentItemID: parent.id,
        title: "input-events.pdf",
        contentType: "application/pdf",
      });
      reader = await Zotero.Reader.open(attachment.id);
      await reader._initPromise;
      await setContextPaneCollapsed(win, false);
      const itemDetails = await waitFor(
        () =>
          doc.querySelector<HTMLElement>(
            `item-details[data-tab-id="${reader.tabID}"]`,
          ),
        30000,
        "上下文面板 item-details",
      );
      const section = await waitFor(
        () =>
          itemDetails.querySelector<HTMLElement>(
            'item-pane-custom-section[data-pane$="aisidebar"]',
          ),
        30000,
        "AI Helper section",
      );
      await waitFor(
        () => section.querySelector(".zah-sidebar textarea"),
        20000,
        "输入区",
      );
      return section;
    }

    async function ask(section: HTMLElement, text: string): Promise<void> {
      const textarea = section.querySelector<HTMLTextAreaElement>(
        ".zah-textarea",
      ) as HTMLTextAreaElement;
      const before = section.querySelectorAll(".zah-answer-body").length;
      textarea.value = text;
      textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
      section.querySelector<HTMLButtonElement>(".zah-send")!.click();
      // 回答块在发送那一刻就上屏，等「停止按钮隐藏」才算这一轮真的结束。
      await until(
        () =>
          section.querySelectorAll(".zah-answer-body").length > before &&
          section.querySelector(".zah-stop")?.getAttribute("aria-hidden") ===
            "true",
        `提问没有得到回答：${text}`,
        { timeoutMs: 15000 },
      );
    }

    it("对话区滚到边界后可信滚轮不再带动外层条目面板", async function () {
      const section = await openReaderPanel("滚轮滚动隔离探针");
      const sidebar = section.querySelector<HTMLElement>(".zah-sidebar");
      const thread = sidebar?.querySelector<HTMLElement>(".zah-thread");
      expect(sidebar && thread, "侧边栏缺少对话区").to.exist;
      expect(
        doc.compatMode,
        `探针文档不是标准模式：compatMode=${doc.compatMode}`,
      ).to.equal("CSS1Compat");

      const pane = scrollableAncestor(section, win);
      expect(pane, "上下文面板没有可滚动的祖先，隔离断言会恒真").to.exist;
      expect(
        pane!.scrollHeight,
        "上下文面板自身不可滚动，隔离断言会恒真",
      ).to.be.above(pane!.clientHeight + 20);

      // 正对照：同一手势打在外层条目面板的原生 section 上，条目面板真的会滚。
      pane!.scrollTop = 0;
      await Zotero.Promise.delay(150);
      const siblings = Array.from(
        (section.parentElement as HTMLElement).children,
      ) as HTMLElement[];
      const native = siblings.find((child) => {
        if (child === section || child.hidden) {
          return false;
        }
        const rect = box(child);
        return (
          rect.height > 80 && rect.top >= 0 && rect.top + 40 <= win.innerHeight
        );
      });
      expect(native, "上下文面板里没有可见的原生 section，正对照做不了").to
        .exist;
      const nativeRect = box(native!);
      const paneTopBeforeControl = pane!.scrollTop;
      sendWheel(
        win,
        Math.round(nativeRect.left + nativeRect.width / 2),
        nativeRect.top + 40,
        120,
      );
      await Zotero.Promise.delay(200);
      expect(
        pane!.scrollTop,
        "可信滚轮打在外层原生 section 上时面板没有滚动，滚轮事件本身无效",
      ).to.be.above(paneTopBeforeControl);

      // 对话区要有足够长的可滚内容：真实提问攒出几轮。
      for (let index = 0; index < 12; index += 1) {
        if (thread!.scrollHeight > thread!.clientHeight + 400) {
          break;
        }
        await ask(section, `第 ${index + 1} 问：注意力机制是什么？`);
      }
      expect(
        thread!.scrollHeight,
        "对话区没有足够的可滚动内容，滚动隔离断言会恒真",
      ).to.be.above(thread!.clientHeight + 300);

      thread!.scrollIntoView({ block: "center", behavior: "instant" as any });
      await Zotero.Promise.delay(200);
      const threadRect = box(thread!);
      expect(
        threadRect.top >= 0 && threadRect.bottom <= win.innerHeight,
        `对话区不在视口内，可信滚轮打不到它 ${JSON.stringify(threadRect)}`,
      ).to.equal(true);

      const centerX = Math.round(threadRect.left + threadRect.width / 2);
      const centerY = Math.round(threadRect.top + threadRect.height / 2);
      const paneTopBeforeWheel = pane!.scrollTop;
      let events = 0;
      while (thread!.scrollTop > 0 && events < 60) {
        sendWheel(win, centerX, centerY, -120);
        await Zotero.Promise.delay(30);
        events += 1;
      }
      expect(events, "可信滚轮一次都没滚动对话区").to.be.above(1);
      expect(thread!.scrollTop, "可信滚轮没有把对话区翻到顶部边界").to.equal(0);
      expect(pane!.scrollTop, "对话区上翻过程中外层条目面板跟着滚了").to.equal(
        paneTopBeforeWheel,
      );

      // 已在边界，继续上翻：对话区与外层条目面板都不能再动。
      // 注：Zotero 主窗口是 chrome 文档，实测 Gecko 140 在这里不会把滚轮溢出链到父滚动容器
      // （内容 iframe 里同样的嵌套会链），所以这一组断言在本环境由 Zotero 侧保证；本用例可红的是
      // 「可信滚轮真的滚动了对话区并停在边界」与「同一手势打在外层时条目面板真的会滚」。
      for (let index = 0; index < 6; index += 1) {
        sendWheel(win, centerX, centerY, -120);
        await Zotero.Promise.delay(30);
      }
      expect(thread!.scrollTop, "到边界后对话区又被滚动了").to.equal(0);
      expect(pane!.scrollTop, "对话区到边界后滚轮带动了外层条目面板").to.equal(
        paneTopBeforeWheel,
      );
    });
  });

  describe("S2-9.5 强制 reduced-motion 后的回到最新", function () {
    this.timeout(60000);

    let win: any;
    let doc: Document;

    function panelState(): SidebarState {
      return {
        conversation: {
          id: "conversation-input-events",
          title: "输入事件探针",
          carryFullText: false,
        },
        turns: [
          {
            kind: "question",
            id: "question-1",
            text: "这篇文献的结论是什么？",
            images: [],
          },
          {
            kind: "answer",
            id: "answer-1",
            content: LONG_ANSWER,
            status: "ok",
            errorText: null,
            reasoning: { text: "", state: "done" },
            selection: null,
            carryFullText: false,
            fullText: null,
          },
        ],
        composer: {
          draft: withText(emptyDraft(), ""),
          streaming: false,
          sendEnabled: false,
          unknownCommand: null,
        },
        models: {
          current: {
            profileId: "profile-input-events",
            profileName: "本地假服务",
            modelId: "model-input-events",
            modelName: "seam2-echo",
            showReasoning: true,
            multimodal: false,
          },
          configured: true,
        },
        notice: null,
        usage: {
          hasUsage: false,
          cachedPercent: null,
          contextPercent: null,
          tokensText: "",
        },
        needsProfileSetup: false,
      };
    }

    interface Probe {
      thread: HTMLElement;
      render(): void;
      remove(): void;
    }

    function mountProbe(): Probe {
      const host = createSidebarHost(doc, { unstyled: true });
      host.style.cssText =
        "position:fixed;top:0;left:-1200px;width:372px;height:600px;display:flex;flex-direction:column;";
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
      const renderThread = createThread(thread);
      const renderComposer = createComposer(composer, {
        onDraft() {},
        onSend() {},
        onStop() {},
      });
      return {
        thread,
        render() {
          const state = panelState();
          renderThread(state);
          renderComposer(state);
        },
        remove() {
          renderThread.dispose();
          host.remove();
        },
      };
    }

    async function ensureStyles(): Promise<void> {
      const instance = (Zotero as any).ZoteroAIHelper;
      const addonRef = instance.data.config.addonRef;
      await Promise.all(
        STYLE_SHEETS.map((sheet) => {
          if (doc.querySelector(`link[data-zah-input-events="${sheet}"]`)) {
            return Promise.resolve();
          }
          const link = doc.createElement("link") as HTMLLinkElement;
          link.rel = "stylesheet";
          link.href = `chrome://${addonRef}/content/sidebar/${sheet}`;
          link.setAttribute("data-zah-input-events", sheet);
          const loaded = new Promise<void>((resolve) => {
            link.addEventListener("load", () => resolve(), { once: true });
            link.addEventListener("error", () => resolve(), { once: true });
          });
          doc.documentElement!.append(link);
          return loaded;
        }),
      );
      await Zotero.Promise.delay(100);
    }

    /** `transition-duration` 的计算值可能是逗号分隔的多段，按秒解析。 */
    function transitionDurations(win: any, node: Element): number[] {
      return win
        .getComputedStyle(node)
        .getPropertyValue("transition-duration")
        .split(",")
        .map((value: string) => Number.parseFloat(value) || 0);
    }

    /** 轮询到条件成立；超时消息由 `state` 给出，带上当前观测值。 */
    async function waitFor(check: () => boolean, state: () => string) {
      const timeoutMs = 5000;
      const deadline = Date.now() + timeoutMs;
      while (!check()) {
        if (Date.now() > deadline) {
          throw new Error(`等待超时：${state()}（等了 ${timeoutMs}ms）`);
        }
        await Zotero.Promise.delay(20);
      }
    }

    async function waitForMatch(win: any, expected: boolean, label: string) {
      await waitFor(
        () =>
          win.matchMedia("(prefers-reduced-motion: reduce)").matches ===
          expected,
        () =>
          `${label}（当前 matches=${win.matchMedia("(prefers-reduced-motion: reduce)").matches}）`,
      );
    }

    /**
     * `matchMedia` 翻转与样式重算不在同一个刷新 tick：媒体查询先翻，计算值要等下一次刷新才跟上，
     * 中间读到的是旧值（读计算值只 flush 已挂起的重算，不会自己触发它）。
     * 见 `docs/agents/zotero-host-constraints.md`「平滑滚动与 reduced-motion」。
     */
    async function waitForDurations(
      win: any,
      node: Element,
      expectation: "all-zero" | "some-positive",
    ) {
      const matched = (values: number[]) =>
        expectation === "all-zero"
          ? values.every((value: number) => value === 0)
          : values.some((value: number) => value > 0);
      await waitFor(
        () => matched(transitionDurations(win, node)),
        () =>
          `过渡时长没有${expectation === "all-zero" ? "全部归零" : "出现大于 0 的值"}（当前 ${JSON.stringify(transitionDurations(win, node))}）`,
      );
    }

    /** 上翻到顶部露出「回到最新」，点它并记录滚动请求与按帧采样的滚动位置。 */
    async function clickBackToLatest(probe: Probe): Promise<{
      samples: number[];
      target: number;
      calls: Array<{ top?: number; behavior?: string }>;
    }> {
      // 离屏探针里上一次的平滑回底可能一帧都没走（动画由平台决定），先显式放回底部并等
      // 真 scroll 事件落到对话区，这一轮的上翻才有位移可量：停止跟随只看方向，不看幅度。
      probe.thread.scrollTop = probe.thread.scrollHeight;
      await new Promise<void>((resolve) => {
        win.requestAnimationFrame(() => resolve());
      });
      expect(
        probe.thread.scrollTop,
        "对话区不在可上翻的位置，这一轮的上翻量不到位",
      ).to.be.above(0);

      probe.thread.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -240 }),
      );
      probe.thread.scrollTop = 0;
      probe.thread.dispatchEvent(new win.Event("scroll"));
      const button = probe.thread.parentElement?.querySelector<HTMLElement>(
        ".zah-back-to-latest",
      );
      expect(button, "上翻后没有露出回到最新").to.exist;
      expect(button!.hidden, "回到最新仍然隐藏").to.equal(false);

      const target = probe.thread.scrollHeight - probe.thread.clientHeight;
      // 是否真的对 smooth 请求做动画由平台决定（CI runner 关掉了系统动画），
      // 所以平滑性只锁「向平台请求了什么」，不锁帧序列。
      const calls: Array<{ top?: number; behavior?: string }> = [];
      const scrollTo = probe.thread.scrollTo.bind(probe.thread);
      probe.thread.scrollTo = ((options: ScrollToOptions) => {
        calls.push({ top: options?.top, behavior: options?.behavior });
        scrollTo(options);
      }) as typeof probe.thread.scrollTo;
      button!.click();
      const samples: number[] = [];
      for (let index = 0; index < 12; index += 1) {
        await new Promise<void>((resolve) => {
          win.requestAnimationFrame(() => resolve());
        });
        samples.push(Math.round(probe.thread.scrollTop));
      }
      return { samples, target, calls };
    }

    const REDUCED_MOTION_PREF = "ui.prefersReducedMotion";
    let originalPref: number | null = null;

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      doc = win.document as Document;
      originalPref = Services.prefs.prefHasUserValue(REDUCED_MOTION_PREF)
        ? Services.prefs.getIntPref(REDUCED_MOTION_PREF)
        : null;
      addonGlobal();
      await ensureStyles();
    });

    after(async function () {
      if (originalPref === null) {
        Services.prefs.clearUserPref(REDUCED_MOTION_PREF);
      } else {
        Services.prefs.setIntPref(REDUCED_MOTION_PREF, originalPref);
      }
      // 0 是「跟随系统」，还原后取值由系统设置决定，只有强制值才能断言。
      if (originalPref === 1 || originalPref === 2) {
        await waitForMatch(
          win,
          originalPref === 1,
          "还原 pref 后 prefers-reduced-motion 没有回到原值",
        );
      }
      dropAddonGlobal();
      for (const style of Array.from<Element>(
        doc.querySelectorAll("link[data-zah-input-events]"),
      )) {
        style.remove();
      }
    });

    it("强制 prefers-reduced-motion 后回到最新不平滑、过渡时长归零", async function () {
      const probe = mountProbe();
      try {
        probe.render();
        const button = probe.thread.parentElement?.querySelector<HTMLElement>(
          ".zah-back-to-latest",
        );
        expect(button, "回到最新按钮缺失").to.exist;

        // 基线：显式强制「无偏好」，不依赖系统设置（CI runner 默认就是 reduce）。
        Services.prefs.setIntPref(REDUCED_MOTION_PREF, 2);
        await waitForMatch(win, false, "强制无偏好后仍是 reduced-motion");
        expect(
          win.matchMedia("(prefers-reduced-motion: reduce)").matches,
          "强制无偏好后系统仍在 reduced-motion，基线做不了",
        ).to.equal(false);
        await waitForDurations(win, button!, "some-positive");
        const baseDurations = transitionDurations(win, button!);
        expect(
          baseDurations.some((value: number) => value > 0),
          `基线过渡时长已经是 ${JSON.stringify(baseDurations)}，归零断言无法区分`,
        ).to.equal(true);
        const baseline = await clickBackToLatest(probe);
        expect(
          baseline.calls.at(-1),
          "无偏好时没有向平台请求平滑滚动",
        ).to.deep.equal({
          top: probe.thread.scrollHeight,
          behavior: "smooth",
        });

        // 强制 reduced-motion：媒体查询真的翻转（环境对齐），过渡时长归零，回底不再平滑。
        Services.prefs.setIntPref(REDUCED_MOTION_PREF, 1);
        await waitForMatch(win, true, "prefers-reduced-motion 没有生效");
        await waitForDurations(win, button!, "all-zero");
        expect(
          transitionDurations(win, button!),
          "reduced-motion 下过渡时长没有归零",
        ).to.deep.equal(baseDurations.map(() => 0));

        const reduced = await clickBackToLatest(probe);
        expect(
          reduced.samples[0],
          `reduced-motion 下回到最新仍然平滑滚动：前几帧 ${JSON.stringify(
            reduced.samples.slice(0, 4),
          )}，目标 ${reduced.target}`,
        ).to.equal(reduced.target);
      } finally {
        probe.remove();
      }
    });
  });
});
