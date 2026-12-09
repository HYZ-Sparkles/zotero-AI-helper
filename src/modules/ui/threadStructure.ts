import type { SidebarState, TurnView } from "./state";

/**
 * 对话区的结构签名：只有改变节点结构的输入才进签名。正文与思考过程正文的增长不在其中，
 * 所以流式片段可以只重写内容而不重建节点。
 */
export function threadStructure(state: SidebarState): string {
  return JSON.stringify({
    conversationId: state.conversation.id,
    streaming: state.composer.streaming,
    showReasoning: state.models.current?.showReasoning ?? true,
    turns: state.turns.map(turnStructure),
  });
}

function turnStructure(turn: TurnView): unknown[] {
  if (turn.kind === "question") {
    return ["question", turn.id, turn.images.length];
  }
  return [
    "answer",
    turn.id,
    turn.status,
    turn.reasoning !== null,
    turn.selection !== null,
    turn.fullText !== null,
  ];
}
