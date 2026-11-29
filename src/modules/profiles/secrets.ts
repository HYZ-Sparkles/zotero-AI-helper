export interface KeyWriteResult {
  keyCipher: string;
  /** false 表示系统密钥库不可用，已明文降级保存。 */
  encrypted: boolean;
}

export function isEncryptedKey(value: string): boolean {
  return value.startsWith("oskv1:");
}

/**
 * 优先用系统密钥库存密文（`oskv1:` 前缀）；不可用时明文降级，由调用方显式提示。
 */
export async function encryptKey(plaintext: string): Promise<KeyWriteResult> {
  const key = plaintext.trim();
  if (!key) {
    return { keyCipher: "", encrypted: false };
  }
  try {
    const keyCipher = await Zotero.OSKeyStore.encrypt(key);
    return { keyCipher, encrypted: true };
  } catch {
    return { keyCipher: key, encrypted: false };
  }
}

/** 解密失败时抛出，调用方提示重新输入，不得把密文写进日志或界面。 */
export async function decryptKey(keyCipher: string): Promise<string> {
  if (!keyCipher) {
    return "";
  }
  return Zotero.OSKeyStore.decrypt(keyCipher);
}
