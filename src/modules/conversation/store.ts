import {
  isolateCorruptFile,
  pluginDataPath,
  readJSONFile,
  writeJSONFileAtomic,
} from "../storage/file";
import type { Conversation, ConversationDocument } from "./schema";
import { CONVERSATION_SCHEMA_VERSION } from "./schema";

export function conversationFilePath(attachmentKey: string): string {
  return pluginDataPath("conversations", `${attachmentKey}.json`);
}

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
  now?: number;
}): Conversation {
  const now = options.now ?? Date.now();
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

/** 读取失败或版本未知时隔离原文件并返回 null，由调用方从空对话开始。 */
export async function readConversationDocument(
  attachmentKey: string,
): Promise<ConversationDocument | null> {
  const path = conversationFilePath(attachmentKey);
  let parsed: ConversationDocument | null;
  try {
    parsed = await readJSONFile<ConversationDocument>(path);
  } catch {
    await isolateCorruptFile(path);
    return null;
  }
  if (!parsed) {
    return null;
  }
  if (parsed.schemaVersion !== CONVERSATION_SCHEMA_VERSION) {
    await isolateCorruptFile(path);
    return null;
  }
  return { ...emptyConversationDocument(parsed.libraryID), ...parsed };
}

export async function writeConversationDocument(
  attachmentKey: string,
  document: ConversationDocument,
): Promise<void> {
  await writeJSONFileAtomic(conversationFilePath(attachmentKey), {
    ...document,
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
  });
}
