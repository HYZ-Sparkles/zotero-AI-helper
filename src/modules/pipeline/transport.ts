/**
 * 请求流水线的唯一注入点：Seam 1 用它截获请求并返回脚本化响应。
 * 实现必须与 `fetch` 同签名，浏览器侧实现见 `httpTransport`。
 */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;
