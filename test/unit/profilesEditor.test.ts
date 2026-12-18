import { describe, expect, it } from "vitest";
import { createProfile } from "../../src/modules/profiles/schema";
import { BUILT_IN_PROVIDERS } from "../../src/modules/prefs/builtInProviders";
import {
  addressEdited,
  applyBuiltInProvider,
  editProfileChanged,
  newProfileEdit,
  profileEditFromSaved,
  profileEditIsDirty,
  profileNameOrDefault,
  validateProfileEdit,
  type UnsavedProfileEdit,
} from "../../src/modules/prefs/profilesEditor";

const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const DEEPSEEK = BUILT_IN_PROVIDERS[0];
const GLM_CODING = BUILT_IN_PROVIDERS.find((provider) =>
  provider.baseURL.includes("/coding/"),
)!;

function newEdit(
  overrides: Partial<UnsavedProfileEdit> = {},
): UnsavedProfileEdit {
  return { ...newProfileEdit(), ...overrides };
}

describe("S2-7.1 配置名称", () => {
  it("空名称或全空格回退到未命名配置，其余保留并去掉首尾空格", () => {
    expect(profileNameOrDefault("  ")).toBe("未命名配置");
    expect(profileNameOrDefault("DeepSeek")).toBe("DeepSeek");
    expect(profileNameOrDefault("  DeepSeek  ")).toBe("DeepSeek");
  });
});

describe("S2-7.1 新建的未保存修改", () => {
  it("还没填任何内容时不脏：没有名称、地址与密钥时保存栏不代表有内容", () => {
    expect(profileEditIsDirty(newProfileEdit(), undefined)).toBe(false);
    expect(
      profileEditIsDirty(newEdit({ name: "  ", baseURL: " " }), undefined),
    ).toBe(false);
    expect(
      profileEditIsDirty(newEdit({ baseURL: DEEPSEEK_URL }), undefined),
    ).toBe(true);
    expect(profileEditIsDirty(newEdit({ apiKey: "sk-1" }), undefined)).toBe(
      true,
    );
  });

  it("校验：新建必须填地址与密钥，地址要以 http(s):// 开头", () => {
    expect(validateProfileEdit(newProfileEdit())).toEqual({
      baseURL: "请填写接口地址",
      apiKey: "请填写密钥",
    });
    expect(
      validateProfileEdit(
        newEdit({ baseURL: "api.example.com", apiKey: "sk-1" }),
      ),
    ).toEqual({ baseURL: "接口地址必须以 http:// 或 https:// 开头" });
    expect(
      validateProfileEdit(newEdit({ baseURL: DEEPSEEK_URL, apiKey: "sk-1" })),
    ).toEqual({});
  });
});

describe("S2-7.1 编辑的未保存修改与脏判定", () => {
  const profile = createProfile({ name: "Magpie", baseURL: DEEPSEEK_URL });

  it("从已保存配置生成的未保存修改初始不脏，改名称或地址后变脏", () => {
    const edit = profileEditFromSaved(profile);
    expect(profileEditIsDirty(edit, profile)).toBe(false);
    expect(profileEditIsDirty({ ...edit, name: "Magpie 2" }, profile)).toBe(
      true,
    );
    expect(
      profileEditIsDirty({ ...edit, baseURL: GLM_CODING.baseURL }, profile),
    ).toBe(true);
  });

  it("更换密钥态下空输入不算脏，但保存时报错：换密钥必须粘贴新值或取消更换", () => {
    const edit = profileEditFromSaved(profile);
    const replacing = { ...edit, keyEditing: true, apiKey: "" };
    expect(profileEditIsDirty(replacing, profile)).toBe(false);
    expect(validateProfileEdit(replacing)).toEqual({
      apiKey: "请粘贴新密钥，或点「取消更换」保留已保存的密钥",
    });
  });

  it("编辑态不强制密钥：留空保留旧密钥，地址仍必须合法", () => {
    const edit = profileEditFromSaved(profile);
    expect(validateProfileEdit(edit)).toEqual({});
    expect(validateProfileEdit({ ...edit, baseURL: "ftp://x" })).toEqual({
      baseURL: "接口地址必须以 http:// 或 https:// 开头",
    });
  });
});

describe("S2-7.1 内置服务商与地址联动", () => {
  it("选内置服务商填地址；名称未被手动改过时一并填名称", () => {
    const edit = applyBuiltInProvider(newProfileEdit(), DEEPSEEK);
    expect(edit.baseURL).toBe(DEEPSEEK_URL);
    expect(edit.name).toBe(DEEPSEEK.suggestedName);
    expect(edit.builtInProviderBaseURL).toBe(DEEPSEEK_URL);
  });

  it("名称已被手动改过时内置服务商不覆盖名称", () => {
    const touched = newEdit({ name: "我的接口", nameTouched: true });
    const edit = applyBuiltInProvider(touched, DEEPSEEK);
    expect(edit.name).toBe("我的接口");
    expect(edit.baseURL).toBe(DEEPSEEK_URL);
  });

  it("手改地址自动切自定义并清掉内置服务商标记", () => {
    const edit = applyBuiltInProvider(newProfileEdit(), DEEPSEEK);
    expect(edit.builtInProviderBaseURL).toBe(DEEPSEEK_URL);
    const edited = addressEdited(edit, "https://proxy.example.com/v1");
    expect(edited.baseURL).toBe("https://proxy.example.com/v1");
    expect(edited.builtInProviderBaseURL).toBe("");
    expect(edited.name).toBe(DEEPSEEK.suggestedName);
  });

  it("手改地址恰好匹配另一个内置服务商（允许尾斜杠）时，标记跟随而地址保留原文", () => {
    const edit = applyBuiltInProvider(newProfileEdit(), DEEPSEEK);
    const edited = addressEdited(edit, `${GLM_CODING.baseURL}/`);
    expect(edited.baseURL).toBe(`${GLM_CODING.baseURL}/`);
    expect(edited.builtInProviderBaseURL).toBe(GLM_CODING.baseURL);
  });
});

describe("S2-7.2 保存后是否自动拉取", () => {
  const profile = createProfile({
    name: "Magpie",
    baseURL: DEEPSEEK_URL,
    keyCipher: "oskv1:old",
  });

  it("新建保存总是拉取", () => {
    expect(
      editProfileChanged(newEdit({ baseURL: DEEPSEEK_URL }), undefined),
    ).toBe(true);
  });

  it("地址或密钥变化才拉取；只改名称不拉取", () => {
    const edit = profileEditFromSaved(profile);
    expect(editProfileChanged(edit, profile)).toBe(false);
    expect(editProfileChanged({ ...edit, name: "改名" }, profile)).toBe(false);
    expect(
      editProfileChanged({ ...edit, baseURL: GLM_CODING.baseURL }, profile),
    ).toBe(true);
    expect(
      editProfileChanged(
        { ...edit, keyEditing: true, apiKey: "sk-new" },
        profile,
      ),
    ).toBe(true);
  });
});

describe("S2-7.1 接口公共参数不再是可编辑字段", () => {
  const profile = createProfile({ name: "Magpie", baseURL: DEEPSEEK_URL });

  it("编辑的未保存修改只承载名称、地址与密钥，不再有公共参数文本", () => {
    const edit = profileEditFromSaved(profile);
    expect(Object.keys(edit).sort()).toEqual([
      "apiKey",
      "baseURL",
      "builtInProviderBaseURL",
      "keyEditing",
      "kind",
      "name",
      "nameTouched",
    ]);
    expect(newProfileEdit()).not.toHaveProperty("extraParamsText");
  });
});
