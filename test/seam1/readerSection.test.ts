import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/modules/ui/panel", () => ({
  mountPanel: vi.fn(() => Promise.resolve({ dispose: vi.fn() })),
  panelFor: vi.fn(),
}));

import readerSection, {
  resolveSectionAttachment,
} from "../../src/modules/lifecycle/readerSection";
import { mountPanel } from "../../src/modules/ui/panel";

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
    getMainWindow: () => (options.isMainWindow === false ? undefined : mainWindow),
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

describe("Reader tab 的条目面板传父条目", () => {
  it("按 Reader tab 指向的 PDF 附件启用 section 并用附件 key 存对话", () => {
    // Zotero 10 的 item pane 传 PDF 的父条目；Reader tab 指向真正的 PDF 附件。
    return capture({
      readerItemID: PDF_ITEM_ID,
      attachment: pdfAttachmentItem(),
    }).then(({ args }) => {
      const setEnabled = vi.fn();
      hooks!.onItemChange({ ...args, setEnabled });
      expect(setEnabled).toHaveBeenCalledWith(true);

      hooks!.onRender({ ...args, setL10nArgs: vi.fn() });
      expect(mountPanel).toHaveBeenCalledWith(
        expect.objectContaining({ attachmentKey: PDF_KEY }),
      );
      expect(mountPanel).not.toHaveBeenCalledWith(
        expect.objectContaining({ attachmentKey: PARENT_KEY }),
      );
    });
  });

  it("非 reader tab 与非主窗口都不启用", async () => {
    for (const options of [
      { tabType: "library" },
      { isMainWindow: false },
    ]) {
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

  it("解析不到 Reader 附件时接受传入条目本身就是 PDF 附件", () => {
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

  it("Reader tab 解析出的条目不是 PDF 附件时不启用", () => {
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
