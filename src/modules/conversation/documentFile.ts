import { pluginDataPath, writeJSONFileAtomic } from "../storage/file";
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
  await IOUtils.remove(conversationFilePath(attachmentKey), {
    ignoreAbsent: true,
  });
}

/** 已存在对话文件的 PDF 附件 key 列表；隔离后的 `*.corrupt-*` 不在其中。 */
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
