import { describe, expect, it } from "vitest";
import { noticeAutoDismisses } from "../../src/modules/ui/state";

describe("通知的自动消失", () => {
  it("danger 级不自动消失，等下一次发送、新建对话或切换对话", () => {
    expect(noticeAutoDismisses("danger")).toBe(false);
  });

  it("info 与 warning 维持 4 秒后自动消失", () => {
    expect(noticeAutoDismisses("info")).toBe(true);
    expect(noticeAutoDismisses("warning")).toBe(true);
  });
});
