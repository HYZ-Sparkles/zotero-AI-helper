import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createAbortController } from "../../src/utils/abort";

const srcDir = fileURLToPath(new URL("../../src", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : path.endsWith(".ts")
        ? [path]
        : [];
  });
}

/** 插件沙箱里没有 AbortController；摘掉全局后只剩调用方传入的作用域。 */
function withoutGlobalAbort<T>(run: () => T): T {
  const scope = globalThis as { AbortController?: unknown };
  const original = scope.AbortController;
  delete scope.AbortController;
  try {
    return run();
  } finally {
    scope.AbortController = original;
  }
}

describe("AbortController 取自窗口作用域", () => {
  it("插件沙箱没有全局 AbortController 时用窗口的", () => {
    const windowCtor = AbortController;
    const controller = withoutGlobalAbort(() =>
      createAbortController({ AbortController: windowCtor }),
    );
    expect(controller.signal.aborted).to.equal(false);
    controller.abort();
    expect(controller.signal.aborted).to.equal(true);
  });

  it("没有全局也没有窗口作用域时抛出可读错误，而不是 undefined", () => {
    expect(() => withoutGlobalAbort(() => createAbortController())).to.throw(
      "AbortController 不可用",
    );
  });

  it("有全局时用全局", () => {
    const controller = createAbortController();
    expect(controller.signal).to.be.instanceOf(AbortSignal);
  });

  it("src 里只有 utils/abort.ts 直接构造 AbortController", () => {
    const offenders = sourceFiles(srcDir)
      .filter((path) => !path.endsWith(join("utils", "abort.ts")))
      .filter((path) =>
        /new AbortController\s*\(/.test(readFileSync(path, "utf8")),
      );
    expect(offenders).to.deep.equal([]);
  });
});
