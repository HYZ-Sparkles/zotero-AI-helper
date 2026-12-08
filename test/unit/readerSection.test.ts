import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/modules/ui/sidebar", () => ({
  mountSidebar: vi.fn(() => Promise.resolve({ dispose: vi.fn() })),
  sidebarFor: vi.fn(),
}));

import readerSection, {
  resolveSectionAttachment,
} from "../../src/modules/lifecycle/readerSection";
import { mountSidebar } from "../../src/modules/ui/sidebar";

const PARENT_KEY = "PARENT8KEY";
const PDF_KEY = "PDFATTACH8KEY";
const PDF_ITEM_ID = 99;

interface FakeItem {
  key: string;
  libraryID: number;
  parentItemID: number | false;
  isAttachment(): boolean;
  isPDFAttachment(): boolean;
  getField(field: string): string;
}

interface CapturedHooks {
  onItemChange(args: Record<string, unknown>): boolean;
  onRender(args: Record<string, unknown>): void;
}

let hooks: CapturedHooks | null = null;

function parentRegularItem(): FakeItem {
  return {
    key: PARENT_KEY,
    libraryID: 1,
    parentItemID: false,
    isAttachment: () => false,
    isPDFAttachment: () => false,
    getField: (field) => (field === "title" ? "文献标题" : "摘要"),
  };
}

function pdfAttachmentItem(): FakeItem {
  return {
    key: PDF_KEY,
    libraryID: 1,
    parentItemID: 42,
    isAttachment: () => true,
    isPDFAttachment: () => true,
    getField: () => "",
  };
}

function fakeBody() {
  return {
    closest: (selector: string) =>
      selector === "item-details" ? { dataset: { tabId: "tab-1" } } : null,
    querySelector: () => null,
    setAttribute: () => {},
    classList: { add: () => {} },
    replaceChildren: vi.fn(),
  } as unknown as HTMLDivElement;
}

async function capture(options: {
  readerItemID?: number;
  attachment?: FakeItem;
  tabType?: string;
  isMainWindow?: boolean;
}) {
  const doc = {} as Document;
  const body = fakeBody();
  const mainWindow = {
    document: doc,
    Zotero_Tabs: { selectedID: "tab-1" },
    Zotero: {
      Reader: {
        getByTabID: (tabID: string) =>
          tabID === "tab-1" && options.readerItemID !== undefined
            ? { itemID: options.readerItemID }
            : undefined,
      },
    },
  };
  vi.stubGlobal("Zotero", {
    getMainWindow: () =>
      options.isMainWindow === false ? undefined : mainWindow,
    File: { getResourceAsync: async () => "<html:div/>" },
    ItemPaneManager: {
      registerSection: (value: unknown) => {
        hooks = value as unknown as CapturedHooks;
        return "pane-key";
      },
      unregisterSection: () => true,
    },
    Items: {
      get: (id: number) =>
        options.attachment && id === options.readerItemID
          ? options.attachment
          : false,
    },
  });
  vi.stubGlobal("addon", {
    data: {
      config: {
        addonRef: "zoteroaihelper",
        addonID: "zotero-ai-helper@local.invalid",
      },
    },
  });
  await readerSection.register();
  return {
    doc,
    body,
    args: {
      item: parentRegularItem(),
      tabType: options.tabType ?? "reader",
      doc,
      body,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  hooks = null;
});

describe("S2-9.2 阅读器的条目面板传父条目", () => {
  it("按阅读器指向的 PDF 附件启用 section 并用 PDF 附件 key 存对话", () => {
    // 见 docs/agents/zotero-host-constraints.md「Zotero 10 item pane 传父条目」。
    return capture({
      readerItemID: PDF_ITEM_ID,
      attachment: pdfAttachmentItem(),
    }).then(({ args }) => {
      const setEnabled = vi.fn();
      hooks!.onItemChange({ ...args, setEnabled });
      expect(setEnabled).toHaveBeenCalledWith(true);

      hooks!.onRender({ ...args, setL10nArgs: vi.fn() });
      expect(mountSidebar).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentKey: PDF_KEY }),
      );
      expect(mountSidebar).not.toHaveBeenCalledWith(
        expect.objectContaining({ attachmentKey: PARENT_KEY }),
      );
    });
  });

  it("非阅读器与非主窗口都不启用", async () => {
    for (const options of [{ tabType: "library" }, { isMainWindow: false }]) {
      const { args } = await capture({
        readerItemID: PDF_ITEM_ID,
        attachment: pdfAttachmentItem(),
        ...options,
      });
      const setEnabled = vi.fn();
      hooks!.onItemChange({ ...args, setEnabled });
      expect(setEnabled).toHaveBeenCalledWith(false);
    }
  });

  it("解析不到阅读器的 PDF 附件时接受传入条目本身就是 PDF 附件", () => {
    const attachment = pdfAttachmentItem();
    const resolution = resolveSectionAttachment({
      tabType: "reader",
      isMainWindow: true,
      item: attachment,
      tabID: "",
      readerItemID: undefined,
      itemByID: () => undefined,
    });
    expect(resolution.enabled).toBe(true);
    expect(resolution.attachment?.key).toBe(PDF_KEY);
  });

  it("阅读器解析出的条目不是 PDF 附件时不启用", () => {
    const resolution = resolveSectionAttachment({
      tabType: "reader",
      isMainWindow: true,
      item: parentRegularItem(),
      tabID: "tab-1",
      readerItemID: PDF_ITEM_ID,
      itemByID: () => parentRegularItem(),
    });
    expect(resolution).toEqual({ enabled: false, attachment: null });
  });

  it("tabID 为空时不按 Reader 反查，仅回退传入条目", () => {
    const resolution = resolveSectionAttachment({
      tabType: "reader",
      isMainWindow: true,
      item: parentRegularItem(),
      tabID: "",
      readerItemID: PDF_ITEM_ID,
      itemByID: pdfAttachmentItem,
    });
    expect(resolution.enabled).toBe(false);
  });
});
