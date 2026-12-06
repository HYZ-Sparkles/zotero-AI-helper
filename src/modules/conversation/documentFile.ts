import { pluginDataPath, writeJSONFileAtomic } from "../storage/file";
import { hostStorage } from "../storage/hostStorage";
import type { ConversationDocument } from "./schema";
import { CONVERSATION_SCHEMA_VERSION } from "./schema";

export function conversationsDir(): string {
  return pluginDataPath("conversations");
}

export function conversationFilePath(attachmentKey: string): string {
  return pluginDataPath("conversations", `${attachmentKey}.json`);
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
  await hostStorage().remove(conversationFilePath(attachmentKey));
}

/** 已存在对话文件的 PDF 附件 key 列表；隔离后的 `*.corrupt-*` 不在其中。 */
export async function listConversationAttachmentKeys(): Promise<string[]> {
  const storage = hostStorage();
  const dir = conversationsDir();
  if (!(await storage.exists(dir))) {
    return [];
  }
  const suffix = ".json";
  const keys: string[] = [];
  for (const entry of await storage.listEntries(dir)) {
    if (!entry.isDir && entry.name.endsWith(suffix)) {
      keys.push(entry.name.slice(0, -suffix.length));
    }
  }
  return keys;
}
