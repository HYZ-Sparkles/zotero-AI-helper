import { getLocaleID } from "../../utils/locale";
import { mountSidebar, sidebarFor, type SidebarHandle } from "../ui/sidebar";

const PANE_ID = "aisidebar";

const handles = new WeakMap<HTMLElement, SidebarHandle>();

let paneKey: string | false = false;
let renderGeneration = 0;

/**
 * Zotero 把插件 section 的 paneID 命名空间化成 `<pluginID>-<paneID>`，`data-pane` 与 sidenav
 * 按钮都用这个值，见 docs/agents/zotero-host-constraints.md「section 的 paneID 被 Zotero 命名空间化」。
 */
export function sectionPaneKey(): string | false {
  return paneKey;
}

/**
 * 上下文面板里本插件的 section。Zotero 会把 section 的 paneID 命名空间化成
 * `<pluginID>-<paneID>`，所以用插件自己打上的 `zah-section` class 找，不拼 paneID，
 * 见 docs/agents/zotero-host-constraints.md「section 的 paneID 被 Zotero 命名空间化」。
 */
export function sectionHost(
  itemDetails: ParentNode | null | undefined,
): HTMLElement | null {
  return (
    itemDetails?.querySelector<HTMLElement>(
      "item-pane-custom-section.zah-section",
    ) ?? null
  );
}

function isMainWindowDocument(doc: Document): boolean {
  return Zotero.getMainWindow()?.document === doc;
}

/** 只用到条目面板与 Reader 解析所需的字段，便于脱离 Zotero 做回归测试。 */
export interface SectionItem {
  key: string;
  libraryID: number;
  parentItemID?: number | false;
  getField(field: string): string;
  isAttachment(): boolean;
  isPDFAttachment(): boolean;
}

function isPdfAttachment(
  item: SectionItem | null | undefined,
): item is SectionItem {
  return !!item && item.isAttachment() && item.isPDFAttachment();
}

/** 一次 itemChange / render 所需的信息，Zotero 访问由调用方注入，保持纯函数可测。 */
export interface ReaderSectionContext {
  tabType: string;
  isMainWindow: boolean;
  /** 见 docs/agents/zotero-host-constraints.md「Zotero 10 item pane 传父条目」。 */
  item: SectionItem | null | undefined;
  /** body.closest("item-details")?.dataset.tabId，回退 win.Zotero_Tabs.selectedID。 */
  tabID: string;
  /** win.Zotero.Reader.getByTabID(tabID)?.itemID。 */
  readerItemID: number | undefined;
  /** Zotero.Items.get(itemID)。 */
  itemByID: (itemID: number) => SectionItem | null | undefined;
}

export interface SectionResolution {
  enabled: boolean;
  attachment: SectionItem | null;
}

/** PDF 附件身份的反查依据见 docs/agents/zotero-host-constraints.md「Zotero 10 item pane 传父条目」。 */
export function resolveSectionAttachment(
  context: ReaderSectionContext,
): SectionResolution {
  if (context.tabType !== "reader" || !context.isMainWindow) {
    return { enabled: false, attachment: null };
  }
  const fromReader =
    context.tabID && context.readerItemID !== undefined
      ? context.itemByID(context.readerItemID)
      : undefined;
  const resolved = isPdfAttachment(fromReader)
    ? fromReader
    : isPdfAttachment(context.item)
      ? context.item
      : null;
  return { enabled: resolved !== null, attachment: resolved };
}

function readerSectionContext(
  item: Zotero.Item,
  tabType: string,
  doc: Document,
  body: HTMLElement,
): ReaderSectionContext {
  const win = Zotero.getMainWindow() as _ZoteroTypes.MainWindow | undefined;
  const itemDetails = body.closest?.("item-details") as HTMLElement | null;
  const tabID =
    itemDetails?.dataset?.tabId || win?.Zotero_Tabs?.selectedID || "";
  const reader = tabID ? win?.Zotero?.Reader?.getByTabID(tabID) : undefined;
  return {
    tabType,
    isMainWindow: isMainWindowDocument(doc),
    item,
    tabID,
    readerItemID: reader?.itemID,
    itemByID: (itemID) => Zotero.Items.get(itemID) || undefined,
  };
}

function parentMetadata(item: Zotero.Item): {
  title: string;
  abstract: string;
} {
  const parentID = item.parentItemID;
  const parent = parentID ? Zotero.Items.get(parentID) || undefined : undefined;
  return {
    title: parent?.getField("title") || item.getField("title") || "",
    abstract: parent?.getField("abstractNote") || "",
  };
}

/**
 * section 使用 no-collapse 去掉 twisty 与折叠态；宽度与展开状态由
 * `ZoteroContextPane` 管理，插件不写任何布局 pref。
 *
 * 值必须是真值：Zotero 判断 `!this.getAttribute("no-collapse")`，空字符串仍是可折叠。
 */
function applyNoCollapse(body: HTMLElement): void {
  const host = body.closest("item-pane-custom-section");
  if (!host) {
    return;
  }
  host.classList.add("zah-section");
  const section = host.querySelector("collapsible-section");
  if (!section) {
    return;
  }
  section.setAttribute("no-collapse", "true");
  section.setAttribute("open", "");
  // Zotero 的 twisty 只在 render() 里同步 hidden，属性变了不会自己重绘。
  section.querySelector<HTMLElement>(".twisty")?.setAttribute("hidden", "");
}

async function register(): Promise<void> {
  const template = await Zotero.File.getResourceAsync(
    `chrome://${addon.data.config.addonRef}/content/sidebar/sidebar.xhtml`,
  );
  paneKey = Zotero.ItemPaneManager.registerSection({
    paneID: PANE_ID,
    pluginID: addon.data.config.addonID,
    header: {
      l10nID: getLocaleID("aisidebar-head-text"),
      l10nArgs: JSON.stringify({ title: "新对话" }),
      icon: `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`,
    },
    sidenav: {
      l10nID: getLocaleID("aisidebar-sidenav-tooltip"),
      icon: `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`,
    },
    bodyXHTML: String(template),
    sectionButtons: [
      {
        type: "newConversation",
        icon: "chrome://zotero/skin/16/universal/plus.svg",
        l10nID: getLocaleID("aisidebar-new-conversation"),
        onClick: ({ body }) => {
          sidebarFor(body)?.startNewConversation();
        },
      },
    ],
    onInit: ({ body }) => {
      applyNoCollapse(body);
    },
    onItemChange: ({ item, tabType, doc, body, setEnabled }) => {
      const { enabled } = resolveSectionAttachment(
        readerSectionContext(item, tabType, doc, body),
      );
      setEnabled(enabled);
      return true;
    },
    onRender: ({ body, item, doc, setL10nArgs, tabType }) => {
      applyNoCollapse(body);
      const generation = ++renderGeneration;
      handles.get(body)?.dispose();
      handles.delete(body);
      const { enabled, attachment } = resolveSectionAttachment(
        readerSectionContext(item, tabType, doc, body),
      );
      if (!enabled || !attachment) {
        body.replaceChildren();
        return;
      }
      const metadata = parentMetadata(item);
      void mountSidebar({
        body,
        attachmentKey: attachment.key,
        libraryID: attachment.libraryID,
        title: metadata.title,
        abstract: metadata.abstract,
        setHeaderTitle: (title: string) => {
          setL10nArgs(JSON.stringify({ title }));
        },
      }).then((handle) => {
        if (generation !== renderGeneration) {
          handle.dispose();
          return;
        }
        handles.set(body, handle);
      });
    },
    onDestroy: ({ body }) => {
      handles.get(body)?.dispose();
      handles.delete(body);
    },
  });
}

function unregister(): void {
  if (paneKey) {
    Zotero.ItemPaneManager.unregisterSection(paneKey);
    paneKey = false;
  }
}

const readerSection = { id: "readerSection", register, unregister };

export default readerSection;
