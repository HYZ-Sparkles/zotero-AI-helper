import { describe, expect, it } from "vitest";
import { renderAnswerHtml } from "../../src/modules/ui/markdown";
import {
  answerErrorHints,
  followAfterUserScroll,
  PARAMETER_HINT,
  scrollAffordance,
} from "../../src/modules/ui/thread";

describe("回答排版", () => {
  it("段落、强调、列表与标题按阅读排版输出", () => {
    const html = renderAnswerHtml(
      "第一段。\n\n第二段带 **重点**。\n\n- 甲\n- 乙\n\n### 小标题",
    );

    expect(html).toContain("<p>第一段。</p>");
    expect(html).toContain("<strong>重点</strong>");
    expect(html).toContain("<li>甲</li>");
    expect(html).toContain("<li>乙</li>");
    expect(html).toContain("<h3>小标题</h3>");
  });

  it("行内代码、代码块与引用各自成容器", () => {
    const html = renderAnswerHtml(
      "行内 `a^2` 与代码块：\n\n```ts\nconst a = 1;\n```\n\n> 引用一句",
    );

    expect(html).toContain("<code>a^2</code>");
    expect(html).toMatch(/<pre><code class="language-ts">/);
    expect(html).toContain("<blockquote>");
  });

  it("表格包进可横向滚动容器", () => {
    const html = renderAnswerHtml("| 列 | 值 |\n| --- | --- |\n| 甲 | 1 |");

    expect(html).toContain('<div class="zah-md-scroll"><table>');
  });

  it("只放行 http、https、mailto 与页内锚点链接", () => {
    expect(renderAnswerHtml("[文献](https://example.com/a.pdf)")).toContain(
      '<a href="https://example.com/a.pdf"',
    );
    expect(renderAnswerHtml("[写邮件](mailto:a@example.com)")).toContain(
      'href="mailto:a@example.com"',
    );

    const unsafe = renderAnswerHtml("[点我](javascript:alert(1))");
    expect(unsafe).not.toMatch(/href="?\s*javascript:/i);
    expect(unsafe).toContain("点我");
  });

  it("模型输出里的原始 HTML 只作文字，不生成标签", () => {
    const html = renderAnswerHtml(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">',
    );

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it("行间公式与行内公式分别用 KaTeX 渲染", () => {
    const display = renderAnswerHtml("解析式：\n\n$$E = mc^2$$");
    expect(display).toContain('class="katex-display"');

    const inline = renderAnswerHtml("质能方程 $E=mc^2$ 成立。");
    expect(inline).toContain('class="katex"');
    expect(inline).not.toContain("katex-display");
  });

  it("公式里的危险链接不会变成可点链接", () => {
    const html = renderAnswerHtml("$$\\href{javascript:alert(1)}{x}$$");

    expect(html).not.toMatch(/<a[^>]*href="?\s*javascript:/i);
  });

  it("未写完的公式与残缺 markdown 不抛错", () => {
    expect(() => renderAnswerHtml("$$\\frac{1}{")).not.toThrow();
    expect(() => renderAnswerHtml("**未闭合\n\n| 半张 | 表")).not.toThrow();
  });

  it("正文里的美元金额不当成公式", () => {
    expect(renderAnswerHtml("价格 $5 与 $6 之间")).not.toContain("katex");
  });
});

describe("连接断开时页脚的两条提示", () => {
  it("统一给出简短的 temperature 指引与 /retry 提示", () => {
    const hints = answerErrorHints();

    expect(hints.join("｜")).toContain("输入 /retry 可撤回这一轮重发");
    expect(hints).toContain(PARAMETER_HINT);
    expect(PARAMETER_HINT).toBe(
      "该模型可能不接受 temperature，可在模型详情里关闭",
    );
    expect(hints.every((text) => text.length <= 32)).toBe(true);
  });
});

describe("S2-9.5 对话区跟随判定", () => {
  it("距底不到 48px 时继续跟随，且不需要回到最新", () => {
    expect(scrollAffordance(0)).toEqual({
      following: true,
      showBackToLatest: false,
    });
    expect(scrollAffordance(47)).toEqual({
      following: true,
      showBackToLatest: false,
    });
  });

  it("用户上翻超过 48px 后停止跟随并显示回到最新", () => {
    expect(scrollAffordance(48)).toEqual({
      following: false,
      showBackToLatest: true,
    });
    expect(scrollAffordance(900)).toEqual({
      following: false,
      showBackToLatest: true,
    });
  });
});

describe("S2-9.5 用户滚动后的跟随决定", () => {
  it("scrollTop 变小就停止跟随，不看上翻幅度", () => {
    expect(followAfterUserScroll(800, 780, 20)).toBe("stop");
    expect(followAfterUserScroll(800, 700, 100)).toBe("stop");
    expect(followAfterUserScroll(800, 799, 1)).toBe("stop");
  });

  it("往下滚且距底不到阈值时恢复跟随", () => {
    expect(followAfterUserScroll(700, 800, 0)).toBe("follow");
    expect(followAfterUserScroll(700, 770, 30)).toBe("follow");
    expect(followAfterUserScroll(700, 752, 48)).toBe("follow");
  });

  it("往下滚但距底仍超过阈值时保持原状态", () => {
    expect(followAfterUserScroll(700, 720, 49)).toBe("keep");
    expect(followAfterUserScroll(700, 720, 900)).toBe("keep");
  });

  it("没有位移的滚动事件（程序化滚动的重复事件）不改状态", () => {
    expect(followAfterUserScroll(800, 800, 0)).toBe("keep");
    expect(followAfterUserScroll(800, 800, 20)).toBe("keep");
    expect(followAfterUserScroll(800, 800, 900)).toBe("keep");
  });
});
