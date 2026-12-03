export const KEY_CIPHER_PREFIX = "oskv1:";

export interface KeyWriteResult {
  keyCipher: string;
  /** false 表示系统密钥库不可用，已明文降级保存。 */
  encrypted: boolean;
}

/** 解密失败：消息里只有固定文案，不携带明文密钥或密文。 */
export class KeyDecryptError extends Error {
  constructor() {
    super("stored key could not be decrypted");
    this.name = "KeyDecryptError";
  }
}

export function isEncryptedKey(value: string): boolean {
  return value.startsWith(KEY_CIPHER_PREFIX);
}

export function keyStoreAvailable(): boolean {
  const keyStore = (globalThis as { Zotero?: { OSKeyStore?: unknown } }).Zotero
    ?.OSKeyStore as { encrypt?: unknown; decrypt?: unknown } | undefined;
  return (
    typeof keyStore?.encrypt === "function" &&
    typeof keyStore?.decrypt === "function"
  );
}

/**
 * 优先用系统密钥库存带版本前缀的密文；不可用时明文降级，由调用方显式提示。
 */
export async function encryptKey(plaintext: string): Promise<KeyWriteResult> {
  const key = plaintext.trim();
  if (!key) {
    return { keyCipher: "", encrypted: false };
  }
  if (!keyStoreAvailable()) {
    return { keyCipher: key, encrypted: false };
  }
  try {
    const cipher = await Zotero.OSKeyStore.encrypt(key);
    return { keyCipher: `${KEY_CIPHER_PREFIX}${cipher}`, encrypted: true };
  } catch {
    return { keyCipher: key, encrypted: false };
  }
}

/** 明文降级值原样返回；带前缀的密文解密失败时抛 KeyDecryptError。 */
export async function decryptKey(keyCipher: string): Promise<string> {
  if (!keyCipher) {
    return "";
  }
  if (!isEncryptedKey(keyCipher)) {
    return keyCipher;
  }
  try {
    return await Zotero.OSKeyStore.decrypt(
      keyCipher.slice(KEY_CIPHER_PREFIX.length),
    );
  } catch {
    throw new KeyDecryptError();
  }
}
