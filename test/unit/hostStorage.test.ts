import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  conversationFilePath,
  conversationsDir,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import {
  imagesDir,
  loadImageDataURL,
  removeImageFiles,
  saveImage,
} from "../../src/modules/images/store";
import {
  emptyProfilesDocument,
  PROFILES_SCHEMA_VERSION,
} from "../../src/modules/profiles/schema";
import {
  profilesPath,
  readProfiles,
  readProfilesRevision,
  writeProfiles,
} from "../../src/modules/profiles/store";
import {
  installHostStorage,
  hostStorage,
} from "../../src/modules/storage/hostStorage";
import {
  pluginDataPath,
  readJSONFile,
  writeJSONFileAtomic,
} from "../../src/modules/storage/file";
import { clearPref, getPref, setPref } from "../../src/utils/prefs";
import { createMemoryHostStorage } from "./hostStorage";

beforeEach(() => {
  installHostStorage(createMemoryHostStorage());
});

afterEach(() => {
  installHostStorage(null);
});

describe("HostStorage 的落盘往返", () => {
  it("原子写入后读回、移动后只剩新路径、删除后读回为 null", async () => {
    const source = pluginDataPath("conversations", "KEY00001.json");
    await writeJSONFileAtomic(source, { 标题: "注意力机制" });

    expect(await hostStorage().exists(source)).toBe(true);
    expect(await readJSONFile(source)).toEqual({ 标题: "注意力机制" });
    expect(
      (await hostStorage().listEntries(conversationsDir())).map(
        (entry) => entry.name,
      ),
    ).toEqual(["KEY00001.json"]);

    const target = pluginDataPath("conversations", "KEY00002.json");
    await hostStorage().move(source, target);

    expect(await hostStorage().exists(source)).toBe(false);
    expect(await hostStorage().exists(target)).toBe(true);
    expect(await readJSONFile(target)).toEqual({ 标题: "注意力机制" });

    await hostStorage().remove(target);

    expect(await hostStorage().exists(target)).toBe(false);
    expect(await readJSONFile(target)).toBeNull();
  });
});

describe("HostStorage 的 prefs", () => {
  it("读写与清除往返，写盘修订号按真实标量递增", async () => {
    expect(readProfilesRevision()).toBe(0);

    setPref("profilesRevision", 3);
    expect(getPref("profilesRevision")).toBe(3);
    expect(readProfilesRevision()).toBe(3);

    clearPref("profilesRevision");
    expect(getPref("profilesRevision")).toBeUndefined();
    expect(readProfilesRevision()).toBe(0);

    await writeProfiles(emptyProfilesDocument());
    expect(readProfilesRevision()).toBe(1);
    expect(await readJSONFile(profilesPath())).toMatchObject({
      schemaVersion: PROFILES_SCHEMA_VERSION,
    });
  });
});

describe("HostStorage 上的配置文档版本", () => {
  it("旧 schema 版本直接丢弃，不迁移也不回写", async () => {
    await writeJSONFileAtomic(profilesPath(), {
      schemaVersion: PROFILES_SCHEMA_VERSION - 1,
      profiles: [
        {
          id: "profile-old",
          name: "旧配置",
          baseURL: "https://api.deepseek.com/v1",
          keyCipher: "",
          extraParams: {},
        },
      ],
      models: {
        "profile-old": [
          {
            id: "model-old",
            modelName: "deepseek-flash",
            multimodal: false,
            showReasoning: true,
            reasoningParams: { reasoning_effort: "high" },
            isDefault: true,
          },
        ],
      },
    });

    const loaded = await readProfiles();
    expect(loaded).toEqual(emptyProfilesDocument());
    expect(await readJSONFile(profilesPath())).toMatchObject({
      schemaVersion: PROFILES_SCHEMA_VERSION - 1,
    });
  });
});

describe("HostStorage 上的图片落盘", () => {
  it("按内容 sha256 命名，同内容不重写，删完读回为 null", async () => {
    const image = {
      mimeType: "image/png" as const,
      width: 2,
      height: 2,
      bytes: new TextEncoder().encode("hello"),
    };

    const entry = await saveImage(image);

    expect(entry.hash).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e");
    expect(entry.byteLength).toBe(5);
    const document = { images: { [entry.hash]: entry } };
    expect(await loadImageDataURL(document, entry.hash)).toBe(
      "data:image/png;base64,aGVsbG8=",
    );
    const names = async () =>
      (await hostStorage().listEntries(imagesDir())).map((it) => it.name);
    expect(await names()).toEqual([entry.hash]);

    await saveImage(image);
    expect(await names()).toEqual([entry.hash]);

    await removeImageFiles([entry.hash]);
    expect(await loadImageDataURL(document, entry.hash)).toBeNull();
  });
});

describe("HostStorage 上的损坏隔离", () => {
  it("读不回的对话文件被改名隔离，同一 key 再读为 absent", async () => {
    const key = "KEY00003";
    const path = conversationFilePath(key);
    await hostStorage().makeDirectory(conversationsDir());
    await hostStorage().writeUTF8(path, "{ 这不是 JSON");

    const loaded = await loadConversationDocument(key);

    expect(loaded.status).toBe("corrupt");
    expect(loaded.document).toBeNull();
    expect(await hostStorage().exists(path)).toBe(false);
    const names = (await hostStorage().listEntries(conversationsDir())).map(
      (entry) => entry.name,
    );
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^KEY00003\.json\.corrupt-\d+$/);

    expect((await loadConversationDocument(key)).status).toBe("absent");
  });
});
