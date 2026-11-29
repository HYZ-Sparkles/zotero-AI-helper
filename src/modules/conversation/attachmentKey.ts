import { pluginDataPath } from "../storage/file";
import type { ConversationDocument } from "./schema";
import {
  listConversationAttachmentKeys,
  loadConversationDocument,
  removeConversationDocument,
} from "./store";

export interface AttachmentDebugMetadata {
  libraryID: number;
  debugTitle?: string;
  debugPath?: string;
}

/**
 * 身份只用附件 key（对话文件名）；库 ID、文献标题与附件路径只作冗余落盘，
 * 仅用于按 key 反查附件与调试，不参与归属判断。
 */
export async function attachmentDebugMetadata(
  attachmentKey: string,
  libraryID: number,
): Promise<AttachmentDebugMetadata> {
  if (!libraryID || !attachmentKey) {
    return { libraryID };
  }
  const item = await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    attachmentKey,
  );
  if (!item) {
    return { libraryID };
  }
  const parent = item.parentItemID
    ? Zotero.Items.get(item.parentItemID)
    : false;
  const metadata: AttachmentDebugMetadata = { libraryID };
  const title =
    (parent ? parent.getField("title") : "") || item.getField("title");
  if (title) {
    metadata.debugTitle = title;
  }
  const path = item.getFilePath();
  if (path) {
    metadata.debugPath = path;
  }
  return metadata;
}

function imagesDir(): string {
  return pluginDataPath("images");
}

function collectImageHashes(
  document: ConversationDocument,
  into: Set<string>,
): void {
  for (const conversation of document.conversations) {
    for (const turn of conversation.turns) {
      if (turn.kind === "question") {
        for (const hash of turn.context.imageHashes) {
          into.add(hash);
        }
      }
    }
  }
  for (const hash of Object.keys(document.images ?? {})) {
    into.add(hash);
  }
}

/** 库未加载时无法判断附件是否还在，保留数据。 */
async function attachmentExists(
  libraryID: number,
  attachmentKey: string,
): Promise<boolean> {
  if (!libraryID || !Zotero.Libraries.get(libraryID)) {
    return true;
  }
  const item = await Zotero.Items.getByLibraryAndKeyAsync(
    libraryID,
    attachmentKey,
  );
  return !!item;
}

/** 图片区文件按内容 hash 命名，扩展名可有可无。 */
async function removeImagesNotIn(referenced: Set<string>): Promise<void> {
  const dir = imagesDir();
  if (!(await IOUtils.exists(dir))) {
    return;
  }
  const files: Array<{ path: string; name: string }> = [];
  await Zotero.File.iterateDirectory(dir, (entry) => {
    if (!entry.isDir) {
      files.push({ path: entry.path, name: entry.name });
    }
  });
  for (const file of files) {
    const dot = file.name.lastIndexOf(".");
    const hash = dot > 0 ? file.name.slice(0, dot) : file.name;
    if (referenced.has(hash)) {
      continue;
    }
    await IOUtils.remove(file.path, { ignoreAbsent: true });
  }
}

/**
 * 附件永久删除后的清理入口。`delete` 事件只给 itemID，此时已无法反查附件 key，
 * 因此核对每个对话文件对应的附件是否仍然存在；仅移入回收站的附件仍存在，数据保留。
 */
export async function cleanupDeletedAttachmentConversations(): Promise<void> {
  const keys = await listConversationAttachmentKeys();
  if (!keys.length) {
    return;
  }
  const referencedImages = new Set<string>();
  for (const key of keys) {
    const { document } = await loadConversationDocument(key);
    if (!document) {
      continue;
    }
    if (await attachmentExists(document.libraryID, key)) {
      collectImageHashes(document, referencedImages);
      continue;
    }
    await removeConversationDocument(key);
  }
  await removeImagesNotIn(referencedImages);
}
