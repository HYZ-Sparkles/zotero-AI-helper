import createDOMPurify from "dompurify";
import katex from "katex";
import { Marked, type Tokens } from "marked";

export type SanitizeHtml = (html: string) => string;

type PurifyWindow = NonNullable<Parameters<typeof createDOMPurify>[0]>;

interface MathSpan {
  tex: string;
  display: boolean;
}

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const MATH_PLACEHOLDER = /@@zahmath(\d+)@@/g;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** 去掉控制字符与空白，避免用 `java\tscript:` 之类绕过协议判断。 */
function stripControl(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code > 0x20 && code !== 0x7f) {
      out += char;
    }
  }
  return out;
}

/** 放行页内锚点与相对路径，其余只认 http / https / mailto。 */
function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (href.startsWith("#")) {
    return href;
  }
  const probe = stripControl(href).toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(probe);
  if (!scheme) {
    return href;
  }
  return LINK_PROTOCOLS.has(`${scheme[1]}:`) ? href : null;
}

function stashMath(
  spans: MathSpan[],
): (tex: string, display: boolean) => string {
  return (tex, display) => {
    spans.push({ tex: tex.trim(), display });
    return `@@zahmath${spans.length - 1}@@`;
  };
}

function extractMath(source: string): { text: string; spans: MathSpan[] } {
  const spans: MathSpan[] = [];
  const stash = stashMath(spans);
  const text = source
    .replace(/\$\$([\s\S]+?)\$\$/g, (_match, tex: string) => stash(tex, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_match, tex: string) => stash(tex, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_match, tex: string) => stash(tex, false))
    .replace(/\$([^\s$](?:[^$\n]*[^\s$])?)\$/g, (_match, tex: string) =>
      stash(tex, false),
    );
  return { text, spans };
}

function mathHtml(span: MathSpan): string {
  try {
    return katex.renderToString(span.tex, {
      displayMode: span.display,
      throwOnError: false,
      trust: false,
    });
  } catch {
    return `<code class="zah-md-math-fallback">${escapeHtml(span.tex)}</code>`;
  }
}

const marked = new Marked({ gfm: true });

marked.use({
  renderer: {
    html({ text }: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(text);
    },
    image({ text }: Tokens.Image): string {
      return escapeHtml(text);
    },
    link({ href, title, tokens }: Tokens.Link): string {
      const inner = this.parser.parseInline(tokens);
      const target = safeHref(href);
      if (!target) {
        return inner;
      }
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${escapeHtml(target)}"${titleAttr} rel="noreferrer noopener">${inner}</a>`;
    },
  },
});

function wrapScrollableTables(html: string): string {
  return html.replace(
    /<table>[\s\S]*?<\/table>/g,
    (table) => `<div class="zah-md-scroll">${table}</div>`,
  );
}

/**
 * 回答正文渲染：Markdown → HTML →（可选）二次净化 → KaTeX 节点替换。
 * 原始 HTML 只作文字、链接按协议白名单过滤、公式走 `trust: false`，
 * 因此不依赖调用方提供净化器也不会生成可执行内容。
 */
export function renderAnswerHtml(
  text: string,
  sanitize?: SanitizeHtml,
): string {
  const { text: source, spans } = extractMath(String(text ?? ""));
  const parsed = wrapScrollableTables(marked.parse(source) as string);
  const clean = sanitize ? sanitize(parsed) : parsed;
  return clean.replace(MATH_PLACEHOLDER, (_match, index: string) => {
    const span = spans[Number(index)];
    return span ? mathHtml(span) : "";
  });
}

/**
 * 以 Zotero 主窗口为根建 DOMPurify 实例，作为回答 HTML 的第二道净化。
 * Zotero 拿不到可用的 DOM 时返回恒等净化，第一道净化仍然生效。
 */
export function createHtmlSanitizer(win: Window): SanitizeHtml {
  const purify = createDOMPurify(win as unknown as PurifyWindow);
  if (!purify.isSupported) {
    return (html) => html;
  }
  return (html) =>
    String(purify.sanitize(html, { USE_PROFILES: { html: true } }));
}
