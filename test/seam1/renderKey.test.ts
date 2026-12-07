import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AttachmentConversationsState } from "../../src/modules/conversation/attachmentConversations";
import { emptyDraft } from "../../src/modules/draft/draft";
import type {
  Model,
  Profile,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import { installHostStorage } from "../../src/modules/storage/hostStorage";
import { renderKey } from "../../src/modules/ui/state";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";
import { createMemoryHostStorage } from "./hostStorage";

const otherProfile: Profile = {
  id: "profile-2",
  name: "另一个配置",
  baseURL: "https://other.test/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const otherModel: Model = {
  ...defaultModel,
  id: "model-2",
  modelName: "other-model",
  displayName: "另一个模型",
  isDefault: true,
};

function profilesWith(
  models: Model[],
  profile: Profile = defaultProfile,
): ProfilesDocument {
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [profile],
    models: { [profile.id]: models },
  };
}

/** 对话没记住任何模型，解析只能走配置里的默认模型。 */
const withoutRememberedModel = {
  ...emptyConversation(),
  currentProfileId: "",
  modelByProfile: {},
};

function keyOf(
  profiles: ProfilesDocument,
  conversation = emptyConversation(),
): string {
  const snapshot: AttachmentConversationsState = {
    conversation,
    profiles,
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
  };
  return renderKey(snapshot);
}

describe("侧边栏渲染键", () => {
  beforeEach(() => {
    installHostStorage(createMemoryHostStorage());
  });

  afterEach(() => {
    installHostStorage(null);
  });

  it("与当前对话无关的配置写盘不改变渲染键", () => {
    const before = keyOf(profilesWith([defaultModel]));
    const after = keyOf({
      ...profilesWith([defaultModel]),
      profiles: [defaultProfile, { ...otherProfile, name: "改过的无关配置名" }],
      models: {
        [defaultProfile.id]: [defaultModel],
        [otherProfile.id]: [otherModel],
      },
    });

    expect(after, "无关配置的写盘改了渲染键，侧边栏会白重渲染一次").toBe(
      before,
    );
  });

  it("当前配置的显示名变了，渲染键必变", () => {
    const before = keyOf(profilesWith([defaultModel]));
    const after = keyOf(
      profilesWith([{ ...defaultModel, displayName: "改过的显示名" }]),
    );

    expect(after, "只改显示名时渲染键没变，底行文案会停在旧值").not.toBe(
      before,
    );
  });

  it("当前模型的能力变了，渲染键必变", () => {
    const before = keyOf(profilesWith([defaultModel]));

    expect(
      keyOf(profilesWith([{ ...defaultModel, multimodal: true }])),
      "改多模态能力时渲染键没变，图片的「未发送」遮罩会停在旧值",
    ).not.toBe(before);
    expect(
      keyOf(profilesWith([{ ...defaultModel, showReasoning: false }])),
      "改思考过程开关时渲染键没变，思考过程条会停在旧值",
    ).not.toBe(before);
  });

  it("当前配置名变了，渲染键必变", () => {
    const before = keyOf(profilesWith([defaultModel]));
    const after = keyOf(
      profilesWith([defaultModel], { ...defaultProfile, name: "改过的配置名" }),
    );

    expect(after, "只改配置名时渲染键没变，底行前缀会停在旧值").not.toBe(
      before,
    );
  });

  it("对话没记住模型时，配置里的默认模型变了渲染键必变", () => {
    const first = profilesWith([
      defaultModel,
      { ...otherModel, isDefault: false },
    ]);
    const second = profilesWith([
      { ...defaultModel, isDefault: false },
      otherModel,
    ]);

    expect(
      keyOf(second, withoutRememberedModel),
      "默认模型变了渲染键没变，底行会停在旧模型",
    ).not.toBe(keyOf(first, withoutRememberedModel));
  });
});
