import { logError } from "../pipeline/errors";

export function pluginDataDir(): string {
  return PathUtils.join(Zotero.DataDirectory.dir, "zotero-ai-helper");
}

export function pluginDataPath(...parts: string[]): string {
  return PathUtils.join(pluginDataDir(), ...parts);
}

export async function readJSONFile<T>(path: string): Promise<T | null> {
  if (!(await IOUtils.exists(path))) {
    return null;
  }
  const text = await IOUtils.readUTF8(path);
  return JSON.parse(text) as T;
}

/** 临时路径 + 覆盖移动，避免半截文件；不建备份、不加锁。 */
export async function writeJSONFileAtomic(
  path: string,
  data: unknown,
): Promise<void> {
  await IOUtils.makeDirectory(PathUtils.parent(path) as string, {
    createAncestors: true,
    ignoreExisting: true,
  });
  const tempPath = `${path}.tmp-${Date.now()}`;
  await IOUtils.writeUTF8(tempPath, `${JSON.stringify(data, null, 2)}\n`);
  await IOUtils.move(tempPath, path);
}

/** 原名加 `corrupt-<时间戳>` 后缀保留现场，不覆盖用户数据。 */
export async function isolateCorruptFile(path: string): Promise<string> {
  const target = `${path}.corrupt-${Date.now()}`;
  try {
    await IOUtils.move(path, target);
  } catch (error) {
    logError(error);
    return path;
  }
  return target;
}
