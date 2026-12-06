import type { ConversationDocument, ImageEntry } from "../conversation/schema";
import type { ImageRef } from "../pipeline/requestBuilder";
import { logError } from "../pipeline/errors";
import { pluginDataPath } from "../storage/file";
import type { PreparedImage } from "./process";

/** 图片区平铺存放，文件名就是内容 hash，与 attachmentKey 的清理约定一致。 */
export function imagesDir(): string {
  return pluginDataPath("images");
}

export function imageFilePath(hash: string): string {
  return pluginDataPath("images", hash);
}

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const chunk = (first << 16) | (second << 8) | third;
    out += BASE64_CHARS[(chunk >> 18) & 63];
    out += BASE64_CHARS[(chunk >> 12) & 63];
    out += index + 1 < bytes.length ? BASE64_CHARS[(chunk >> 6) & 63] : "=";
    out += index + 2 < bytes.length ? BASE64_CHARS[chunk & 63] : "=";
  }
  return out;
}

/**
 * 只写实际发送的压缩版本；同内容 hash 已存在时不再重写，实现按内容去重。
 * hash 用 `IOUtils.computeHexDigest` 从落盘字节算出，避免依赖作用域里的 crypto。
 */
export async function saveImage(image: PreparedImage): Promise<ImageEntry> {
  const dir = imagesDir();
  await IOUtils.makeDirectory(dir, {
    createAncestors: true,
    ignoreExisting: true,
  });
  const temp = PathUtils.join(
    dir,
    `.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await IOUtils.write(temp, image.bytes);
  const hash = (await IOUtils.computeHexDigest(temp, "sha256")).slice(0, 32);
  const path = imageFilePath(hash);
  if (await IOUtils.exists(path)) {
    await IOUtils.remove(temp, { ignoreAbsent: true });
  } else {
    await IOUtils.move(temp, path);
  }
  return {
    hash,
    mimeType: image.mimeType,
    width: image.width,
    height: image.height,
    byteLength: image.bytes.length,
    referenceCount: 0,
  };
}

/** 只按 hash 取条目：已落盘的对话或尚未落盘的输入草稿里的图片条目都满足这个形状。 */
export type ImageIndex = Pick<ConversationDocument, "images">;

export async function loadImageDataURL(
  document: ImageIndex,
  hash: string,
): Promise<string | null> {
  const entry = document.images?.[hash];
  if (!entry) {
    return null;
  }
  const path = imageFilePath(hash);
  if (!(await IOUtils.exists(path))) {
    return null;
  }
  const bytes = await IOUtils.read(path);
  return `data:${entry.mimeType};base64,${base64(bytes)}`;
}

/** 按提问记录的 hash 顺序还原发送用的 data URL；文件缺失的图片被跳过。 */
export async function loadImageRefs(
  document: ImageIndex,
  hashes: string[],
): Promise<ImageRef[]> {
  const refs: ImageRef[] = [];
  for (const hash of hashes) {
    try {
      const dataURL = await loadImageDataURL(document, hash);
      if (dataURL) {
        refs.push({ hash, dataURL });
      }
    } catch (error) {
      logError(error);
    }
  }
  return refs;
}

/** 每条提问引用一次；hash 去重后不会重复计数。 */
export function registerImageReferences(
  document: ConversationDocument,
  entries: ImageEntry[],
): ConversationDocument {
  const images = { ...(document.images ?? {}) };
  for (const entry of entries) {
    const existing = images[entry.hash];
    images[entry.hash] = existing
      ? { ...existing, referenceCount: existing.referenceCount + 1 }
      : { ...entry, referenceCount: 1 };
  }
  return { ...document, images };
}

/** 彻底删除对话时减引用；归零的 hash 交还调用方删文件。 */
export function releaseImageReferences(
  document: ConversationDocument,
  hashes: string[],
): { document: ConversationDocument; orphaned: string[] } {
  const images = { ...(document.images ?? {}) };
  const orphaned: string[] = [];
  for (const hash of new Set(hashes)) {
    const existing = images[hash];
    if (!existing) {
      continue;
    }
    const referenceCount = existing.referenceCount - 1;
    if (referenceCount > 0) {
      images[hash] = { ...existing, referenceCount };
      continue;
    }
    delete images[hash];
    orphaned.push(hash);
  }
  return { document: { ...document, images }, orphaned };
}

export async function removeImageFiles(hashes: string[]): Promise<void> {
  for (const hash of hashes) {
    await IOUtils.remove(imageFilePath(hash), { ignoreAbsent: true });
  }
}
