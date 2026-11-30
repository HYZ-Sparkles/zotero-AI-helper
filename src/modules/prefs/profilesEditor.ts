import type { AdvancedParams } from "../profiles/schema";
import type { Model, Profile, ProfilesDocument } from "../profiles/schema";
import {
  createModel,
  createProfile,
  DEFAULT_ADVANCED,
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
import {
  CUSTOM_ENDPOINT,
  ENDPOINT_PRESETS,
  endpointLabel,
  presetForBaseURL,
} from "./endpoints";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

const CONNECTION_SLOT_ID = "zah-connection-slot";
const ADVANCED_SLOT_ID = "zah-advanced-slot";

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

function selectField(
  doc: Document,
  labelText: string,
  control: HTMLElement,
): HTMLElement {
  const wrapper = htmlElement(doc, "div", "zah-connection-field");
  const label = htmlElement(doc, "label", "zah-pref-label zah-select-label");
  const text = htmlElement(doc, "span");
  text.textContent = labelText;
  label.append(text, control);
  wrapper.append(label);
  return wrapper;
}

function paramField(
  doc: Document,
  labelText: string,
  input: HTMLInputElement,
  toggle: HTMLElement,
): HTMLElement {
  const wrapper = htmlElement(doc, "div", "zah-param-toggle");
  const label = htmlElement(doc, "label", "zah-pref-label");
  const text = htmlElement(doc, "span");
  text.textContent = labelText;
  label.append(text, input);
  wrapper.append(label, toggle);
  return wrapper;
}

function option(doc: Document, value: string, text: string): HTMLOptionElement {
  const element = htmlElement(doc, "option");
  element.value = value;
  element.textContent = text;
  return element;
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

function jsonString(value: Record<string, unknown>): string {
  return Object.keys(value).length ? JSON.stringify(value, null, 2) : "";
}

/** 空态选预设后点「新增配置」时把表单待保存的名称与地址带入新配置。 */
export function profileDraftFromForm(
  name: string,
  baseURL: string,
): { name: string; baseURL: string } {
  return {
    name: name.trim() || UNNAMED_PROFILE,
    baseURL: baseURL.trim(),
  };
}

/** US16：空模型名会让请求带 model: ""，保存前拦截并给内联提示。 */
export function emptyModelNameError(models: Model[]): string | null {
  return models.some((model) => !model.modelName.trim())
    ? "接口模型名不能为空，请填写或删除空模型"
    : null;
}

function modelLabel(model: Model): string {
  const name = model.displayName || model.modelName || UNNAMED_MODEL;
  return model.isDefault ? `${name}（默认）` : name;
}

/**
 * 偏好面板的配置/模型编辑器：表单只按当前选中项填充，保存时整份文档原子写回。
 */
export function mountProfilesEditor(win: Window): void {
  const doc = win.document;
  const connectionRoot = doc.getElementById(CONNECTION_SLOT_ID);
  if (!connectionRoot) {
    return;
  }
  const advancedRoot = doc.getElementById(ADVANCED_SLOT_ID) ?? connectionRoot;
  const modelsRoot = doc.getElementById("zah-models-slot") ?? advancedRoot;
  connectionRoot.replaceChildren();
  if (advancedRoot !== connectionRoot) {
    advancedRoot.replaceChildren();
  }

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
  const profileActions = htmlElement(doc, "div", "zah-pref-actions");
  profileActions.append(profileAdd, profileDelete);
  const profileField = selectField(doc, "当前配置", profileSelect);
  profileField.append(profileActions);

  const nameInput = textInput(doc, { placeholder: "例如 Magpie" });
  const endpointSelect = htmlElement(doc, "select", "zah-pref-select");
  endpointSelect.append(
    option(doc, "", "保留当前地址，或选择预设…"),
    ...ENDPOINT_PRESETS.map((preset) =>
      option(doc, preset.baseURL, endpointLabel(preset)),
    ),
    option(doc, CUSTOM_ENDPOINT, "自定义…"),
  );
  const endpointInput = textInput(doc, {
    placeholder: "https://api.example.com/v1",
  });
  const endpointHint = htmlElement(doc, "div", "zah-pref-hint");
  const backToPresets = actionButton(doc, "返回预设", "zah-pref-link");
  backToPresets.hidden = true;
  endpointInput.hidden = true;
  endpointInput.disabled = true;
  const endpointField = selectField(doc, "接口地址", endpointSelect);
  endpointField.append(endpointInput, backToPresets, endpointHint);

  const keyInput = textInput(doc, {
    type: "password",
    placeholder: "留空表示不修改",
  });
  const keyToggle = actionButton(doc, "显示", "zah-pref-button");
  keyToggle.title = "显示 / 隐藏密钥";
  const keyRow = htmlElement(doc, "div", "zah-pref-actions");
  keyRow.append(keyInput, keyToggle);
  const keyStatus = htmlElement(doc, "div", "zah-pref-hint");
  keyStatus.setAttribute("role", "status");
  const keyField = selectField(doc, "密钥", keyRow);
  keyField.append(keyStatus);

  const saveButton = actionButton(doc, "保存连接", "zah-pref-save");
  saveButton.disabled = true;
  const saveRow = htmlElement(doc, "div", "zah-pref-actions");
  saveRow.append(saveButton);

  const modelSelect = htmlElement(doc, "select", "zah-pref-select");
  const modelAdd = actionButton(doc, "新增模型");
  const modelDelete = actionButton(
    doc,
    "删除模型",
    "zah-pref-button zah-pref-danger",
  );
  const modelDefault = actionButton(doc, "设为默认");
  const modelActions = htmlElement(doc, "div", "zah-pref-actions");
  modelActions.append(modelAdd, modelDelete);
  const modelField = selectField(doc, "当前默认模型", modelSelect);
  modelField.append(modelActions);
  const modelDefaultRow = htmlElement(doc, "div", "zah-pref-actions");
  modelDefaultRow.append(modelDefault);

  const temperatureInput = textInput(doc, { placeholder: "推荐 0.2" });
  const maxTokensInput = textInput(doc, { placeholder: "推荐 4096" });
  const topPInput = textInput(doc, { placeholder: "推荐 1" });
  const temperatureToggle = checkbox(doc, "发送此参数");
  const maxTokensToggle = checkbox(doc, "发送此参数");
  const topPToggle = checkbox(doc, "发送此参数");
  const advancedRow = htmlElement(doc, "div", "zah-pref-row");
  advancedRow.append(
    paramField(doc, "temperature", temperatureInput, temperatureToggle.wrapper),
    paramField(doc, "max_tokens", maxTokensInput, maxTokensToggle.wrapper),
    paramField(doc, "top_p", topPInput, topPToggle.wrapper),
  );
  const advancedHint = htmlElement(doc, "div", "zah-pref-hint");
  advancedHint.textContent =
    "少数推理模型不接受 temperature / top_p。若接口报错提示参数不支持，取消勾选对应项即可；清空输入框同样等于不发送。";

  const extraParamsInput = textArea(
    doc,
    '额外请求参数 JSON 对象，例如 {"extra_body":{}}；留空不发送',
  );
  const reasoningParamsInput = textArea(
    doc,
    '思考参数 JSON 对象，例如 {"reasoning_effort":"medium"}；留空不发送',
  );
  const modelNameInput = textInput(doc, {
    placeholder: "接口不支持 /models 时可手输，例如 glm-4.6",
  });
  const displayNameInput = textInput(doc, {
    placeholder: "可选，侧边栏显示用",
  });
  const contextWindowInput = textInput(doc, { placeholder: "可选，token 数" });
  const multimodal = checkbox(doc, "支持图片输入");
  const showReasoning = checkbox(doc, "显示思考过程");
  const modelRow = htmlElement(doc, "div", "zah-pref-row");
  modelRow.append(
    field(doc, "接口模型名（兜底）", modelNameInput),
    field(doc, "显示名", displayNameInput),
    field(doc, "上下文窗口", contextWindowInput),
  );
  const toggleRow = htmlElement(doc, "div", "zah-pref-actions");
  toggleRow.append(multimodal.wrapper, showReasoning.wrapper);

  connectionRoot.append(
    notice,
    profileField,
    field(doc, "配置名称", nameInput),
    endpointField,
    keyField,
    saveRow,
    status,
  );
  advancedRoot.append(
    advancedRow,
    advancedHint,
    field(doc, "额外请求参数", extraParamsInput),
    field(doc, "思考参数", reasoningParamsInput),
    modelField,
    modelRow,
    toggleRow,
  );
  modelsRoot.append(modelDefaultRow);

  let current: ProfilesDocument = emptyProfilesDocument();
  let profileId = "";
  let modelId = "";
  let baseURLValue = "";
  const advancedInputs: Array<
    [HTMLInputElement, HTMLInputElement, "temperature" | "max_tokens" | "top_p"]
  > = [
    [temperatureInput, temperatureToggle.input, "temperature"],
    [maxTokensInput, maxTokensToggle.input, "max_tokens"],
    [topPInput, topPToggle.input, "top_p"],
  ];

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

  /**
   * 预设下拉与自定义地址输入框都常驻文档：change 只切输入框可见性，
   * 不摘除下拉节点，否则展开中的原生下拉会被销毁（悬停高亮抖动）。
   */
  const setEndpointMode = (custom: boolean) => {
    endpointInput.hidden = !custom;
    endpointInput.disabled = !custom;
    if (custom) {
      endpointSelect.value = CUSTOM_ENDPOINT;
    }
    backToPresets.hidden = !custom;
  };

  const updateEndpointHint = () => {
    const base = baseURLValue.trim().replace(/\/+$/, "");
    endpointHint.textContent = base
      ? `GET ${base}/models`
      : "选择预设后自动填入接口地址与配置名";
  };

  const markDirty = () => {
    saveButton.disabled = !profileId;
  };

  const selectedProfile = (): Profile | undefined =>
    current.profiles.find((profile) => profile.id === profileId);
  const selectedModel = (): Model | undefined =>
    modelsOf(current, profileId).find((model) => model.id === modelId);

  const refreshProfileOptions = () => {
    profileSelect.replaceChildren();
    if (!current.profiles.length) {
      profileSelect.append(option(doc, "", "暂无配置，点新增"));
    } else {
      for (const profile of current.profiles) {
        profileSelect.append(
          option(doc, profile.id, profile.name || UNNAMED_PROFILE),
        );
      }
      profileSelect.value = profileId;
    }
    profileSelect.disabled = !current.profiles.length;
  };

  const refreshModelOptions = () => {
    modelSelect.replaceChildren();
    const models = modelsOf(current, profileId);
    if (!models.length) {
      modelSelect.append(option(doc, "", "暂无模型，先在②区添加"));
    } else {
      for (const model of models) {
        modelSelect.append(option(doc, model.id, modelLabel(model)));
      }
      modelSelect.value = modelId;
    }
    modelSelect.disabled = !models.length;
  };

  const refreshActions = () => {
    profileDelete.disabled = !selectedProfile();
    modelAdd.disabled = !profileId;
    modelDelete.disabled = !selectedModel();
    modelDefault.disabled = !selectedModel() || selectedModel()!.isDefault;
    saveButton.disabled = !profileId;
  };

  const refreshSelectors = () => {
    refreshProfileOptions();
    refreshModelOptions();
    refreshActions();
  };

  /** 落盘里的默认模型是「当前模型」的唯一来源，UI 指针失效时就回退到它。 */
  const syncModelSelection = () => {
    const models = modelsOf(current, profileId);
    if (models.some((model) => model.id === modelId)) {
      return;
    }
    modelId = (models.find((model) => model.isDefault) ?? models[0])?.id ?? "";
  };

  const fillForm = () => {
    const profile = selectedProfile();
    const model = selectedModel();
    nameInput.value = profile?.name ?? "";
    baseURLValue = profile?.baseURL ?? "";
    endpointInput.value = baseURLValue;
    const preset = presetForBaseURL(baseURLValue);
    endpointSelect.value = preset?.baseURL ?? "";
    setEndpointMode(!!baseURLValue.trim() && !preset);
    updateEndpointHint();
    keyInput.value = "";
    keyInput.type = "password";
    keyToggle.textContent = "显示";
    for (const [input, toggle, key] of advancedInputs) {
      const value = profile?.advanced[key];
      input.value =
        typeof value === "number"
          ? String(value)
          : String(DEFAULT_ADVANCED[key] ?? "");
      toggle.checked = typeof value === "number";
    }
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
    modelId = "";
    syncModelSelection();
  };

  /** 下拉正在展开时重建它自己的 option 会销毁原生 popup，因此只刷新依赖部分。 */
  profileSelect.addEventListener("change", () => {
    profileId = profileSelect.value;
    modelId = "";
    syncModelSelection();
    refreshModelOptions();
    refreshActions();
    fillForm();
    void keyStatusFor(selectedProfile());
  });

  modelSelect.addEventListener("change", () => {
    modelId = modelSelect.value;
    refreshActions();
    fillForm();
    void keyStatusFor(selectedProfile());
  });

  endpointSelect.addEventListener("change", () => {
    const value = endpointSelect.value;
    if (value === CUSTOM_ENDPOINT) {
      setEndpointMode(true);
      markDirty();
      return;
    }
    const preset = presetForBaseURL(value);
    if (!preset) {
      return;
    }
    setEndpointMode(false);
    baseURLValue = preset.baseURL;
    endpointInput.value = preset.baseURL;
    nameInput.value = preset.suggestedName;
    updateEndpointHint();
    markDirty();
  });

  endpointInput.addEventListener("input", () => {
    baseURLValue = endpointInput.value;
    updateEndpointHint();
    markDirty();
  });

  backToPresets.addEventListener("click", () => {
    endpointSelect.value = presetForBaseURL(baseURLValue)?.baseURL ?? "";
    setEndpointMode(false);
    updateEndpointHint();
  });

  keyToggle.addEventListener("click", () => {
    const visible = keyInput.type === "text";
    keyInput.type = visible ? "password" : "text";
    keyToggle.textContent = visible ? "显示" : "隐藏";
  });

  for (const control of [
    nameInput,
    keyInput,
    modelNameInput,
    displayNameInput,
    contextWindowInput,
    extraParamsInput,
    reasoningParamsInput,
  ]) {
    control.addEventListener("input", markDirty);
  }
  for (const [input, toggle] of advancedInputs) {
    input.addEventListener("input", markDirty);
    toggle.addEventListener("change", markDirty);
  }
  for (const toggle of [multimodal.input, showReasoning.input]) {
    toggle.addEventListener("change", markDirty);
  }

  profileAdd.addEventListener("click", () => {
    void (async () => {
      const draft = profileDraftFromForm(nameInput.value, baseURLValue);
      const profile = createProfile(draft);
      const next = upsertProfile(current, profile);
      if (!(await persist(next))) {
        return;
      }
      profileId = profile.id;
      modelId = "";
      render();
      report("已新增配置，确认后保存连接", "ok");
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
      const baseURL = baseURLValue.trim();
      if (baseURL && !/^https?:\/\//.test(baseURL)) {
        invalid(endpointInput);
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
      for (const [input, toggle, key] of advancedInputs) {
        if (!toggle.checked || !input.value.trim()) {
          continue;
        }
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

      const applyModelFields = (target: Model): Model => {
        const nextModel: Model = {
          ...target,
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
        return nextModel;
      };
      let newModelId = "";
      if (model) {
        next = upsertModel(next, profile.id, {
          ...applyModelFields(model),
          modelName: modelName || model.modelName,
        });
      } else if (modelName) {
        const created = createModel({
          modelName,
          displayName: displayNameInput.value.trim() || undefined,
          contextWindow:
            typeof contextWindow === "number" ? contextWindow : undefined,
        });
        next = upsertModel(next, profile.id, applyModelFields(created));
        newModelId = created.id;
      }

      const emptyError = emptyModelNameError(modelsOf(next, profileId));
      if (emptyError) {
        invalid(modelNameInput);
        report(emptyError, "danger");
        return;
      }
      if (!(await persist(next))) {
        return;
      }
      if (newModelId) {
        modelId = newModelId;
      }
      render();
      if (plaintextFallback) {
        showNotice(KEY_STORE_UNAVAILABLE, "warning");
        report("已保存。密钥以明文保存在插件数据目录", "warning");
      } else {
        showNotice("", "ok");
        report("已保存连接，正在自动拉取模型", "ok");
      }
      win.dispatchEvent(new win.CustomEvent("zah-profiles-saved"));
    })();
  });

  mountDiagnostics(win, {
    profileId: () => profileId,
    onDocumentChanged: (document) => {
      current = document;
      syncModelSelection();
      render();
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
