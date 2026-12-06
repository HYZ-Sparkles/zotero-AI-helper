import {
  openAttachmentConversations,
  type AttachmentConversationsState,
  type ChangeMark,
  type Notice,
} from "../conversation/attachmentConversations";
import type { Selection } from "../draft/draft";
import { loadImageDataURL } from "../images/store";
import { readerPdfDocument } from "../materials/fullTextCache";
import type { Transport } from "../pipeline/transport";
import { createComposer } from "./composer";
import { createConversationList } from "./conversationList";
import { createModelMenu, openPreferencesPane } from "./modelMenu";
import { deriveSidebarState, noticeAutoDismisses, renderKey } from "./state";
import { createThread } from "./thread";

const STYLE_SHEETS = [
  "tokens.css",
  "base.css",
  "thread.css",
  "composer.css",
  "menus.css",
  "answer.css",
];

const NOTICE_TIMEOUT_MS = 4000;

export interface SidebarContext {
  body: HTMLElement;
  attachmentKey: string;
  libraryID: number;
  title: string;
  abstract: string;
  setHeaderTitle(title: string): void;
  /** 请求注入点，缺省走真实 HTTP；e2e 用它截获侧边栏发出的请求体。 */
  transport?: Transport;
}

export interface SidebarHandle {
  dispose(): void;
}

/** section header、划选入口与快捷命令复用的侧边栏入口；侧边栏卸载后为 null。 */
export interface SidebarActivation {
  focusComposer(): void;
  startNewConversation(): void;
  openConversationList(): void;
  /** 划选「问 AI」把选中文字放进输入草稿；null 清空输入草稿里的选中文字。 */
  setDraftSelection(selection: Selection | null): void;
}

const activations = new WeakMap<HTMLElement, SidebarActivation>();

export function sidebarFor(body: HTMLElement): SidebarActivation | null {
  return activations.get(body) ?? null;
}

function headerLabel(body: HTMLElement): HTMLElement | null {
  const host = body.closest("item-pane-custom-section");
  return (
    host?.querySelector<HTMLElement>("collapsible-section .head .title") ??
    host?.querySelector<HTMLElement>("collapsible-section .head .label") ??
    null
  );
}

export function ensureSidebarStyles(doc: Document): void {
  const rootElement = doc.documentElement;
  if (!rootElement || rootElement.querySelector("link[data-zah-style]")) {
    return;
  }
  const ref = addon.data.config.addonRef;
  for (const sheet of STYLE_SHEETS) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `chrome://${ref}/content/sidebar/${sheet}`;
    link.setAttribute("data-zah-style", sheet);
    rootElement.append(link);
  }
}

/**
 * 同一 body 的挂载按 body 串行：Zotero 可能连续触发 onRender，而两次挂载共用
 * 模板里的对话区 / 输入区容器，并发时会互相清空并留下两份控件。
 */
const mountQueues = new WeakMap<HTMLElement, Promise<unknown>>();

let mountSequence = 0;

export function mountSidebar(context: SidebarContext): Promise<SidebarHandle> {
  const previous = mountQueues.get(context.body) ?? Promise.resolve();
  const task = previous
    .catch(() => undefined)
    .then(() => mountSidebarNow(context));
  mountQueues.set(context.body, task);
  return task;
}

async function mountSidebarNow(
  context: SidebarContext,
): Promise<SidebarHandle> {
  ensureSidebarStyles(context.body.ownerDocument as Document);

  const threadRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="thread"]',
  );
  const composerRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="composer"]',
  );
  if (!threadRoot || !composerRoot) {
    Zotero.debug("zotero-ai-helper: sidebar template missing");
    return { dispose() {} };
  }
  threadRoot.replaceChildren();
  composerRoot.replaceChildren();
  const mountId = `m${++mountSequence}`;
  threadRoot.dataset.zahMount = mountId;
  composerRoot.dataset.zahMount = mountId;

  const win = (context.body.ownerDocument as Document)
    .defaultView as unknown as Window;
  const handle = await openAttachmentConversations({
    attachmentKey: context.attachmentKey,
    libraryID: context.libraryID,
    title: context.title,
    abstract: context.abstract,
    transport: context.transport,
    window: () => win,
    pdfDocument: () => readerPdfDocument(win),
  });

  const thumbnailCache = new Map<string, Promise<string | null>>();
  const imageThumbnail = (hash: string): Promise<string | null> => {
    const cached = thumbnailCache.get(hash);
    if (cached) {
      return cached;
    }
    const loading = loadImageDataURL({ images: handle.state().images }, hash);
    thumbnailCache.set(hash, loading);
    return loading;
  };

  const thread = createThread(threadRoot, { imageThumbnail });

  const conversationList = createConversationList(win, {
    onSwitch: (conversationId) => void handle.switchTo(conversationId),
    onRename: (conversationId, title) =>
      void handle.rename(conversationId, title),
    onTrash: (conversationId) => void handle.trash(conversationId),
    onRestore: (conversationId) => void handle.restore(conversationId),
    onPurge: (conversationId) => void handle.purge(conversationId),
  });
  const modelMenu = createModelMenu(win, {
    onSelect: (selection) => void handle.selectModel(selection),
  });
  const composer = createComposer(composerRoot, {
    onDraft: (text: string) => handle.setDraftText(text),
    onSend: () => void handle.ask(),
    onStop: () => handle.stop(),
    setCarryFullText: (next: boolean) => void handle.setCarryFullText(next),
    onOpenModelMenu: (anchor: HTMLElement) => {
      const current = handle.state();
      modelMenu.open(anchor, current.profiles, {
        profileId: current.conversation.currentProfileId,
        modelId:
          current.conversation.modelByProfile[
            current.conversation.currentProfileId
          ],
      });
    },
    onOpenPreferences: () => openPreferencesPane(),
    addImageFiles: (files: File[]) => void handle.addDraftImages(files),
    removeImage: (hash: string) => handle.removeDraftImage(hash),
    onRemoveSelection: () => handle.setDraftSelection(null),
    imageThumbnail,
  });

  let headerTitle = "";
  let headerAnchor: HTMLElement | null = null;
  let lastRenderKey = "";
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const onHeaderClick = (event: Event) => {
    event.stopPropagation();
    openConversationList();
  };

  function renderThreadAndComposer(state: AttachmentConversationsState): void {
    lastRenderKey = renderKey(state);
    const derived = deriveSidebarState(state);
    thread(derived);
    composer(derived);
    if (derived.conversation.title !== headerTitle) {
      headerTitle = derived.conversation.title;
      context.setHeaderTitle(headerTitle);
      syncHeaderAnchor();
    }
  }

  /** 输入草稿只影响输入区；对话区不受 draft 影响，每键不重建对话区。 */
  function renderComposer(state: AttachmentConversationsState): void {
    lastRenderKey = renderKey(state);
    composer(deriveSidebarState(state));
  }

  function restartNoticeTimer(notice: Notice | null): void {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (!notice || !noticeAutoDismisses(notice.kind)) {
      return;
    }
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      handle.dismissNotice();
    }, NOTICE_TIMEOUT_MS);
  }

  function onMarks(marks: ChangeMark[]): void {
    const state = handle.state();
    const changed = new Set(marks);
    const profilesChanged =
      changed.has("profiles") && renderKey(state) !== lastRenderKey;
    if (changed.has("conversation") || profilesChanged) {
      renderThreadAndComposer(state);
    } else if (changed.has("draft") || changed.has("notice")) {
      renderComposer(state);
    }
    if (changed.has("notice")) {
      restartNoticeTimer(state.notice);
    }
  }

  /** Zotero 更新 section 标题后可能替换 label 节点，因此每次标题变化都重挂监听。 */
  function syncHeaderAnchor(): HTMLElement | null {
    const label = headerLabel(context.body);
    if (label === headerAnchor) {
      return headerAnchor;
    }
    headerAnchor?.removeEventListener("click", onHeaderClick);
    headerAnchor = label;
    if (label) {
      label.tabIndex = -1;
      label.addEventListener("click", onHeaderClick);
    }
    return headerAnchor;
  }

  function focusComposer(): void {
    composerRoot?.querySelector<HTMLElement>("textarea")?.focus();
  }

  function openConversationList(): void {
    const anchor = syncHeaderAnchor();
    if (!anchor) {
      return;
    }
    conversationList.open(anchor, handle.overview());
  }

  function startNewConversation(): void {
    conversationList.close();
    void handle.newConversation().then(focusComposer);
  }

  activations.set(context.body, {
    focusComposer,
    startNewConversation,
    openConversationList,
    setDraftSelection: (selection) => handle.setDraftSelection(selection),
  });

  syncHeaderAnchor();

  handle.subscribe(onMarks);
  onMarks(["conversation", "notice"]);

  const profilesObserver = Zotero.Prefs.registerObserver(
    `${addon.data.config.prefsPrefix}.profilesRevision`,
    () => handle.profilesChanged(),
    true,
  );

  return {
    dispose() {
      handle.dispose();
      if (noticeTimer) {
        clearTimeout(noticeTimer);
      }
      activations.delete(context.body);
      headerAnchor?.removeEventListener("click", onHeaderClick);
      Zotero.Prefs.unregisterObserver(profilesObserver);
      conversationList.close();
      modelMenu.close();
      thread.dispose();
      // 被更新的一次挂载接管后，旧 handle 不得再动共享容器。
      if (threadRoot.dataset.zahMount === mountId) {
        threadRoot.replaceChildren();
        composerRoot.replaceChildren();
      }
    },
  };
}
