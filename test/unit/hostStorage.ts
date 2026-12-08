import type {
  HostDirectoryEntry,
  HostPrefs,
  HostStorage,
} from "../../src/modules/storage/hostStorage";

const SEPARATOR = "/";

function join(...parts: string[]): string {
  return parts.filter((part) => part.length > 0).join(SEPARATOR);
}

function parent(path: string): string {
  const index = path.lastIndexOf(SEPARATOR);
  return index <= 0 ? SEPARATOR : path.slice(0, index);
}

function filename(path: string): string {
  return path.slice(path.lastIndexOf(SEPARATOR) + 1);
}

function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${SEPARATOR}`);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * 路径按 `/` 拼，`dataDirectory()` 固定为 `/data`；写入与移动都要求父目录已建，
 * 与 IOUtils 一样不会替你补目录。
 */
export function createMemoryHostStorage(): HostStorage {
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();
  const prefValues = new Map<string, unknown>();

  function requireDirectory(path: string): void {
    if (!directories.has(path)) {
      throw new Error(`目录不存在：${path}`);
    }
  }

  function readBytes(path: string): Uint8Array {
    const bytes = files.get(path);
    if (!bytes) {
      throw new Error(`文件不存在：${path}`);
    }
    return bytes;
  }

  async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    requireDirectory(parent(path));
    files.set(path, Uint8Array.from(bytes));
  }

  const prefs: HostPrefs = {
    get: (key) => prefValues.get(key),
    set: (key, value) => {
      prefValues.set(key, value);
    },
    clear: (key) => {
      prefValues.delete(key);
    },
  };

  return {
    dataDirectory: () => "/data",
    join,
    parent,
    async exists(path) {
      return files.has(path) || directories.has(path);
    },
    async readUTF8(path) {
      return new TextDecoder().decode(readBytes(path));
    },
    async readBytes(path) {
      return Uint8Array.from(readBytes(path));
    },
    writeUTF8: async (path, text) =>
      writeBytes(path, new TextEncoder().encode(text)),
    writeBytes,
    async move(from, to) {
      const bytes = readBytes(from);
      requireDirectory(parent(to));
      files.set(to, bytes);
      files.delete(from);
    },
    async makeDirectory(path) {
      let current = "";
      for (const part of path.split(SEPARATOR)) {
        if (!part) {
          continue;
        }
        current = `${current}${SEPARATOR}${part}`;
        directories.add(current);
      }
    },
    async remove(path) {
      for (const key of [...files.keys()]) {
        if (isUnder(key, path)) {
          files.delete(key);
        }
      }
      for (const key of [...directories]) {
        if (isUnder(key, path)) {
          directories.delete(key);
        }
      }
    },
    async digestHex(path, algorithm) {
      if (algorithm !== "sha256") {
        throw new Error(`不支持的摘要算法：${algorithm}`);
      }
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(readBytes(path)),
      );
      return hex(new Uint8Array(digest));
    },
    async listEntries(path) {
      requireDirectory(path);
      const entries: HostDirectoryEntry[] = [];
      for (const key of files.keys()) {
        if (parent(key) === path) {
          entries.push({ name: filename(key), path: key, isDir: false });
        }
      }
      for (const key of directories) {
        if (key !== path && parent(key) === path) {
          entries.push({ name: filename(key), path: key, isDir: true });
        }
      }
      return entries;
    },
    prefs,
  };
}
