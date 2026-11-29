import { logError } from "../pipeline/errors";
import {
  isolateCorruptFile,
  pluginDataPath,
  readJSONFile,
  writeJSONFileAtomic,
} from "../storage/file";
import { applyExpiryPrune } from "./trash";
import type { Conversation, ConversationDocument } from "./schema";
import { CONVERSATION_SCHEMA_VERSION } from "./schema";

export function conversationsDir(): string {
  return pluginDataPath("conversations");
}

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

export async function writeConversationDocument(
  attachmentKey: string,
  document: ConversationDocument,
): Promise<void> {
  await writeJSONFileAtomic(conversationFilePath(attachmentKey), {
    ...document,
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
  });
}

export async function removeConversationDocument(
  attachmentKey: string,
): Promise<void> {
  await IOUtils.remove(conversationFilePath(attachmentKey), {
    ignoreAbsent: true,
  });
}

/** 已存在对话文件的附件 key 列表；隔离后的 `*.corrupt-*` 不在其中。 */
export async function listConversationAttachmentKeys(): Promise<string[]> {
  const dir = conversationsDir();
  if (!(await IOUtils.exists(dir))) {
    return [];
  }
  const suffix = ".json";
  const keys: string[] = [];
  await Zotero.File.iterateDirectory(dir, (entry) => {
    if (!entry.isDir && entry.name.endsWith(suffix)) {
      keys.push(entry.name.slice(0, -suffix.length));
    }
  });
  return keys;
}
