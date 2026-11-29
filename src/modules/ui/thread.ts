import type { PanelState, TurnView } from "./state";

const FOLLOW_THRESHOLD_PX = 48;

function formatErrorRow(errorText: string): string {
  return `回答失败：${errorText}`;
}

function renderQuestion(
  doc: Document,
  turn: Extract<TurnView, { kind: "question" }>,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-question";
  block.dataset.turnId = turn.id;
  const text = doc.createElement("div");
  text.className = "zah-question-text";
  text.textContent = turn.text;
  block.append(text);
  return block;
}

function renderAnswer(
  doc: Document,
  turn: Extract<TurnView, { kind: "answer" }>,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-answer";
  block.dataset.turnId = turn.id;
  if (turn.reasoning) {
    const reasoning = doc.createElement("div");
    reasoning.className = "zah-reasoning";
    if (turn.reasoning.state === "streaming") {
      reasoning.classList.add("zah-reasoning-live");
    }
    const label = doc.createElement("div");
    label.className = "zah-reasoning-label";
    label.textContent =
      turn.reasoning.state === "streaming" ? "思考中…" : "思考过程";
    const body = doc.createElement("div");
    body.className = "zah-reasoning-body";
    body.textContent = turn.reasoning.text;
    reasoning.append(label, body);
    block.append(reasoning);
  }
  if (turn.status === "error") {
    const row = doc.createElement("div");
    row.className = "zah-error";
    row.textContent = formatErrorRow(turn.errorText ?? "请求失败");
    block.append(row);
    return block;
  }
  const body = doc.createElement("div");
  body.className = "zah-answer-body";
  body.textContent = turn.content;
  block.append(body);
  if (turn.status === "stopped") {
    const stopped = doc.createElement("div");
    stopped.className = "zah-stopped";
    stopped.textContent = "已停止";
    block.append(stopped);
  }
  return block;
}

function renderEmpty(doc: Document): Element {
  const empty = doc.createElement("div");
  empty.className = "zah-empty";
  const title = doc.createElement("div");
  title.className = "zah-empty-title";
  title.textContent = "就这篇文献提问";
  const hint = doc.createElement("div");
  hint.className = "zah-empty-hint";
  hint.textContent =
    "划选文字后点「问 AI」可附带选中段落；打开「携带全文」可问全文";
  empty.append(title, hint);
  return empty;
}

/**
 * 线程渲染：整块重建（#26 在此接入 Markdown/KaTeX 与跟随精修）。
 * 渲染前若用户已在底部附近，渲染后继续跟随底部。
 */
export function createThread(root: HTMLElement): (state: PanelState) => void {
  return (state: PanelState) => {
    const doc = root.ownerDocument as Document;
    const distance = root.scrollHeight - root.scrollTop - root.clientHeight;
    const follow = distance < FOLLOW_THRESHOLD_PX;

    root.replaceChildren();
    if (!state.turns.length) {
      root.append(renderEmpty(doc));
    } else {
      for (const turn of state.turns) {
        root.append(
          turn.kind === "question"
            ? renderQuestion(doc, turn)
            : renderAnswer(doc, turn),
        );
      }
    }
    if (follow) {
      root.scrollTop = root.scrollHeight;
    }
  };
}
