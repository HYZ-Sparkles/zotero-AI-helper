type AbortCtor = new () => AbortController;

function ctorOf(scope: unknown): AbortCtor | undefined {
  const ctor = (scope as { AbortController?: unknown } | null | undefined)
    ?.AbortController;
  return typeof ctor === "function" ? (ctor as AbortCtor) : undefined;
}

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function sandboxGlobal(name: "Zotero" | "Services"): any {
  return (globalThis as unknown as Record<string, any>)[name];
}

/**
 * 插件沙箱只暴露 Zotero 白名单里的 Web 全局，`AbortController` 不在其中，
 * 见 docs/agents/zotero-host-constraints.md「插件沙箱缺失的 Web 全局」；因此从窗口作用域取构造函数。
 */
export function createAbortController(scope?: unknown): AbortController {
  const ctor =
    ctorOf(scope) ??
    ctorOf(globalThis) ??
    ctorOf(attempt(() => sandboxGlobal("Zotero")?.getMainWindow?.())) ??
    ctorOf(attempt(() => sandboxGlobal("Services")?.appShell?.hiddenDOMWindow));
  if (!ctor) {
    throw new Error("AbortController 不可用");
  }
  return new ctor();
}
