// 两阶段重启的阶段 A（S2-5.1 / S2-5.4 / S2-8.5）：在真阅读器的真 section 里完成
// 提问、贴图、切模型与打开携带全文，再把重启后要核对的状态留给阶段 B。
//
// 文件名决定它在一页 mocha 里最后跑（`units/**/*.test.js` 按文件名排序）——它是交接写入者，
// 之后的用例会改写配置与对话，所以这里故意不还原 profiles / lastProfileId、不删条目与对话。
import type { ConversationDocument } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import { imageFilePath } from "../../src/modules/images/store";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import {
  MARKER_ANSWERS,
  MODEL_ANSWERS,
} from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { writeRestartHandoff } from "../e2e-restart/handoff";
import {
  createPdfAttachment,
  openReaderSection,
  type PdfAttachment,
  type ReaderSectionProbe,
} from "../e2e-restart/readerSection";
import { MARKER_PDF_BASE64, PLAIN_PDF_BASE64, waitForPdfJs } from "./fixtures";
import { until } from "./harness";

const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;
const PROFILE_NAME = "重启探针";
/** 只写在 PDF 正文里：提问里没有它，回答命中它只能是请求带上了全文。 */
const MARKER = "ZAH fulltext marker sentence";
const QUESTION_ALPHA = "什么是注意力机制？";
const QUESTION_WITH_IMAGE = "贴进来的这张图是什么？";
const QUESTION_BETA = "再讲一遍注意力机制的实现。";
const QUESTION_FULL_TEXT = "这篇文献的结论是什么？";

function pngBlob(win: any): Promise<Blob> {
  const canvas = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
  canvas.width = 24;
  canvas.height = 16;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.fillStyle = "#2f5ec4";
  context.fillRect(0, 0, canvas.width, canvas.height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("PNG 编码失败"));
      }
    }, "image/png");
  });
}

describe("S2-5.1 / 5.4 / 8.5 两阶段重启的阶段 A：交接状态", function () {
  this.timeout(180000);

  let win: any;
  let probe: ReaderSectionProbe | null = null;
  let attachment: PdfAttachment | null = null;
  let otherAttachment: PdfAttachment | null = null;

  function section(): HTMLElement {
    return probe!.section;
  }

  function answers(): string[] {
    return Array.from<Element>(
      section().querySelectorAll(".zah-answer-body"),
    ).map((node) => (node.textContent ?? "").trim());
  }

  function toggle(): HTMLButtonElement {
    return section().querySelector<HTMLButtonElement>(".zah-fulltext-toggle")!;
  }

  async function send(text: string, expectedAnswers: number): Promise<void> {
    const textarea =
      section().querySelector<HTMLTextAreaElement>(".zah-textarea")!;
    textarea.value = text;
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    const sendButton = section().querySelector<HTMLButtonElement>(".zah-send")!;
    await until(() => !sendButton.disabled, "发送按钮仍不可用", {
      timeoutMs: 10000,
    });
    sendButton.click();
    await until(
      () =>
        answers().length === expectedAnswers &&
        answers()[expectedAnswers - 1] !== "",
      `第 ${expectedAnswers} 轮回答没有到齐：${JSON.stringify(answers())}`,
      { timeoutMs: 20000 },
    );
  }

  async function switchModel(label: string): Promise<void> {
    const button =
      section().querySelector<HTMLButtonElement>(".zah-model-button")!;
    button.click();
    const item = Array.from<HTMLElement>(
      win.document.querySelectorAll(".zah-model-menu .zah-menu-item"),
    ).find((node) => (node.textContent ?? "").includes(label));
    expect(item, `模型菜单里没有 ${label}`).to.exist;
    item!.click();
    await until(
      () => (button.textContent ?? "").includes(label),
      `切换模型后模型按钮没有变成 ${label}`,
      { timeoutMs: 8000 },
    );
  }

  async function conversationDocument(): Promise<ConversationDocument> {
    const key = attachment!.attachmentKey;
    await until(
      async () => (await loadConversationDocument(key)).status === "loaded",
      "对话没有落盘",
      { timeoutMs: 15000 },
    );
    const loaded = await loadConversationDocument(key);
    return loaded.document as ConversationDocument;
  }

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;

    const profile = createProfile({
      name: PROFILE_NAME,
      baseURL: ANSWER_BASE_URL,
      keyCipher: "e2e-restart-key",
    });
    const alpha = createModel({
      modelName: "fake-alpha",
      displayName: "Alpha",
      multimodal: true,
    });
    const beta = createModel({ modelName: "fake-beta", displayName: "Beta" });
    let profiles = upsertProfile(emptyProfilesDocument(), profile);
    profiles = upsertModel(profiles, profile.id, alpha);
    profiles = upsertModel(profiles, profile.id, beta);
    profiles = setDefaultModel(profiles, profile.id, alpha.id);
    await writeProfiles(profiles);
    writeLastProfileId(profile.id);

    attachment = await createPdfAttachment(win, {
      title: "重启探针（有对话）",
      base64: MARKER_PDF_BASE64,
    });
    otherAttachment = await createPdfAttachment(win, {
      title: "重启探针（另一个附件）",
      base64: PLAIN_PDF_BASE64,
    });
  });

  after(async function () {
    probe?.close();
    probe = null;
  });

  it("提问、贴图、切模型、打开携带全文，并把交接状态写进阶段文件", async function () {
    probe = await openReaderSection(win, attachment!.attachmentID);
    await waitForPdfJs(probe.reader, 1);

    // 1. 默认模型 Alpha 的一问。
    await send(QUESTION_ALPHA, 1);
    expect(answers()[0], "首轮回答不是 fake-alpha 的专属文案").to.equal(
      MODEL_ANSWERS["fake-alpha"],
    );

    // 2. 真 ClipboardEvent 里的图片进入输入区，随这一问落进对话。
    const blob = await pngBlob(win);
    const file = new win.File(
      [new Uint8Array(await blob.arrayBuffer())],
      "restart.png",
      {
        type: "image/png",
      },
    );
    const dataTransfer = new win.DataTransfer();
    dataTransfer.items.add(file);
    const event = new win.ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
    });
    // Gecko 的 ClipboardEvent 构造器忽略 clipboardData 初始化，只能把真 DataTransfer 绑上去。
    Object.defineProperty(event, "clipboardData", { value: dataTransfer });
    const textarea =
      section().querySelector<HTMLTextAreaElement>(".zah-textarea")!;
    textarea.focus();
    textarea.dispatchEvent(event);
    await until(
      () => section().querySelector(".zah-image-chip") !== null,
      "粘贴的图片没有进入输入区",
      { timeoutMs: 10000 },
    );
    await send(QUESTION_WITH_IMAGE, 2);

    // 3. 切到 Beta 再问：回答换成 Beta 的专属文案，说明请求体 model 换了。
    await switchModel("Beta");
    await send(QUESTION_BETA, 3);
    expect(answers()[2], "切换模型后的回答不是 fake-beta 的专属文案").to.equal(
      MODEL_ANSWERS["fake-beta"],
    );

    // 4. 打开携带全文再问：回答来自只有正文里才有的标记句。
    // 流式刚结束时开关还会短暂禁用，点上去不生效；等它可用再点。
    await until(() => !toggle().disabled, "携带全文开关仍不可用", {
      timeoutMs: 10000,
    });
    toggle().click();
    await until(
      () => toggle().getAttribute("aria-checked") === "true",
      "打开携带全文失败：开关没有变成打开",
      { timeoutMs: 20000 },
    );
    await send(QUESTION_FULL_TEXT, 4);
    expect(
      answers()[3],
      "携带全文那一轮的回答不是正文标记句对应的那一句",
    ).to.equal(MARKER_ANSWERS[MARKER]);

    // 5. 落盘状态就是阶段 B 要核对的那一份。
    const document = await conversationDocument();
    const conversation = document.conversations[0];
    expect(conversation.turns.length, "四轮问答没有完整落盘").to.equal(8);
    const imageTurn = conversation.turns.find(
      (turn) => turn.kind === "question" && turn.material.imageHashes.length,
    );
    expect(imageTurn, "带图那一轮没有记下图片").to.exist;
    const imageHash = (imageTurn as any).material.imageHashes[0] as string;
    expect(
      await IOUtils.exists(imageFilePath(imageHash)),
      "图片没有落到数据目录",
    ).to.equal(true);
    expect(conversation.carryFullText, "对话没有记下携带全文").to.equal(true);

    await writeRestartHandoff({
      attachmentKey: attachment!.attachmentKey,
      otherAttachmentKey: otherAttachment!.attachmentKey,
      conversationId: conversation.id,
      profileId: conversation.currentProfileId,
      modelId: conversation.modelByProfile[conversation.currentProfileId]!,
      imageHash,
      questions: conversation.turns
        .filter((turn) => turn.kind === "question")
        .map((turn) => turn.text),
      answers: conversation.turns
        .filter((turn) => turn.kind === "answer")
        .map((turn) => turn.content),
    });

    // 阶段 B 靠这两个文件活下来：对话文件与图片都不删。
    expect(
      await IOUtils.exists(conversationFilePath(attachment!.attachmentKey)),
      "对话文件不在预期的落盘位置",
    ).to.equal(true);
  });
});
