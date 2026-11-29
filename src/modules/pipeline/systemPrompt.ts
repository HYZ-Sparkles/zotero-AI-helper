export interface DocumentContext {
  title?: string;
  abstract?: string;
  fullText?: string;
}

const INSTRUCTION = [
  "你是文献阅读助手，回答用户围绕当前文献提出的问题。",
  "要求：使用中文；直接回答，不复述指令；只依据随附材料与对话内容，材料未提及的信息明确说明「材料中未提及」。",
].join("\n");

/**
 * 前部常驻 system 内容：固定指令 + 文献标题 + 摘要/全文。
 * 携带全文时省略摘要；没有摘要时不回退读取第一页。
 */
export function buildSystem(
  document: DocumentContext,
  options: { carryFullText: boolean },
): string {
  const sections = [INSTRUCTION];
  const title = document.title?.trim();
  if (title) {
    sections.push(`文献标题：${title}`);
  }
  const fullText = options.carryFullText ? document.fullText?.trim() : "";
  if (fullText) {
    sections.push(`文献全文：\n${fullText}`);
  } else {
    const abstract = document.abstract?.trim();
    if (abstract) {
      sections.push(`文献摘要：\n${abstract}`);
    }
  }
  return sections.join("\n\n");
}
