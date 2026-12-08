// e2e S2-9.2：Reader item pane 传父条目时仍启用 section；依据见 docs/agents/zotero-host-constraints.md「Zotero 10 item pane 传父条目」。
import { resolveSectionAttachment } from "../../src/modules/lifecycle/readerSection";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const TAB_ID = "zah-section-parent-probe";

function pluginInstance(): any {
  const instance = (Zotero as any).ZoteroAIHelper;
  expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
  return instance;
}

function registeredSection(addonID: string): any {
  const options = (Zotero.ItemPaneManager as any).customSectionData?.options;
  expect(options, "Zotero 没有自定义 section 注册表").to.be.an("array");
  const registered = options.filter(
    (option: any) => option.pluginID === addonID,
  );
  expect(registered, "AI Helper section 未注册").to.have.lengthOf(1);
  const section = registered[0];
  expect(String(section.paneID)).to.contain("aisidebar");
  expect(section.onItemChange, "section 缺少 onItemChange").to.be.a("function");
  return section;
}

describe("S2-9.2 Reader section 的父条目场景", function () {
  this.timeout(30000);

  let win: any;
  let parent: any = null;
  let attachment: any = null;
  let filePath = "";
  let host: HTMLElement | null = null;
  const restore: Array<() => void> = [];

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
  });

  afterEach(async function () {
    for (const undo of restore.splice(0).reverse()) {
      undo();
    }
    host?.remove();
    host = null;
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

  it("按阅读器的 PDF 附件 key 解析并在父条目下保持 section 可见", async function () {
    const instance = pluginInstance();
    const section = registeredSection(instance.data.config.addonID);
    const doc: Document = win.document;

    parent = new Zotero.Item("book");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "父条目 section 探针");
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-section-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
    );
    await IOUtils.writeUTF8(
      filePath,
      "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n",
    );
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "父条目 PDF 附件",
      contentType: "application/pdf",
    });

    expect(parent.isAttachment()).to.equal(false);
    expect(parent.isPDFAttachment()).to.equal(false);
    expect(attachment.isAttachment()).to.equal(true);
    expect(attachment.isPDFAttachment()).to.equal(true);
    expect(attachment.parentItemID).to.equal(parent.id);
    expect(attachment.key).to.be.a("string").and.not.equal(parent.key);
    expect(Zotero.Items.get(attachment.id)).to.equal(attachment);

    const hadWindowZotero = Boolean(win.Zotero);
    if (!hadWindowZotero) {
      win.Zotero = Zotero;
      restore.push(() => Reflect.deleteProperty(win, "Zotero"));
    }
    const readerManager = win.Zotero?.Reader;
    expect(readerManager, "主窗口缺少 Zotero.Reader").to.exist;
    const originalGetByTabID = readerManager.getByTabID?.bind(readerManager);
    readerManager.getByTabID = (tabID: string) =>
      tabID === TAB_ID
        ? { itemID: attachment.id }
        : originalGetByTabID?.(tabID);
    restore.push(() => {
      readerManager.getByTabID = originalGetByTabID;
    });

    const itemDetails = doc.createElementNS(
      XHTML_NS,
      "item-details",
    ) as HTMLElement;
    itemDetails.dataset.tabId = TAB_ID;
    itemDetails.style.cssText =
      "position:fixed;top:0;left:-2000px;width:320px;height:200px;";
    const sectionHost = doc.createElementNS(
      XHTML_NS,
      "item-pane-custom-section",
    ) as HTMLElement;
    const body = doc.createElementNS(XHTML_NS, "div") as HTMLDivElement;
    sectionHost.hidden = true;
    sectionHost.append(body);
    itemDetails.append(sectionHost);
    doc.documentElement!.append(itemDetails);
    host = itemDetails;

    expect(body.closest("item-details")).to.equal(itemDetails);
    expect(itemDetails.dataset.tabId).to.equal(TAB_ID);

    const resolution = resolveSectionAttachment({
      tabType: "reader",
      isMainWindow: Zotero.getMainWindow()?.document === doc,
      item: parent,
      tabID: TAB_ID,
      readerItemID: attachment.id,
      itemByID: (itemID) => Zotero.Items.get(itemID) || undefined,
    });
    expect(resolution.enabled, "父条目场景未解析出 PDF 附件").to.equal(true);
    const attachmentKey = resolution.attachment?.key;
    expect(attachmentKey).to.equal(attachment.key);
    expect(attachmentKey).not.to.equal(parent.key);

    const enabledCalls: boolean[] = [];
    section.onItemChange({
      paneID: section.paneID,
      pluginID: instance.data.config.addonID,
      item: parent,
      tabType: "reader",
      doc,
      body,
      editable: true,
      setL10nArgs() {},
      setSectionSummary: (summary: string) => summary,
      setSectionButtonStatus() {},
      setEnabled(enabled: boolean) {
        enabledCalls.push(enabled);
        sectionHost.hidden = !enabled;
      },
    });

    expect(enabledCalls, "onItemChange 未启用 section").to.deep.equal([true]);
    expect(sectionHost.hidden, "父条目场景下 section 被隐藏").to.equal(false);
  });
});
