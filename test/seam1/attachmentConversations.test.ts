import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openAttachmentConversations,
  type AttachmentConversations,
  type ChangeMark,
} from "../../src/modules/conversation/attachmentConversations";
import { loadConversationDocument } from "../../src/modules/conversation/store";
import type { PdfDocumentLike } from "../../src/modules/materials/pageText";
import type { Transport } from "../../src/modules/pipeline/transport";
import {
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import { writeProfiles } from "../../src/modules/profiles/store";
import { installHostStorage } from "../../src/modules/storage/hostStorage";
import {
  answerChunk,
  DONE,
  defaultModel,
  defaultProfile,
  recordTransport,
  scriptedSSE,
  sseData,
} from "./harness";
import { createMemoryHostStorage } from "./hostStorage";

const ATTACHMENT_KEY = "ATTACH0001";
const TEST_KEY = "seam1-handle-key";

const pdfDocument: PdfDocumentLike = {
  numPages: 1,
  getPage: () =>
    Promise.resolve({
      getTextContent: () =>
        Promise.resolve({ items: [{ str: "第 1 页正文", hasEOL: true }] }),
    }),
};

function profilesWithDefaultModel() {
  const profile = { ...defaultProfile, keyCipher: TEST_KEY };
  let document = upsertProfile(emptyProfilesDocument(), profile);
  document = upsertModel(document, profile.id, defaultModel);
  return setDefaultModel(document, profile.id, defaultModel.id);
}

function nonStreamingResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-title",
      object: "chat.completion",
      model: defaultModel.modelName,
      choices: [{ index: 0, message: { role: "assistant", content } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** 正常完成的 SSE 流；标题请求（`stream: false`）回一条固定正文。 */
function completingTransport() {
  return recordTransport((_url, init) => {
    const body =
      typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    if (body?.stream === false) {
      return nonStreamingResponse("注意力机制入门");
    }
    return scriptedSSE([
      sseData(answerChunk("注意力机制是一种加权求和方法。")),
      DONE,
    ]);
  });
}

function openHandle(transport?: Transport): Promise<AttachmentConversations> {
  return openAttachmentConversations({
    attachmentKey: ATTACHMENT_KEY,
    libraryID: 1,
    title: "注意力机制综述",
    abstract: "本文综述了注意力机制在自然语言处理中的研究进展。",
    transport,
    window: () => null,
    pdfDocument: () => pdfDocument,
  });
}

describe("一份 PDF 附件的对话 handle", () => {
  beforeEach(async () => {
    installHostStorage(createMemoryHostStorage());
    vi.stubGlobal("Zotero", {
      debug: () => {},
      Items: { getByLibraryAndKeyAsync: async () => false },
    });
    await writeProfiles(profilesWithDefaultModel());
  });

  afterEach(() => {
    installHostStorage(null);
    vi.unstubAllGlobals();
  });

  it("改名后落盘，对同一 key 重开仍是新标题", async () => {
    const recorded = completingTransport();
    let handle = await openHandle(recorded.transport);
    handle.setDraftText("什么是注意力机制？");
    await handle.ask();
    const conversationId = handle.state().conversation.id;

    await handle.rename(conversationId, "改过的标题");
    expect(handle.state().conversation.title).toBe("改过的标题");

    const stored = await loadConversationDocument(ATTACHMENT_KEY);
    expect(
      stored.document?.conversations.find((item) => item.id === conversationId)
        ?.title,
    ).toBe("改过的标题");

    handle.dispose();
    handle = await openHandle(recorded.transport);
    expect(handle.state().conversation.title, "重开后看不到改过的标题").toBe(
      "改过的标题",
    );
    handle.dispose();
  });

  it("输入草稿编辑只推 draft 标记，不推 conversation", async () => {
    const handle = await openHandle();
    const marks: ChangeMark[][] = [];
    handle.subscribe((changed) => marks.push(changed));

    handle.setDraftText("什么是注意力机制？");

    expect(marks).toEqual([["draft"]]);
    expect(handle.state().draft.text).toBe("什么是注意力机制？");
    handle.dispose();
  });
});
