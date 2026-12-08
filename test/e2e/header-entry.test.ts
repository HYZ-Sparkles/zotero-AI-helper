// e2e S2-6.3 / S2-9.2：Zotero 把 section 的 paneID 命名空间化，标题节点是 `.head .title`。
// 两处取错都会让入口静默失效：标题点击打不开对话列表，划选「问 AI」找不到 section 主体。
// 依据见 docs/agents/zotero-host-constraints.md「section 的 paneID 被 Zotero 命名空间化」。
import {
  applyNoCollapse,
  sectionHost,
} from "../../src/modules/lifecycle/readerSection";
import { setContextPaneCollapsed } from "./harness";

const PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA0OSA+PgpzdHJlYW0KQlQgL0YxIDE4IFRmIDMwIDEwMCBUZCAoWkFIIHJlcHJvIHBhZ2Ugb25lKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDM0MCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQxMAolJUVPRgo=";

function decodeBase64(win: any, base64: string): Uint8Array {
  const binary = win.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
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
  let itemDetails: HTMLElement | null = null;

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
  });

  afterEach(async function () {
    win.document.querySelector(".zah-conversation-list")?.remove();
    reader?.close();
    reader = null;
    itemDetails = null;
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
    await IOUtils.write(filePath, decodeBase64(win, PDF_BASE64));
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
    itemDetails = details;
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

  it("划选入口能找到 section 主体与 sidenav 按钮", async function () {
    await openPanel();
    const key = registeredPaneKey();

    const section = sectionHost(itemDetails);
    expect(section, "sectionHost 未找到 section").to.exist;
    expect(
      section?.querySelector('[data-type="body"]'),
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

  it("section header 不提供折叠入口", async function () {
    const section = await openPanel();
    const collapsible = section.querySelector("collapsible-section");
    const twisty = collapsible?.querySelector<HTMLElement>(".twisty");

    expect(
      collapsible?.hasAttribute("no-collapse"),
      "section 不参与折叠",
    ).to.equal(true);
    expect(twisty?.hidden, "挂载后 twisty 应已隐藏").to.equal(true);

    // no-collapse 已是真值，复跑不再触发 Zotero 的 render()：
    // 任何手动改写 .twisty hidden 的写法都会在这一步立刻暴露。
    const body = section.querySelector<HTMLElement>('[data-type="body"]');
    if (!body) {
      throw new Error("section 缺少 body");
    }
    applyNoCollapse(body);
    expect(
      twisty?.hidden,
      '复跑后 twisty 重新可见：XUL 的 hidden 只认 "true"，手动打空串会覆盖 render() 的结果',
    ).to.equal(true);
    expect(
      win.getComputedStyle(twisty).display,
      "复跑后 twisty 仍占位",
    ).to.equal("none");
  });
});
