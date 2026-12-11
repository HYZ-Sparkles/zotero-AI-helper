// e2e S2-9.6：真阅读器的上下文面板里，含长表格的回答流式灌入后侧边栏不宽于它，
// 表格在回答框内横向滚动；依据见 docs/agents/zotero-host-constraints.md
// 「自定义 section 的宽度被内容撑开」。
import { conversationFilePath } from "../../src/modules/conversation/store";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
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
import { WIDE_TABLE_DONE } from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { decodeBase64, PLAIN_PDF_BASE64 } from "./fixtures";
import { setContextPaneCollapsed, until } from "./harness";
import { expectProbeEnvironment } from "./probe";

const WIDE_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/wide/v1`;

const STYLE_SHEETS = [
  "tokens.css",
  "base.css",
  "thread.css",
  "composer.css",
  "menus.css",
  "answer.css",
];

/** 上下文面板内宽两档：最窄档与窄栏里还有余量的档。 */
const TIERS = [320, 372];

/** 标准布局里 sidenav 导轨占的宽度：上下文面板的宽度属性 = 它的内宽 + 导轨（10.0.10 实测）。 */
const SIDENAV_RAIL_PX = 37;

/** 上下文面板最小宽度 357px、阅读区也有下限：把它放到 372 档得先把窗口加宽。 */
const WINDOW_SIZE = [1600, 900];

const profile = createProfile({
  name: "e2e 侧边栏宽度",
  baseURL: WIDE_BASE_URL,
  keyCipher: "seam2-sidebar-width",
});

const model = createModel({
  modelName: "seam2-echo",
  displayName: "e2e 宽表",
});

function profilesOf(): ProfilesDocument {
  let document = upsertProfile(emptyProfilesDocument(), profile);
  document = upsertModel(document, profile.id, model);
  return setDefaultModel(document, profile.id, model.id);
}

function rectOf(element: Element): DOMRect {
  return element.getBoundingClientRect();
}

async function waitFor<T>(
  probe: () => T | null | undefined,
  label: string,
  timeoutMs = 20000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${label}`);
    }
    await Zotero.Promise.delay(50);
  }
}

describe("S2-9.6 含长表格的回答不把上下文面板撑宽", function () {
  this.timeout(120000);

  let win: any;
  let reader: any = null;
  let parent: any = null;
  let attachment: any = null;
  let filePath = "";
  let section!: HTMLElement;
  let pane!: HTMLElement;
  let itemDetails!: HTMLElement;
  let originalProfiles: ProfilesDocument | null = null;
  let originalLastProfileId = "";
  let originalPaneWidth: string | null = null;
  let originalWindowSize: number[] = [];

  function doc(): Document {
    return win.document as Document;
  }

  function setPaneWidth(tier: number): void {
    pane.setAttribute("width", String(tier + SIDENAV_RAIL_PX));
    win.ZoteroContextPane.update();
  }

  async function sendQuestion(text: string): Promise<void> {
    // 收尾句先到、`[DONE]` 后到：流式没结束就点发送是空点，发送按钮这时不接收事件。
    await until(
      () =>
        section
          .querySelector(".zah-send-slot")
          ?.getAttribute("data-streaming") !== "true",
      "上一轮仍在流式中，发送按钮没有恢复",
      { timeoutMs: 30000 },
    );
    const textarea =
      section.querySelector<HTMLTextAreaElement>(".zah-textarea");
    expect(textarea, "输入区缺少 textarea").to.exist;
    textarea!.value = text;
    textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
    const sendButton = section.querySelector<HTMLButtonElement>(".zah-send");
    expect(sendButton, "输入区缺少发送按钮").to.exist;
    sendButton!.click();
  }

  function widthDump(tier: number): string {
    const sidebar = section.querySelector(".zah-sidebar") as HTMLElement;
    const thread = section.querySelector(".zah-thread") as HTMLElement;
    const composer = section.querySelector(".zah-composer") as HTMLElement;
    const scrolls = section.querySelectorAll(".zah-md-scroll");
    const scroll = scrolls[scrolls.length - 1] as HTMLElement;
    return JSON.stringify({
      tier,
      pane: {
        width: rectOf(itemDetails).width,
        clientWidth: itemDetails.clientWidth,
      },
      section: {
        width: rectOf(section).width,
        right: rectOf(section).right,
      },
      sidebar: {
        width: rectOf(sidebar).width,
        right: rectOf(sidebar).right,
        parentRight: rectOf(sidebar.parentElement!).right,
      },
      composer: {
        width: rectOf(composer).width,
        right: rectOf(composer).right,
      },
      thread: {
        clientWidth: thread.clientWidth,
        scrollWidth: thread.scrollWidth,
      },
      scroll: {
        clientWidth: scroll.clientWidth,
        scrollWidth: scroll.scrollWidth,
      },
    });
  }

  /** 子元素右侧不越过父级右侧：宽度泄漏一律表现为「越出父级多少 px」。 */
  function expectRightWithinParent(
    child: HTMLElement,
    parentNode: HTMLElement,
    label: string,
    dump: string,
  ): void {
    const over = rectOf(child).right - rectOf(parentNode).right;
    expect(
      over,
      `${label}：右侧越过父级 ${over.toFixed(2)}px ${dump}`,
    ).to.be.at.most(0.5);
  }

  function expectContained(label: string, tier: number): void {
    const sidebar = section.querySelector(".zah-sidebar") as HTMLElement;
    const thread = section.querySelector(".zah-thread") as HTMLElement;
    const composer = section.querySelector(".zah-composer") as HTMLElement;
    const scrolls = section.querySelectorAll(".zah-md-scroll");
    const scroll = scrolls[scrolls.length - 1] as HTMLElement;
    const dump = widthDump(tier);

    expectRightWithinParent(section, itemDetails, `${label} section`, dump);
    expectRightWithinParent(
      sidebar,
      sidebar.parentElement as HTMLElement,
      `${label} .zah-sidebar`,
      dump,
    );
    expectRightWithinParent(composer, sidebar, `${label} .zah-composer`, dump);
    expect(
      thread.scrollWidth,
      `${label} .zah-thread 出现横向溢出：scrollWidth=${thread.scrollWidth} clientWidth=${thread.clientWidth} ${dump}`,
    ).to.be.at.most(thread.clientWidth + 0.5);
    expect(
      scroll.scrollWidth,
      `${label} .zah-md-scroll 没有在框内横向滚动：scrollWidth=${scroll.scrollWidth} clientWidth=${scroll.clientWidth} ${dump}`,
    ).to.be.above(scroll.clientWidth + 1);
  }

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    originalProfiles = await readProfiles();
    originalLastProfileId = readLastProfileId();
    await writeProfiles(profilesOf());
    writeLastProfileId(profile.id);

    originalWindowSize = [win.outerWidth, win.outerHeight];
    win.resizeTo(WINDOW_SIZE[0], WINDOW_SIZE[1]);

    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "侧边栏宽度探针");
    parent.setField("abstractNote", "摘要");
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-sidebar-width-${Date.now()}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, PLAIN_PDF_BASE64));
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "sidebar-width.pdf",
      contentType: "application/pdf",
    });

    reader = await Zotero.Reader.open(attachment.id);
    await reader._initPromise;
    await setContextPaneCollapsed(win, false);

    itemDetails = await waitFor(
      () =>
        doc().querySelector<HTMLElement>(
          `item-details[data-tab-id="${reader.tabID}"]`,
        ),
      "上下文面板 item-details",
    );
    section = await waitFor(() => {
      const host = itemDetails.querySelector<HTMLElement>(
        "item-pane-custom-section:has(.zah-sidebar)",
      );
      return host?.querySelector(".zah-sidebar textarea") ? host : null;
    }, "AI Helper section 与输入区");

    pane = doc().getElementById("zotero-context-pane") as HTMLElement;
    expect(pane, "主窗口没有 #zotero-context-pane").to.exist;
    originalPaneWidth = pane.getAttribute("width");
  });

  after(async function () {
    if (attachment) {
      await IOUtils.remove(conversationFilePath(attachment.key), {
        ignoreAbsent: true,
      });
    }
    reader?.close();
    reader = null;
    if (attachment) {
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
    if (pane) {
      if (originalPaneWidth === null) {
        pane.removeAttribute("width");
      } else {
        pane.setAttribute("width", originalPaneWidth);
      }
      win.ZoteroContextPane.update();
    }
    if (originalWindowSize.length) {
      win.resizeTo(originalWindowSize[0], originalWindowSize[1]);
    }
    if (originalProfiles) {
      await writeProfiles(originalProfiles);
      writeLastProfileId(originalLastProfileId);
    }
  });

  for (const tier of TIERS) {
    it(`上下文面板内宽 ${tier}px：长表格流式灌入后侧边栏不越界，表格在框内横向滚动`, async function () {
      setPaneWidth(tier);
      await until(
        () => itemDetails.clientWidth === tier,
        `上下文面板内宽没有落到 ${tier}px`,
        { timeoutMs: 10000 },
      );
      expect(
        itemDetails.clientWidth,
        `前提不成立：上下文面板内宽 ${itemDetails.clientWidth}px，目标 ${tier}px`,
      ).to.equal(tier);
      await until(
        () => {
          const links = Array.from<HTMLLinkElement>(
            doc().querySelectorAll("link[data-zah-style]"),
          );
          return (
            links.length >= STYLE_SHEETS.length &&
            links.every((link) => !!link.sheet)
          );
        },
        "侧边栏样式表没有加载完成",
        { timeoutMs: 10000 },
      );
      expectProbeEnvironment(doc(), { sheets: STYLE_SHEETS });

      // 上一档留下的回答也带表格：按块数等本轮自己的那一张，避免量到旧内容。
      const previousAnswers = section.querySelectorAll(".zah-answer").length;
      await sendQuestion(`第 ${tier}px 档：这几类方法在鲁棒性上有什么区别？`);
      await until(
        () =>
          section.querySelectorAll(".zah-answer").length ===
            previousAnswers + 1 &&
          section.querySelectorAll(".zah-md-scroll").length >=
            previousAnswers + 1,
        `第 ${previousAnswers + 1} 轮的流式表格没有上屏`,
        { timeoutMs: 30000 },
      );
      expectContained(`流式中（${tier}px）`, tier);

      await until(
        () => {
          const answers = section.querySelectorAll(".zah-answer");
          const last = answers[answers.length - 1];
          return (
            answers.length === previousAnswers + 1 &&
            (last.textContent ?? "").includes(WIDE_TABLE_DONE)
          );
        },
        `回答没有收尾：等不到「${WIDE_TABLE_DONE}」`,
        { timeoutMs: 30000 },
      );
      expectContained(`回答结束后（${tier}px）`, tier);
    });
  }
});
