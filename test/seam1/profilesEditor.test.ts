import { describe, expect, it } from "vitest";
import { createModel } from "../../src/modules/profiles/schema";
import {
  emptyModelNameError,
  profileDraftFromForm,
} from "../../src/modules/prefs/profilesEditor";

const DEEPSEEK_URL = "https://api.deepseek.com/v1";

describe("profileDraftFromForm", () => {
  it("空态选预设后名称为空时回退到未命名配置，地址保留", () => {
    expect(profileDraftFromForm("  ", DEEPSEEK_URL)).toEqual({
      name: "未命名配置",
      baseURL: DEEPSEEK_URL,
    });
  });

  it("有名称时保留名称，空地址时为空串", () => {
    expect(profileDraftFromForm("DeepSeek", "  ")).toEqual({
      name: "DeepSeek",
      baseURL: "",
    });
    expect(profileDraftFromForm("  DeepSeek  ", `  ${DEEPSEEK_URL}  `)).toEqual(
      {
        name: "DeepSeek",
        baseURL: DEEPSEEK_URL,
      },
    );
  });
});

describe("emptyModelNameError", () => {
  it("空模型名或全空格返回非空提示", () => {
    expect(
      emptyModelNameError([
        createModel({ modelName: "deepseek-chat" }),
        createModel({ modelName: "" }),
      ]),
    ).toBeTruthy();
    expect(
      emptyModelNameError([createModel({ modelName: "   " })]),
    ).toBeTruthy();
  });

  it("全部有效或无模型时返回 null", () => {
    expect(
      emptyModelNameError([
        createModel({ modelName: "deepseek-chat" }),
        createModel({ modelName: "deepseek-reasoner" }),
      ]),
    ).toBeNull();
    expect(emptyModelNameError([])).toBeNull();
  });
});
