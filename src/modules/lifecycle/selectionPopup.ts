import {
  annotationPageLabels,
  createSelectionMaterial,
  pageLabelText,
  type SelectionAnnotation,
} from "../context/materials";
import { getPageText, type PdfDocumentLike } from "../context/pageText";
import type { Selection } from "../draft/draft";
import { panelFor } from "../ui/panel";
import { sectionHost, sectionPaneKey } from "./readerSection";

const TRIGGER_LABEL = "问 AI";
const FOCUS_RETRY_MS = 50;
const FOCUS_RETRY_LIMIT = 40;

type ReaderInstance = _ZoteroTypes.ReaderInstance;
type MainWindow = _ZoteroTypes.MainWindow;

/** 宿主 sidenav 按钮只需读到 data-pane 并能派发点击。 */
interface SidenavButton {
  getAttribute(name: string): string | null;
  dispatchEvent(event: Event): boolean;
}

function readerPdfDocument(reader: ReaderInstance): PdfDocumentLike | null {
  const view = reader._iframeWindow as
    | (Window & {
        PDFViewerApplication?: { pdfDocument?: PdfDocumentLike };
      })
    | undefined;
  return view?.PDFViewerApplication?.pdfDocument ?? null;
}

/** 只主窗口 Reader tab 有可展开的宿主面板，独立 Reader 窗口不提供入口。 */
function readerTabWindow(reader: ReaderInstance): MainWindow | null {
  const win = Zotero.getMainWindow();
  if (!win || win.Zotero_Tabs.selectedType !== "reader") {
    return null;
  }
  return win.Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID) === reader
    ? win
    : null;
}

function sectionBody(win: MainWindow): HTMLElement | null {
  const itemDetails = win.document.getElementById(
    `${win.Zotero_Tabs.selectedID}-context`,
  );
  return (
    sectionHost(itemDetails)?.querySelector<HTMLElement>(
      '[data-type="body"]',
    ) ?? null
  );
}

function expandContextPane(win: MainWindow): void {
  const pane = win.ZoteroContextPane;
  if (pane?.collapsed) {
    pane.togglePane();
  }
}

/** 走宿主 sidenav 自己的点击处理，激活 AI Helper section。 */
function activateSection(win: MainWindow): void {
  const key = sectionPaneKey();
  if (!key) {
    return;
  }
  const sidenav = win.ZoteroContextPane?.sidenav;
  const buttons = sidenav?.querySelectorAll(".btn") as unknown as
    ArrayLike<SidenavButton> | undefined;
  const button = buttons
    ? Array.from(buttons).find(
        (element) => element.getAttribute("data-pane") === key,
      )
    : undefined;
  if (!button) {
    return;
  }
  button.dispatchEvent(
    new win.MouseEvent("click", { bubbles: true, detail: 1 }),
  );
}

function focusComposer(win: MainWindow, attempts = FOCUS_RETRY_LIMIT): void {
  const textarea = sectionBody(win)?.querySelector<HTMLElement>(
    '[data-zah="composer"] textarea',
  );
  if (textarea) {
    textarea.focus();
    return;
  }
  if (attempts <= 0) {
    return;
  }
  win.setTimeout(() => focusComposer(win, attempts - 1), FOCUS_RETRY_MS);
}

async function selectionMaterial(
  reader: ReaderInstance,
  annotation: SelectionAnnotation,
): Promise<Selection | null> {
  const pageLabels = annotationPageLabels(annotation);
  const pageTexts = await getPageText(readerPdfDocument(reader), pageLabels);
  return createSelectionMaterial(annotation.text ?? "", pageLabels, pageTexts);
}

/** 面板要挂载完才有草稿可写，因此与聚焦输入框一样按固定间隔重试，超时放弃。 */
function applyDraftSelection(
  win: MainWindow,
  selection: Selection,
  attempts = FOCUS_RETRY_LIMIT,
): void {
  const body = sectionBody(win);
  const panel = body ? panelFor(body) : null;
  if (panel) {
    panel.setDraftSelection(selection);
    return;
  }
  if (attempts <= 0) {
    return;
  }
  win.setTimeout(
    () => applyDraftSelection(win, selection, attempts - 1),
    FOCUS_RETRY_MS,
  );
}

async function openFromSelection(
  win: MainWindow,
  reader: ReaderInstance,
  annotation: SelectionAnnotation,
): Promise<void> {
  const selection = await selectionMaterial(reader, annotation);
  if (!selection) {
    return;
  }
  expandContextPane(win);
  activateSection(win);
  applyDraftSelection(win, selection);
  focusComposer(win);
}

function createTrigger(
  doc: Document,
  onActivate: () => void,
  materialLabel: string,
): Element {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "toolbar-button wide-button";
  button.title = materialLabel
    ? `携带${materialLabel}提问`
    : "携带选中文字提问";
  button.textContent = TRIGGER_LABEL;
  button.addEventListener("click", onActivate);
  return button;
}

function handleSelectionPopup(event: {
  reader: ReaderInstance;
  doc: Document;
  params: { annotation?: SelectionAnnotation };
  append: (...nodes: Array<Node | string>) => void;
}): void {
  const annotation = event.params.annotation;
  const win = readerTabWindow(event.reader);
  if (!annotation || !win || event.reader.type !== "pdf") {
    return;
  }
  const pages = pageLabelText(annotationPageLabels(annotation));
  event.append(
    createTrigger(
      event.doc,
      () => {
        void openFromSelection(win, event.reader, annotation);
      },
      pages,
    ),
  );
}

function register(): void {
  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    handleSelectionPopup,
    addon.data.config.addonID,
  );
}

function unregister(): void {
  Zotero.Reader.unregisterEventListener(
    "renderTextSelectionPopup",
    handleSelectionPopup,
  );
}

const selectionPopup = { id: "selectionPopup", register, unregister };

export default selectionPopup;
