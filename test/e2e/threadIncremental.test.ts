// e2e S2-1.1c：流式期间结构未变时只重写正文，节点身份、滚动位置与文本选中都保留；
// 结构变化（轮数、状态、材料条、显示思考过程的开关）时仍走全量重建。
// 真慢流那组经 `scripts/e2e.mjs` 的 `/chain/` 路由打真 HTTP，其余用同一套探针按帧喂状态。
import type {
  AnswerStatus,
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
  Turn,
} from "../../src/modules/conversation/schema";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import type {
  Model,
  Profile,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import {
  PROFILES_SCHEMA_VERSION,
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { SidebarState } from "../../src/modules/ui/state";
import { emptyDraft } from "../../src/modules/draft/draft";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import { createThread, FOLLOW_THRESHOLD_PX } from "../../src/modules/ui/thread";
import {
  CHAIN_SLOW_CHUNKS,
  CHAIN_SLOW_MARKER,
} from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { until } from "./harness";
import { createSidebarHost } from "./sidebarHost";
import { ensureStyles, removeProbeStyles } from "./probe";

const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;
const CHAIN_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/chain/v1`;

const STYLE_SHEETS = ["tokens.css", "base.css", "thread.css", "answer.css"];

const profile: Profile = {
  id: "profile-incremental",
  name: "本地假服务",
  baseURL: ANSWER_BASE_URL,
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-incremental",
  modelName: "seam2-echo",
  displayName: "增量更新模型",
  contextWindow: 128000,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";
const SELECTED_PAGES = [3];
const PARAGRAPH =
  "注意力机制把查询与键做加权求和，权重由相似度决定，因此每个位置都能直接读到整句的信息。";

/** 历史轮：把对话区撑到真的溢出，滚动位置才可观测。 */
const HISTORY_ROUNDS = 5;

/** 末轮长回答：正文够长，上翻到正文中段时思考过程条已经滚出视口。 */
const LONG_ANSWER = Array.from({ length: 8 }, () => PARAGRAPH).join("\n\n");

function profilesOf(showReasoning = true): ProfilesDocument {
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [profile],
    models: {
      [profile.id]: [{ ...model, showReasoning }],
    },
  };
}

function questionTurn(
  index: number,
  material: QuestionTurn["material"] = {
    imageHashes: [],
    carryFullText: false,
  },
): QuestionTurn {
  return {
    kind: "question",
    id: `question-${index}`,
    text: `第 ${index} 个问题：这篇文献的结论是什么？`,
    createdAt: 1_700_000_000_000 + index,
    material,
    profileId: profile.id,
    modelId: model.id,
  };
}

function answerTurn(
  index: number,
  overrides: Partial<AnswerTurn> = {},
): AnswerTurn {
  return {
    kind: "answer",
    id: `answer-${index}`,
    content: `${PARAGRAPH}\n\n${PARAGRAPH}`,
    status: "ok",
    ...overrides,
  };
}

/** 思考过程正文逐批增长：每次多一段，行数够多才撑得过 200px 的折叠区。 */
function reasoningText(batch: number): string {
  return Array.from(
    { length: 20 + batch },
    (_, index) =>
      `第 ${index + 1} 段思考：先拆解问题，再给结论（第 ${batch} 批）。`,
  ).join("\n");
}

interface FrameOptions {
  content?: string;
  reasoningBatch?: number;
  status?: AnswerStatus;
  showReasoning?: boolean;
  selection?: boolean;
  historyRounds?: number;
}

/** 一帧状态：历史轮 + 最后一轮提问与其回答（默认流式中）。 */
function frame(options: FrameOptions = {}): SidebarState {
  const rounds = options.historyRounds ?? HISTORY_ROUNDS;
  const turns: Turn[] = [];
  for (let index = 1; index <= rounds; index += 1) {
    turns.push(questionTurn(index), answerTurn(index));
  }
  const last = rounds + 1;
  turns.push(
    questionTurn(last, {
      imageHashes: [],
      carryFullText: false,
      ...(options.selection
        ? { selection: { text: SELECTED_TEXT, pageNumbers: SELECTED_PAGES } }
        : {}),
    }),
  );
  turns.push(
    answerTurn(last, {
      content: options.content ?? "",
      status: options.status ?? "streaming",
      reasoning: reasoningText(options.reasoningBatch ?? 1),
    }),
  );
  return deriveSidebarState({
    conversation: {
      id: "conversation-incremental",
      title: "增量更新",
      titleSource: "temp",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_500,
      carryFullText: false,
      currentProfileId: profile.id,
      modelByProfile: { [profile.id]: model.id },
      turns,
    },
    profiles: profilesOf(options.showReasoning ?? true),
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts: {},
  });
}

interface Probe {
  host: HTMLElement;
  thread: HTMLElement;
  render(state: SidebarState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const host = createSidebarHost(doc, { unstyled: true });
  host.style.cssText =
    "position:fixed;top:0;left:-2000px;width:372px;height:600px;display:flex;flex-direction:column;";
  const wrap = doc.createElement("div");
  wrap.className = "zah-thread-wrap";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  wrap.append(thread);
  host.append(wrap);
  doc.documentElement!.append(host);

  const renderThread = createThread(thread);
  return {
    host,
    thread,
    render(state: SidebarState) {
      renderThread(state);
    },
    remove() {
      host.remove();
    },
  };
}

function answersOf(thread: HTMLElement): HTMLElement[] {
  return Array.from<HTMLElement>(thread.querySelectorAll(".zah-answer"));
}

function lastAnswer(thread: HTMLElement): HTMLElement {
  const answers = answersOf(thread);
  expect(answers.length, "对话区里没有回答块").to.be.above(0);
  return answers[answers.length - 1];
}

function answerBodyOf(answer: Element): HTMLElement {
  const body = answer.querySelector<HTMLElement>(".zah-answer-body");
  expect(body, "回答块里没有正文容器").to.exist;
  return body!;
}

function reasoningBodyOf(thread: HTMLElement): HTMLElement {
  const body = lastAnswer(thread).querySelector<HTMLElement>(
    ".zah-reasoning-body",
  );
  expect(body, "最后一轮没有思考过程正文").to.exist;
  return body!;
}

function distanceToBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

/** 思考过程正文的贴底断言口径：距底 ≤ 1px。 */
function reasoningMeasure(body: HTMLElement): string {
  return `思考过程正文 scrollTop=${Math.round(body.scrollTop)} scrollHeight=${
    body.scrollHeight
  } clientHeight=${body.clientHeight} 距底=${Math.round(
    distanceToBottom(body),
  )}px`;
}

/** 收尾位移的锚点：用户正在读的末轮正文，重建会换节点，量的是它相对视口的屏幕纵坐标。 */
function bodyTopOfLastAnswer(probe: Probe): number {
  return answerBodyOf(lastAnswer(probe.thread)).getBoundingClientRect().top;
}

/** 视口里第一个可见的轮次块：用户正在读它时，收尾不该动它。 */
function firstVisibleTurnTop(thread: HTMLElement): number {
  const block = Array.from<HTMLElement>(
    thread.querySelectorAll("[data-turn-id]"),
  ).find((node) => node.getBoundingClientRect().top >= 0);
  expect(block, "视口里没有可见的轮次块").to.exist;
  return block!.getBoundingClientRect().top;
}

function firstTextNode(root: Node): Text {
  const walker = (root.ownerDocument as Document).createTreeWalker(root, 4);
  const node = walker.nextNode();
  expect(node, "回答正文里没有文本节点").to.exist;
  return node as Text;
}

/** 选中范围是首文本节点（`firstTextNode`）内的字符偏移，探针只在一个文本节点内选。 */
function selectRange(
  win: any,
  body: HTMLElement,
  start: number,
  end: number,
): string {
  const doc = win.document as Document;
  const text = firstTextNode(body);
  const range = doc.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  const selection = win.getSelection() as Selection;
  selection.removeAllRanges();
  selection.addRange(range);
  return selection.toString();
}

describe("S2-1.1c 流式增量更新", function () {
  this.timeout(60000);

  let win: any;
  let doc: Document;

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    doc = win.document as Document;
    await ensureStyles(doc, STYLE_SHEETS);
  });

  after(function () {
    removeProbeStyles(doc);
  });

  /** 探针必须与生产一致：标准模式、base.css 已生效、对话区真的溢出。 */
  function expectScrollableProbe(probe: Probe): void {
    expect(doc.compatMode, `探针文档不是标准模式：${doc.compatMode}`).to.equal(
      "CSS1Compat",
    );
    expect(
      win.getComputedStyle(probe.thread).overflowY,
      "对话区不是纵向滚动容器：base.css 没生效",
    ).to.equal("auto");
    expect(
      probe.thread.scrollHeight,
      `对话区没有溢出，量不到滚动位置：scrollHeight=${probe.thread.scrollHeight} clientHeight=${probe.thread.clientHeight}`,
    ).to.be.above(probe.thread.clientHeight);
  }

  describe("结构未变时只重写内容", function () {
    let probe: Probe;

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    it("思考过程内容增长时思考框与思考正文的节点身份、滚动位置都保留", function () {
      probe.render(frame({ reasoningBatch: 1 }));
      expectScrollableProbe(probe);

      const bar = lastAnswer(probe.thread).querySelector(".zah-reasoning");
      const body = reasoningBodyOf(probe.thread);
      expect(bar, "最后一轮没有思考过程条").to.exist;
      expect(
        body.scrollHeight,
        `思考正文没超过折叠区高度，量不到滚动位置：scrollHeight=${body.scrollHeight} clientHeight=${body.clientHeight}`,
      ).to.be.above(body.clientHeight);
      body.scrollTop = 60;
      expect(
        body.scrollTop,
        `思考正文没滚到 60，量不到保留：max=${body.scrollHeight - body.clientHeight}`,
      ).to.equal(60);
      // 平台为程序化滚动补发的 scroll 事件是异步的，探针同步补一次，让思考过程正文框记下「已离开底部」。
      body.dispatchEvent(new win.Event("scroll"));

      probe.render(frame({ reasoningBatch: 4 }));

      expect(
        lastAnswer(probe.thread).querySelector(".zah-reasoning"),
        "思考框被换成了新节点",
      ).to.equal(bar);
      expect(reasoningBodyOf(probe.thread), "思考正文被换成了新节点").to.equal(
        body,
      );
      expect(body.textContent, "思考正文没有更新到最新片段").to.equal(
        reasoningText(4),
      );
      expect(body.scrollTop, "思考正文的滚动位置被重置了").to.equal(60);
    });

    it("流式期间在回答正文里选中文字，后续片段到达后选区仍覆盖同一段文字", function () {
      probe.render(frame({ content: "第一句话。第二句话。" }));

      const body = answerBodyOf(lastAnswer(probe.thread));
      expect(selectRange(win, body, 0, 5), "探针没选中目标文字").to.equal(
        "第一句话。",
      );

      probe.render(frame({ content: "第一句话。第二句话。第三句话。" }));

      expect(
        answerBodyOf(lastAnswer(probe.thread)),
        "正文容器被换掉了",
      ).to.equal(body);
      expect(body.textContent, "正文没有更新到最新片段").to.contain(
        "第三句话。",
      );
      expect(
        (win.getSelection() as Selection).toString(),
        "后续片段到达后选中的文字丢了",
      ).to.equal("第一句话。");
    });

    it("后续片段把 Markdown 标记闭合成对后，选区仍覆盖同一段文字", function () {
      probe.render(frame({ content: "**强调" }));
      const body = answerBodyOf(lastAnswer(probe.thread));
      expect(
        firstTextNode(body).data,
        "首帧没把未闭合的标记当原文留在正文里",
      ).to.equal("**强调");
      expect(selectRange(win, body, 2, 4), "探针没选中目标文字").to.equal(
        "强调",
      );

      probe.render(frame({ content: "**强调**之后的正文" }));

      expect(
        answerBodyOf(lastAnswer(probe.thread)),
        "正文容器被换掉了",
      ).to.equal(body);
      expect(
        body.textContent?.trim(),
        "标记闭合成对后渲染文本没有变短，这条用例量不到漂移",
      ).to.equal("强调之后的正文");
      expect(
        (win.getSelection() as Selection).toString(),
        "标记闭合成对后选区漂移到了别的文字上",
      ).to.equal("强调");
    });

    it("增量更新后流式光标仍在正文末尾", function () {
      probe.render(frame({ content: "半截回答" }));
      const caret = lastAnswer(probe.thread).querySelector(".zah-stream-caret");
      expect(caret, "流式中没有流式光标").to.exist;

      probe.render(frame({ content: "半截回答又长了一截" }));

      const body = answerBodyOf(lastAnswer(probe.thread));
      const after = body.querySelector(".zah-stream-caret");
      expect(after, "增量更新把流式光标丢了").to.exist;
      expect(after!.parentElement, "流式光标跑出了正文容器").to.equal(body);
      expect(body.lastElementChild, "流式光标不在正文末尾").to.equal(after);
      expect(body.textContent, "正文没有更新到最新片段").to.contain(
        "又长了一截",
      );
    });

    it("跟随状态下增量更新后仍停在最新内容", function () {
      probe.render(frame({ content: PARAGRAPH }));
      expectScrollableProbe(probe);
      expect(
        distanceToBottom(probe.thread),
        `首帧没有贴到底部：距底 ${distanceToBottom(probe.thread)}px`,
      ).to.be.below(2);
      const scrolledTo = probe.thread.scrollTop;

      probe.render(frame({ content: `${PARAGRAPH}\n\n${PARAGRAPH}` }));

      expect(
        probe.thread.scrollTop,
        "增量更新后没有跟着新内容往下走",
      ).to.be.above(scrolledTo);
      expect(
        distanceToBottom(probe.thread),
        `增量更新后不再贴底：距底 ${distanceToBottom(probe.thread)}px`,
      ).to.be.below(2);
    });

    it("用户上翻后增量更新不再自动吸底", function () {
      probe.render(frame({ content: PARAGRAPH }));
      expectScrollableProbe(probe);

      probe.thread.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true }),
      );
      probe.thread.scrollTop = 0;
      probe.thread.dispatchEvent(new win.Event("scroll"));
      const backToLatest = probe.thread.parentElement?.querySelector(
        ".zah-back-to-latest",
      ) as HTMLElement | null;
      expect(backToLatest, "回到最新按钮缺失").to.exist;
      expect(backToLatest!.hidden, "上翻后没有露出回到最新").to.equal(false);

      probe.render(frame({ content: `${PARAGRAPH}\n\n${PARAGRAPH}` }));

      expect(probe.thread.scrollTop, "增量更新把用户的位置拉走了").to.equal(0);
      expect(backToLatest!.hidden, "增量更新后回到最新按钮被藏掉了").to.equal(
        false,
      );
    });
  });

  describe("思考过程条跟随最新", function () {
    let probe: Probe;

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    it("思考过程内容超过折叠区后贴底，继续增长仍在底", function () {
      probe.render(frame({ reasoningBatch: 1 }));
      const body = reasoningBodyOf(probe.thread);
      expect(
        body.scrollHeight,
        `思考正文没超过折叠区高度，量不到跟随：scrollHeight=${body.scrollHeight} clientHeight=${body.clientHeight}`,
      ).to.be.above(body.clientHeight + FOLLOW_THRESHOLD_PX);
      expect(
        distanceToBottom(body),
        `首帧没有贴底：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
      const firstScrollTop = body.scrollTop;

      probe.render(frame({ reasoningBatch: 4 }));

      expect(body.textContent, "思考正文没有更新到最新片段").to.equal(
        reasoningText(4),
      );
      expect(
        body.scrollTop,
        `内容增长后没有跟着往下走：${reasoningMeasure(body)}`,
      ).to.be.above(firstScrollTop);
      expect(
        distanceToBottom(body),
        `内容增长后不再贴底：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
    });

    it("用户上翻后不再跟随，滚回底部后恢复", function () {
      probe.render(frame({ reasoningBatch: 1 }));
      const body = reasoningBodyOf(probe.thread);
      expect(
        body.scrollHeight,
        `思考正文没超过折叠区高度，量不到跟随：scrollHeight=${body.scrollHeight} clientHeight=${body.clientHeight}`,
      ).to.be.above(body.clientHeight + FOLLOW_THRESHOLD_PX);

      // 探针挂在视口外（left:-2000px），可信滚轮打不到它；上翻用滚轮事件加真 scroll 事件表达。
      body.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -240 }),
      );
      body.scrollTop = 0;
      body.dispatchEvent(new win.Event("scroll"));
      expect(
        distanceToBottom(body),
        `上翻后距底不足阈值，量不到「已离开底部」：${reasoningMeasure(body)}`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);

      probe.render(frame({ reasoningBatch: 4 }));

      expect(body.textContent, "思考正文没有更新到最新片段").to.equal(
        reasoningText(4),
      );
      expect(
        body.scrollTop,
        `用户上翻后新片段把思考框拽走了：${reasoningMeasure(body)}`,
      ).to.equal(0);

      body.scrollTop = body.scrollHeight;
      body.dispatchEvent(new win.Event("scroll"));
      expect(
        distanceToBottom(body),
        `滚回底部后没有恢复跟随：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);

      probe.render(frame({ reasoningBatch: 6 }));

      expect(
        distanceToBottom(body),
        `滚回底部后新片段不再跟随：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
    });
  });

  describe("思考过程被读时对话区停止跟随", function () {
    let probe: Probe;

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    function backToLatestOf(): HTMLElement {
      const button = probe.thread.parentElement?.querySelector(
        ".zah-back-to-latest",
      ) as HTMLElement | null;
      expect(button, "回到最新按钮缺失").to.exist;
      return button!;
    }

    function expectReasoningScrollable(body: HTMLElement): void {
      expect(
        body.scrollHeight,
        `思考正文没超过折叠区高度，量不到滚动位置：scrollHeight=${body.scrollHeight} clientHeight=${body.clientHeight}`,
      ).to.be.above(body.clientHeight + FOLLOW_THRESHOLD_PX);
    }

    /** 探针挂在视口外（left:-2000px），可信滚轮打不到它；上翻用滚轮事件加真 scroll 事件表达。 */
    function leaveReasoning(body: HTMLElement): void {
      body.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -240 }),
      );
      body.scrollTop = 0;
      body.dispatchEvent(new win.Event("scroll"));
      expect(
        distanceToBottom(body),
        `上翻后距底不足阈值，量不到「已离开底部」：${reasoningMeasure(body)}`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);
    }

    function returnReasoningToBottom(body: HTMLElement): void {
      body.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: 240 }),
      );
      body.scrollTop = body.scrollHeight;
      body.dispatchEvent(new win.Event("scroll"));
    }

    it("思考过程上翻后正文片段到达不再把对话区拽走", function () {
      probe.render(frame({ content: PARAGRAPH, reasoningBatch: 1 }));
      expectScrollableProbe(probe);
      const body = reasoningBodyOf(probe.thread);
      expectReasoningScrollable(body);
      expect(
        distanceToBottom(probe.thread),
        `首帧没有贴底：距底 ${distanceToBottom(probe.thread)}px`,
      ).to.be.at.most(1);
      const backToLatest = backToLatestOf();
      expect(backToLatest.hidden, "还没上翻思考过程就露出了回到最新").to.equal(
        true,
      );

      leaveReasoning(body);
      expect(backToLatest.hidden, "思考过程上翻后没有露出回到最新").to.equal(
        false,
      );
      const threadScrollTop = probe.thread.scrollTop;
      const reasoningScrollTop = body.scrollTop;

      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 4,
        }),
      );

      const measured = `对话区 scrollTop ${threadScrollTop} → ${
        probe.thread.scrollTop
      }，思考框 scrollTop ${reasoningScrollTop} → ${body.scrollTop}`;
      expect(
        Math.abs(probe.thread.scrollTop - threadScrollTop),
        `正文片段到达把对话区拽走了：${measured}`,
      ).to.be.at.most(0.5);
      expect(
        body.scrollTop,
        `正文片段到达把思考框拽走了：${measured}`,
      ).to.equal(reasoningScrollTop);
      expect(backToLatest.hidden, "正文片段到达后回到最新被藏掉了").to.equal(
        false,
      );
    });

    it("思考过程滚回底部后恢复跟随，正文片段到达仍贴底", function () {
      probe.render(frame({ content: PARAGRAPH, reasoningBatch: 1 }));
      expectScrollableProbe(probe);
      const body = reasoningBodyOf(probe.thread);
      expectReasoningScrollable(body);

      leaveReasoning(body);
      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 4,
        }),
      );
      expect(
        distanceToBottom(probe.thread),
        `上翻后正文片段到达仍贴底，量不到停跟：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);

      returnReasoningToBottom(body);
      expect(
        distanceToBottom(probe.thread),
        `思考过程滚回底部后对话区没有立即贴底：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.most(1);
      expect(backToLatestOf().hidden, "滚回底部后回到最新还露着").to.equal(
        true,
      );

      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 6,
        }),
      );

      expect(
        distanceToBottom(probe.thread),
        `滚回底部后新片段不再跟随：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.most(1);
      expect(
        distanceToBottom(body),
        `滚回底部后思考框不再跟随：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
    });

    it("点回到最新后对话区回底，思考过程重新贴底跟最新", async function () {
      probe.render(frame({ content: PARAGRAPH, reasoningBatch: 1 }));
      expectScrollableProbe(probe);
      const body = reasoningBodyOf(probe.thread);
      expectReasoningScrollable(body);

      leaveReasoning(body);
      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 4,
        }),
      );
      expect(
        distanceToBottom(probe.thread),
        `上翻后正文片段到达仍贴底，量不到停跟：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);
      const backToLatest = backToLatestOf();
      expect(backToLatest.hidden, "思考过程上翻后没有露出回到最新").to.equal(
        false,
      );

      // 平滑滚动的帧序列本地与 CI 不一致，这里只把目标位置变成可同步量到的 auto。
      const scrollTo = probe.thread.scrollTo.bind(probe.thread);
      (probe.thread as any).scrollTo = (options: any) =>
        scrollTo({ ...options, behavior: "auto" });
      backToLatest.click();
      await until(
        () => distanceToBottom(probe.thread) <= 1,
        "点回到最新后对话区没有回到底部",
        { timeoutMs: 3000 },
      );

      expect(
        distanceToBottom(body),
        `点回到最新后思考框没有贴底：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
      expect(backToLatest.hidden, "点回到最新后按钮还露着").to.equal(true);

      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 6,
        }),
      );

      expect(
        distanceToBottom(probe.thread),
        `点回到最新后新片段不再跟随：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.most(1);
      expect(
        distanceToBottom(body),
        `点回到最新后思考框不再跟随：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
    });

    it("没上翻思考过程时正文片段到达仍贴底", function () {
      probe.render(frame({ content: PARAGRAPH, reasoningBatch: 1 }));
      expectScrollableProbe(probe);
      const body = reasoningBodyOf(probe.thread);
      expectReasoningScrollable(body);

      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 4,
        }),
      );

      expect(
        distanceToBottom(probe.thread),
        `没上翻时新片段不再吸底：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.most(1);
      expect(
        distanceToBottom(body),
        `没上翻时思考框不再贴底：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
      expect(backToLatestOf().hidden, "贴底时露出了回到最新").to.equal(true);
    });

    it("全量重建后仍在读思考过程，下一片段不拽走对话区", function () {
      probe.render(frame({ content: PARAGRAPH, reasoningBatch: 1 }));
      expectScrollableProbe(probe);
      const body = reasoningBodyOf(probe.thread);
      expectReasoningScrollable(body);

      leaveReasoning(body);

      // 材料条出现改结构签名而轮数不变：全量重建换掉思考过程正文的节点。
      probe.render(
        frame({ content: PARAGRAPH, reasoningBatch: 4, selection: true }),
      );

      const rebuilt = reasoningBodyOf(probe.thread);
      expect(rebuilt, "材料条出现后思考过程正文没有换节点").to.not.equal(body);
      expect(
        distanceToBottom(rebuilt),
        `全量重建把用户正读的思考框拽回了底部：${reasoningMeasure(rebuilt)}`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);
      const backToLatest = backToLatestOf();
      expect(backToLatest.hidden, "重建后回到最新被藏掉了").to.equal(false);
      const threadScrollTop = probe.thread.scrollTop;

      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 6,
          selection: true,
        }),
      );

      expect(
        Math.abs(probe.thread.scrollTop - threadScrollTop),
        `重建后新片段把对话区拽走了：scrollTop ${threadScrollTop} → ${probe.thread.scrollTop}`,
      ).to.be.at.most(0.5);
      expect(
        distanceToBottom(probe.thread),
        `重建后新片段把对话区拽到底：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);
      expect(
        distanceToBottom(rebuilt),
        `重建后新片段把思考框拽回了底部：${reasoningMeasure(rebuilt)}`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);
    });
  });

  // 小幅上翻（不到 FOLLOW_THRESHOLD_PX）也要停跟：停止看方向，恢复才看距离。
  describe("小幅上翻也停止跟随", function () {
    let probe: Probe;

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    function backToLatestOf(): HTMLElement {
      const button = probe.thread.parentElement?.querySelector(
        ".zah-back-to-latest",
      ) as HTMLElement | null;
      expect(button, "回到最新按钮缺失").to.exist;
      return button!;
    }

    /**
     * 探针挂在视口外（left:-2000px），可信滚轮打不到它；上翻用滚轮事件加真 scroll 事件表达，
     * 手势标记与 scrollTop 变小都和真滚轮一致。
     */
    function scrollUpBy(element: HTMLElement, pixels: number): void {
      element.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -pixels }),
      );
      element.scrollTop -= pixels;
      element.dispatchEvent(new win.Event("scroll"));
    }

    it("对话区小幅上翻 20px 后片段到达不吸回，露出回到最新", function () {
      probe.render(frame({ content: PARAGRAPH }));
      expectScrollableProbe(probe);
      expect(
        distanceToBottom(probe.thread),
        `首帧没有贴底：距底 ${distanceToBottom(probe.thread)}px`,
      ).to.be.at.most(1);
      const backToLatest = backToLatestOf();
      expect(backToLatest.hidden, "还没上翻就露出了回到最新").to.equal(true);

      const beforeTop = probe.thread.scrollTop;
      scrollUpBy(probe.thread, 20);
      const upTop = probe.thread.scrollTop;
      expect(beforeTop - upTop, "探针没有真的上翻 20px").to.be.closeTo(20, 0.5);
      expect(
        distanceToBottom(probe.thread),
        `上翻后距底不在阈值以内，量不到小幅上翻：距底 ${distanceToBottom(
          probe.thread,
        )}px`,
      ).to.be.within(19.5, 20.5);
      expect(
        backToLatest.hidden,
        "小幅上翻后没有露出回到最新，仍在跟随：下一片段会把 20px 的上翻吸回底部",
      ).to.equal(false);

      probe.render(frame({ content: `${PARAGRAPH}\n\n${PARAGRAPH}` }));

      const measured = `上翻 20px 后片段到达：scrollTop ${upTop} → ${
        probe.thread.scrollTop
      }，距底 ${Math.round(distanceToBottom(probe.thread))}px`;
      expect(
        Math.abs(probe.thread.scrollTop - upTop),
        `小幅上翻被吸回了底部：${measured}`,
      ).to.be.at.most(0.5);
      expect(
        backToLatest.hidden,
        `片段到达后回到最新被藏掉了：${measured}`,
      ).to.equal(false);
    });

    it("思考过程框小幅上翻 20px 后片段到达，思考框与对话区都不动", function () {
      probe.render(frame({ content: PARAGRAPH, reasoningBatch: 1 }));
      expectScrollableProbe(probe);
      const body = reasoningBodyOf(probe.thread);
      expect(
        body.scrollHeight,
        `思考正文没超过折叠区高度，量不到滚动位置：${reasoningMeasure(body)}`,
      ).to.be.above(body.clientHeight + FOLLOW_THRESHOLD_PX);
      expect(
        distanceToBottom(body),
        `首帧思考框没有贴底：${reasoningMeasure(body)}`,
      ).to.be.at.most(1);
      const threadTop = probe.thread.scrollTop;
      const reasoningTop = body.scrollTop;
      const backToLatest = backToLatestOf();
      expect(backToLatest.hidden, "还没上翻就露出了回到最新").to.equal(true);

      scrollUpBy(body, 20);
      const upTop = body.scrollTop;
      expect(reasoningTop - upTop, "探针没有真的上翻 20px").to.be.closeTo(
        20,
        0.5,
      );
      expect(
        distanceToBottom(body),
        `上翻后距底不在阈值以内，量不到小幅上翻：${reasoningMeasure(body)}`,
      ).to.be.within(19.5, 20.5);
      expect(
        backToLatest.hidden,
        "小幅上翻思考框后没有露出回到最新，仍在跟随：下一片段会把 20px 的上翻吸回底部",
      ).to.equal(false);

      probe.render(
        frame({
          content: `${PARAGRAPH}\n\n${PARAGRAPH}\n\n${PARAGRAPH}`,
          reasoningBatch: 4,
        }),
      );

      const measured = `思考框上翻 20px 后片段到达：思考框 ${upTop} → ${
        body.scrollTop
      }，对话区 ${threadTop} → ${probe.thread.scrollTop}`;
      expect(body.scrollTop, `小幅上翻的思考框被拽走了：${measured}`).to.equal(
        upTop,
      );
      expect(
        Math.abs(probe.thread.scrollTop - threadTop),
        `思考框小幅上翻后正文片段把对话区拽走了：${measured}`,
      ).to.be.at.most(0.5);
      expect(
        backToLatest.hidden,
        `片段到达后回到最新被藏掉了：${measured}`,
      ).to.equal(false);
    });

    it("滚回距底 48px 以内后恢复跟随，下一片段贴底", function () {
      probe.render(frame({ content: LONG_ANSWER }));
      expectScrollableProbe(probe);
      const backToLatest = backToLatestOf();

      scrollUpBy(probe.thread, 200);
      expect(
        distanceToBottom(probe.thread),
        `上翻 200px 后距底不足阈值，量不到停跟：距底 ${distanceToBottom(
          probe.thread,
        )}px`,
      ).to.be.above(FOLLOW_THRESHOLD_PX);
      expect(backToLatest.hidden, "上翻 200px 后没有露出回到最新").to.equal(
        false,
      );

      const maxTop = probe.thread.scrollHeight - probe.thread.clientHeight;
      probe.thread.scrollTop = maxTop - 30;
      probe.thread.dispatchEvent(new win.Event("scroll"));
      expect(
        distanceToBottom(probe.thread),
        `探针没有滚回距底 30px：距底 ${distanceToBottom(probe.thread)}px`,
      ).to.be.closeTo(30, 0.5);
      expect(
        backToLatest.hidden,
        "滚回距底 30px 后回到最新还露着，没恢复跟随",
      ).to.equal(true);

      probe.render(frame({ content: `${LONG_ANSWER}\n\n${PARAGRAPH}` }));

      expect(
        distanceToBottom(probe.thread),
        `滚回阈值以内后新片段不再贴底：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.most(1);
    });
  });

  describe("结构变化时全量重建", function () {
    let probe: Probe;

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    it("轮数变化时重建出新的一轮", function () {
      probe.render(frame({ status: "ok", content: PARAGRAPH }));
      const before = lastAnswer(probe.thread);
      expect(answersOf(probe.thread), "首帧回答数不对").to.have.length(
        HISTORY_ROUNDS + 1,
      );

      probe.render(
        frame({
          status: "ok",
          content: PARAGRAPH,
          historyRounds: HISTORY_ROUNDS + 1,
        }),
      );

      expect(answersOf(probe.thread), "轮数变化后没有重建").to.have.length(
        HISTORY_ROUNDS + 2,
      );
      expect(lastAnswer(probe.thread), "轮数变化后末轮节点没换").to.not.equal(
        before,
      );
      expect(
        answerBodyOf(lastAnswer(probe.thread)).textContent,
        "重建后末轮正文不对",
      ).to.contain(PARAGRAPH);
    });

    it("流式变为完成时重建：光标撤掉、思考过程按完成态收起", function () {
      probe.render(frame({ content: "半截回答" }));
      const before = lastAnswer(probe.thread);
      expect(before.querySelector(".zah-stream-caret"), "流式中没有流式光标").to
        .exist;

      probe.render(frame({ status: "ok", content: "完整回答" }));

      const answer = lastAnswer(probe.thread);
      expect(answer, "流式变为完成后没有重建").to.not.equal(before);
      expect(
        answer.querySelector(".zah-stream-caret"),
        "完成的一轮仍留着流式光标",
      ).to.equal(null);
      const label = answer.querySelector(".zah-reasoning-label");
      expect(label?.textContent, "完成后的思考过程标签不对").to.equal(
        "思考过程",
      );
      expect(
        label?.getAttribute("aria-expanded"),
        "完成后的思考过程没有收起",
      ).to.equal("false");
      expect(answerBodyOf(answer).textContent, "重建后正文不对").to.contain(
        "完整回答",
      );
    });

    it("非跟随状态下收尾重建后视图停在原来读的位置", function () {
      probe.render(frame({ content: LONG_ANSWER }));
      expectScrollableProbe(probe);

      probe.thread.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -240 }),
      );
      probe.thread.scrollTop =
        probe.thread.scrollHeight - probe.thread.clientHeight - 300;
      probe.thread.dispatchEvent(new win.Event("scroll"));
      const backToLatest = probe.thread.parentElement?.querySelector(
        ".zah-back-to-latest",
      ) as HTMLElement | null;
      expect(backToLatest, "回到最新按钮缺失").to.exist;
      expect(backToLatest!.hidden, "上翻后没有露出回到最新").to.equal(false);
      expect(
        distanceToBottom(probe.thread),
        `上翻后距底不足阈值，量不到非跟随：距底 ${distanceToBottom(
          probe.thread,
        )}px`,
      ).to.be.at.least(FOLLOW_THRESHOLD_PX);

      const scrollTopBefore = probe.thread.scrollTop;
      const topBefore = bodyTopOfLastAnswer(probe);
      expect(
        topBefore,
        `末轮正文不在视口里，量不到收尾位移：top=${topBefore} clientHeight=${probe.thread.clientHeight}`,
      ).to.be.within(0, probe.thread.clientHeight);

      probe.render(frame({ content: LONG_ANSWER, status: "ok" }));

      const measured = `末轮正文 top ${topBefore} → ${bodyTopOfLastAnswer(
        probe,
      )}，scrollTop ${scrollTopBefore} → ${probe.thread.scrollTop}，距底 ${Math.round(
        distanceToBottom(probe.thread),
      )}px`;
      expect(
        Math.abs(bodyTopOfLastAnswer(probe) - topBefore),
        `收尾重建把用户读的正文拽走了：${measured}`,
      ).to.be.at.most(0.5);
      expect(
        probe.thread.scrollTop,
        `收尾重建没有按正文位移补偿滚动：${measured}`,
      ).to.be.below(scrollTopBefore);
      expect(
        distanceToBottom(probe.thread),
        `收尾后被拽到底：${measured}`,
      ).to.be.above(FOLLOW_THRESHOLD_PX);
      expect(backToLatest!.hidden, "收尾后回到最新被藏掉了").to.equal(false);
    });

    it("末轮正文不在视口时收尾重建保持数值位置，正在读的轮次不动", function () {
      probe.render(frame({ content: LONG_ANSWER }));
      expectScrollableProbe(probe);

      probe.thread.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -240 }),
      );
      probe.thread.scrollTop = 300;
      probe.thread.dispatchEvent(new win.Event("scroll"));
      expect(
        probe.thread.scrollTop,
        `对话区没滚到 300，量不到收尾前后的数值位置：max=${
          probe.thread.scrollHeight - probe.thread.clientHeight
        }`,
      ).to.equal(300);
      const backToLatest = probe.thread.parentElement?.querySelector(
        ".zah-back-to-latest",
      ) as HTMLElement | null;
      expect(backToLatest, "回到最新按钮缺失").to.exist;
      expect(backToLatest!.hidden, "上翻后没有露出回到最新").to.equal(false);
      expect(
        bodyTopOfLastAnswer(probe),
        `末轮正文还在视口里，量不到「在读更早的轮次」：top=${bodyTopOfLastAnswer(
          probe,
        )} clientHeight=${probe.thread.clientHeight}`,
      ).to.be.at.least(probe.thread.clientHeight);

      const scrollTopBefore = probe.thread.scrollTop;
      const topBefore = firstVisibleTurnTop(probe.thread);

      probe.render(frame({ content: LONG_ANSWER, status: "ok" }));

      const measured = `可见轮次块 top ${topBefore} → ${firstVisibleTurnTop(
        probe.thread,
      )}，scrollTop ${scrollTopBefore} → ${probe.thread.scrollTop}`;
      expect(
        probe.thread.scrollTop,
        `收尾重建把数值位置改了：${measured}`,
      ).to.equal(scrollTopBefore);
      expect(
        Math.abs(firstVisibleTurnTop(probe.thread) - topBefore),
        `收尾重建把用户读的内容拽走了：${measured}`,
      ).to.be.at.most(0.5);
    });

    it("跟随状态下收尾重建后仍停在底部", function () {
      probe.render(frame({ content: PARAGRAPH }));
      expectScrollableProbe(probe);
      expect(
        distanceToBottom(probe.thread),
        `首帧没有贴底：距底 ${distanceToBottom(probe.thread)}px`,
      ).to.be.at.most(1);

      probe.render(frame({ content: PARAGRAPH, status: "ok" }));

      expectScrollableProbe(probe);
      expect(
        distanceToBottom(probe.thread),
        `收尾重建后不再贴底：距底 ${Math.round(
          distanceToBottom(probe.thread),
        )}px`,
      ).to.be.at.most(1);
    });

    it("流式变为已停止时重建：出现页脚、思考过程标为已停止", function () {
      probe.render(frame({ content: "半截回答" }));
      const before = lastAnswer(probe.thread);

      probe.render(frame({ status: "stopped", content: "半截回答" }));

      const answer = lastAnswer(probe.thread);
      expect(answer, "流式变为已停止后没有重建").to.not.equal(before);
      const footer = answer.querySelector(".zah-stopped");
      expect(footer, "已停止的一轮没有页脚").to.exist;
      expect(footer!.textContent, "用户停止的页脚文案不对").to.equal("已停止");
      expect(
        answer.querySelector(".zah-stream-caret"),
        "已停止的一轮仍留着流式光标",
      ).to.equal(null);
      expect(
        answer.querySelector(".zah-reasoning-label")?.textContent,
        "已停止的思考过程标签不对",
      ).to.equal("思考过程 · 已停止");
    });

    it("材料条出现时重建，并把材料条排在思考过程条之前", function () {
      probe.render(frame({ content: "半截回答" }));
      const before = lastAnswer(probe.thread);
      expect(
        before.querySelector(".zah-materials"),
        "没带选中文字的轮次出现了材料条",
      ).to.equal(null);

      probe.render(frame({ content: "半截回答", selection: true }));

      const answer = lastAnswer(probe.thread);
      expect(answer, "材料条出现后没有重建").to.not.equal(before);
      expect(
        Array.from(answer.children).map((child) => child.className),
        "材料条没有排在思考过程条与正文之前",
      ).to.deep.equal([
        "zah-materials",
        "zah-reasoning zah-reasoning-live",
        "zah-answer-body",
      ]);
      expect(
        answer.querySelector(".zah-materials-toggle")?.textContent,
        "材料条文案不对",
      ).to.equal("选中文字 · 第 3 页");
    });

    it("显示思考过程的开关变化时重建，思考过程条随之消失", function () {
      probe.render(frame({ content: "半截回答" }));
      const before = lastAnswer(probe.thread);
      expect(before.querySelector(".zah-reasoning"), "首帧没有思考过程条").to
        .exist;

      probe.render(frame({ content: "半截回答", showReasoning: false }));

      const answer = lastAnswer(probe.thread);
      expect(answer, "开关变化后没有重建").to.not.equal(before);
      expect(
        answer.querySelector(".zah-reasoning"),
        "关闭显示思考过程后仍渲染思考过程条",
      ).to.equal(null);
    });
  });

  describe("真慢流里的一轮", function () {
    this.timeout(60000);

    let key = "";
    let body: HTMLElement | null = null;
    let handle: SidebarHandle | null = null;
    let original: ProfilesDocument;
    let originalLastProfileId = "";
    let chainProfile: Profile;
    let chainModel: Model;
    let hadAddonGlobal = false;

    function mountBody(): HTMLElement {
      const host = createSidebarHost(doc);
      const wrap = doc.createElement("div");
      wrap.className = "zah-thread-wrap";
      const thread = doc.createElement("div");
      thread.className = "zah-thread";
      thread.setAttribute("data-zah", "thread");
      wrap.append(thread);
      const composer = doc.createElement("div");
      composer.className = "zah-composer";
      composer.setAttribute("data-zah", "composer");
      host.append(wrap, composer);
      doc.documentElement!.append(host);
      return host;
    }

    /** 历史轮先落盘：真侧边栏读回后对话区溢出，滚动位置才可观测。 */
    function seedConversation(): Conversation {
      const turns: Turn[] = [];
      for (let index = 1; index <= HISTORY_ROUNDS; index += 1) {
        turns.push(
          {
            ...questionTurn(index),
            profileId: chainProfile.id,
            modelId: chainModel.id,
          },
          answerTurn(index),
        );
      }
      return {
        id: "conversation-slow-stream",
        title: "慢流",
        titleSource: "temp",
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_500,
        carryFullText: false,
        currentProfileId: chainProfile.id,
        modelByProfile: { [chainProfile.id]: chainModel.id },
        turns,
      };
    }

    function documentOf(conversation: Conversation): ConversationDocument {
      return {
        schemaVersion: CONVERSATION_SCHEMA_VERSION,
        libraryID: 1,
        activeConversationId: conversation.id,
        conversations: [conversation],
      };
    }

    function sendQuestion(text: string): void {
      const textarea =
        body!.querySelector<HTMLTextAreaElement>(".zah-textarea");
      expect(textarea, "输入区缺少 textarea").to.exist;
      textarea!.value = text;
      textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
      const send = body!.querySelector<HTMLButtonElement>(".zah-send");
      expect(send, "输入区缺少发送按钮").to.exist;
      send!.click();
    }

    function lastBody(): HTMLElement {
      const bodies = Array.from<HTMLElement>(
        body!.querySelectorAll(".zah-answer-body"),
      );
      expect(bodies.length, "对话区里没有回答正文").to.be.above(0);
      return bodies[bodies.length - 1];
    }

    before(async function () {
      const instance = (Zotero as any).ZoteroAIHelper;
      expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
      hadAddonGlobal = Object.prototype.hasOwnProperty.call(
        globalThis,
        "addon",
      );
      if (!hadAddonGlobal) {
        Object.defineProperty(globalThis, "addon", {
          value: instance,
          configurable: true,
          writable: true,
        });
      }
      original = await readProfiles();
      originalLastProfileId = readLastProfileId();

      chainProfile = createProfile({
        name: "e2e 慢流",
        baseURL: CHAIN_BASE_URL,
        keyCipher: "oskv1:incremental-slow",
      });
      chainModel = createModel({
        modelName: "seam2-echo",
        displayName: "e2e 慢流",
      });
      let document = upsertProfile(emptyProfilesDocument(), chainProfile);
      document = upsertModel(document, chainProfile.id, chainModel);
      document = setDefaultModel(document, chainProfile.id, chainModel.id);
      await writeProfiles(document);
      writeLastProfileId(chainProfile.id);
    });

    after(async function () {
      await writeProfiles(original);
      writeLastProfileId(originalLastProfileId);
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    });

    afterEach(async function () {
      handle?.dispose();
      handle = null;
      body?.remove();
      body = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
    });

    it("慢流片段到达时正文容器不换，选中的文字与跟随位置都保留", async function () {
      key = `ZAHINCR${Date.now().toString(36).toUpperCase()}`;
      await writeConversationDocument(key, documentOf(seedConversation()));
      body = mountBody();
      handle = await mountSidebar({
        body,
        attachmentKey: key,
        libraryID: 1,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });

      const thread = body.querySelector<HTMLElement>(".zah-thread");
      expect(thread, "侧边栏缺少对话区容器").to.exist;
      const scrollable = thread as HTMLElement;
      expect(
        win.getComputedStyle(scrollable).overflowY,
        "对话区不是纵向滚动容器：产品样式表没生效",
      ).to.equal("auto");
      expect(
        scrollable.scrollHeight,
        `历史轮没有把对话区撑到溢出，量不到滚动位置：scrollHeight=${scrollable.scrollHeight} clientHeight=${scrollable.clientHeight}`,
      ).to.be.above(scrollable.clientHeight);

      sendQuestion(`${CHAIN_SLOW_MARKER}请分块回答`);

      const first = CHAIN_SLOW_CHUNKS[0];
      const second = CHAIN_SLOW_CHUNKS[1];
      await until(
        () => (lastBody().textContent ?? "").includes(first),
        "慢流第一块没有上屏",
        { timeoutMs: 15000 },
      );
      expect(
        scrollable.scrollHeight,
        "流式中的一轮没有撑出滚动，量不到跟随",
      ).to.be.above(scrollable.clientHeight);
      expect(
        distanceToBottom(scrollable),
        `流式中没有贴底：距底 ${distanceToBottom(scrollable)}px`,
      ).to.be.below(2);

      const streamingBody = lastBody();
      const caret = streamingBody.querySelector(".zah-stream-caret");
      expect(caret, "流式中没有流式光标").to.exist;
      expect(
        selectRange(win, streamingBody, 0, first.length),
        "探针没选中慢流的第一块",
      ).to.equal(first);

      await until(
        () => (lastBody().textContent ?? "").includes(second),
        "慢流第二块没有上屏",
        { timeoutMs: 15000 },
      );

      expect(lastBody(), "慢流片段到达后正文容器被换掉了").to.equal(
        streamingBody,
      );
      expect(
        (win.getSelection() as Selection).toString(),
        "慢流片段到达后选中的文字丢了",
      ).to.equal(first);
      expect(
        streamingBody.querySelector(".zah-stream-caret"),
        "慢流片段到达后流式光标丢了",
      ).to.exist;
      expect(
        distanceToBottom(scrollable),
        `慢流片段到达后不再贴底：距底 ${distanceToBottom(scrollable)}px`,
      ).to.be.below(2);
    });
  });
});
