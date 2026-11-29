import { logError } from "../pipeline/errors";
import { isolateCorruptFile, readJSONFile } from "../storage/file";
import { applyExpiryPrune } from "./trash";
import type { Conversation, ConversationDocument } from "./schema";
import { CONVERSATION_SCHEMA_VERSION } from "./schema";
import { conversationFilePath } from "./documentFile";

export {
  conversationFilePath,
  conversationsDir,
  listConversationAttachmentKeys,
  removeConversationDocument,
  writeConversationDocument,
} from "./documentFile";

export function emptyConversationDocument(
  libraryID: number,
): ConversationDocument {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID,
    activeConversationId: "",
    conversations: [],
  };
}

export function createConversationRecord(options: {
  profileId: string;
  modelId: string;
  now?: () => number;
}): Conversation {
  const now = (options.now ?? Date.now)();
  return {
    id: crypto.randomUUID(),
    title: "新对话",
    titleSource: "temp",
    createdAt: now,
    updatedAt: now,
    carryFullText: false,
    currentProfileId: options.profileId,
    modelByProfile: { [options.profileId]: options.modelId },
    turns: [],
  };
}

export type ConversationLoadStatus = "loaded" | "absent" | "corrupt";

export interface ConversationLoad {
  status: ConversationLoadStatus;
  /** `absent` 与 `corrupt` 时为 null，由调用方从空对话开始。 */
  document: ConversationDocument | null;
}

/**
 * 读不回来（JSON 损坏或 schemaVersion 未知）时把原文件改名隔离而绝不覆盖，
 * 技术细节只进日志，由调用方提示一次。读到文档后顺带做 30 天懒清理。
 */
export async function loadConversationDocument(
  attachmentKey: string,
): Promise<ConversationLoad> {
  const path = conversationFilePath(attachmentKey);
  let parsed: ConversationDocument | null;
  try {
    parsed = await readJSONFile<ConversationDocument>(path);
  } catch (error) {
    logError(error);
    await isolateCorruptFile(path);
    return { status: "corrupt", document: null };
  }
  if (!parsed) {
    return { status: "absent", document: null };
  }
  if (parsed.schemaVersion !== CONVERSATION_SCHEMA_VERSION) {
    logError(
      new Error(`未知的对话 schemaVersion: ${String(parsed.schemaVersion)}`),
    );
    await isolateCorruptFile(path);
    return { status: "corrupt", document: null };
  }
  return {
    status: "loaded",
    document: await applyExpiryPrune(attachmentKey, {
      ...emptyConversationDocument(parsed.libraryID),
      ...parsed,
    }),
  };
}
