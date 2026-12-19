import { describe, expect, it } from "vitest";
import {
  decideOnShutdownPoll,
  SHUTDOWN_GRACE_MS,
} from "../../scripts/e2eShutdown.mjs";

describe("decideOnShutdownPoll", () => {
  it("退出时间文件没变新时继续等，完成标记已到也不收尾", () => {
    expect(
      decideOnShutdownPoll({
        shutdownMtime: undefined,
        hasCompletionMark: false,
      }),
    ).toBe("wait");
    expect(
      decideOnShutdownPoll({
        shutdownMtime: undefined,
        hasCompletionMark: true,
      }),
    ).toBe("wait");
  });

  it("退出时间文件变新且没有完成标记时判 Zotero 自退", () => {
    expect(
      decideOnShutdownPoll({
        shutdownMtime: 1766000000000,
        hasCompletionMark: false,
      }),
    ).toBe("self-quit");
  });

  it("退出时间文件变新且完成标记已到时进入宽限收尾", () => {
    expect(
      decideOnShutdownPoll({
        shutdownMtime: 1766000000000,
        hasCompletionMark: true,
      }),
    ).toBe("settling");
  });

  it("宽限期为 30 秒", () => {
    expect(SHUTDOWN_GRACE_MS).toBe(30000);
  });
});
