import { describe, expect, it } from "vitest";
import { buildSystem } from "../../src/modules/pipeline/systemPrompt";

// #13 S1-1 的固定指令原文。整段等值断言：删掉一行、改一个字都会红。
const INSTRUCTION = [
  "你是文献阅读助手，回答用户围绕当前文献提出的问题。使用中文，直接回答。",
  "涉及本文的内容以随附材料为准，不得编造材料里没有的本文结论、页码或数据。",
  "材料没讲的概念、原理、背景、方法对比，用你自己的知识讲清楚。",
  "必要时说明哪部分来自本文、哪部分是一般知识。",
].join("\n");

describe("S1-1 system 的固定指令", () => {
  it("固定指令整段等值：没有任何文献信息时 system 就是它", () => {
    expect(buildSystem({}, { carryFullText: false })).toBe(INSTRUCTION);
  });
});

describe("S1-1 system 的分段顺序与「只有指令」边界", () => {
  it("分段顺序是 固定指令 → 文献标题 → 文献摘要", () => {
    const system = buildSystem(
      { title: "注意力机制综述", abstract: "本文综述了注意力机制。" },
      { carryFullText: false },
    );

    expect(system).toBe(
      [
        INSTRUCTION,
        "文献标题：注意力机制综述",
        "文献摘要：\n本文综述了注意力机制。",
      ].join("\n\n"),
    );
  });

  it("携带全文时全文顶替摘要，位置仍在标题之后", () => {
    const system = buildSystem(
      {
        title: "注意力机制综述",
        abstract: "本文综述了注意力机制。",
        fullText: "第 1 页\n注意力机制最早由机器翻译任务引入。",
      },
      { carryFullText: true },
    );

    expect(system).toBe(
      [
        INSTRUCTION,
        "文献标题：注意力机制综述",
        "文献全文：\n第 1 页\n注意力机制最早由机器翻译任务引入。",
      ].join("\n\n"),
    );
  });

  it("只有标题、没有摘要时只有指令与标题，不出现摘要标题", () => {
    const system = buildSystem(
      { title: "没有摘要的文献" },
      { carryFullText: false },
    );

    expect(system).toBe([INSTRUCTION, "文献标题：没有摘要的文献"].join("\n\n"));
  });
});
