import { releaseFullTextReferences } from "../materials/fullTextCache";
import {
  imageFilePath,
  imagesDir,
  releaseImageReferences,
} from "../images/store";
import { logError } from "../pipeline/errors";
import { readJSONFile } from "../storage/file";
import { hostStorage } from "../storage/hostStorage";
import type {
  Conversation,
  ConversationDocument,
  FullTextEntry,
} from "./schema";
import { CONVERSATION_SCHEMA_VERSION } from "./schema";
import {
  conversationFilePath,
  listConversationAttachmentKeys,
  removeConversationDocument,
  writeConversationDocument,
} from "./documentFile";

export const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * DAY_MS;

export function trashExpiresAt(deletedAt: number): number {
  return deletedAt + TRASH_RETENTION_MS;
}

/** 回收站行的到期文案：按整天向上取整，不复述「30 天」这类配置细节。 */
export function trashExpiryLabel(now: number, deletedAt: number): string {
  const remaining = trashExpiresAt(deletedAt) - now;
  if (remaining <= 0) {
    return "已到期，将自动清理";
  }
  return `还有 ${Math.ceil(remaining / DAY_MS)} 天到期`;
}

/** 回收站视图的行数据：删除时间在这里已经是确定值。 */
export interface TrashEntry {
  id: string;
  title: string;
  updatedAt: number;
  deletedAt: number;
}

export function trashedConversations(
  document: ConversationDocument,
): TrashEntry[] {
  return document.conversations
    .filter((conversation) => conversation.deletedAt)
    .sort((left, right) => (right.deletedAt ?? 0) - (left.deletedAt ?? 0))
    .map((conversation) => ({
      id: conversation.id,
      title: conversation.title,
      updatedAt: conversation.updatedAt,
      deletedAt: conversation.deletedAt ?? 0,
    }));
}

export interface RestoreInput {
  document: ConversationDocument;
  conversationId: string;
}

/** 恢复只清除删除时间；内容、模型记忆与更新时间都不动。 */
export function restoreConversation(input: RestoreInput): ConversationDocument {
  const target = input.document.conversations.find(
    (conversation) => conversation.id === input.conversationId,
  );
  if (!target?.deletedAt) {
    return input.document;
  }
  const restored: Conversation = { ...target };
  delete restored.deletedAt;
  return {
    ...input.document,
    conversations: input.document.conversations.map((conversation) =>
      conversation.id === target.id ? restored : conversation,
    ),
  };
}

export interface AssetRelease {
  document: ConversationDocument;
  /** 引用归零、可以删除的内容 hash。 */
  orphanedImages: string[];
}

/** 每条携带资产的提问各记过一次引用，释放时按同样次数归还。 */
function releaseConversationAssets(
  document: ConversationDocument,
  conversation: Conversation,
): AssetRelease {
  let next = document;
  const orphanedImages: string[] = [];
  for (const turn of conversation.turns) {
    if (turn.kind !== "question") {
      continue;
    }
    const images = releaseImageReferences(next, turn.material.imageHashes);
    next = images.document;
    orphanedImages.push(...images.orphaned);
    if (turn.material.fullTextHash) {
      next = releaseFullTextReferences(next, [turn.material.fullTextHash]);
    }
  }
  return { document: next, orphanedImages };
}

/**
 * 全文按内容 hash 缓存在文档里，引用计数归零的条目只可能来自「打开过携带全文
 * 但还没有提问」的对话；还有对话携带全文时保留它，否则一并清掉。
 */
function pruneCachedFullTexts(
  document: ConversationDocument,
): ConversationDocument {
  const fullTexts = document.fullTexts;
  if (!fullTexts) {
    return document;
  }
  const carried = document.conversations.some(
    (conversation) => conversation.carryFullText,
  );
  if (carried) {
    return document;
  }
  const kept: Record<string, FullTextEntry> = {};
  for (const [hash, entry] of Object.entries(fullTexts)) {
    if (entry.referenceCount > 0) {
      kept[hash] = entry;
    }
  }
  if (Object.keys(kept).length === Object.keys(fullTexts).length) {
    return document;
  }
  return { ...document, fullTexts: kept };
}

export interface PurgeInput {
  document: ConversationDocument;
  conversationId: string;
}

export interface PurgeAssetsInput extends PurgeInput {
  attachmentKey: string;
}

export type PurgeOutcome = AssetRelease;

/**
 * 彻底删除只作用于回收站里的对话：移除记录并减少它的全文与图片引用，
 * 归零的图片 hash 交还给调用方删文件。当前对话与未删除对话一律不动。
 */
export function purgeConversation(input: PurgeInput): PurgeOutcome {
  const target = input.document.conversations.find(
    (conversation) => conversation.id === input.conversationId,
  );
  if (!target?.deletedAt || input.document.activeConversationId === target.id) {
    return { document: input.document, orphanedImages: [] };
  }
  const released = releaseConversationAssets(input.document, target);
  const document: ConversationDocument = {
    ...released.document,
    conversations: released.document.conversations.filter(
      (conversation) => conversation.id !== target.id,
    ),
  };
  return {
    document: pruneCachedFullTexts(document),
    orphanedImages: released.orphanedImages,
  };
}

/**
 * 图片按内容 hash 全局共用一个文件，因此删文件前要确认没有别的 PDF 附件还在引用；
 * 读不回来的文档无法判断，宁可保留文件。
 */
async function removeOrphanedImageFiles(
  attachmentKey: string,
  hashes: string[],
): Promise<void> {
  if (!hashes.length) {
    return;
  }
  const referenced = new Set<string>();
  for (const key of await listConversationAttachmentKeys()) {
    if (key === attachmentKey) {
      continue;
    }
    let parsed: ConversationDocument | null;
    try {
      parsed = await readJSONFile<ConversationDocument>(
        conversationFilePath(key),
      );
    } catch (error) {
      logError(error);
      return;
    }
    for (const hash of Object.keys(parsed?.images ?? {})) {
      referenced.add(hash);
    }
  }
  const removable = hashes.filter((hash) => !referenced.has(hash));
  const storage = hostStorage();
  for (const hash of removable) {
    await storage.remove(imageFilePath(hash));
  }
}

/** 彻底删除并要求清理无引用图片文件；文档写回由调用方负责。 */
export async function purgeConversationAssets(
  input: PurgeAssetsInput,
): Promise<PurgeOutcome> {
  const outcome = purgeConversation(input);
  await removeOrphanedImageFiles(input.attachmentKey, outcome.orphanedImages);
  return outcome;
}

export interface ExpiryOutcome extends AssetRelease {
  changed: boolean;
}

/** 30 天懒清理的纯变换：到期对话连同它的无引用资产一起消失。 */
export function pruneExpiredConversations(
  document: ConversationDocument,
  now: number,
): ExpiryOutcome {
  const expired = document.conversations.filter(
    (conversation) =>
      conversation.deletedAt !== undefined &&
      trashExpiresAt(conversation.deletedAt) <= now,
  );
  if (!expired.length) {
    return { document, changed: false, orphanedImages: [] };
  }
  let released: AssetRelease = { document, orphanedImages: [] };
  for (const conversation of expired) {
    const next = releaseConversationAssets(released.document, conversation);
    released = {
      document: next.document,
      orphanedImages: [...released.orphanedImages, ...next.orphanedImages],
    };
  }
  const expiredIds = new Set(expired.map((conversation) => conversation.id));
  const kept: ConversationDocument = {
    ...released.document,
    conversations: released.document.conversations.filter(
      (conversation) => !expiredIds.has(conversation.id),
    ),
  };
  return {
    document: {
      ...pruneCachedFullTexts(kept),
      activeConversationId: expiredIds.has(document.activeConversationId)
        ? ""
        : document.activeConversationId,
    },
    changed: true,
    orphanedImages: released.orphanedImages,
  };
}

/**
 * PDF 附件数据加载时的懒清理钩子：有到期对话才删无引用图片并写回；
 * 写盘失败只进日志，加载本身仍返回可用文档。
 */
export async function applyExpiryPrune(
  attachmentKey: string,
  document: ConversationDocument,
  now = Date.now(),
): Promise<ConversationDocument> {
  const pruned = pruneExpiredConversations(document, now);
  if (!pruned.changed) {
    return document;
  }
  try {
    await removeOrphanedImageFiles(attachmentKey, pruned.orphanedImages);
    await writeConversationDocument(attachmentKey, pruned.document);
    return pruned.document;
  } catch (error) {
    logError(error);
    return document;
  }
}

/**
 * 插件启动时的懒清理：把所有 PDF 附件文档过一遍加载钩子，不做定期 GC。
 * 读不回来或版本未知的文件留在这里不动，由打开该 PDF 附件时的加载去隔离并提示。
 */
export async function sweepExpiredTrash(now = Date.now()): Promise<void> {
  for (const attachmentKey of await listConversationAttachmentKeys()) {
    let parsed: ConversationDocument | null;
    try {
      parsed = await readJSONFile<ConversationDocument>(
        conversationFilePath(attachmentKey),
      );
    } catch {
      continue;
    }
    if (!parsed || parsed.schemaVersion !== CONVERSATION_SCHEMA_VERSION) {
      continue;
    }
    await applyExpiryPrune(attachmentKey, parsed, now);
  }
}

export interface ClearAllResult {
  attachments: number;
  images: number;
}

async function removeAllImageFiles(): Promise<number> {
  const storage = hostStorage();
  const dir = imagesDir();
  if (!(await storage.exists(dir))) {
    return 0;
  }
  const paths: string[] = [];
  for (const entry of await storage.listEntries(dir)) {
    if (!entry.isDir) {
      paths.push(entry.path);
    }
  }
  for (const path of paths) {
    await storage.remove(path);
  }
  return paths.length;
}

/** 清空全部对话（含回收站）与它们的无引用资产；配置文档完全不动。 */
export async function clearAllConversations(): Promise<ClearAllResult> {
  const keys = await listConversationAttachmentKeys();
  for (const attachmentKey of keys) {
    await removeConversationDocument(attachmentKey);
  }
  return { attachments: keys.length, images: await removeAllImageFiles() };
}
