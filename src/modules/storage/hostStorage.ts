export interface HostDirectoryEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface HostPrefs {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  clear(key: string): void;
}

export interface HostStorage {
  dataDirectory(): string;
  join(...parts: string[]): string;
  parent(path: string): string;
  exists(path: string): Promise<boolean>;
  readUTF8(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeUTF8(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  move(from: string, to: string): Promise<void>;
  makeDirectory(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** 从落盘字节算 hex 摘要，目前只用到 "sha256"；长度不截断，由调用方截。 */
  digestHex(path: string, algorithm: "sha256"): Promise<string>;
  listEntries(path: string): Promise<HostDirectoryEntry[]>;
  prefs: HostPrefs;
}

let installed: HostStorage | null = null;
let zoteroStorage: HostStorage | null = null;

export function installHostStorage(storage: HostStorage | null = null): void {
  installed = storage;
}

/** 未安装时用 Zotero 实现；adapter 惰性创建，模块导入不碰 Zotero 全局。 */
export function hostStorage(): HostStorage {
  if (installed) {
    return installed;
  }
  zoteroStorage ??= createZoteroHostStorage();
  return zoteroStorage;
}

export function createZoteroHostStorage(): HostStorage {
  return {
    dataDirectory: () => Zotero.DataDirectory.dir,
    join: (...parts) => PathUtils.join(...parts),
    parent: (path) => PathUtils.parent(path) as string,
    exists: (path) => IOUtils.exists(path),
    readUTF8: (path) => IOUtils.readUTF8(path),
    readBytes: (path) => IOUtils.read(path),
    writeUTF8: async (path, text) => {
      await IOUtils.writeUTF8(path, text);
    },
    writeBytes: async (path, bytes) => {
      await IOUtils.write(path, bytes);
    },
    move: (from, to) => IOUtils.move(from, to),
    makeDirectory: (path) =>
      IOUtils.makeDirectory(path, {
        createAncestors: true,
        ignoreExisting: true,
      }),
    remove: (path) => IOUtils.remove(path, { ignoreAbsent: true }),
    digestHex: (path, algorithm) => IOUtils.computeHexDigest(path, algorithm),
    async listEntries(path) {
      const entries: HostDirectoryEntry[] = [];
      await Zotero.File.iterateDirectory(path, (entry) => {
        entries.push({
          name: entry.name,
          path: entry.path,
          isDir: entry.isDir,
        });
      });
      return entries;
    },
    prefs: {
      get: (key) => Zotero.Prefs.get(key, true),
      set: (key, value) => {
        Zotero.Prefs.set(key, value as boolean | string | number, true);
      },
      clear: (key) => {
        Zotero.Prefs.clear(key, true);
      },
    },
  };
}
