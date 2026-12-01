import { describe, expect, it } from "vitest";
import { createProfile } from "../../src/modules/profiles/schema";
import { ENDPOINT_PRESETS } from "../../src/modules/prefs/endpoints";
import {
  addressEdited,
  applyPresetToDraft,
  draftConnectionChanged,
  editDraftFromForm,
  newProfileDraft,
  profileDraftIsDirty,
  profileNameOrDefault,
  validateProfileDraft,
  type ProfileDraft,
} from "../../src/modules/prefs/profilesEditor";

const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const DEEPSEEK = ENDPOINT_PRESETS[0];
const KIMI = ENDPOINT_PRESETS.find((preset) =>
  preset.baseURL.includes("moonshot"),
)!;

function newDraft(overrides: Partial<ProfileDraft> = {}): ProfileDraft {
  return { ...newProfileDraft(), ...overrides };
}

describe("配置名称", () => {
  it("空名称或全空格回退到未命名配置，其余保留并去掉首尾空格", () => {
    expect(profileNameOrDefault("  ")).toBe("未命名配置");
    expect(profileNameOrDefault("DeepSeek")).toBe("DeepSeek");
    expect(profileNameOrDefault("  DeepSeek  ")).toBe("DeepSeek");
  });
});

describe("新建草稿", () => {
  it("空草稿不脏：没有名称、地址与密钥时保存栏不代表有内容", () => {
    expect(profileDraftIsDirty(newProfileDraft(), undefined)).toBe(false);
    expect(
      profileDraftIsDirty(newDraft({ name: "  ", baseURL: " " }), undefined),
    ).toBe(false);
    expect(
      profileDraftIsDirty(newDraft({ baseURL: DEEPSEEK_URL }), undefined),
    ).toBe(true);
    expect(profileDraftIsDirty(newDraft({ apiKey: "sk-1" }), undefined)).toBe(
      true,
    );
  });

  it("校验：新建必须填地址与密钥，地址要以 http(s):// 开头", () => {
    expect(validateProfileDraft(newProfileDraft())).toEqual({
      baseURL: "请填写接口地址",
      apiKey: "请填写密钥",
    });
    expect(
      validateProfileDraft(
        newDraft({ baseURL: "api.example.com", apiKey: "sk-1" }),
      ),
    ).toEqual({ baseURL: "接口地址必须以 http:// 或 https:// 开头" });
    expect(
      validateProfileDraft(newDraft({ baseURL: DEEPSEEK_URL, apiKey: "sk-1" })),
    ).toEqual({});
  });
});

describe("编辑草稿与脏判定", () => {
  const profile = createProfile({ name: "Magpie", baseURL: DEEPSEEK_URL });

  it("从已保存配置生成的草稿初始不脏，改名称 / 地址 / 公共参数后变脏", () => {
    const draft = editDraftFromForm(profile, "");
    expect(profileDraftIsDirty(draft, profile)).toBe(false);
    expect(profileDraftIsDirty({ ...draft, name: "Magpie 2" }, profile)).toBe(
      true,
    );
    expect(
      profileDraftIsDirty({ ...draft, baseURL: KIMI.baseURL }, profile),
    ).toBe(true);
    expect(
      profileDraftIsDirty({ ...draft, extraParamsText: '{"x":1}' }, profile),
    ).toBe(true);
  });

  it("更换密钥态下空输入不算脏，但保存时报错：换密钥必须粘贴新值或取消更换", () => {
    const draft = editDraftFromForm(profile, "");
    const replacing = { ...draft, keyEditing: true, apiKey: "" };
    expect(profileDraftIsDirty(replacing, profile)).toBe(false);
    expect(validateProfileDraft(replacing)).toEqual({
      apiKey: "请粘贴新密钥，或点「取消更换」保留已保存的密钥",
    });
  });

  it("编辑态不强制密钥：留空保留旧密钥，地址仍必须合法", () => {
    const draft = editDraftFromForm(profile, "");
    expect(validateProfileDraft(draft)).toEqual({});
    expect(validateProfileDraft({ ...draft, baseURL: "ftp://x" })).toEqual({
      baseURL: "接口地址必须以 http:// 或 https:// 开头",
    });
    expect(validateProfileDraft({ ...draft, extraParamsText: "{" })).toEqual({
      extraParamsText: "JSON 格式无效",
    });
  });
});

describe("预设与地址联动", () => {
  it("选预设填地址；名称未被手动改过时一并填名称", () => {
    const draft = applyPresetToDraft(newProfileDraft(), DEEPSEEK);
    expect(draft.baseURL).toBe(DEEPSEEK_URL);
    expect(draft.name).toBe(DEEPSEEK.suggestedName);
    expect(draft.presetBaseURL).toBe(DEEPSEEK_URL);
  });

  it("名称已被手动改过时预设不覆盖名称", () => {
    const touched = newDraft({ name: "我的接口", nameTouched: true });
    const draft = applyPresetToDraft(touched, DEEPSEEK);
    expect(draft.name).toBe("我的接口");
    expect(draft.baseURL).toBe(DEEPSEEK_URL);
  });

  it("手改地址自动切自定义并清掉预设标记", () => {
    const draft = applyPresetToDraft(newProfileDraft(), DEEPSEEK);
    expect(draft.presetBaseURL).toBe(DEEPSEEK_URL);
    const edited = addressEdited(draft, "https://proxy.example.com/v1");
    expect(edited.baseURL).toBe("https://proxy.example.com/v1");
    expect(edited.presetBaseURL).toBe("");
    expect(edited.name).toBe(DEEPSEEK.suggestedName);
  });

  it("手改地址恰好匹配另一个预设（允许尾斜杠）时，预设标记跟随而地址保留原文", () => {
    const draft = applyPresetToDraft(newProfileDraft(), DEEPSEEK);
    const edited = addressEdited(draft, `${KIMI.baseURL}/`);
    expect(edited.baseURL).toBe(`${KIMI.baseURL}/`);
    expect(edited.presetBaseURL).toBe(KIMI.baseURL);
  });
});

describe("保存后是否自动拉取", () => {
  const profile = createProfile({
    name: "Magpie",
    baseURL: DEEPSEEK_URL,
    keyCipher: "oskv1:old",
  });

  it("新建保存总是拉取", () => {
    expect(
      draftConnectionChanged(newDraft({ baseURL: DEEPSEEK_URL }), undefined),
    ).toBe(true);
  });

  it("地址或密钥变化才拉取；只改名称或公共参数不拉取", () => {
    const draft = editDraftFromForm(profile, "");
    expect(draftConnectionChanged(draft, profile)).toBe(false);
    expect(draftConnectionChanged({ ...draft, name: "改名" }, profile)).toBe(
      false,
    );
    expect(
      draftConnectionChanged({ ...draft, extraParamsText: '{"x":1}' }, profile),
    ).toBe(false);
    expect(
      draftConnectionChanged({ ...draft, baseURL: KIMI.baseURL }, profile),
    ).toBe(true);
    expect(
      draftConnectionChanged(
        { ...draft, keyEditing: true, apiKey: "sk-new" },
        profile,
      ),
    ).toBe(true);
  });
});

describe("公共参数 JSON 的保留生成参数键", () => {
  const profile = createProfile({ name: "Magpie", baseURL: DEEPSEEK_URL });

  it("写入保留键时保存被阻止，错误指向模型详情且只报一次", () => {
    const draft = editDraftFromForm(profile, '{"temperature":0.2,"top_k":5}');
    expect(validateProfileDraft(draft)).toEqual({
      extraParamsText:
        "公共参数不能包含 temperature，请到具体模型的高级生成参数中设置",
    });

    const several = editDraftFromForm(
      profile,
      '{"max_tokens":4096,"top_p":1,"temperature":0.2}',
    );
    expect(validateProfileDraft(several).extraParamsText).toBe(
      "公共参数不能包含 temperature / top_p / max_tokens，请到具体模型的高级生成参数中设置",
    );
  });

  it("只有真正的公共参数照旧通过校验", () => {
    const draft = editDraftFromForm(
      profile,
      '{"top_k":5,"extra_body":{"temperature":0.2}}',
    );
    expect(validateProfileDraft(draft)).toEqual({});
  });
});
