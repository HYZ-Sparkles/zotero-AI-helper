import type { Model, Profile, ProfilesDocument } from "../profiles/schema";
import {
  emptyProfilesDocument,
  PROFILES_SCHEMA_VERSION,
} from "../profiles/schema";
import { encryptKey } from "../profiles/secrets";
import { readProfiles, writeProfiles } from "../profiles/store";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

export const PROFILES_EDITOR_ID = "zah-profiles-editor";

const DEFAULT_PROFILE_NAME = "默认配置";
const DEFAULT_MODEL_ID_PREFIX = "model";

interface EditorField {
  input: HTMLInputElement;
  wrapper: HTMLElement;
}

function htmlElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElementNS(
    XHTML_NS,
    tag,
  ) as HTMLElementTagNameMap[K];
  if (className) {
    element.className = className;
  }
  return element;
}

function createField(
  doc: Document,
  labelText: string,
  input: HTMLInputElement,
): EditorField {
  const wrapper = htmlElement(doc, "div", "zah-pref-field");
  const label = htmlElement(doc, "label", "zah-pref-label");
  label.textContent = labelText;
  label.append(input);
  wrapper.append(label);
  return { input, wrapper };
}

function textInput(
  doc: Document,
  options: { type?: string; placeholder?: string },
): HTMLInputElement {
  const input = htmlElement(doc, "input", "zah-pref-input");
  input.type = options.type ?? "text";
  if (options.placeholder) {
    input.placeholder = options.placeholder;
  }
  return input;
}

function primaryModel(
  document: ProfilesDocument,
  profileId: string,
): Model | undefined {
  const models = document.models[profileId] ?? [];
  return models.find((model) => model.isDefault) ?? models[0];
}

/**
 * 最简偏好表单：接口地址、测试密钥、模型名。
 * 多配置与多模型编辑由后续 ticket 接在同一个容器里。
 */
export function mountProfilesEditor(win: Window): void {
  const container = win.document.getElementById(PROFILES_EDITOR_ID);
  if (!container) {
    return;
  }
  const doc = win.document;
  container.replaceChildren();

  const baseURLField = createField(
    doc,
    "接口地址",
    textInput(doc, { placeholder: "https://api.example.com/v1" }),
  );
  const keyField = createField(
    doc,
    "测试密钥",
    textInput(doc, { type: "password", placeholder: "留空表示不修改" }),
  );
  const modelField = createField(
    doc,
    "模型名",
    textInput(doc, { placeholder: "gpt-4o-mini" }),
  );

  const actions = htmlElement(doc, "div", "zah-pref-actions");
  const saveButton = htmlElement(doc, "button", "zah-pref-save");
  saveButton.type = "button";
  saveButton.textContent = "保存";
  const status = htmlElement(doc, "div", "zah-pref-status");
  status.setAttribute("role", "status");
  actions.append(saveButton);

  container.append(
    baseURLField.wrapper,
    keyField.wrapper,
    modelField.wrapper,
    actions,
    status,
  );

  let current: ProfilesDocument = emptyProfilesDocument();
  let currentProfileId = "";
  let currentModelId = "";

  const existingProfile = (): Profile | undefined =>
    current.profiles.find((profile) => profile.id === currentProfileId);

  const fill = () => {
    const profile = existingProfile();
    baseURLField.input.value = profile?.baseURL ?? "";
    keyField.input.value = "";
    modelField.input.value = currentModelId
      ? (primaryModel(current, currentProfileId)?.modelName ?? "")
      : "";
  };

  const report = (text: string, kind: "ok" | "warning" | "danger") => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  saveButton.addEventListener("click", () => {
    void (async () => {
      const baseURL = baseURLField.input.value.trim();
      const modelName = modelField.input.value.trim();
      if (!baseURL || !/^https?:\/\//.test(baseURL)) {
        report("接口地址必须是以 http(s):// 开头的地址", "danger");
        return;
      }
      if (!modelName) {
        report("请填写模型名", "danger");
        return;
      }

      const profile: Profile = existingProfile() ?? {
        id: crypto.randomUUID(),
        name: DEFAULT_PROFILE_NAME,
        baseURL,
        keyCipher: "",
        advanced: {},
        extraParams: {},
      };
      profile.baseURL = baseURL;

      const keyText = keyField.input.value.trim();
      let plaintextFallback = false;
      if (keyText) {
        const encrypted = await encryptKey(keyText);
        profile.keyCipher = encrypted.keyCipher;
        plaintextFallback = keyText.length > 0 && !encrypted.encrypted;
      }

      const models = current.models[profile.id] ?? [];
      const existingModel = models.find((model) => model.id === currentModelId);
      const model: Model = existingModel ?? {
        id: `${DEFAULT_MODEL_ID_PREFIX}-${crypto.randomUUID()}`,
        modelName,
        displayName: undefined,
        contextWindow: undefined,
        multimodal: false,
        showReasoning: true,
        reasoningParams: {},
        isDefault: true,
      };
      model.modelName = modelName;

      const next: ProfilesDocument = {
        schemaVersion: PROFILES_SCHEMA_VERSION,
        profiles: [
          ...current.profiles.filter((item) => item.id !== profile.id),
          profile,
        ],
        models: { ...current.models, [profile.id]: [model] },
      };

      try {
        await writeProfiles(next);
      } catch {
        report("保存失败，详情见 Zotero 日志", "danger");
        return;
      }
      current = next;
      currentProfileId = profile.id;
      currentModelId = model.id;
      fill();
      report(
        plaintextFallback
          ? "已保存。系统密钥库不可用，密钥以明文保存在插件数据目录。"
          : "已保存",
        plaintextFallback ? "warning" : "ok",
      );
    })();
  });

  void readProfiles()
    .then((document) => {
      current = document;
      const profile = document.profiles[0];
      currentProfileId = profile?.id ?? "";
      currentModelId = profile
        ? (primaryModel(document, profile.id)?.id ?? "")
        : "";
      fill();
    })
    .catch(() => report("读取配置失败，详情见 Zotero 日志", "danger"));
}
