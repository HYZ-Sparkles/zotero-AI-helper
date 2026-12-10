// e2e S2-6.3 / S2-9.2：Zotero 把 section 的 paneID 命名空间化，标题节点是 `.head .title`。
// 两处取错都会让入口静默失效：标题点击打不开对话列表，划选「问 AI」找不到 section 主体。
// 依据见 docs/agents/zotero-host-constraints.md「section 的 paneID 被 Zotero 命名空间化」。
import { decodeBase64, PLAIN_PDF_BASE64 } from "./fixtures";
import { setContextPaneCollapsed } from "./harness";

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

/** 插件注册时 Zotero 返回的 paneID（已被命名空间化），不是注册时写的 `aisidebar`。 */
function registeredPaneKey(): string {
  const options =
    (Zotero.ItemPaneManager as any).customSectionData?.options ?? [];
  const addonID = (Zotero as any).ZoteroAIHelper?.data?.config?.addonID;
  const section = options.find((option: any) => option.pluginID === addonID);
  expect(section, "AI Helper section 未注册").to.exist;
  expect(String(section.paneID)).to.contain("aisidebar");
  return section.paneID;
}

/** 测试侧自己按 Zotero 返回的 paneID 找 section，不借用被测的 `sectionHost`。 */
function findSectionByKey(
  itemDetails: ParentNode,
  key: string,
): HTMLElement | null {
  const sections = Array.from(
    itemDetails.querySelectorAll("item-pane-custom-section"),
  ) as unknown as HTMLElement[];
  return sections.find((section) => section.dataset.pane === key) ?? null;
}

describe("S2-6.3 / 9.2 section 头部的入口", function () {
  this.timeout(90000);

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
    win.document.querySelector(".zah-conversation-list")?.remove();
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

  async function openPanel(): Promise<HTMLElement> {
    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "头部入口探针");
    parent.setField("abstractNote", "头部入口探针摘要");
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-header-entry-${Date.now()}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, PLAIN_PDF_BASE64));
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "header-entry.pdf",
      contentType: "application/pdf",
    });

    reader = await Zotero.Reader.open(attachment.id);
    await reader._initPromise;
    await setContextPaneCollapsed(win, false);

    const details = (await waitFor(
      () =>
        win.document.querySelector(
          `item-details[data-tab-id="${reader.tabID}"]`,
        ) as HTMLElement | null,
      30000,
      "上下文面板 item-details",
    )) as HTMLElement;
    const section = (await waitFor(
      () => findSectionByKey(details, registeredPaneKey()),
      30000,
      "AI Helper section",
    )) as HTMLElement;
    await waitFor(
      () => section.querySelector(".zah-sidebar textarea"),
      20000,
      "输入区",
    );
    return section;
  }

  it("点 section 标题打开对话列表", async function () {
    const section = await openPanel();
    const title = (await waitFor(
      () =>
        section.querySelector<HTMLElement>("collapsible-section .head .title"),
      10000,
      "标题节点",
    )) as HTMLElement;

    title.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, detail: 1 }),
    );

    const popover = await waitFor(
      () =>
        win.document.querySelector(
          ".zah-conversation-list",
        ) as HTMLElement | null,
      5000,
      "对话列表 popover",
    );
    expect(
      popover.querySelector(".zah-conversation-empty"),
      "新 PDF 附件下只有空对话，列表给出空态",
    ).to.exist;
  });

  it("section 主体与 sidenav 按钮都按注册返回的 key 找得到", async function () {
    const section = await openPanel();
    const key = registeredPaneKey();

    expect(
      section.getAttribute("data-pane"),
      "section 的 data-pane 不是注册返回的 key",
    ).to.equal(key);
    expect(
      section.querySelector('[data-type="body"]'),
      "划选入口靠 section 主体回填材料",
    ).to.exist;

    const buttons = Array.from(
      win.document.querySelectorAll(".btn[data-pane]") as unknown as Element[],
    );
    expect(
      buttons.some((button) => button.getAttribute("data-pane") === key),
      "sidenav 按钮靠 Zotero 返回的 paneID 激活 section",
    ).to.equal(true);
  });

  it("section header 提供折叠入口", async function () {
    const section = await openPanel();
    const collapsible = section.querySelector("collapsible-section");
    const twisty = collapsible?.querySelector<HTMLElement>(".twisty");

    expect(
      collapsible?.hasAttribute("no-collapse"),
      "插件又把 Zotero 的折叠关掉了",
    ).to.equal(false);
    expect(twisty, "section header 没有 twisty").to.exist;
    expect(twisty?.hidden, "twisty 被隐藏：用户无从折叠").to.equal(false);
    expect(
      win.getComputedStyle(twisty).display,
      "twisty 不占位：用户无从折叠",
    ).to.not.equal("none");
  });
});
