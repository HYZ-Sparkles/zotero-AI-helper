/**
 * 术语检查的纯核心：解析术语表、扫描文本。无 fs、无副作用，规则只来自术语表文本。
 *
 * @typedef {{ name: string, english: string | null }} Term
 * @typedef {{ word: string, canonical: string, entry: string }} AvoidWord
 * @typedef {{
 *   line: number,
 *   word: string,
 *   canonical: string,
 *   entry: string,
 * }} Violation
 * @typedef {{ path: string, kind: "typescript" | "prose", text: string }} ScanFile
 * @typedef {{ path: string, line: number, word: string, canonical: string, entry: string }} FileViolation
 */

const TERM_HEADING = /^\*\*(.+?)\*\*:\s*$/;
const AVOID_LINE = /^_避免_:\s*(.*)$/;
const FORMER_LINE = /^_旧称_:\s*(.*)$/;
const PARENTHETICAL = /（[^）]*）|\([^)]*\)/g;

/** 条目行 `**中文（English）**:`；英文可缺省。 */
function parseTermHeading(line) {
  const heading = TERM_HEADING.exec(line);
  if (!heading) return null;
  const label = heading[1].trim();
  const open = label.indexOf("（");
  if (open === -1 || !label.endsWith("）")) {
    return { name: label, english: null };
  }
  return {
    name: label.slice(0, open).trim(),
    english: label.slice(open + 1, -1).trim() || null,
  };
}

/** `_避免_` 行：每项去掉括号说明，按「、」「；」切分。 */
function parseAvoidWords(line) {
  return line
    .replace(PARENTHETICAL, "")
    .split(/[、；]/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
}

/**
 * @param {string} markdown 术语表全文
 * @returns {{ terms: Term[], avoid: AvoidWord[] }}
 */
export function parseGlossary(markdown) {
  const terms = [];
  const avoid = [];
  let current = null;
  for (const line of markdown.split("\n")) {
    const term = parseTermHeading(line);
    if (term) {
      current = term;
      terms.push(term);
      continue;
    }
    const avoidLine = AVOID_LINE.exec(line.trim());
    if (avoidLine && current) {
      const entry = current.english
        ? `${current.name}（${current.english}）`
        : current.name;
      for (const word of parseAvoidWords(avoidLine[1])) {
        avoid.push({ word, canonical: current.name, entry });
      }
      continue;
    }
    const formerLine = FORMER_LINE.exec(line.trim());
    if (formerLine && current) {
      for (const word of parseAvoidWords(formerLine[1])) {
        terms.push({ name: word, english: null });
      }
    }
  }
  return { terms, avoid };
}

const ASCII_WORD_CHAR = /[A-Za-z0-9_]/;
const IDENTIFIER_START = /[\p{ID_Start}$_]/u;
const IDENTIFIER_PART = /[\p{ID_Continue}$\u200c\u200d]/u;

// 这些关键字后面可以接正则字面量；其余标识符后面只能是除号。
const REGEX_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "delete",
  "void",
  "instanceof",
  "do",
  "else",
  "yield",
  "await",
]);

function isAsciiWordChar(char) {
  return char !== undefined && ASCII_WORD_CHAR.test(char);
}

function isAsciiWord(word) {
  return /^[\x20-\x7e]+$/.test(word);
}

/** 中文按子串，ASCII 按整词且不分大小写。 */
function matchOffsets(text, word) {
  const offsets = [];
  if (!isAsciiWord(word)) {
    let from = 0;
    while (true) {
      const at = text.indexOf(word, from);
      if (at === -1) return offsets;
      offsets.push(at);
      from = at + 1;
    }
  }
  const haystack = text.toLowerCase();
  const needle = word.toLowerCase();
  let from = 0;
  while (true) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return offsets;
    from = at + 1;
    if (isAsciiWordChar(text[at - 1])) continue;
    if (isAsciiWordChar(text[at + needle.length])) continue;
    offsets.push(at);
  }
}

/** 文本里所有规范词的出现区间。规范英文按大小写敏感掩码，否则 `Turn` 会连 `turn` 一起吞掉。 */
function canonicalRanges(terms, text) {
  const ranges = [];
  for (const term of terms) {
    for (const start of matchOffsets(text, term.name)) {
      ranges.push([start, start + term.name.length]);
    }
    if (!term.english) continue;
    let from = 0;
    while (true) {
      const at = text.indexOf(term.english, from);
      if (at === -1) break;
      ranges.push([at, at + term.english.length]);
      from = at + 1;
    }
  }
  return ranges;
}

/**
 * covered[i] = 起始位置不晚于 i 的规范词区间里最远的结束位置。
 * 禁词区间被某个规范词区间完整盖住时，它是规范词的一部分，不报。
 */
function coverageIndex(length, ranges) {
  const endAt = new Int32Array(length + 1);
  for (const [start, end] of ranges) {
    if (end > endAt[start]) endAt[start] = end;
  }
  const covered = new Int32Array(length + 1);
  let running = 0;
  for (let i = 0; i <= length; i++) {
    if (endAt[i] > running) running = endAt[i];
    covered[i] = running;
  }
  return covered;
}

function newlineOffsets(text) {
  const offsets = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") offsets.push(i);
  }
  return offsets;
}

function lineOf(newlines, offset) {
  let low = 0;
  let high = newlines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (newlines[middle] < offset) low = middle + 1;
    else high = middle;
  }
  return low + 1;
}

/**
 * 只保留注释与标识符（含中文标识符、属性名、类型名与关键字），其余字符换成空格，
 * 换行保持不动以保住行号。字符串与模板字符串的字面量部分是用户可见文案，
 * 连同正则字面量与标点一起不扫。
 *
 * typescript 7 的 npm 包只导出版本号，没有 createScanner / createSourceFile，
 * 所以这里手写扫描器，不用编译器前端。
 */
function scannableTypeScript(text) {
  const out = new Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text[i] === "\n" ? "\n" : " ";
  }
  const copy = (from, to) => {
    for (let i = from; i < to; i++) out[i] = text[i];
  };

  /** 扫过一段引号字符串，返回下一个待扫位置。 */
  const scanQuoted = (start) => {
    const quote = text[start];
    let i = start + 1;
    while (i < text.length) {
      if (text[i] === "\\") {
        i += 2;
        continue;
      }
      if (text[i] === quote) return i + 1;
      if (text[i] === "\n") return i;
      i += 1;
    }
    return text.length;
  };

  const scanRegex = (start) => {
    let i = start + 1;
    let inClass = false;
    while (i < text.length) {
      const char = text[i];
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === "\n") return i;
      if (inClass) {
        if (char === "]") inClass = false;
        i += 1;
        continue;
      }
      if (char === "[") {
        inClass = true;
        i += 1;
        continue;
      }
      if (char === "/") {
        i += 1;
        while (i < text.length && /[a-z]/i.test(text[i])) i += 1;
        return i;
      }
      i += 1;
    }
    return i;
  };

  const scanTemplate = (start) => {
    let i = start;
    while (i < text.length) {
      const char = text[i];
      if (char === "\\") {
        i += 2;
        continue;
      }
      if (char === "`") return i + 1;
      if (char === "$" && text[i + 1] === "{") {
        i = scanCode(i + 2, true);
        continue;
      }
      i += 1;
    }
    return i;
  };

  /** 扫代码区；在模板插值里时，遇到同层的 `}` 就交回模板。 */
  const scanCode = (start, inInterpolation) => {
    let i = start;
    let depth = 0;
    let regexAllowed = true;
    while (i < text.length) {
      const char = text[i];
      if (IDENTIFIER_PART.test(char)) {
        let end = i + 1;
        while (end < text.length && IDENTIFIER_PART.test(text[end])) end += 1;
        const word = text.slice(i, end);
        if (IDENTIFIER_START.test(char)) copy(i, end);
        regexAllowed = REGEX_KEYWORDS.has(word);
        i = end;
        continue;
      }
      if (/\s/.test(char)) {
        i += 1;
        continue;
      }
      if (char === "}") {
        if (inInterpolation && depth === 0) return i + 1;
        depth = Math.max(0, depth - 1);
        regexAllowed = true;
        i += 1;
        continue;
      }
      if (char === "{") {
        depth += 1;
        regexAllowed = true;
        i += 1;
        continue;
      }
      if (char === "/" && text[i + 1] === "/") {
        const end = text.indexOf("\n", i);
        const stop = end === -1 ? text.length : end;
        copy(i, stop);
        i = stop;
        continue;
      }
      if (char === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        const stop = end === -1 ? text.length : end + 2;
        copy(i, stop);
        i = stop;
        continue;
      }
      if (char === '"' || char === "'") {
        i = scanQuoted(i);
        regexAllowed = false;
        continue;
      }
      if (char === "`") {
        i = scanTemplate(i + 1);
        regexAllowed = false;
        continue;
      }
      if (char === "/" && regexAllowed) {
        i = scanRegex(i);
        regexAllowed = false;
        continue;
      }
      regexAllowed = !/[).\]]/.test(char);
      i += 1;
    }
    return i;
  };

  scanCode(0, false);
  return out.join("");
}

/**
 * @param {{ terms: Term[], avoid: AvoidWord[] }} glossary
 * @param {string} text
 * @param {"typescript" | "prose"} kind
 * @returns {Violation[]}
 */
export function checkText(glossary, text, kind) {
  const scanned = kind === "typescript" ? scannableTypeScript(text) : text;
  const covered = coverageIndex(
    scanned.length,
    canonicalRanges(glossary.terms, scanned),
  );
  const newlines = newlineOffsets(scanned);
  const found = [];
  for (const { word, canonical, entry } of glossary.avoid) {
    for (const start of matchOffsets(scanned, word)) {
      const end = start + word.length;
      if (covered[start] >= end) continue;
      found.push({
        offset: start,
        line: lineOf(newlines, start),
        word: scanned.slice(start, end),
        canonical,
        entry,
      });
    }
  }
  found.sort((left, right) => left.offset - right.offset);
  return found.map((item) => ({
    line: item.line,
    word: item.word,
    canonical: item.canonical,
    entry: item.entry,
  }));
}

const SKIPPED_PATH_PREFIXES = ["docs/adr"];

/**
 * 相对仓库根的路径是否参与扫描。`docs/adr/` 记录旧决策与更替过程，由人审查，不走术语检查。
 *
 * @param {string} path
 * @returns {boolean}
 */
export function isScannedPath(path) {
  const normalized = path.replace(/\\/g, "/");
  return !SKIPPED_PATH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/**
 * @param {{ terms: Term[], avoid: AvoidWord[] }} glossary
 * @param {ScanFile[]} files
 * @returns {{ scanned: number, violations: FileViolation[] }}
 */
export function checkFiles(glossary, files) {
  const violations = [];
  let scanned = 0;
  for (const { path, text, kind } of files) {
    if (!isScannedPath(path)) continue;
    scanned += 1;
    for (const violation of checkText(glossary, text, kind)) {
      violations.push({ path, ...violation });
    }
  }
  return { scanned, violations };
}
