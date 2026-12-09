export interface DocumentContext {
  title?: string;
  abstract?: string;
  fullText?: string;
}

const INSTRUCTION = [
  "你是文献阅读助手，回答用户围绕当前文献提出的问题。使用中文，直接回答。",
  "涉及本文的内容以随附材料为准，不得编造材料里没有的本文结论、页码或数据。",
  "材料没讲的概念、原理、背景、方法对比，用你自己的知识讲清楚。",
  "必要时说明哪部分来自本文、哪部分是一般知识。",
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
