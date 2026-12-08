// S2-3：经真实侧边栏走完「真实点击停止 → 下一次提问返回 HTTP 400 → /retry 回填 → 改字按 Enter 重发」。
// 全程真 HTTP 打 scripts/e2e.mjs 起的 node 侧假服务（`/chain/` 路由），不注入 transport。
import type {
  AnswerTurn,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import { removeImageFiles } from "../../src/modules/images/store";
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
import type { Selection } from "../../src/modules/draft/draft";
import {
  mountSidebar,
  sidebarFor,
  type SidebarHandle,
} from "../../src/modules/ui/sidebar";
import {
  CHAIN_BAD_REQUEST_MARKER,
  CHAIN_ROUTE_PREFIX,
  CHAIN_SLOW_CHUNKS,
  CHAIN_SLOW_MARKER,
  chainAnswerText,
} from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { until } from "./harness";
import { createSidebarHost } from "./sidebarHost";

const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}${CHAIN_ROUTE_PREFIX}v1`;
const PROFILE_NAME = "node 假服务 · 停止与重试";

const SELECTION: Selection = {
  text: "回填的选中文字：注意力机制的核心是加权求和。",
  pageNumbers: [2],
  pageTexts: {},
};

const STOPPED_QUESTION = `${CHAIN_SLOW_MARKER}这篇文献的结论是什么？`;
const BAD_REQUEST_QUESTION = `${CHAIN_BAD_REQUEST_MARKER}这条提问一定会被拒。`;
const EDITED_QUESTION = "改过的提问：这篇文献的结论是什么？";

function sidebarMarkup(doc: Document): HTMLElement {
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

function sendQuestion(host: HTMLElement, win: any, text: string): void {
  const textarea = host.querySelector<HTMLTextAreaElement>(".zah-textarea");
  expect(textarea, "输入区缺少 textarea").to.exist;
  textarea!.value = text;
  textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
  const send = host.querySelector<HTMLButtonElement>(".zah-send");
  expect(send, "输入区缺少发送按钮").to.exist;
  send!.click();
}

function pressEnter(textarea: HTMLTextAreaElement, win: any): void {
  textarea.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
}

function typeText(textarea: HTMLTextAreaElement, win: any, text: string): void {
  textarea.value = text;
  textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
}

/** 选中文字 chip 行只在有选中文字时可见：节点常驻，`hidden` 才是可见性。 */
function selectionChipVisible(host: HTMLElement): boolean {
  const chip = host.querySelector<HTMLElement>(
    ".zah-composer .zah-selection-chip",
  );
  return Boolean(chip && !(chip.parentElement as HTMLElement)?.hidden);
}

/** 图片 chip 在输入区与对话区材料条共用同一个 class，这里只取输入区里待发送的 chip。 */
function draftImageChips(host: HTMLElement): HTMLElement[] {
  return Array.from<HTMLElement>(
    host.querySelectorAll(".zah-composer .zah-image-chip"),
  );
}

function questionTexts(host: HTMLElement): string[] {
  return Array.from<Element>(host.querySelectorAll(".zah-question-text")).map(
    (node) => node.textContent?.trim() ?? "",
  );
}

function answerTexts(host: HTMLElement): string[] {
  return Array.from<Element>(host.querySelectorAll(".zah-answer-body")).map(
    (node) => node.textContent?.trim() ?? "",
  );
}

function pngFile(win: any): Promise<File> {
  const canvas = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
  canvas.width = 24;
  canvas.height = 24;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.fillStyle = "#2f5ec4";
  context.fillRect(0, 0, 24, 24);
  return new Promise<File>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("PNG 编码失败"));
        return;
      }
      resolve(new win.File([blob], "chain.png", { type: "image/png" }));
    }, "image/png");
  });
}

/** 经隐藏的文件选择器走真实图片流程：解码、压缩、落盘与 chip 渲染都在产品代码里。 */
async function addDraftImage(host: HTMLElement, win: any): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input, "输入区缺少图片文件选择器").to.exist;
  Object.defineProperty(input!, "files", {
    value: [await pngFile(win)],
    configurable: true,
  });
  input!.dispatchEvent(new win.Event("change"));
  await until(() => draftImageChips(host).length === 1, "图片 chip 没有上屏", {
    timeoutMs: 10000,
  });
}

async function addDraftSelection(host: HTMLElement): Promise<void> {
  const activation = sidebarFor(host);
  expect(activation, "侧边栏没有登记划选入口").to.exist;
  activation!.setDraftSelection(SELECTION);
  await until(() => selectionChipVisible(host), "选中文字 chip 没有上屏", {
    timeoutMs: 4000,
  });
}

async function storedTurns(key: string): Promise<any[]> {
  const stored = await loadConversationDocument(key);
  return stored.document?.conversations[0]?.turns ?? [];
}

describe("S2-3 停止、HTTP 400 与 /retry 全链路", function () {
  this.timeout(120000);

  let win: any;
  let doc: Document;
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let hadAddonGlobal = false;
  let host: HTMLElement | null = null;
  let handle: SidebarHandle | null = null;
  let key = "";

  before(async function () {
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
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    doc = win.document as Document;

    original = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: PROFILE_NAME,
      baseURL: ANSWER_BASE_URL,
      keyCipher: "seam2-stop-retry",
    });
    const model = createModel({
      modelName: "seam2-echo",
      displayName: "Seam2 停止与重试",
      multimodal: true,
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    document = setDefaultModel(document, profile.id, model.id);
    await writeProfiles(document);
    writeLastProfileId(profile.id);
  });

  after(async function () {
    handle?.dispose();
    handle = null;
    host?.remove();
    host = null;
    if (key) {
      const stored = await loadConversationDocument(key);
      await removeImageFiles(Object.keys(stored.document?.images ?? {}));
      await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
      key = "";
    }
    for (const style of Array.from<Element>(
      doc.querySelectorAll("link[data-zah-style]"),
    )) {
      style.remove();
    }
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
    if (!hadAddonGlobal) {
      Reflect.deleteProperty(globalThis, "addon");
    }
  });

  it("真实点击停止保留半截回答；400 撤回并回填；/retry 只回填不发送；改字按 Enter 恰好一条新请求", async function () {
    key = `ZAHCHAIN${Date.now().toString(36).toUpperCase()}`;
    host = sidebarMarkup(doc);
    handle = await mountSidebar({
      body: host,
      attachmentKey: key,
      libraryID: Zotero.Libraries.userLibraryID,
      title: "注意力机制综述",
      abstract: "本文综述注意力机制。",
      setHeaderTitle() {},
    });
    const textarea = host.querySelector<HTMLTextAreaElement>(".zah-textarea");
    expect(textarea, "输入区缺少 textarea").to.exist;
    const stopButton = host.querySelector<HTMLButtonElement>(".zah-stop");
    expect(stopButton, "输入区缺少停止按钮").to.exist;

    // 1. S2-3.1：带着选中文字与图片发一条慢流提问，第一块到达后真实点击停止。
    await addDraftSelection(host);
    await addDraftImage(host, win);
    sendQuestion(host, win, STOPPED_QUESTION);
    await until(
      () => (answerTexts(host!)[0] ?? "").includes(CHAIN_SLOW_CHUNKS[0]),
      "慢流的第一块正文没有上屏",
      { timeoutMs: 10000 },
    );
    stopButton!.click();
    await until(
      () => host!.querySelector(".zah-stopped") !== null,
      "点击停止后没有页脚",
      {
        timeoutMs: 10000,
      },
    );

    const stoppedFooter = host.querySelector<HTMLElement>(".zah-stopped")!;
    expect(stoppedFooter.textContent, "用户停止被显示成了错误文案").to.equal(
      "已停止",
    );
    expect(
      host.querySelector('.zah-notice[data-kind="danger"]'),
      "用户停止后弹出了错误通知",
    ).to.equal(null);
    expect(answerTexts(host)[0], "停止前的半截回答没有留在对话区").to.contain(
      CHAIN_SLOW_CHUNKS[0],
    );
    // 停止后服务端还会推剩下的块，客户端不该再上屏。
    await Zotero.Promise.delay(1600);
    expect(answerTexts(host)[0], "停止之后回答还在增长").to.not.contain(
      CHAIN_SLOW_CHUNKS[CHAIN_SLOW_CHUNKS.length - 1],
    );

    await until(
      async () => {
        const turns = await storedTurns(key);
        const last = turns[turns.length - 1];
        return last?.kind === "answer" && last.status === "stopped";
      },
      "停止的一轮没有按 stopped 落盘",
      { timeoutMs: 10000 },
    );
    const stoppedTurns = await storedTurns(key);
    expect(stoppedTurns).to.have.length(2);
    const stoppedAnswer = stoppedTurns[1] as AnswerTurn;
    expect(stoppedAnswer.status).to.equal("stopped");
    expect(stoppedAnswer.content, "半截正文没有落盘").to.contain(
      CHAIN_SLOW_CHUNKS[0],
    );
    expect(stoppedAnswer.errorText, "用户停止不该带错误摘要").to.equal(
      undefined,
    );

    // 2. S2-3.2：再带同样的材料问一条必然返回 400 的问题。零内容失败按 ADR 0003
    // 不成一轮：提问与材料退回输入区、只留一条不自动消失的通知，对话区不出错行。
    await addDraftSelection(host);
    await addDraftImage(host, win);
    sendQuestion(host, win, BAD_REQUEST_QUESTION);
    await until(
      () => host!.querySelector('.zah-notice[data-kind="danger"]') !== null,
      "400 之后没有 danger 通知",
      { timeoutMs: 10000 },
    );
    const notice = host.querySelector<HTMLElement>(
      '.zah-notice[data-kind="danger"]',
    )!;
    expect(notice.hidden, "400 之后通知被隐藏了").to.equal(false);
    expect(notice.textContent, "通知没有说明服务端返回 400").to.contain(
      "服务端返回 400",
    );
    expect(textarea!.value, "400 的提问没有退回输入区").to.equal(
      BAD_REQUEST_QUESTION,
    );
    expect(questionTexts(host), "400 的提问留在了对话区").to.deep.equal([
      STOPPED_QUESTION,
    ]);
    expect(
      host.querySelectorAll(".zah-stopped"),
      "400 在对话区多出一条出错行",
    ).to.have.length(1);
    expect(
      selectionChipVisible(host),
      "400 之后选中文字 chip 没有回填",
    ).to.equal(true);
    expect(draftImageChips(host), "400 之后图片 chip 没有回填").to.have.length(
      1,
    );

    // 3. S2-3.3：`/retry` 撤回停止的那一轮，文字与材料回到输入区，不自动发送。
    typeText(textarea!, win, "/retry");
    pressEnter(textarea!, win);
    // 先给「自动发送」留出足够的时间：撤回之后对话区仍该是空的。
    await Zotero.Promise.delay(1000);
    expect(questionTexts(host), "/retry 自动发送了").to.deep.equal([]);
    await until(
      () => textarea!.value === STOPPED_QUESTION,
      "/retry 没有把提问文字回填输入区",
      { timeoutMs: 10000 },
    );
    expect(selectionChipVisible(host), "/retry 没有回填选中文字 chip").to.equal(
      true,
    );
    expect(
      host.querySelector(".zah-selection-chip-label")?.textContent,
      "/retry 回填的选中文字页码不对",
    ).to.equal("选中文字 · 第 2 页");
    expect(draftImageChips(host), "/retry 没有回填图片 chip").to.have.length(1);
    expect(questionTexts(host), "/retry 没有撤回那一轮").to.deep.equal([]);
    await until(
      async () => (await storedTurns(key)).length === 0,
      "/retry 的撤回没有落盘",
      { timeoutMs: 10000 },
    );

    // 4. S2-3.4：改字后按 Enter，恰好一条新请求，请求体带上回填的选中文字与图片。
    typeText(textarea!, win, EDITED_QUESTION);
    pressEnter(textarea!, win);
    const expectedAnswer = chainAnswerText({
      requests: 3,
      selectionPage: 2,
      imageCount: 1,
    });
    await until(
      () => (answerTexts(host!)[0] ?? "") !== "",
      "改字重发没有回答上屏",
      { timeoutMs: 10000 },
    );
    expect(
      answerTexts(host),
      "改字重发的请求体没有带上回填的材料，或 Enter 之后多发了请求",
    ).to.deep.equal([expectedAnswer]);
    expect(questionTexts(host), "改字重发的提问没有上屏").to.deep.equal([
      EDITED_QUESTION,
    ]);

    await until(
      async () => (await storedTurns(key)).length === 2,
      "改字重发的一轮没有落盘",
      { timeoutMs: 10000 },
    );
    const finalTurns = await storedTurns(key);
    const resent = finalTurns[0] as QuestionTurn;
    expect(resent.text).to.equal(EDITED_QUESTION);
    expect(resent.material.selection?.text, "落盘的选中文字不对").to.equal(
      SELECTION.text,
    );
    expect(resent.material.imageHashes, "落盘的图片引用不对").to.have.length(1);
    expect(finalTurns[1]).to.deep.include({
      kind: "answer",
      status: "ok",
      content: expectedAnswer,
    });
  });
});
