import type {
  Conversation,
  ConversationDocument,
} from "../conversation/schema";
import { attachmentDebugMetadata } from "../conversation/attachmentKey";
import { ask } from "../conversation/service";
import {
  createConversationRecord,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../conversation/store";
import { logError } from "../pipeline/errors";
import {
  selectionQuestionContext,
  takeDraftSelection,
} from "../context/materials";
import type { ProfilesDocument } from "../profiles/schema";
import { resolveModel } from "../profiles/resolve";
import { decryptKey } from "../profiles/secrets";
import { readProfiles } from "../profiles/store";
import { createComposer } from "./composer";
import type { Notice, PanelState } from "./state";
import { derivePanelState } from "./state";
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

export interface PanelContext {
  body: HTMLElement;
  attachmentKey: string;
  libraryID: number;
  title: string;
  abstract: string;
  setHeaderTitle(title: string): void;
}

export interface PanelHandle {
  dispose(): void;
}

export function ensurePanelStyles(doc: Document): void {
  const rootElement = doc.documentElement;
  if (!rootElement || rootElement.querySelector("link[data-zah-style]")) {
    return;
  }
  const ref = addon.data.config.addonRef;
  for (const sheet of STYLE_SHEETS) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `chrome://${ref}/content/panel/${sheet}`;
    link.setAttribute("data-zah-style", sheet);
    rootElement.append(link);
  }
}

interface Session {
  context: PanelContext;
  document: ConversationDocument;
  conversation: Conversation;
  profiles: ProfilesDocument;
  draft: string;
  streaming: boolean;
  pending: { content: string; reasoning: string };
  notice: Notice | null;
  unknownCommand: string | null;
  controller: AbortController | null;
  noticeTimer: ReturnType<typeof setTimeout> | null;
  saveFailureNotified: boolean;
}

function activeConversationOf(
  document: ConversationDocument,
  profileId: string,
  modelId: string,
): Conversation {
  const active = document.conversations.find(
    (conversation) => conversation.id === document.activeConversationId,
  );
  return active ?? createConversationRecord({ profileId, modelId });
}

export async function mountPanel(context: PanelContext): Promise<PanelHandle> {
  ensurePanelStyles(context.body.ownerDocument as Document);

  const threadRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="thread"]',
  );
  const composerRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="composer"]',
  );
  if (!threadRoot || !composerRoot) {
    Zotero.debug("zotero-ai-helper: panel template missing");
    return { dispose() {} };
  }
  threadRoot.replaceChildren();
  composerRoot.replaceChildren();

  const profiles = await readProfiles();
  const resolved = resolveModel(profiles);
  const stored = await loadConversationDocument(context.attachmentKey);
  const debugMetadata = await attachmentDebugMetadata(
    context.attachmentKey,
    context.libraryID,
  );
  const document =
    stored.document ?? emptyConversationDocument(context.libraryID);
  const conversation = activeConversationOf(
    document,
    resolved?.profile.id ?? "",
    resolved?.model.id ?? "",
  );

  const session: Session = {
    context,
    document,
    conversation,
    profiles,
    draft: "",
    streaming: false,
    pending: { content: "", reasoning: "" },
    notice: null,
    unknownCommand: null,
    controller: null,
    noticeTimer: null,
    saveFailureNotified: false,
  };

  const setNotice = (text: string, kind: Notice["kind"]) => {
    session.notice = { text, kind };
    if (session.noticeTimer) {
      clearTimeout(session.noticeTimer);
    }
    session.noticeTimer = setTimeout(() => {
      session.notice = null;
      session.noticeTimer = null;
      render();
    }, NOTICE_TIMEOUT_MS);
  };

  const currentState = (): PanelState =>
    derivePanelState({
      conversation: session.conversation,
      profiles: session.profiles,
      draft: session.draft,
      streaming: session.streaming,
      notice: session.notice,
      unknownCommand: session.unknownCommand,
      pending: session.pending,
    });

  const thread = createThread(threadRoot);
  const composer = createComposer(composerRoot, {
    onDraft: (text: string) => {
      session.draft = text;
      session.unknownCommand = null;
      render();
    },
    onSend: () => {
      void send();
    },
    onStop: () => {
      session.controller?.abort();
    },
  });

  let headerTitle = "";

  function render(): void {
    const state = currentState();
    thread(state);
    composer(state);
    if (state.conversation.title !== headerTitle) {
      headerTitle = state.conversation.title;
      context.setHeaderTitle(headerTitle);
    }
  }

  async function persist(): Promise<void> {
    const conversations = session.document.conversations.filter(
      (item) => item.id !== session.conversation.id,
    );
    const next: ConversationDocument = {
      ...session.document,
      ...debugMetadata,
      activeConversationId: session.conversation.id,
      conversations: [...conversations, session.conversation],
    };
    session.document = next;
    try {
      await writeConversationDocument(context.attachmentKey, next);
    } catch (error) {
      logError(error);
      if (!session.saveFailureNotified) {
        session.saveFailureNotified = true;
        setNotice("对话保存失败，详情见日志", "danger");
      }
    }
  }

  async function send(): Promise<void> {
    if (session.streaming) {
      return;
    }
    const text = session.draft.trim();
    if (!text) {
      return;
    }
    const resolvedModel = resolveModel(
      session.profiles,
      session.conversation.currentProfileId,
      session.conversation.modelByProfile[
        session.conversation.currentProfileId
      ],
    );
    if (!resolvedModel) {
      setNotice("尚未配置模型 · 打开偏好设置", "warning");
      render();
      return;
    }
    let apiKey: string;
    try {
      apiKey = await decryptKey(resolvedModel.profile.keyCipher);
    } catch {
      setNotice("密钥无法解密，请在偏好设置中重新输入", "danger");
      render();
      return;
    }
    if (!apiKey.trim()) {
      setNotice("请先在偏好设置中填写测试密钥", "warning");
      render();
      return;
    }

    const controller = new AbortController();
    session.controller = controller;
    session.streaming = true;
    session.pending = { content: "", reasoning: "" };
    session.draft = "";
    session.unknownCommand = null;
    session.notice = null;
    const selection = takeDraftSelection(context.body);
    render();

    try {
      const result = await ask({
        conversation: session.conversation,
        profile: resolvedModel.profile,
        model: resolvedModel.model,
        apiKey,
        question: text,
        context: selection
          ? selectionQuestionContext(
              selection,
              session.conversation.carryFullText,
            )
          : undefined,
        pageTexts: selection?.pageTexts,
        attachment: {
          title: context.title,
          abstract: context.abstract,
        },
        signal: controller.signal,
        onUpdate: (progress) => {
          session.pending = {
            content: progress.content,
            reasoning: progress.reasoning,
          };
          render();
        },
      });
      session.conversation = result.conversation;
    } catch {
      setNotice("请求未能发出，详情见日志", "danger");
    } finally {
      session.streaming = false;
      session.controller = null;
      session.pending = { content: "", reasoning: "" };
      if (session.conversation.turns.length) {
        await persist();
      }
      render();
    }
  }

  render();

  if (stored.status === "corrupt") {
    setNotice("对话文件无法读取，已隔离旧文件并从空对话开始", "danger");
    render();
  }

  return {
    dispose() {
      session.controller?.abort();
      if (session.noticeTimer) {
        clearTimeout(session.noticeTimer);
      }
      threadRoot.replaceChildren();
      composerRoot.replaceChildren();
    },
  };
}
