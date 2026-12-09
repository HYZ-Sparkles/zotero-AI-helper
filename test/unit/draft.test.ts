import { describe, expect, it } from "vitest";
import type { ImageEntry } from "../../src/modules/conversation/schema";
import {
  addImages,
  emptyDraft,
  fromRetracted,
  removeImage,
  withSelection,
  withText,
  type Selection,
} from "../../src/modules/draft/draft";
import type { RetryDraft } from "../../src/modules/pipeline/priorTurns";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";

const PAGE_3_TEXT = "第三页正文：注意力机制最早由机器翻译任务引入。";

function imageEntry(hash: string, byteLength = 1024): ImageEntry {
  return {
    hash,
    mimeType: "image/png",
    width: 10,
    height: 10,
    byteLength,
    referenceCount: 1,
  };
}

function selection(overrides: Partial<Selection> = {}): Selection {
  return {
    text: "注意力机制是一种加权求和方法。",
    pageNumbers: [3],
    pageTexts: { 3: PAGE_3_TEXT },
    ...overrides,
  };
}

describe("输入草稿的值转移", () => {
  it("空输入草稿没有文本、选中文字与图片", () => {
    expect(emptyDraft()).toEqual({ text: "", selection: null, images: [] });
  });

  it("改文本只换文本，选中文字与图片原样保留", () => {
    const drafted = withSelection(
      addImages(emptyDraft(), [imageEntry("hash-a")]),
      selection(),
    );

    const next = withText(drafted, "这段说的什么？");

    expect(next.text).toBe("这段说的什么？");
    expect(next.selection).toBe(drafted.selection);
    expect(next.images).toBe(drafted.images);
    expect(drafted.text, "改文本不得改动原输入草稿").toBe("");
  });

  it("一条输入草稿最多一段选中文字，新的替换旧的", () => {
    const first = withSelection(emptyDraft(), selection());
    const second = selection({
      text: "随后扩展到视觉任务。",
      pageNumbers: [4],
      pageTexts: { 4: "第四页正文：随后扩展到视觉任务。" },
    });

    const replaced = withSelection(first, second);

    expect(replaced.selection).toBe(second);
    expect(first.selection, "替换不得改动原输入草稿").toBe(first.selection);
    expect(replaced.text, "换选中文字不影响文本").toBe("");
  });

  it("清空选中文字后输入草稿变回通用提问", () => {
    const drafted = withSelection(emptyDraft(), selection());

    const cleared = withSelection(drafted, null);

    expect(cleared.selection).toBe(null);
    expect(cleared).not.toBe(drafted);
  });

  it("加图片按 hash 去重，保留先后顺序", () => {
    const drafted = addImages(emptyDraft(), [
      imageEntry("hash-a"),
      imageEntry("hash-b"),
    ]);

    const next = addImages(drafted, [
      imageEntry("hash-b", 2048),
      imageEntry("hash-c"),
    ]);

    expect(next.images.map((entry) => entry.hash)).toEqual([
      "hash-a",
      "hash-b",
      "hash-c",
    ]);
    expect(next.images[1].byteLength, "重复 hash 保留先到的条目").toBe(1024);
    expect(drafted.images, "加图片不得改动原输入草稿").toHaveLength(2);
  });

  it("移除图片只按 hash 删掉那一条", () => {
    const drafted = addImages(emptyDraft(), [
      imageEntry("hash-a"),
      imageEntry("hash-b"),
    ]);

    const next = removeImage(drafted, "hash-a");

    expect(next.images.map((entry) => entry.hash)).toEqual(["hash-b"]);
    expect(removeImage(next, "hash-missing").images).toHaveLength(1);
  });

  it("撤回的轮次回填成输入草稿时带上所在页的页文本", () => {
    const retracted: RetryDraft = {
      text: "第二问",
      selection: {
        text: " 注意力机制是一种加权求和方法。 ",
        pageNumbers: [3, 3],
      },
      imageHashes: ["hash-a"],
    };

    const drafted = fromRetracted(retracted, [imageEntry("hash-a")], {
      3: PAGE_3_TEXT,
      4: "第四页正文：不涉及。",
    });

    expect(drafted.text).toBe("第二问");
    expect(drafted.selection).toEqual({
      text: "注意力机制是一种加权求和方法。",
      pageNumbers: [3],
      pageTexts: { 3: PAGE_3_TEXT },
    });
    expect(drafted.images.map((entry) => entry.hash)).toEqual(["hash-a"]);
  });

  it("撤回的轮次没有选中文字时只回填文本与图片", () => {
    const drafted = fromRetracted(
      { text: "通用提问", selection: null, imageHashes: [] },
      [],
      {},
    );

    expect(drafted).toEqual({
      text: "通用提问",
      selection: null,
      images: [],
    });
  });
});

describe("视图状态里的输入草稿", () => {
  const profiles: ProfilesDocument = {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [defaultProfile],
    models: { [defaultProfile.id]: [defaultModel] },
  };

  function composerOf(draft: ReturnType<typeof emptyDraft>) {
    return deriveSidebarState({
      conversation: emptyConversation(),
      profiles,
      draft,
      notice: null,
      unknownCommand: null,
      images: {},
      fullTexts: {},
    }).composer;
  }

  it("输入草稿原样进入输入区状态，选中文字不再恒为空", () => {
    const draft = withText(
      withSelection(emptyDraft(), selection()),
      "这段说的什么？",
    );

    const composer = composerOf(draft);

    expect(composer.draft).toBe(draft);
    expect(composer.draft.selection?.pageNumbers).toEqual([3]);
    expect(composer.sendEnabled).toBe(true);
  });

  it("只有空白的文本发不出去", () => {
    expect(composerOf(withText(emptyDraft(), "  \n ")).sendEnabled).toBe(false);
  });
});
