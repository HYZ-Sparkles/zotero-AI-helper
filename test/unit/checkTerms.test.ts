import { describe, expect, it } from "vitest";
import {
  checkFiles,
  checkText,
  isScannedPath,
  parseGlossary,
} from "../../scripts/check-terms/core.mjs";

// 夹具全部用自造词：本文件自己也在扫描范围内，注释里写真实术语表的 `_避免_` 词会自伤。
// 条目行、`_避免_` 行与两种分隔符的形状照抄真实术语表。
const glossaryText = [
  "**甲（Alpha）**:",
  "第一个规范词。",
  "_避免_: 乙、丙、alpha",
  "",
  "**甲乙丙（AlphaBetaGamma）**:",
  "复合规范词，词里含「乙」。",
  "",
  "**丁戊（Delta）**:",
  "第二个规范词。",
  "_避免_: OldWord；legacy",
  "",
  "**亥（Iota）**:",
  "第三个规范词。",
  "_避免_: 丁戊子",
].join("\n");

const glossary = parseGlossary(glossaryText);

describe("parseGlossary", () => {
  it("条目行取中文与括号内的英文", () => {
    expect(glossary.terms).toEqual([
      { name: "甲", english: "Alpha" },
      { name: "甲乙丙", english: "AlphaBetaGamma" },
      { name: "丁戊", english: "Delta" },
      { name: "亥", english: "Iota" },
    ]);
  });

  it("没有括号英文的条目 english 为 null", () => {
    expect(parseGlossary("**Zotero**:\n_避免_: 乙").terms).toEqual([
      { name: "Zotero", english: null },
    ]);
  });

  it("_避免_ 项去掉括号说明，并按「、」「；」两种分隔切分", () => {
    const markdown = [
      "**甲（Alpha）**:",
      "定义。",
      "_避免_: 乙（旧写法）、丙；丁（旧）、戊",
    ].join("\n");
    expect(parseGlossary(markdown).avoid).toEqual([
      { word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { word: "丙", canonical: "甲", entry: "甲（Alpha）" },
      { word: "丁", canonical: "甲", entry: "甲（Alpha）" },
      { word: "戊", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("_旧称_ 项进规范词集合，供覆盖旧写法", () => {
    const markdown = ["**甲（Alpha）**:", "定义。", "_旧称_: 乙丙"].join("\n");
    expect(parseGlossary(markdown).terms).toEqual([
      { name: "甲", english: "Alpha" },
      { name: "乙丙", english: null },
    ]);
  });

  it("_避免_ 词按所属条目的中文规范词归属", () => {
    expect(glossary.avoid).toEqual([
      { word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { word: "丙", canonical: "甲", entry: "甲（Alpha）" },
      { word: "alpha", canonical: "甲", entry: "甲（Alpha）" },
      { word: "OldWord", canonical: "丁戊", entry: "丁戊（Delta）" },
      { word: "legacy", canonical: "丁戊", entry: "丁戊（Delta）" },
      { word: "丁戊子", canonical: "亥", entry: "亥（Iota）" },
    ]);
  });
});

describe("checkText：TypeScript", () => {
  it("注释里的禁词报出所在行、规范词与来源条目", () => {
    const source = ["// 这一行干净", "// 乙 与 丙", "const value = 1;"].join(
      "\n",
    );
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 2, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 2, word: "丙", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("标识符里的禁词报出，类型名与参数名同样算", () => {
    const source = [
      "const 乙 = 1;",
      "type 丙 = string;",
      "function 乙丙() {}",
    ].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 1, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 2, word: "丙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 3, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 3, word: "丙", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("字符串字面量与模板字符串的字面量不报，模板插值里的标识符报", () => {
    const source = [
      'const plain = "乙";',
      "const template = `前缀 ${乙} 后缀 丙`;",
      "const nested = `外层 ${`内层 乙`}`;",
    ].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 2, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("字符串里的 // 不当注释，字符串里的引号不吞掉后面的代码", () => {
    const source = [
      'const url = "https://example.com/乙";',
      "const other = '丙';",
      "const shape = /['\"]+/; // 乙",
    ].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 3, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("模板插值与括号后的除法都不当正则，后面的注释照扫", () => {
    const source = [
      "const size = `${Math.round(total / 1000)}K`;",
      "const half = (a + b) / 2; // 乙",
    ].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 2, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("ASCII 禁词在注释与标识符里都按整词、不分大小写", () => {
    const source = [
      "// OLDWORD 与 oldword 都报",
      "// OldWords 与 legacy_thing 不报",
      "const oldword = 1;",
      "const oldwords = 2;",
    ].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 1, word: "OLDWORD", canonical: "丁戊", entry: "丁戊（Delta）" },
      { line: 1, word: "oldword", canonical: "丁戊", entry: "丁戊（Delta）" },
      { line: 3, word: "oldword", canonical: "丁戊", entry: "丁戊（Delta）" },
    ]);
  });

  it("规范英文掩码大小写敏感，只有原样大小写被掩掉", () => {
    const source = ["// Alpha 是规范词", "// ALPHA 与 alpha 都报"].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 2, word: "ALPHA", canonical: "甲", entry: "甲（Alpha）" },
      { line: 2, word: "alpha", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });

  it("旧称 不报，旧称里的禁词也不报", () => {
    const mini = parseGlossary(
      [
        "**甲（Alpha）**:",
        "定义。",
        "_旧称_: 乙丙",
        "",
        "**丁戊（Delta）**:",
        "定义。",
        "_避免_: 乙",
      ].join("\n"),
    );
    expect(checkText(mini, "// 乙丙 与 乙", "typescript")).toEqual([
      { line: 1, word: "乙", canonical: "丁戊", entry: "丁戊（Delta）" },
    ]);
  });

  it("规范词与含规范词的复合词不报，含禁词的长词照报", () => {
    const source = [
      "// 甲乙丙 与 丁戊 都是规范词",
      "// 乙 是禁词",
      "// 丁戊子 是禁词",
    ].join("\n");
    expect(checkText(glossary, source, "typescript")).toEqual([
      { line: 2, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 3, word: "丁戊子", canonical: "亥", entry: "亥（Iota）" },
    ]);
  });
});

describe("isScannedPath", () => {
  it("docs/adr 下的文件不参与扫描，斜杠方向无关", () => {
    expect(isScannedPath("docs/adr/0005-reasoning-effort.md")).toBe(false);
    expect(isScannedPath("docs\\adr\\0005-reasoning-effort.md")).toBe(false);
  });

  it("其它 docs、src、test 与本文件仍参与扫描", () => {
    for (const path of [
      "docs/agents/x.md",
      "docs/x.md",
      "src/a.ts",
      "test/a.ts",
      "AGENTS.md",
    ]) {
      expect(isScannedPath(path)).toBe(true);
    }
  });
});

describe("checkFiles", () => {
  it("docs/adr 文本里的避免用词不报", () => {
    const files = [
      {
        path: "docs/adr/0005-reasoning-effort.md",
        kind: "prose" as const,
        text: "旧决策里的 乙 与 丙",
      },
      {
        path: "docs\\adr\\0004-sidebar.md",
        kind: "prose" as const,
        text: "旧决策里的 乙",
      },
    ];
    expect(checkFiles(glossary, files)).toEqual({
      scanned: 0,
      violations: [],
    });
  });

  it("非 ADR 的 docs 文本仍报", () => {
    const files = [
      {
        path: "docs/agents/x.md",
        kind: "prose" as const,
        text: "正文里的 乙",
      },
    ];
    expect(checkFiles(glossary, files)).toEqual({
      scanned: 1,
      violations: [
        {
          path: "docs/agents/x.md",
          line: 1,
          word: "乙",
          canonical: "甲",
          entry: "甲（Alpha）",
        },
      ],
    });
  });
});

describe("checkText：Markdown", () => {
  it("扫全文，标识符样子的文字也算文本", () => {
    const text = [
      "# 标题",
      "",
      "正文里的 乙 与丙",
      "`legacy` 与 const 丙 = 1",
    ].join("\n");
    expect(checkText(glossary, text, "prose")).toEqual([
      { line: 3, word: "乙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 3, word: "丙", canonical: "甲", entry: "甲（Alpha）" },
      { line: 4, word: "legacy", canonical: "丁戊", entry: "丁戊（Delta）" },
      { line: 4, word: "丙", canonical: "甲", entry: "甲（Alpha）" },
    ]);
  });
});
