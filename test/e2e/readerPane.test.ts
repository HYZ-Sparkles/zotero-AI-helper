// e2e S2-9.2：真实阅读器的上下文面板里，AI Helper section 不被上方的原生 section 压成 0 高；
// 依据见 docs/agents/zotero-host-constraints.md「Reader 上下文面板的 section 高度」。
import { box, decodeBase64, PLAIN_PDF_BASE64 } from "./fixtures";
import { setContextPaneCollapsed } from "./harness";

const ABSTRACT = Array.from(
  { length: 40 },
  (_, index) =>
    `第 ${index + 1} 句摘要，用来把上方原生 section 撑到超过上下文面板高度。`,
).join("");

async function waitFor<T>(
  probe: () => T | null | undefined,
  timeout: number,
  label: string,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value) {
      return value as T;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`等待超时：${label}`);
    }
    await Zotero.Promise.delay(100);
  }
}

describe("S2-9.2 阅读器的上下文面板里的 AI Helper section", function () {
  this.timeout(60000);

  let win: any;
  let reader: any = null;
  let parent: any = null;
  let attachment: any = null;
  let filePath = "";

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
  });

  afterEach(async function () {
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
  });

  it("section 占满上下文面板可视高度，输入区落在 section 内不被裁掉", async function () {
    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "Reader 上下文面板高度探针");
    parent.setField("abstractNote", ABSTRACT);
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-reader-pane-${Date.now()}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, PLAIN_PDF_BASE64));
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "reader-pane.pdf",
      contentType: "application/pdf",
    });

    reader = await Zotero.Reader.open(attachment.id);
    await reader._initPromise;
    await setContextPaneCollapsed(win, false);

    const itemDetails = (await waitFor(
      () =>
        win.document.querySelector(
          `item-details[data-tab-id="${reader.tabID}"]`,
        ) as HTMLElement | null,
      20000,
      "上下文面板 item-details",
    )) as HTMLElement;
    const section = (await waitFor(
      () =>
        itemDetails.querySelector(
          'item-pane-custom-section[data-pane$="aisidebar"]',
        ) as HTMLElement | null,
      20000,
      "AI Helper section",
    )) as HTMLElement;
    const textarea = (await waitFor(
      () =>
        section.querySelector(".zah-sidebar textarea") as HTMLElement | null,
      10000,
      "输入区",
    )) as HTMLElement;

    const paneParent = itemDetails.querySelector("#zotero-view-item") as any;
    const panesAbove = Array.from<Element>(paneParent.children).filter(
      (child: Element) =>
        !(child as HTMLElement).hidden &&
        child.compareDocumentPosition(section) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    ) as HTMLElement[];
    const heightAbove = panesAbove.reduce(
      (total, child) => total + box(child).height,
      0,
    );
    const measure = JSON.stringify({
      section: box(section),
      composer: box(section.querySelector(".zah-composer") as HTMLElement),
      textarea: box(textarea),
      paneHeight: paneParent.clientHeight,
      heightAbove,
    });

    expect(section.hidden, `section 被隐藏 ${measure}`).to.equal(false);
    expect(
      heightAbove,
      `前提不成立：上方原生 section 总高未超过上下文面板 ${measure}`,
    ).to.be.above(paneParent.clientHeight);
    expect(
      box(section).height,
      `上下文面板空白：section 高度为 0 ${measure}`,
    ).to.be.above(0);
    expect(
      box(section).height,
      `section 未占满上下文面板可视高度 ${measure}`,
    ).to.be.at.least(paneParent.clientHeight - 1);
    expect(box(textarea).height, `输入区高度为 0 ${measure}`).to.be.above(0);
    expect(
      box(section.querySelector(".zah-composer") as HTMLElement).bottom,
      `输入区被裁出 section ${measure}`,
    ).to.be.at.most(box(section).bottom + 1);
  });
});
