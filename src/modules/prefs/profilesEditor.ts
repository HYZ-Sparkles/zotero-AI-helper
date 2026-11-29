import type { AdvancedParams } from "../profiles/schema";
import type { Model, Profile, ProfilesDocument } from "../profiles/schema";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  parseJSONObjectField,
  removeModel,
  removeProfile,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../profiles/schema";
import { fallbackProfileId } from "../profiles/resolve";
import {
  decryptKey,
  encryptKey,
  isEncryptedKey,
  keyStoreAvailable,
} from "../profiles/secrets";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../profiles/store";
import { KEY_DECRYPT_SUMMARY, logKeyDecryptFailure } from "../pipeline/errors";
import { mountDiagnostics } from "./diagnostics";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

export const PROFILES_EDITOR_ID = "zah-profiles-editor";

const KEY_STORE_UNAVAILABLE =
  "系统密钥库不可用，密钥只能以明文保存在插件数据目录";
const PLAINTEXT_NOTICE = "密钥以明文保存（系统密钥库不可用）";
const UNNAMED_PROFILE = "未命名配置";
const UNNAMED_MODEL = "（未命名模型）";

type FeedbackKind = "ok" | "warning" | "danger";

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

function textInput(
  doc: Document,
  options: { type?: string; placeholder?: string } = {},
): HTMLInputElement {
  const input = htmlElement(doc, "input", "zah-pref-input");
  input.type = options.type ?? "text";
  if (options.placeholder) {
    input.placeholder = options.placeholder;
  }
  input.addEventListener("input", () => {
    delete input.dataset.invalid;
  });
  return input;
}

function textArea(doc: Document, placeholder: string): HTMLTextAreaElement {
  const area = htmlElement(doc, "textarea", "zah-pref-textarea");
  area.placeholder = placeholder;
  area.rows = 2;
  area.addEventListener("input", () => {
    delete area.dataset.invalid;
  });
  return area;
}

function checkbox(
  doc: Document,
  labelText: string,
): { input: HTMLInputElement; wrapper: HTMLElement } {
  const wrapper = htmlElement(doc, "label", "zah-pref-checkbox");
  const input = htmlElement(doc, "input");
  input.type = "checkbox";
  const text = htmlElement(doc, "span");
  text.textContent = labelText;
  wrapper.append(input, text);
  return { input, wrapper };
}

function actionButton(
  doc: Document,
  labelText: string,
  className = "zah-pref-button",
): HTMLButtonElement {
  const button = htmlElement(doc, "button", className);
  button.type = "button";
  button.textContent = labelText;
  return button;
}

function field(
  doc: Document,
  labelText: string,
  control: HTMLElement,
): HTMLElement {
  const wrapper = htmlElement(doc, "div", "zah-pref-field");
  const label = htmlElement(doc, "label", "zah-pref-label");
  const text = htmlElement(doc, "span");
  text.textContent = labelText;
  label.append(text, control);
  wrapper.append(label);
  return wrapper;
}

function sectionTitle(doc: Document, text: string): HTMLElement {
  const heading = htmlElement(doc, "h3", "zah-pref-heading");
  heading.textContent = text;
  return heading;
}

function invalid(target: HTMLElement): void {
  target.dataset.invalid = "true";
}

function numberOrUndefined(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function advancedString(value: number | undefined): string {
  return typeof value === "number" ? String(value) : "";
}

function jsonString(value: Record<string, unknown>): string {
  return Object.keys(value).length ? JSON.stringify(value, null, 2) : "";
}

function modelLabel(model: Model): string {
  const name = model.displayName || model.modelName || UNNAMED_MODEL;
  return model.isDefault ? `${name}（默认）` : name;
}

/**
 * 偏好面板的配置/模型编辑器：表单只按当前选中项填充，保存时整份文档原子写回。
 */
export function mountProfilesEditor(win: Window): void {
  const container = win.document.getElementById(PROFILES_EDITOR_ID);
  if (!container) {
    return;
  }
  const doc = win.document;
  container.replaceChildren();

  const notice = htmlElement(doc, "div", "zah-pref-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const status = htmlElement(doc, "div", "zah-pref-status");
  status.setAttribute("role", "status");

  const profileSelect = htmlElement(doc, "select", "zah-pref-select");
  const profileAdd = actionButton(doc, "新增配置");
  const profileDelete = actionButton(
    doc,
    "删除配置",
    "zah-pref-button zah-pref-danger",
  );
  const profileSelectRow = htmlElement(doc, "div", "zah-pref-actions");
  profileSelectRow.append(profileSelect, profileAdd, profileDelete);

  const nameInput = textInput(doc, { placeholder: "例如 Magpie" });
  const baseURLInput = textInput(doc, {
    placeholder: "https://api.example.com/v1",
  });
  const keyInput = textInput(doc, {
    type: "password",
    placeholder: "留空表示不修改",
  });
  const keyStatus = htmlElement(doc, "div", "zah-pref-hint");
  keyStatus.setAttribute("role", "status");
  const temperatureInput = textInput(doc, { placeholder: "留空不发送" });
  const maxTokensInput = textInput(doc, { placeholder: "留空不发送" });
  const topPInput = textInput(doc, { placeholder: "留空不发送" });
  const extraParamsInput = textArea(
    doc,
    '额外请求参数 JSON 对象，例如 {"extra_body":{}}；留空不发送',
  );
  const advancedRow = htmlElement(doc, "div", "zah-pref-row");
  advancedRow.append(
    field(doc, "temperature", temperatureInput),
    field(doc, "max_tokens", maxTokensInput),
    field(doc, "top_p", topPInput),
  );

  const modelSelect = htmlElement(doc, "select", "zah-pref-select");
  const modelAdd = actionButton(doc, "新增模型");
  const modelDelete = actionButton(
    doc,
    "删除模型",
    "zah-pref-button zah-pref-danger",
  );
  const modelDefault = actionButton(doc, "设为默认");
  const modelSelectRow = htmlElement(doc, "div", "zah-pref-actions");
  modelSelectRow.append(modelSelect, modelAdd, modelDelete, modelDefault);

  const modelNameInput = textInput(doc, { placeholder: "例如 glm-4.6" });
  const displayNameInput = textInput(doc, {
    placeholder: "可选，侧边栏显示用",
  });
  const contextWindowInput = textInput(doc, { placeholder: "可选，token 数" });
  const multimodal = checkbox(doc, "支持图片输入");
  const showReasoning = checkbox(doc, "显示思考过程");
  const reasoningParamsInput = textArea(
    doc,
    '思考参数 JSON 对象，例如 {"reasoning_effort":"medium"}；留空不发送',
  );
  const modelRow = htmlElement(doc, "div", "zah-pref-row");
  modelRow.append(
    field(doc, "接口模型名", modelNameInput),
    field(doc, "显示名", displayNameInput),
    field(doc, "上下文窗口", contextWindowInput),
  );
  const toggleRow = htmlElement(doc, "div", "zah-pref-actions");
  toggleRow.append(multimodal.wrapper, showReasoning.wrapper);

  const saveButton = actionButton(doc, "保存", "zah-pref-save");

  container.append(
    notice,
    sectionTitle(doc, "模型配置"),
    profileSelectRow,
    field(doc, "配置名称", nameInput),
    field(doc, "接口地址", baseURLInput),
    field(doc, "密钥", keyInput),
    keyStatus,
    advancedRow,
    field(doc, "额外请求参数", extraParamsInput),
    sectionTitle(doc, "模型"),
    modelSelectRow,
    modelRow,
    toggleRow,
    field(doc, "思考参数", reasoningParamsInput),
    saveButton,
    status,
  );

  let current: ProfilesDocument = emptyProfilesDocument();
  let profileId = "";
  let modelId = "";

  const report = (text: string, kind: FeedbackKind) => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const showNotice = (text: string, kind: FeedbackKind) => {
    notice.textContent = text;
    notice.dataset.kind = kind;
    notice.hidden = !text;
  };

  const showKeyStatus = (text: string, kind: FeedbackKind) => {
    keyStatus.textContent = text;
    keyStatus.dataset.kind = kind;
  };

  const selectedProfile = (): Profile | undefined =>
    current.profiles.find((profile) => profile.id === profileId);
  const selectedModel = (): Model | undefined =>
    modelsOf(current, profileId).find((model) => model.id === modelId);

  const refreshSelectors = () => {
    profileSelect.replaceChildren();
    for (const profile of current.profiles) {
      const option = htmlElement(doc, "option");
      option.value = profile.id;
      option.textContent = profile.name || UNNAMED_PROFILE;
      profileSelect.append(option);
    }
    profileSelect.value = profileId;

    modelSelect.replaceChildren();
    for (const model of modelsOf(current, profileId)) {
      const option = htmlElement(doc, "option");
      option.value = model.id;
      option.textContent = modelLabel(model);
      modelSelect.append(option);
    }
    modelSelect.value = modelId;

    profileDelete.disabled = !selectedProfile();
    modelAdd.disabled = !profileId;
    modelDelete.disabled = !selectedModel();
    modelDefault.disabled = !selectedModel() || selectedModel()!.isDefault;
    saveButton.disabled = !profileId;
  };

  const fillForm = () => {
    const profile = selectedProfile();
    const model = selectedModel();
    nameInput.value = profile?.name ?? "";
    baseURLInput.value = profile?.baseURL ?? "";
    keyInput.value = "";
    temperatureInput.value = advancedString(profile?.advanced.temperature);
    maxTokensInput.value = advancedString(profile?.advanced.max_tokens);
    topPInput.value = advancedString(profile?.advanced.top_p);
    extraParamsInput.value = profile ? jsonString(profile.extraParams) : "";
    modelNameInput.value = model?.modelName ?? "";
    displayNameInput.value = model?.displayName ?? "";
    contextWindowInput.value =
      typeof model?.contextWindow === "number"
        ? String(model.contextWindow)
        : "";
    multimodal.input.checked = model?.multimodal ?? false;
    showReasoning.input.checked = model?.showReasoning ?? true;
    reasoningParamsInput.value = model ? jsonString(model.reasoningParams) : "";
  };

  const keyStatusFor = async (profile: Profile | undefined) => {
    if (!profile?.keyCipher) {
      showKeyStatus("尚未设置密钥", "warning");
      return;
    }
    if (!isEncryptedKey(profile.keyCipher)) {
      showKeyStatus(PLAINTEXT_NOTICE, "warning");
      return;
    }
    try {
      await decryptKey(profile.keyCipher);
      showKeyStatus("密钥已加密保存", "ok");
    } catch (error) {
      logKeyDecryptFailure(error);
      invalid(keyInput);
      showKeyStatus(KEY_DECRYPT_SUMMARY, "danger");
    }
  };

  const render = () => {
    refreshSelectors();
    fillForm();
    void keyStatusFor(selectedProfile());
  };

  const persist = async (next: ProfilesDocument): Promise<boolean> => {
    try {
      await writeProfiles(next);
    } catch {
      report("保存失败，详情见 Zotero 日志", "danger");
      return false;
    }
    current = next;
    return true;
  };

  const selectFallback = () => {
    const fallback = fallbackProfileId(current, readLastProfileId());
    profileId = fallback || (current.profiles[0]?.id ?? "");
    const models = modelsOf(current, profileId);
    modelId = (models.find((model) => model.isDefault) ?? models[0])?.id ?? "";
  };

  profileSelect.addEventListener("change", () => {
    profileId = profileSelect.value;
    const models = modelsOf(current, profileId);
    modelId = (models.find((model) => model.isDefault) ?? models[0])?.id ?? "";
    render();
  });

  modelSelect.addEventListener("change", () => {
    modelId = modelSelect.value;
    render();
  });

  profileAdd.addEventListener("click", () => {
    void (async () => {
      const profile = createProfile({ name: UNNAMED_PROFILE });
      const next = upsertProfile(current, profile);
      if (!(await persist(next))) {
        return;
      }
      profileId = profile.id;
      modelId = "";
      render();
      report("已新增配置，填写接口地址后保存", "ok");
    })();
  });

  profileDelete.addEventListener("click", () => {
    void (async () => {
      const removed = profileId;
      if (!(await persist(removeProfile(current, removed)))) {
        return;
      }
      selectFallback();
      if (readLastProfileId() === removed) {
        writeLastProfileId(profileId);
      }
      render();
      report("已删除配置及其模型", "ok");
    })();
  });

  modelAdd.addEventListener("click", () => {
    void (async () => {
      if (!profileId) {
        return;
      }
      const model = createModel({ modelName: "" });
      const next = upsertModel(current, profileId, model);
      if (!(await persist(next))) {
        return;
      }
      modelId = model.id;
      render();
      report("已新增模型，填写接口模型名后保存", "ok");
    })();
  });

  modelDelete.addEventListener("click", () => {
    void (async () => {
      if (!modelId) {
        return;
      }
      const next = removeModel(current, profileId, modelId);
      const remaining = modelsOf(next, profileId);
      modelId =
        (remaining.find((model) => model.isDefault) ?? remaining[0])?.id ?? "";
      if (!(await persist(next))) {
        return;
      }
      render();
      report("已删除模型", "ok");
    })();
  });

  modelDefault.addEventListener("click", () => {
    void (async () => {
      if (!modelId) {
        return;
      }
      const next = setDefaultModel(current, profileId, modelId);
      if (!(await persist(next))) {
        return;
      }
      render();
      report("已设为默认模型", "ok");
    })();
  });

  saveButton.addEventListener("click", () => {
    void (async () => {
      const profile = selectedProfile();
      if (!profile) {
        report("请先新增配置", "danger");
        return;
      }

      const name = nameInput.value.trim() || UNNAMED_PROFILE;
      const baseURL = baseURLInput.value.trim();
      if (baseURL && !/^https?:\/\//.test(baseURL)) {
        invalid(baseURLInput);
        report("接口地址必须是以 http(s):// 开头的地址", "danger");
        return;
      }

      const extraParams = parseJSONObjectField(extraParamsInput.value);
      if (!extraParams.ok) {
        invalid(extraParamsInput);
        report(`额外请求参数：${extraParams.message}`, "danger");
        return;
      }

      const advanced: AdvancedParams = {};
      const advancedInputs: Array<
        [HTMLInputElement, "temperature" | "max_tokens" | "top_p"]
      > = [
        [temperatureInput, "temperature"],
        [maxTokensInput, "max_tokens"],
        [topPInput, "top_p"],
      ];
      for (const [input, key] of advancedInputs) {
        const value = numberOrUndefined(input.value);
        if (Number.isNaN(value)) {
          invalid(input);
          report(`${key} 必须是数字`, "danger");
          return;
        }
        if (typeof value === "number") {
          advanced[key] = value;
        }
      }

      const model = selectedModel();
      const modelName = modelNameInput.value.trim();
      if (!modelName) {
        invalid(modelNameInput);
        report("请填写接口模型名", "danger");
        return;
      }
      const contextWindow = numberOrUndefined(contextWindowInput.value);
      if (Number.isNaN(contextWindow)) {
        invalid(contextWindowInput);
        report("上下文窗口必须是数字", "danger");
        return;
      }
      const reasoningParams = parseJSONObjectField(reasoningParamsInput.value);
      if (!reasoningParams.ok) {
        invalid(reasoningParamsInput);
        report(`思考参数：${reasoningParams.message}`, "danger");
        return;
      }

      let keyCipher = profile.keyCipher;
      let plaintextFallback = false;
      const keyText = keyInput.value.trim();
      if (keyText) {
        const encrypted = await encryptKey(keyText);
        keyCipher = encrypted.keyCipher;
        plaintextFallback = !encrypted.encrypted;
      }

      const nextProfile: Profile = {
        ...profile,
        name,
        baseURL,
        keyCipher,
        advanced,
        extraParams: extraParams.value,
      };
      let next = upsertProfile(current, nextProfile);

      if (model) {
        const nextModel: Model = {
          ...model,
          modelName,
          multimodal: multimodal.input.checked,
          showReasoning: showReasoning.input.checked,
          reasoningParams: reasoningParams.value,
        };
        if (displayNameInput.value.trim()) {
          nextModel.displayName = displayNameInput.value.trim();
        } else {
          delete nextModel.displayName;
        }
        if (typeof contextWindow === "number") {
          nextModel.contextWindow = contextWindow;
        } else {
          delete nextModel.contextWindow;
        }
        next = upsertModel(next, profile.id, nextModel);
      }

      if (!(await persist(next))) {
        return;
      }
      render();
      if (plaintextFallback) {
        showNotice(KEY_STORE_UNAVAILABLE, "warning");
        report("已保存。密钥以明文保存在插件数据目录", "warning");
      } else {
        showNotice("", "ok");
        report("已保存", "ok");
      }
    })();
  });

  mountDiagnostics(win, {
    profileId: () => profileId,
    onDocumentChanged: (document) => {
      current = document;
      refreshSelectors();
    },
  });

  if (!keyStoreAvailable()) {
    showNotice(KEY_STORE_UNAVAILABLE, "warning");
  }

  void readProfiles()
    .then((document) => {
      current = document;
      selectFallback();
      render();
    })
    .catch(() => report("读取配置失败，详情见 Zotero 日志", "danger"));
}
