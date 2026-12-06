import { logError } from "../pipeline/errors";
import { hostStorage } from "./hostStorage";

export function pluginDataDir(): string {
  const storage = hostStorage();
  return storage.join(storage.dataDirectory(), "zotero-ai-helper");
}

export function pluginDataPath(...parts: string[]): string {
  return hostStorage().join(pluginDataDir(), ...parts);
}

export async function readJSONFile<T>(path: string): Promise<T | null> {
  const storage = hostStorage();
  if (!(await storage.exists(path))) {
    return null;
  }
  const text = await storage.readUTF8(path);
  return JSON.parse(text) as T;
}

/** 临时路径 + 覆盖移动，避免半截文件；不建备份、不加锁。 */
export async function writeJSONFileAtomic(
  path: string,
  data: unknown,
): Promise<void> {
  const storage = hostStorage();
  await storage.makeDirectory(storage.parent(path));
  const tempPath = `${path}.tmp-${Date.now()}`;
  await storage.writeUTF8(tempPath, `${JSON.stringify(data, null, 2)}\n`);
  await storage.move(tempPath, path);
}

/** 原名加 `corrupt-<时间戳>` 后缀保留现场，不覆盖用户数据。 */
export async function isolateCorruptFile(path: string): Promise<string> {
  const target = `${path}.corrupt-${Date.now()}`;
  try {
    await hostStorage().move(path, target);
  } catch (error) {
    logError(error);
    return path;
  }
  return target;
}
