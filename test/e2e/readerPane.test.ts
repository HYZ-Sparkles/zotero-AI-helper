// e2e S2-9.2：真实阅读器的上下文面板里，AI Helper section 的高度来自条目面板（可视高减 header 与余量），
// 不被上方的原生 section 压成 0 高；依据见 docs/agents/zotero-host-constraints.md「Reader 上下文面板的 section 高度」。
import { conversationFilePath } from "../../src/modules/conversation/store";
import { box, decodeBase64, PLAIN_PDF_BASE64 } from "./fixtures";
import { setContextPaneCollapsed, until } from "./harness";

const ABSTRACT = Array.from(
  { length: 40 },
  (_, index) =>
    `第 ${index + 1} 句摘要，用来把上方原生 section 撑到超过上下文面板高度。`,
).join("");

/** 一屏高度下方留的余量，见 docs/adr/0004-sidebar-as-scrolling-section.md。 */
const SECTION_BOTTOM_MARGIN_PX = 8;

const HEIGHT_TOLERANCE_PX = 1;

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

interface ReaderPanel {
  reader: any;
  itemDetails: HTMLElement;
  section: HTMLElement;
  sidebar: HTMLElement;
}

describe("S2-9.2 阅读器的上下文面板里的 AI Helper section", function () {
  this.timeout(120000);

  let win: any;
  let doc: Document;
  const readers: any[] = [];
  const attachments: any[] = [];
  const parents: any[] = [];
  const filePaths: string[] = [];

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    doc = win.document as Document;
  });

  afterEach(async function () {
    for (const reader of readers.splice(0)) {
      try {
        reader.close();
      } catch {
        // 用例自己已经关掉
      }
    }
    for (const attachment of attachments.splice(0)) {
      await IOUtils.remove(conversationFilePath(attachment.key), {
        ignoreAbsent: true,
      });
      await attachment.eraseTx();
    }
    for (const parent of parents.splice(0)) {
      await parent.eraseTx();
    }
    for (const filePath of filePaths.splice(0)) {
      await IOUtils.remove(filePath, { ignoreAbsent: true });
    }
    for (const style of Array.from<Element>(
      doc.querySelectorAll("link[data-zah-style]"),
    )) {
      style.remove();
    }
  });

  async function createPdf(label: string): Promise<any> {
    const parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", label);
    parent.setField("abstractNote", ABSTRACT);
    await parent.saveTx();
    parents.push(parent);

    const filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-reader-pane-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, PLAIN_PDF_BASE64));
    filePaths.push(filePath);
    const attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "reader-pane.pdf",
      contentType: "application/pdf",
    });
    attachments.push(attachment);
    return attachment;
  }

  async function openReader(attachment: any): Promise<ReaderPanel> {
    const reader = (await Zotero.Reader.open(attachment.id)) as any;
    await reader._initPromise;
    readers.push(reader);
    const itemDetails = (await waitFor(
      () =>
        doc.querySelector(
          `item-details[data-tab-id="${reader.tabID}"]`,
        ) as HTMLElement | null,
      30000,
      "上下文面板 item-details",
    )) as HTMLElement;
    const section = (await waitFor(
      () =>
        itemDetails.querySelector(
          'item-pane-custom-section[data-pane$="aisidebar"]',
        ) as HTMLElement | null,
      30000,
      "AI Helper section",
    )) as HTMLElement;
    const sidebar = (await waitFor(
      () => section.querySelector<HTMLElement>(".zah-sidebar"),
      10000,
      "侧边栏根元素",
    )) as HTMLElement;
    return { reader, itemDetails, section, sidebar };
  }

  function paneOf(itemDetails: HTMLElement): HTMLElement {
    return itemDetails.querySelector<HTMLElement>(
      "#zotero-view-item",
    ) as HTMLElement;
  }

  function headOf(section: HTMLElement): HTMLElement {
    return section.querySelector<HTMLElement>(
      "collapsible-section > .head",
    ) as HTMLElement;
  }

  /** 期望高度从两个量测值算：条目面板可视高 − section header 高 − 余量。 */
  function expectedSidebarHeight(panel: ReaderPanel): number {
    return (
      paneOf(panel.itemDetails).clientHeight -
      headOf(panel.section).getBoundingClientRect().height -
      SECTION_BOTTOM_MARGIN_PX
    );
  }

  function measure(panel: ReaderPanel): string {
    const { itemDetails, section, sidebar } = panel;
    return JSON.stringify({
      paneHeight: paneOf(itemDetails).clientHeight,
      headHeight: headOf(section).getBoundingClientRect().height,
      expected: expectedSidebarHeight(panel),
      sidebar: box(sidebar),
      section: box(section),
      composer: box(section.querySelector(".zah-composer") as HTMLElement),
      textarea: box(section.querySelector("textarea") as HTMLElement),
    });
  }

  /**
   * 环境对齐（每条都必须能失败）：标准模式、Zotero 基础样式表已载入且生效、产品样式表生效、
   * 上方原生 section 总高压过上下文面板——否则下面的几何在错前提上也会「恰好通过」。
   */
  function expectEnvironmentAligned(panel: ReaderPanel): void {
    const { itemDetails, section, sidebar } = panel;
    expect(
      doc.compatMode,
      `探针文档不是标准模式：compatMode=${doc.compatMode}`,
    ).to.equal("CSS1Compat");
    const zoteroSheet = Array.from(doc.styleSheets).find((sheet) =>
      (sheet.href ?? "").startsWith("chrome://zotero/skin/zotero.css"),
    );
    expect(
      zoteroSheet,
      "Zotero 基础样式表未载入：主窗口里找不到 chrome://zotero/skin/zotero.css",
    ).to.exist;
    expect(
      zoteroSheet!.cssRules.length,
      "Zotero 基础样式表没有生效：读不到任何规则",
    ).to.be.above(0);
    expect(
      win.getComputedStyle(sidebar).display,
      "侧边栏不是 flex 容器：产品样式表未生效",
    ).to.equal("flex");
    const pane = paneOf(itemDetails);
    const panesAbove = Array.from<Element>(pane.children).filter(
      (child) =>
        !(child as HTMLElement).hidden &&
        Boolean(
          child.compareDocumentPosition(section) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
    );
    const heightAbove = panesAbove.reduce(
      (total, child) => total + box(child).height,
      0,
    );
    expect(
      heightAbove,
      `前提不成立：上方原生 section 总高未超过上下文面板 ${JSON.stringify({
        heightAbove,
        paneHeight: pane.clientHeight,
      })}`,
    ).to.be.above(pane.clientHeight);
  }

  /** 高度要等布局稳定（Zotero 启动后第一个阅读器 tab 的首次量测早于上下文面板布局），稳定后再断言。 */
  async function expectSidebarFillsPane(panel: ReaderPanel): Promise<void> {
    await until(
      () =>
        Math.abs(box(panel.sidebar).height - expectedSidebarHeight(panel)) <=
        HEIGHT_TOLERANCE_PX,
      `侧边栏高度没有稳定成「面板可视高 − header − 余量」：${measure(panel)}`,
      { timeoutMs: 15000 },
    );
    const value = measure(panel);
    expect(
      Math.abs(box(panel.sidebar).height - expectedSidebarHeight(panel)),
      `侧边栏高度不等于条目面板可视高减 header 与余量 ${value}`,
    ).to.be.at.most(HEIGHT_TOLERANCE_PX);
    expect(
      box(panel.section).height,
      `section 被压到内容高度以下（又被 flex 分配压缩了）${value}`,
    ).to.be.at.least(
      box(panel.sidebar).height + box(headOf(panel.section)).height - 1,
    );
  }

  it("section 高度等于条目面板可视高减 header 与余量，输入区落在 section 内不被裁掉", async function () {
    await setContextPaneCollapsed(win, false);
    const attachment = await createPdf("Reader 上下文面板高度探针");
    const panel = await openReader(attachment);
    await waitFor(
      () => panel.section.querySelector(".zah-sidebar textarea"),
      15000,
      "输入区",
    );

    expectEnvironmentAligned(panel);
    await expectSidebarFillsPane(panel);

    const value = measure(panel);
    expect(panel.section.hidden, `section 被隐藏 ${value}`).to.equal(false);
    expect(
      box(panel.section).height,
      `上下文面板空白：section 高度为 0 ${value}`,
    ).to.be.above(0);
    expect(
      box(panel.section.querySelector("textarea") as HTMLElement).height,
      `输入区高度为 0 ${value}`,
    ).to.be.above(0);
    expect(
      box(panel.section.querySelector(".zah-composer") as HTMLElement).bottom,
      `输入区被裁出 section ${value}`,
    ).to.be.at.most(box(panel.section).bottom + 1);
  });

  it("切到另一个条目后高度仍等于同一值，不漂移", async function () {
    await setContextPaneCollapsed(win, false);
    const first = await openReader(await createPdf("高度不漂移 一"));
    await waitFor(
      () => first.section.querySelector(".zah-sidebar textarea"),
      15000,
      "第一个输入区",
    );
    expectEnvironmentAligned(first);
    await expectSidebarFillsPane(first);
    const firstHeight = box(first.sidebar).height;

    const second = await openReader(await createPdf("高度不漂移 二"));
    await waitFor(
      () => second.section.querySelector(".zah-sidebar textarea"),
      15000,
      "第二个输入区",
    );
    expectEnvironmentAligned(second);
    await expectSidebarFillsPane(second);
    expect(
      box(second.sidebar).height,
      `切到另一个条目后高度漂移了：${JSON.stringify({
        firstHeight,
        firstMeasure: measure(first),
        secondMeasure: measure(second),
      })}`,
    ).to.equal(firstHeight);

    win.Zotero_Tabs.select(first.reader.tabID);
    await until(
      () => win.Zotero_Tabs.selectedID === first.reader.tabID,
      "没有切回第一个阅读器 tab",
      { timeoutMs: 10000 },
    );
    await expectSidebarFillsPane(first);
    expect(
      box(first.sidebar).height,
      `切回第一个条目后高度变了 ${JSON.stringify({
        firstHeight,
        measure: measure(first),
      })}`,
    ).to.equal(firstHeight);
  });

  it("上下文面板折叠时打开 PDF、再展开面板，高度补成正确值", async function () {
    await setContextPaneCollapsed(win, true);
    const attachment = await createPdf("折叠状态下打开的高度探针");
    const panel = await openReader(attachment);
    expect(
      win.ZoteroContextPane?.collapsed,
      "打开阅读器后面板自己展开了，用例前提不成立",
    ).to.equal(true);

    await setContextPaneCollapsed(win, false);
    await waitFor(
      () => panel.section.querySelector(".zah-sidebar textarea"),
      15000,
      "展开后的输入区",
    );
    expectEnvironmentAligned(panel);
    await expectSidebarFillsPane(panel);
  });
});
