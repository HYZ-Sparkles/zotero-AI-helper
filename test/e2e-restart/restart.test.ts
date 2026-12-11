// 两阶段重启的阶段 B（S2-5.1 / S2-5.4 / S2-8.5）：这是**真的进程重启**——隔离 profile 与数据目录
// 来自阶段 A 退出后的快照（zotero-plugin.config.ts 的 test:init hook 恢复），阶段文件由阶段 A 写出。
// 这里只读阶段文件与真阅读器的真 section，不写任何交接状态。
import type {
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import { imageFilePath } from "../../src/modules/images/store";
import {
  readLastProfileId,
  readProfiles,
} from "../../src/modules/profiles/store";
import { MARKER_ANSWERS } from "../../scripts/answerServerFixtures.mjs";
import { readRestartHandoff, type RestartHandoff } from "./handoff";
import { openReaderSection, type ReaderSectionProbe } from "./readerSection";
import { until } from "../e2e/harness";

const MARKER = "ZAH fulltext marker sentence";
const FOLLOW_UP = "重启之后再问一次：这篇文献的结论是什么？";

describe("S2-5.1 / 5.4 / 8.5 重启后恢复", function () {
  this.timeout(180000);

  let win: any;
  let handoff: RestartHandoff;
  let probe: ReaderSectionProbe | null = null;
  let otherProbe: ReaderSectionProbe | null = null;

  function section(): HTMLElement {
    return probe!.section;
  }

  function attachmentFor(key: string): Zotero.Item {
    let item: Zotero.Item | false;
    try {
      item = Zotero.Items.getByLibraryAndKey(
        Zotero.Libraries.userLibraryID,
        key,
      );
    } catch (error) {
      // 库里没有数据时 Zotero 自己会在 getByLibraryAndKey 里抛错，这里换成带 key 的消息。
      throw new Error(`库里找不到 PDF 附件 ${key}`, { cause: error });
    }
    expect(item, `库里找不到 PDF 附件 ${key}`).to.exist;
    return item as Zotero.Item;
  }

  function texts(selector: string): string[] {
    return Array.from<Element>(section().querySelectorAll(selector)).map(
      (node) => (node.textContent ?? "").trim(),
    );
  }

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
  });

  // 阶段文件缺失要在用例里红（带 ✖ 与汇总行），而不是让 before 钩子把整轮打成一条无名错误。
  beforeEach(async function () {
    handoff = await readRestartHandoff();
  });

  after(async function () {
    probe?.close();
    probe = null;
    otherProbe?.close();
    otherProbe = null;
  });

  it("S2-5.1 前提：阶段 A 的副本让插件仍已初始化，section 与偏好面板都注册成功，两个 PDF 附件还在库里", async function () {
    const instance = (Zotero as any).ZoteroAIHelper;
    expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
    expect(
      instance.data.initialized,
      "重启后插件没有初始化：阶段 A 的 profile 副本恢复后插件装不上",
    ).to.equal(true);

    const sections: any[] =
      (Zotero.ItemPaneManager as any).customSectionData?.options ?? [];
    expect(
      sections.filter(
        (option: any) => option.pluginID === instance.data.config.addonID,
      ),
      "重启后 Reader section 没有注册",
    ).to.have.lengthOf.at.least(1);

    const panes = Zotero.PreferencePanes.pluginPanes.filter(
      (pane: any) => pane.pluginID === instance.data.config.addonID,
    );
    expect(panes, "重启后偏好面板没有注册").to.have.lengthOf.at.least(1);

    for (const key of [handoff.attachmentKey, handoff.otherAttachmentKey]) {
      const item =
        Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, key) ||
        null;
      expect(item, `重启后库里找不到 PDF 附件 ${key}`).to.exist;
      const path = await item!.getFilePathAsync();
      expect(
        path && (await IOUtils.exists(path)),
        `重启后 PDF 附件 ${key} 的文件不在了：${path}`,
      ).to.equal(true);
    }
  });

  it("S2-5.1 当前对话、回答、携带全文开关与模型记忆恢复", async function () {
    probe = await openReaderSection(
      win,
      attachmentFor(handoff.attachmentKey).id,
    );

    await until(
      () =>
        texts(".zah-question-text").length === handoff.questions.length &&
        texts(".zah-answer-body").length === handoff.answers.length,
      `重启后对话区没有恢复：提问 ${JSON.stringify(
        texts(".zah-question-text"),
      )}，回答 ${JSON.stringify(texts(".zah-answer-body"))}`,
      { timeoutMs: 20000 },
    );
    expect(
      texts(".zah-question-text"),
      "重启后提问正文与阶段 A 不一致",
    ).to.deep.equal(handoff.questions);
    expect(
      texts(".zah-answer-body"),
      "重启后回答正文与阶段 A 不一致",
    ).to.deep.equal(handoff.answers);

    const stored = await loadConversationDocument(handoff.attachmentKey);
    expect(stored.status, "重启后对话文件读不出来").to.equal("loaded");
    const document = stored.document as ConversationDocument;
    expect(
      document.activeConversationId,
      "重启后当前对话不是阶段 A 那一个",
    ).to.equal(handoff.conversationId);

    const toggle = section().querySelector<HTMLButtonElement>(
      ".zah-fulltext-toggle",
    )!;
    expect(
      toggle.getAttribute("aria-checked"),
      "重启后携带全文开关没有恢复成打开",
    ).to.equal("true");

    const modelButton =
      section().querySelector<HTMLButtonElement>(".zah-model-button")!;
    expect(modelButton.textContent, "重启后模型记忆没有恢复").to.equal(
      "重启探针 · Beta",
    );
    expect(readLastProfileId(), "重启后上次使用的供应商配置没有恢复").to.equal(
      handoff.profileId,
    );
    const profiles = await readProfiles();
    expect(
      profiles.models[handoff.profileId]?.map((model) => model.id),
      "重启后供应商配置里的两个模型没有恢复",
    ).to.include(handoff.modelId);

    // 开关恢复不只是 DOM 状态：带着它再问一次，回答命中只有正文里才有的标记句，
    // 说明重启后的这一问真的把整篇正文发给了模型。
    const textarea =
      section().querySelector<HTMLTextAreaElement>(".zah-textarea")!;
    textarea.value = FOLLOW_UP;
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    const sendButton = section().querySelector<HTMLButtonElement>(".zah-send")!;
    await until(() => !sendButton.disabled, "发送按钮仍不可用", {
      timeoutMs: 10000,
    });
    sendButton.click();
    await until(
      () => {
        const bodies = texts(".zah-answer-body");
        return (
          bodies.length === handoff.answers.length + 1 &&
          bodies[handoff.answers.length] !== ""
        );
      },
      "重启后的追问没有回答上屏",
      { timeoutMs: 20000 },
    );
    expect(
      texts(".zah-answer-body")[handoff.answers.length],
      "重启后带着全文追问的回答不是正文标记句对应的那一句",
    ).to.equal(MARKER_ANSWERS[MARKER]);
  });

  it("S2-1.1a 重启后携带全文那一轮仍能展开看到该轮注入的全文原文", async function () {
    const stored = await loadConversationDocument(handoff.attachmentKey);
    expect(stored.status, "重启后对话文件读不出来").to.equal("loaded");
    const document = stored.document as ConversationDocument;
    const conversation = document.conversations[0];
    const fullTextTurn = conversation.turns.find(
      (turn): turn is QuestionTurn =>
        turn.kind === "question" && turn.material.fullTextHash !== undefined,
    );
    expect(fullTextTurn, "阶段 A 的携带全文那一轮没有记下全文指纹").to.exist;
    const hash = fullTextTurn!.material.fullTextHash as string;
    const fullText = document.fullTexts?.[hash]?.text;
    expect(fullText, `重启后全文缓存里取不到 ${hash}`)
      .to.be.a("string")
      .and.not.equal("");

    // 阶段 A 的第 4 轮就是带全文那一轮；重启后的追问排在第 5 位，不在这个下标上。
    const answers = Array.from<Element>(
      section().querySelectorAll(".zah-answer"),
    );
    const answer = answers[handoff.answers.length - 1];
    expect(answer, "重启后对话区里没有携带全文的那一轮").to.exist;
    expect(
      answer!.children[0]?.getAttribute("data-material"),
      "重启后携带全文条不是回答块的第一个子元素",
    ).to.equal("fulltext");

    const bar = answer!.querySelector<HTMLElement>(
      '.zah-materials[data-material="fulltext"]',
    )!;
    const toggle = bar.querySelector<HTMLElement>(".zah-materials-toggle")!;
    expect(toggle.textContent, "重启后折叠文案变了").to.equal("本轮携带全文");
    const text = bar.querySelector<HTMLElement>(".zah-materials-text")!;
    expect(text.hidden, "重启后携带全文条默认不是折叠态").to.equal(true);

    toggle.click();
    expect(text.hidden, "重启后展开没有露出全文").to.equal(false);
    expect(text.textContent, "重启后展开区不是该轮注入的全文原文").to.equal(
      fullText!.trim(),
    );
    expect(text.textContent, "重启后展开区里没有 PDF 正文的标记句").to.contain(
      MARKER,
    );
  });

  it("S2-8.5 重启后图片恢复：缩略图从数据目录读回", async function () {
    expect(
      await IOUtils.exists(imageFilePath(handoff.imageHash)),
      "重启后图片文件不在数据目录里",
    ).to.equal(true);

    const chipSelector = `.zah-question-images .zah-image-chip[data-hash="${handoff.imageHash}"]`;
    await until(
      () => section().querySelector(chipSelector) !== null,
      "重启后对话区没有恢复那张图片",
      { timeoutMs: 10000 },
    );
    const thumbnail = section().querySelector<HTMLImageElement>(
      `${chipSelector} img`,
    )!;
    await until(
      () => (thumbnail.getAttribute("src") ?? "").startsWith("data:image"),
      `重启后图片缩略图没有读回来：src=${thumbnail.getAttribute("src")}`,
      { timeoutMs: 10000 },
    );
  });

  it("S2-5.4 另一个 PDF 附件看不到这段对话", async function () {
    probe?.close();
    probe = null;
    otherProbe = await openReaderSection(
      win,
      attachmentFor(handoff.otherAttachmentKey).id,
    );
    const otherSection = otherProbe.section;
    await until(
      () => otherSection.querySelector(".zah-empty") !== null,
      "另一个 PDF 附件的侧边栏没有停在空对话",
      { timeoutMs: 20000 },
    );
    expect(
      otherSection.querySelectorAll(".zah-question").length,
      "另一个 PDF 附件的侧边栏显示了别的附件的对话",
    ).to.equal(0);
    expect(
      await IOUtils.exists(conversationFilePath(handoff.otherAttachmentKey)),
      "另一个 PDF 附件不该有对话文件",
    ).to.equal(false);
  });
});
