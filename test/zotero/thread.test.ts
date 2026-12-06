// Seam 2a：真实 Zotero 里的对话区材料条与出错行文案。
// 真实划选、真实失败请求与 /retry 的现场操作用 `npm start` 人工检验。
import type {
  AnswerTurn,
  Conversation,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import type {
  Model,
  Profile,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { SidebarState } from "../../src/modules/ui/state";
import { emptyDraft } from "../../src/modules/draft/draft";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { createThread } from "../../src/modules/ui/thread";

const profile: Profile = {
  id: "profile-thread",
  name: "本地假服务",
  baseURL: "http://127.0.0.1:8787/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-thread",
  modelName: "seam2-echo",
  displayName: "思考过程模型",
  contextWindow: 128000,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

function profilesOf(): ProfilesDocument {
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [profile],
    models: { [profile.id]: [model] },
  };
}

function questionTurn(carryFullText: boolean): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text: "这篇文献的结论是什么？",
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText },
    profileId: profile.id,
    modelId: model.id,
  };
}

function conversationOf(
  question: QuestionTurn,
  answer: AnswerTurn | null,
): Conversation {
  return {
    id: "conversation-thread",
    title: "结论",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: question.material.carryFullText,
    currentProfileId: profile.id,
    modelByProfile: { [profile.id]: model.id },
    turns: answer ? [question, answer] : [question],
  };
}

function stateOf(conversation: Conversation): SidebarState {
  return deriveSidebarState({
    conversation,
    profiles: profilesOf(),
    draft: emptyDraft(),
    streaming: false,
    notice: null,
  });
}

interface Probe {
  thread: HTMLElement;
  render(state: SidebarState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const wrap = doc.createElement("div");
  wrap.className = "zah-thread-wrap";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  wrap.append(thread);
  doc.documentElement!.append(wrap);

  const renderThread = createThread(thread);
  return {
    thread,
    render(state: SidebarState) {
      renderThread(state);
    },
    remove() {
      wrap.remove();
    },
  };
}

describe("对话区材料条与出错行（Seam 2a）", function () {
  let probe: Probe;

  beforeEach(function () {
    probe = mountProbe(Zotero.getMainWindow());
  });

  afterEach(function () {
    probe.remove();
  });

  it("携带全文的那一轮在材料条里显示纯文字状态", function () {
    probe.render(stateOf(conversationOf(questionTurn(true), null)));

    const note = probe.thread.querySelector<HTMLElement>(".zah-materials-note");
    expect(note, "未渲染携带全文状态").to.exist;
    expect(note?.textContent).to.equal("携带全文");
  });

  it("没有携带全文的那一轮不显示该状态", function () {
    probe.render(stateOf(conversationOf(questionTurn(false), null)));

    expect(probe.thread.querySelector(".zah-materials-note")).to.equal(null);
  });

  it("流式中的提问块排在思考过程条与回答之前", function () {
    const question = questionTurn(false);
    const streamingState = deriveSidebarState({
      conversation: { ...conversationOf(question, null), turns: [] },
      profiles: profilesOf(),
      draft: emptyDraft(),
      streaming: true,
      notice: null,
      streamingAnswer: {
        content: "正在生成的回答",
        reasoning: "正在生成的思考过程",
      },
      streamingQuestion: question,
    });

    probe.render(streamingState);

    expect(
      Array.from(probe.thread.children).map((child) => child.className),
      "提问块必须排在流式回答之前",
    ).to.deep.equal(["zah-question", "zah-answer"]);
    expect(
      probe.thread.querySelector(".zah-question-text")?.textContent,
    ).to.equal(question.text);
    expect(
      probe.thread
        .querySelector(".zah-answer")
        ?.firstElementChild?.classList.contains("zah-reasoning"),
      "思考过程条在回答正文之上",
    ).to.equal(true);
    expect(probe.thread.textContent).to.contain("思考中…");
  });

  it("出错行给出可读摘要，并提示 /retry 可以撤回这一轮", function () {
    const answer: AnswerTurn = {
      kind: "answer",
      id: "answer-1",
      content: "",
      status: "error",
      errorText: "超过模型的上下文窗口，建议关闭携带全文或新建对话后重试",
    };
    probe.render(stateOf(conversationOf(questionTurn(false), answer)));

    const row = probe.thread.querySelector<HTMLElement>(".zah-error");
    expect(row, "未渲染出错行").to.exist;
    expect(row?.textContent).to.contain("回答失败：");
    expect(row?.textContent).to.contain("超过模型的上下文窗口");

    const hint = row?.querySelector<HTMLElement>(".zah-error-hint");
    expect(hint, "出错行缺少 /retry 提示").to.exist;
    expect(hint?.textContent).to.contain("/retry");
    expect(row?.textContent).to.contain(
      "该模型可能不接受 temperature，可在模型详情里关闭",
    );
  });
});
