import { describe, expect, it } from "vitest";
import {
  gateImages,
  noticeText,
  sniffImageFormat,
  unsupportedNotice,
} from "../../src/modules/images/process";
import {
  registerImageReferences,
  releaseImageReferences,
} from "../../src/modules/images/store";
import { addImageRefs, ask } from "../../src/modules/conversation/service";
import type { ImageEntry } from "../../src/modules/conversation/schema";
import { emptyConversationDocument } from "../../src/modules/conversation/store";
import { stripImages } from "../../src/modules/pipeline/requestBuilder";
import { unsentHint } from "../../src/modules/ui/imageChips";
import { draftImageChips } from "../../src/modules/ui/composer";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import type { ImageRef } from "../../src/modules/pipeline/requestBuilder";
import {
  answerChunk,
  defaultModel,
  defaultProfile,
  DONE,
  emptyConversation,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";
import type { QuestionTurn } from "../../src/modules/conversation/schema";

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function joined(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

const PNG = joined(
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ascii("IHDR"),
);
const JPEG = joined(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), ascii("JFIF"));
const GIF = ascii("GIF89a\u0001\u0000\u0001\u0000");
const WEBP = joined(
  ascii("RIFF"),
  ascii("\u0000\u0000\u0000\u0000"),
  ascii("WEBPVP8 "),
);
const BMP = joined(ascii("BM"), ascii("\u0000\u0000\u0000\u0000"));
const TIFF_LE = Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);
const TIFF_BE = Uint8Array.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]);
const HEIC = joined(
  ascii("\u0000\u0000\u0000\u0018"),
  ascii("ftypheic"),
  ascii("\u0000\u0000\u0000\u0000"),
);
const TEXT = ascii("not an image at all");

function blob(bytes: Uint8Array): Blob {
  return new Blob([bytes]);
}

describe("S2-8.2 图片格式识别", () => {
  it("按文件头识别受支持与拒绝的格式", () => {
    expect(sniffImageFormat(PNG)).toBe("png");
    expect(sniffImageFormat(JPEG)).toBe("jpeg");
    expect(sniffImageFormat(GIF)).toBe("gif");
    expect(sniffImageFormat(WEBP)).toBe("webp");
    expect(sniffImageFormat(BMP)).toBe("bmp");
    expect(sniffImageFormat(TIFF_LE)).toBe("tiff");
    expect(sniffImageFormat(TIFF_BE)).toBe("tiff");
    expect(sniffImageFormat(HEIC)).toBe("heic");
    expect(sniffImageFormat(TEXT)).toBe("unknown");
  });

  it("拒绝格式给出可读提示，受支持格式没有提示", () => {
    expect(unsupportedNotice("png")).toBeNull();
    expect(unsupportedNotice("jpeg")).toBeNull();
    expect(unsupportedNotice("webp")).toBeNull();
    expect(unsupportedNotice("gif")).toBeNull();
    expect(unsupportedNotice("bmp")).toContain("BMP");
    expect(unsupportedNotice("tiff")).toContain("TIFF");
    expect(unsupportedNotice("heic")).toContain("HEIC");
    expect(unsupportedNotice("unknown")).toContain("无法识别");
  });
});

describe("S2-8.2 / 8.4 输入层图片校验", () => {
  it("多模态模型接受 PNG / JPEG / WebP / GIF", async () => {
    const gate = await gateImages({
      files: [blob(PNG), blob(JPEG), blob(WEBP), blob(GIF)],
      multimodal: true,
      acceptedCount: 0,
    });

    expect(gate.files).toHaveLength(4);
    expect(noticeText(gate.notices)).toBeNull();
  });

  it("非多模态模型整批拒绝并提示一次", async () => {
    const gate = await gateImages({
      files: [blob(PNG), blob(JPEG)],
      multimodal: false,
      acceptedCount: 0,
    });

    expect(gate.files).toEqual([]);
    expect(noticeText(gate.notices)).toBe("当前模型不支持图片，图片未添加");
  });

  it("每条提问最多 8 张，超出部分不添加", async () => {
    const files = Array.from({ length: 9 }, () => blob(PNG));
    const gate = await gateImages({
      files,
      multimodal: true,
      acceptedCount: 0,
    });

    expect(gate.files).toHaveLength(8);
    expect(noticeText(gate.notices)).toContain("8 张");
  });

  it("已选数量计入上限，剩余额度为 0 时全部拒绝", async () => {
    const room = await gateImages({
      files: [blob(PNG), blob(PNG), blob(PNG)],
      multimodal: true,
      acceptedCount: 6,
    });
    const full = await gateImages({
      files: [blob(PNG)],
      multimodal: true,
      acceptedCount: 8,
    });

    expect(room.files).toHaveLength(2);
    expect(noticeText(room.notices)).toContain("8 张");
    expect(full.files).toEqual([]);
    expect(noticeText(full.notices)).toContain("8 张");
  });

  it("拒绝 BMP / TIFF / HEIC 与无法识别的文件，其余照常接受", async () => {
    const gate = await gateImages({
      files: [blob(BMP), blob(PNG), blob(TIFF_LE), blob(HEIC), blob(TEXT)],
      multimodal: true,
      acceptedCount: 0,
    });

    expect(gate.files).toHaveLength(1);
    const notice = noticeText(gate.notices) ?? "";
    expect(notice).toContain("BMP");
    expect(notice).toContain("TIFF");
    expect(notice).toContain("HEIC");
    expect(notice).toContain("无法识别");
  });
});

describe("S2-8.4 未发送遮罩的一行提示", () => {
  it("当前模型可发送时不提示，被剥落的图片按张数提示", () => {
    expect(
      unsentHint([
        { hash: "hash-a", byteLength: 1024, sent: true },
        { hash: "hash-b", byteLength: 1024, sent: true },
      ]),
    ).toBeNull();
    expect(
      unsentHint([
        { hash: "hash-a", byteLength: 1024, sent: true },
        { hash: "hash-b", byteLength: 1024, sent: false },
        { hash: "hash-c", byteLength: 1024, sent: false },
      ]),
    ).toBe("当前模型不支持图片，2 张图片未发送");
    expect(unsentHint([])).toBeNull();
  });
});

function entry(hash: string, overrides: Partial<ImageEntry> = {}): ImageEntry {
  return {
    hash,
    mimeType: "image/png",
    width: 800,
    height: 600,
    byteLength: 1024,
    referenceCount: 0,
    ...overrides,
  };
}

describe("图片引用计数", () => {
  it("新增图片条目记一次引用，已存在的条目累加", () => {
    const first = addImageRefs({
      document: emptyConversationDocument(1),
      entries: [entry("hash-a"), entry("hash-b")],
    });
    const second = addImageRefs({
      document: first.document,
      entries: [entry("hash-a", { byteLength: 2048 })],
    });

    expect(first.hashes).toEqual(["hash-a", "hash-b"]);
    expect(first.document.images?.["hash-a"]).toMatchObject({
      referenceCount: 1,
      byteLength: 1024,
    });
    expect(second.document.images?.["hash-a"]?.referenceCount).toBe(2);
    expect(second.document.images?.["hash-a"]?.byteLength).toBe(1024);
    expect(second.document.images?.["hash-b"]?.referenceCount).toBe(1);
    expect(first.document.images?.["hash-a"]?.referenceCount).toBe(1);
  });

  it("同一张图在一次提问里重复出现只算一次引用，hash 顺序保持", () => {
    const result = addImageRefs({
      document: emptyConversationDocument(1),
      entries: [entry("hash-b"), entry("hash-a"), entry("hash-b")],
    });

    expect(result.hashes).toEqual(["hash-b", "hash-a"]);
    expect(result.document.images?.["hash-b"]?.referenceCount).toBe(1);
  });

  it("引用归零的图片被移出文档并交给调用方清理文件", () => {
    const registered = registerImageReferences(emptyConversationDocument(1), [
      entry("hash-a"),
      entry("hash-a"),
      entry("hash-b"),
    ]);
    const released = releaseImageReferences(registered, ["hash-a", "hash-b"]);

    expect(released.document.images?.["hash-a"]?.referenceCount).toBe(1);
    expect(released.orphaned).toEqual(["hash-b"]);
    expect(released.document.images?.["hash-b"]).toBeUndefined();
  });
});

const multimodalModel = { ...defaultModel, multimodal: true };

function dataURL(seed: string): string {
  return `data:image/png;base64,${seed}`;
}

function imageRefs(...hashes: string[]): ImageRef[] {
  return hashes.map((hash) => ({ hash, dataURL: dataURL(hash) }));
}

function imageParts(messages: any[], index: number): any[] {
  const content = messages[index]?.content;
  return Array.isArray(content)
    ? content.filter((part) => part.type === "image_url")
    : [];
}

describe("S1-4 多模态请求", () => {
  it("本轮提问以 OpenAI 风格 image_url data URL 附带压缩后的版本", async () => {
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("收到")), DONE]),
    );
    await runAsk({
      model: multimodalModel,
      images: imageRefs("hash-a", "hash-b"),
      material: { imageHashes: ["hash-a", "hash-b"], carryFullText: false },
      transport,
    });

    const messages = requests[0].body.messages;
    expect(messages[0].role).toBe("system");
    expect(messages[1].role).toBe("user");
    expect(messages[1].content[0]).toEqual({
      type: "text",
      text: "什么是注意力机制？",
    });
    expect(imageParts(messages, 1)).toEqual([
      { type: "image_url", image_url: { url: dataURL("hash-a") } },
      { type: "image_url", image_url: { url: dataURL("hash-b") } },
    ]);
  });

  it("每条先前的提问只回放自己携带的图片", async () => {
    const conversation = emptyConversation({
      turns: [
        {
          kind: "question",
          id: "q1",
          text: "第一问",
          createdAt: 1,
          material: { imageHashes: ["hash-a"], carryFullText: false },
          profileId: defaultProfile.id,
          modelId: defaultModel.id,
        } satisfies QuestionTurn,
        {
          kind: "answer",
          id: "a1",
          content: "第一答",
          status: "ok",
        },
      ],
    });
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("第二答")), DONE]),
    );
    await runAsk({
      conversation,
      model: multimodalModel,
      images: imageRefs("hash-a", "hash-b"),
      material: { imageHashes: ["hash-b"], carryFullText: false },
      transport,
    });

    const messages = requests[0].body.messages;
    expect(imageParts(messages, 1)).toEqual([
      { type: "image_url", image_url: { url: dataURL("hash-a") } },
    ]);
    expect(imageParts(messages, 3)).toEqual([
      { type: "image_url", image_url: { url: dataURL("hash-b") } },
    ]);
    expect(messages[2]).toEqual({ role: "assistant", content: "第一答" });
  });

  it("非多模态模型的先前的图片在请求组装层被剥落，提问文字保持不变", async () => {
    const conversation = emptyConversation({
      turns: [
        {
          kind: "question",
          id: "q1",
          text: "第一问",
          createdAt: 1,
          material: { imageHashes: ["hash-a"], carryFullText: false },
          profileId: defaultProfile.id,
          modelId: defaultModel.id,
        } satisfies QuestionTurn,
        { kind: "answer", id: "a1", content: "第一答", status: "ok" },
      ],
    });
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("第二答")), DONE]),
    );
    await runAsk({
      conversation,
      model: defaultModel,
      images: imageRefs("hash-a", "hash-b"),
      material: { imageHashes: ["hash-b"], carryFullText: false },
      transport,
    });

    const messages = requests[0].body.messages;
    expect(JSON.stringify(messages)).not.toContain("image_url");
    expect(messages[1]).toEqual({ role: "user", content: "第一问" });
    expect(messages[3]).toEqual({
      role: "user",
      content: "什么是注意力机制？",
    });
  });

  it("带图片的请求仍遵守参数合并顺序，核心字段不可覆盖", async () => {
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("收到")), DONE]),
    );
    await runAsk({
      model: { ...multimodalModel, generationParams: { temperature: 0.2 } },
      profile: {
        ...defaultProfile,
        extraParams: { stream: false, top_k: 5 },
      },
      images: imageRefs("hash-a"),
      material: { imageHashes: ["hash-a"], carryFullText: false },
      transport,
    });

    expect(requests[0].body).toMatchObject({
      model: "test-model",
      temperature: 0.2,
      top_k: 5,
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("第二道保护：只剩图片的消息剥落后不再是空的 parts 数组", () => {
    const stripped = stripImages([
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: "data:x" } }],
      },
    ]);

    expect(stripped[0].content).toBe("");
  });
});

function profilesWith(): ProfilesDocument {
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [
      {
        id: defaultProfile.id,
        name: defaultProfile.name,
        baseURL: defaultProfile.baseURL,
        keyCipher: defaultProfile.keyCipher,
        extraParams: {},
      },
    ],
    models: {
      [defaultProfile.id]: [
        {
          ...defaultModel,
          id: "model-vision",
          multimodal: true,
          isDefault: true,
        },
        {
          ...defaultModel,
          id: "model-text",
          multimodal: false,
          isDefault: false,
        },
      ],
    },
  };
}

const imageQuestion: QuestionTurn = {
  kind: "question",
  id: "q1",
  text: "这张图说明了什么？",
  createdAt: 1,
  material: { imageHashes: ["hash-a"], carryFullText: false },
  profileId: defaultProfile.id,
  modelId: "model-vision",
};

function viewState(multimodalModelId: string) {
  return deriveSidebarState({
    conversation: emptyConversation({
      modelByProfile: { [defaultProfile.id]: multimodalModelId },
      turns: [imageQuestion],
    }),
    profiles: profilesWith(),
    draft: {
      text: "",
      selection: null,
      images: [
        {
          hash: "hash-draft",
          mimeType: "image/png",
          width: 10,
          height: 10,
          byteLength: 2048,
          referenceCount: 0,
        },
      ],
    },
    notice: null,
    unknownCommand: null,
    fullTexts: {},
    images: {
      "hash-a": {
        hash: "hash-a",
        mimeType: "image/png",
        width: 10,
        height: 10,
        byteLength: 1024,
        referenceCount: 1,
      },
    },
  });
}

describe("S2-8.4 图片在界面状态里的可发送性", () => {
  it("多模态模型下输入草稿与先前的图片都可发送，字节数来自图片条目", () => {
    const state = viewState("model-vision");
    const question = state.turns[0];

    expect(question.kind).toBe("question");
    if (question.kind !== "question") {
      return;
    }
    expect(question.images).toEqual([
      { hash: "hash-a", byteLength: 1024, sent: true },
    ]);
    expect(state.models.current?.multimodal).toBe(true);
    expect(draftImageChips(state.composer.draft, true)).toEqual([
      { hash: "hash-draft", byteLength: 2048, sent: true },
    ]);
  });

  it("非多模态模型下两者都标为未发送", () => {
    const state = viewState("model-text");
    const question = state.turns[0];

    expect(question.kind).toBe("question");
    if (question.kind !== "question") {
      return;
    }
    expect(question.images[0].sent).toBe(false);
    expect(state.models.current?.multimodal).toBe(false);
    expect(draftImageChips(state.composer.draft, false)[0].sent).toBe(false);
    expect(unsentHint(question.images)).toBe(
      "当前模型不支持图片，1 张图片未发送",
    );
  });
});
