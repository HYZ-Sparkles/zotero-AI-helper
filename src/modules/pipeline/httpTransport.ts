import type { Transport } from "./transport";

/**
 * chrome 作用域 fetch。默认 transport 只在这里出现，调用方按参数注入。
 */
export const httpTransport: Transport = (url, init) =>
  (globalThis as unknown as { fetch: Transport }).fetch(url, init);
