// zotero-types 未覆盖的 Gecko/Zotero 全局 API，签名取自 Zotero 10 与
// https://searchfox.org/mozilla-central/source/dom/chrome-webidl/IOUtils.webidl
declare const IOUtils: {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<Uint8Array>;
  readUTF8(path: string): Promise<string>;
  write(path: string, data: Uint8Array): Promise<number>;
  writeUTF8(path: string, data: string): Promise<number>;
  computeHexDigest(
    path: string,
    method: "sha256" | "sha384" | "sha512",
  ): Promise<string>;
  makeDirectory(
    path: string,
    options?: { createAncestors?: boolean; ignoreExisting?: boolean },
  ): Promise<void>;
  move(
    source: string,
    dest: string,
    options?: { noOverwrite?: boolean },
  ): Promise<void>;
  remove(path: string, options?: { ignoreAbsent?: boolean }): Promise<void>;
};

declare const PathUtils: {
  join(...parts: string[]): string;
  parent(path: string): string | null;
};

declare namespace Zotero {
  namespace DataDirectory {
    function getSubdirectory(name: string, createIfMissing?: boolean): string;
  }
  const OSKeyStore: {
    available: boolean;
    isEncrypted(value: string): boolean;
    encrypt(plaintext: string): Promise<string>;
    decrypt(value: string): Promise<string>;
  };
}
