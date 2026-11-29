import { getLocaleID } from "../../utils/locale";
import { mountPanel, panelFor, type PanelHandle } from "../ui/panel";

const PANE_ID = "aipanel";

const handles = new WeakMap<HTMLElement, PanelHandle>();

let paneKey: string | false = false;

function isMainWindowDocument(doc: Document): boolean {
  return Zotero.getMainWindow()?.document === doc;
}

function isPdfAttachment(item: Zotero.Item | null | undefined): boolean {
  return !!item && item.isAttachment() && item.isPDFAttachment();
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
 * section 使用 no-collapse 去掉 twisty 与折叠态；宿主宽度与展开状态由
 * `ZoteroContextPane` 管理，插件不写任何布局 pref。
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
  section.setAttribute("no-collapse", "");
  section.setAttribute("open", "");
}

async function register(): Promise<void> {
  const template = await Zotero.File.getResourceAsync(
    `chrome://${addon.data.config.addonRef}/content/panel/panel.xhtml`,
  );
  paneKey = Zotero.ItemPaneManager.registerSection({
    paneID: PANE_ID,
    pluginID: addon.data.config.addonID,
    header: {
      l10nID: getLocaleID("aipanel-head-text"),
      l10nArgs: JSON.stringify({ title: "新对话" }),
      icon: `chrome://${addon.data.config.addonRef}/content/icons/favicon@0.5x.png`,
    },
    sidenav: {
      l10nID: getLocaleID("aipanel-sidenav-tooltip"),
      icon: `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`,
    },
    bodyXHTML: String(template),
    sectionButtons: [
      {
        type: "newConversation",
        icon: "chrome://zotero/skin/16/universal/plus.svg",
        l10nID: getLocaleID("aipanel-new-conversation"),
        onClick: ({ body }) => {
          panelFor(body)?.startNewConversation();
        },
      },
    ],
    onInit: ({ body }) => {
      applyNoCollapse(body);
    },
    onItemChange: ({ item, tabType, doc, setEnabled }) => {
      const enabled =
        tabType === "reader" &&
        isMainWindowDocument(doc) &&
        isPdfAttachment(item);
      setEnabled(enabled);
      return true;
    },
    onRender: ({ body, item, doc, setL10nArgs, tabType }) => {
      applyNoCollapse(body);
      handles.get(body)?.dispose();
      handles.delete(body);
      if (
        tabType !== "reader" ||
        !isMainWindowDocument(doc) ||
        !isPdfAttachment(item)
      ) {
        body.replaceChildren();
        return;
      }
      const metadata = parentMetadata(item);
      void mountPanel({
        body,
        attachmentKey: item.key,
        libraryID: item.libraryID,
        title: metadata.title,
        abstract: metadata.abstract,
        setHeaderTitle: (title: string) => {
          setL10nArgs(JSON.stringify({ title }));
        },
      }).then((handle) => {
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
