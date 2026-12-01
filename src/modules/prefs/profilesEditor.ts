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
  type EndpointPreset,
  endpointLabel,
  presetForBaseURL,
} from "./endpoints";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

const CONNECTION_SLOT_ID = "zah-connection-slot";
const ADVANCED_SLOT_ID = "zah-advanced-slot";
const NEW_PROFILE_OPTION = "__new__";
const SAVED_FLASH_MS = 2000;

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

function fieldError(doc: Document): HTMLElement {
  const slot = htmlElement(doc, "div", "zah-pref-error");
  slot.setAttribute("role", "alert");
  slot.hidden = true;
  return slot;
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

/**
 * 供应商配置表单草稿：`kind === "new"` 时只存在于内存，首个通过校验的保存才落盘。
 * 名称只有用户手动改过（`nameTouched`）才不被预设覆盖；地址改动由 `addressEdited` 同步预设标记。
 */
export interface ProfileDraft {
  kind: "new" | "edit";
  name: string;
  nameTouched: boolean;
  baseURL: string;
  /** 当前地址对应的预设根地址；空串表示自定义。 */
  presetBaseURL: string;
  /** 仅在更换密钥时承载输入；编辑态留空表示保留旧密钥。 */
  apiKey: string;
  keyEditing: boolean;
  extraParamsText: string;
}

export type ProfileDraftErrors = Partial<
  Record<"baseURL" | "apiKey" | "extraParamsText", string>
>;

/** 空名称落到「未命名配置」，侧边栏才不会出现无名分组。 */
export function profileNameOrDefault(name: string): string {
  return name.trim() || UNNAMED_PROFILE;
}

export function newProfileDraft(): ProfileDraft {
  return {
    kind: "new",
    name: "",
    nameTouched: false,
    baseURL: "",
    presetBaseURL: "",
    apiKey: "",
    keyEditing: true,
    extraParamsText: "",
  };
}

export function editDraftFromForm(
  profile: Profile,
  extraParamsText: string,
): ProfileDraft {
  return {
    kind: "edit",
    name: profile.name,
    nameTouched: false,
    baseURL: profile.baseURL,
    presetBaseURL: presetForBaseURL(profile.baseURL)?.baseURL ?? "",
    apiKey: "",
    keyEditing: false,
    extraParamsText,
  };
}

export function profileDraftIsDirty(
  draft: ProfileDraft,
  saved: Profile | undefined,
): boolean {
  if (draft.kind === "new") {
    return !!(draft.name.trim() || draft.baseURL.trim() || draft.apiKey.trim());
  }
  if (!saved) {
    return false;
  }
  return (
    draft.name !== saved.name ||
    draft.baseURL !== saved.baseURL ||
    (draft.keyEditing && draft.apiKey.trim() !== "") ||
    draft.extraParamsText !== jsonString(saved.extraParams)
  );
}

export function validateProfileDraft(draft: ProfileDraft): ProfileDraftErrors {
  const errors: ProfileDraftErrors = {};
  const baseURL = draft.baseURL.trim();
  if (!baseURL) {
    errors.baseURL = "请填写接口地址";
  } else if (!/^https?:\/\//.test(baseURL)) {
    errors.baseURL = "接口地址必须以 http:// 或 https:// 开头";
  }
  if (draft.kind === "new") {
    if (!draft.apiKey.trim()) {
      errors.apiKey = "请填写密钥";
    }
  } else if (draft.keyEditing && !draft.apiKey.trim()) {
    errors.apiKey = "请粘贴新密钥，或点「取消更换」保留已保存的密钥";
  }
  const extra = parseJSONObjectField(draft.extraParamsText);
  if (!extra.ok) {
    errors.extraParamsText = extra.message;
  }
  return errors;
}

export function applyPresetToDraft(
  draft: ProfileDraft,
  preset: EndpointPreset,
): ProfileDraft {
  return {
    ...draft,
    baseURL: preset.baseURL,
    presetBaseURL: preset.baseURL,
    name: draft.nameTouched ? draft.name : preset.suggestedName,
  };
}

/** 手改地址后预设标记跟随实际地址：恰好匹配某个预设就选它，否则为自定义。 */
export function addressEdited(
  draft: ProfileDraft,
  baseURL: string,
): ProfileDraft {
  const preset = presetForBaseURL(baseURL);
  return {
    ...draft,
    baseURL,
    presetBaseURL: preset?.baseURL ?? "",
  };
}

/** 只有地址或密钥变化才自动拉取模型；名称与接口公共参数保存不触发。 */
export function draftConnectionChanged(
  draft: ProfileDraft,
  saved: Profile | undefined,
): boolean {
  if (draft.kind === "new") {
    return true;
  }
  if (!saved) {
    return false;
  }
  return (
    draft.baseURL.trim() !== saved.baseURL ||
    (draft.keyEditing && draft.apiKey.trim() !== "")
  );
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
/**
 * 偏好面板的供应商配置编辑器：单页行式表单，只有新建或存在未保存修改时才显示保存栏。
 * 新建先只进内存草稿，首个通过校验的保存才落盘；取消恢复到上次已保存的工作区。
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
  const profileAdd = actionButton(doc, "新建供应商配置");
  const profileDelete = actionButton(
    doc,
    "删除配置",
    "zah-pref-button zah-pref-danger",
  );
  const profileActions = htmlElement(doc, "div", "zah-pref-actions");
  profileActions.append(profileAdd, profileDelete);
  const profileField = selectField(doc, "供应商配置", profileSelect);
  profileField.append(profileActions);

  const nameInput = textInput(doc, { placeholder: "例如 Magpie" });
  const nameField = field(doc, "名称", nameInput);

  const endpointSelect = htmlElement(doc, "select", "zah-pref-select");
  endpointSelect.append(
    ...ENDPOINT_PRESETS.map((preset) =>
      option(doc, preset.baseURL, endpointLabel(preset)),
    ),
    option(doc, CUSTOM_ENDPOINT, "自定义"),
  );
  const endpointInput = textInput(doc, {
    placeholder: "https://api.example.com/v1",
  });
  const endpointError = fieldError(doc);
  const endpointHint = htmlElement(doc, "div", "zah-pref-hint");
  const presetField = selectField(doc, "接口预设", endpointSelect);
  const addressField = field(doc, "接口地址", endpointInput);
  addressField.append(endpointError, endpointHint);

  const keyMask = htmlElement(doc, "span", "zah-key-mask");
  keyMask.textContent = "••••••••";
  const keySavedNote = htmlElement(doc, "span", "zah-pref-hint");
  keySavedNote.textContent = "已保存";
  const keyReplace = actionButton(doc, "更换密钥");
  const keyMaskRow = htmlElement(doc, "div", "zah-pref-actions");
  keyMaskRow.append(keyMask, keySavedNote, keyReplace);
  const keyInput = textInput(doc, {
    type: "password",
    placeholder: "粘贴密钥",
  });
  keyInput.autocomplete = "off";
  const keyToggle = actionButton(doc, "显示", "zah-pref-button");
  keyToggle.title = "显示 / 隐藏密钥";
  const keyCancel = actionButton(doc, "取消更换", "zah-pref-button");
  const keyError = fieldError(doc);
  const keyStatus = htmlElement(doc, "div", "zah-pref-hint");
  keyStatus.setAttribute("role", "status");
  const keyField = selectField(doc, "密钥", keyMaskRow);
  keyField.append(keyInput, keyToggle, keyCancel, keyError, keyStatus);

  const extraParamsInput = textArea(
    doc,
    '接口公共参数 JSON 对象，例如 {"extra_body":{}}；留空不发送',
  );
  const extraParamsError = fieldError(doc);
  const extraParamsField = field(doc, "接口公共参数", extraParamsInput);
  extraParamsField.append(extraParamsError);

  const saveHint = htmlElement(doc, "span", "zah-save-hint");
  const cancelButton = actionButton(doc, "取消");
  const saveButton = actionButton(doc, "保存", "zah-pref-save");
  const saveBar = htmlElement(doc, "div", "zah-pref-actions zah-save-bar");
  saveBar.setAttribute("role", "group");
  saveBar.setAttribute("aria-label", "保存更改");
  saveBar.append(saveHint, cancelButton, saveButton);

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
    nameField,
    presetField,
    addressField,
    keyField,
    extraParamsField,
    saveBar,
    status,
  );
  advancedRoot.append(
    advancedRow,
    advancedHint,
    field(doc, "思考参数", reasoningParamsInput),
    modelField,
    modelRow,
    toggleRow,
  );
  modelsRoot.append(modelDefaultRow);

  let current: ProfilesDocument = emptyProfilesDocument();
  let profileId = "";
  let modelId = "";
  /** 唯一的未保存内容：null 表示当前没有草稿（已保存且未改动）。 */
  let draft: ProfileDraft | null = null;
  let creating = false;
  let savedFlashTimer: number | undefined;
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

  const showError = (slot: HTMLElement, message: string | undefined) => {
    slot.textContent = message ?? "";
    slot.hidden = !message;
    slot.dataset.kind = "danger";
  };

  const clearErrors = () => {
    for (const slot of [endpointError, keyError, extraParamsError]) {
      showError(slot, undefined);
    }
    for (const control of [
      nameInput,
      endpointInput,
      keyInput,
      extraParamsInput,
      modelNameInput,
      displayNameInput,
      contextWindowInput,
      reasoningParamsInput,
      temperatureInput,
      maxTokensInput,
      topPInput,
    ]) {
      delete control.dataset.invalid;
    }
    if (status.dataset.kind === "danger") {
      report("", "ok");
    }
  };

  const selectedProfile = (): Profile | undefined =>
    current.profiles.find((profile) => profile.id === profileId);
  const selectedModel = (): Model | undefined =>
    modelsOf(current, profileId).find((model) => model.id === modelId);

  /** 模型详情区（本 ticket 只做最小保留）的改动同样算未保存修改。 */
  const modelFormDirty = (): boolean => {
    if (creating || !draft) {
      return false;
    }
    const model = selectedModel();
    const contextWindow = numberOrUndefined(contextWindowInput.value);
    const savedContext =
      typeof model?.contextWindow === "number"
        ? model.contextWindow
        : undefined;
    return (
      modelNameInput.value.trim() !== (model?.modelName ?? "") ||
      displayNameInput.value.trim() !== (model?.displayName ?? "") ||
      contextWindow !== savedContext ||
      multimodal.input.checked !== (model?.multimodal ?? false) ||
      showReasoning.input.checked !== (model?.showReasoning ?? true) ||
      reasoningParamsInput.value !== jsonString(model?.reasoningParams ?? {})
    );
  };

  /** 生成参数三项仍是配置级字段（归属迁移见 #35），改动同样算未保存修改。 */
  const advancedFormDirty = (): boolean => {
    if (creating || !draft) {
      return false;
    }
    const saved = selectedProfile()?.advanced ?? {};
    return advancedInputs.some(([input, toggle, key]) => {
      const savedValue = saved[key];
      const enabled = typeof savedValue === "number";
      if (toggle.checked !== enabled) {
        return true;
      }
      if (!enabled) {
        return false;
      }
      const value = numberOrUndefined(input.value);
      return value !== savedValue;
    });
  };

  const isDirty = (): boolean =>
    !!draft &&
    (profileDraftIsDirty(draft, selectedProfile()) ||
      modelFormDirty() ||
      advancedFormDirty());

  const refreshProfileOptions = () => {
    profileSelect.replaceChildren();
    if (creating) {
      profileSelect.append(
        option(doc, NEW_PROFILE_OPTION, "新建供应商配置（未保存）"),
      );
    }
    for (const profile of current.profiles) {
      profileSelect.append(
        option(doc, profile.id, profile.name || UNNAMED_PROFILE),
      );
    }
    if (!current.profiles.length && !creating) {
      profileSelect.append(option(doc, "", "暂无供应商配置"));
    }
    profileSelect.value = creating
      ? NEW_PROFILE_OPTION
      : current.profiles.some((profile) => profile.id === profileId)
        ? profileId
        : "";
    profileSelect.disabled = !current.profiles.length && !creating;
  };

  const refreshModelOptions = () => {
    modelSelect.replaceChildren();
    const models = modelsOf(current, profileId);
    if (!models.length) {
      modelSelect.append(option(doc, "", "暂无模型"));
    } else {
      for (const model of models) {
        modelSelect.append(option(doc, model.id, modelLabel(model)));
      }
      modelSelect.value = modelId;
    }
    modelSelect.disabled = !models.length;
  };

  const refreshActions = () => {
    profileDelete.disabled = !selectedProfile() || creating;
    profileAdd.hidden = creating;
    modelAdd.disabled = !profileId || creating;
    modelDelete.disabled = !selectedModel() || creating;
    modelDefault.disabled = !selectedModel() || selectedModel()!.isDefault;
  };

  const refreshSaveBar = () => {
    const dirty = isDirty();
    // 新建态即使还没填任何内容也显示保存栏：首个通过校验的保存才落盘。
    saveBar.hidden = !dirty && !creating && savedFlashTimer === undefined;
    saveButton.disabled = !dirty && !creating;
    saveButton.textContent = creating ? "创建供应商配置" : "保存";
    cancelButton.hidden = !dirty && !creating;
    saveHint.textContent = creating
      ? "新配置还没有保存"
      : dirty
        ? "有未保存的更改"
        : "";
  };

  const updateEndpointHint = () => {
    const base = (draft?.baseURL ?? "").trim().replace(/\/+$/, "");
    endpointHint.textContent = base ? `GET ${base}/models` : "";
  };

  const updateEndpointSelect = () => {
    endpointSelect.value = draft?.presetBaseURL || CUSTOM_ENDPOINT;
  };

  /** 已保存密钥只显示掩码；更换时输入框为空，不回显旧密钥。 */
  const refreshKeyField = () => {
    const editing = !!draft?.keyEditing;
    keyMaskRow.hidden = editing;
    keyInput.hidden = !editing;
    keyToggle.hidden = !editing;
    if (!editing) {
      keyInput.value = "";
      keyInput.type = "password";
      keyToggle.textContent = "显示";
    }
    keyCancel.hidden = draft?.kind !== "edit" || !editing;
    keyInput.placeholder = draft?.kind === "edit" ? "粘贴新的密钥" : "粘贴密钥";
  };

  const render = () => {
    refreshProfileOptions();
    refreshModelOptions();
    refreshActions();
    refreshSaveBar();
    updateEndpointHint();
    updateEndpointSelect();
    refreshKeyField();
    void keyStatusFor(selectedProfile());
  };

  /** 把表单值写回草稿；输入事件后调用，再按脏状态刷新保存栏。 */
  const syncDraftFromInputs = () => {
    if (!draft) {
      return;
    }
    draft = {
      ...draft,
      name: nameInput.value,
      baseURL: endpointInput.value,
      apiKey: keyInput.value,
      extraParamsText: extraParamsInput.value,
    };
  };

  const afterInput = () => {
    syncDraftFromInputs();
    refreshSaveBar();
  };

  const fillFormFromDraft = () => {
    if (!draft) {
      return;
    }
    nameInput.value = draft.name;
    endpointInput.value = draft.baseURL;
    keyInput.value = draft.apiKey;
    extraParamsInput.value = draft.extraParamsText;
    // 新建态用推荐值预填（与 createProfile 一致），编辑态回填已保存值。
    const profile = draft.kind === "edit" ? selectedProfile() : undefined;
    for (const [input, toggle, key] of advancedInputs) {
      const value = profile?.advanced[key];
      input.value =
        typeof value === "number"
          ? String(value)
          : String(DEFAULT_ADVANCED[key] ?? "");
      toggle.checked = typeof value === "number" || draft.kind === "new";
    }
  };

  const fillModelForm = () => {
    const model = creating ? undefined : selectedModel();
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

  /** 进入某个已保存配置的工作区：表单回到已保存值，没有未保存草稿。 */
  const openSavedProfile = (
    id: string,
    keepModel: boolean,
    rebuildProfileOptions = true,
  ) => {
    profileId = id;
    if (!keepModel) {
      modelId = "";
    }
    syncModelSelection();
    const saved = selectedProfile();
    // 没有可编辑的配置时直接落到普通新建表单（首次安装与删除最后一个配置共用）。
    creating = !saved;
    draft = saved
      ? editDraftFromForm(saved, jsonString(saved.extraParams))
      : newProfileDraft();
    clearErrors();
    fillFormFromDraft();
    fillModelForm();
    if (rebuildProfileOptions) {
      refreshProfileOptions();
    }
    refreshModelOptions();
    refreshActions();
    refreshSaveBar();
    updateEndpointHint();
    updateEndpointSelect();
    refreshKeyField();
    void keyStatusFor(selectedProfile());
  };

  const keyStatusFor = async (profile: Profile | undefined) => {
    if (!profile?.keyCipher) {
      showKeyStatus(creating || !profile ? "" : "尚未设置密钥", "warning");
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

  /** 落盘里的默认模型是「当前模型」的唯一来源，UI 指针失效时就回退到它。 */
  const syncModelSelection = () => {
    const models = modelsOf(current, profileId);
    if (models.some((model) => model.id === modelId)) {
      return;
    }
    modelId = (models.find((model) => model.isDefault) ?? models[0])?.id ?? "";
  };

  const flashSaved = (text: string) => {
    if (savedFlashTimer !== undefined) {
      win.clearTimeout(savedFlashTimer);
    }
    saveBar.hidden = false;
    saveHint.textContent = text;
    cancelButton.hidden = true;
    saveButton.disabled = true;
    savedFlashTimer = win.setTimeout(() => {
      savedFlashTimer = undefined;
      refreshSaveBar();
    }, SAVED_FLASH_MS);
  };

  /** 下拉正在展开时重建它自己的 option 会销毁原生 popup，因此切换配置时不动它的节点。 */
  profileSelect.addEventListener("change", () => {
    const value = profileSelect.value;
    if (value === NEW_PROFILE_OPTION) {
      return;
    }
    if (!value) {
      profileSelect.value = creating ? NEW_PROFILE_OPTION : profileId;
      return;
    }
    // 只有一份未保存内容：有未保存修改时先要求保存或取消，不让切换静默丢草稿。
    if (isDirty()) {
      profileSelect.value = creating ? NEW_PROFILE_OPTION : profileId;
      report("请先保存或取消当前修改", "warning");
      return;
    }
    openSavedProfile(value, false, false);
  });

  modelSelect.addEventListener("change", () => {
    modelId = modelSelect.value;
    refreshActions();
    fillModelForm();
    refreshSaveBar();
  });

  endpointSelect.addEventListener("change", () => {
    if (!draft) {
      return;
    }
    const value = endpointSelect.value;
    if (value !== CUSTOM_ENDPOINT) {
      const preset = presetForBaseURL(value);
      if (preset) {
        draft = applyPresetToDraft(draft, preset);
        nameInput.value = draft.name;
        endpointInput.value = draft.baseURL;
      }
    } else {
      draft = { ...draft, presetBaseURL: "" };
    }
    showError(endpointError, undefined);
    updateEndpointHint();
    afterInput();
  });

  endpointInput.addEventListener("input", () => {
    if (!draft) {
      return;
    }
    draft = addressEdited(draft, endpointInput.value);
    showError(endpointError, undefined);
    updateEndpointHint();
    updateEndpointSelect();
    afterInput();
  });

  nameInput.addEventListener("input", () => {
    if (!draft) {
      return;
    }
    draft = { ...draft, name: nameInput.value, nameTouched: true };
    afterInput();
  });

  keyReplace.addEventListener("click", () => {
    if (!draft) {
      return;
    }
    draft = { ...draft, keyEditing: true, apiKey: "" };
    refreshKeyField();
    refreshSaveBar();
    keyInput.focus();
  });

  keyCancel.addEventListener("click", () => {
    if (!draft || draft.kind !== "edit") {
      return;
    }
    draft = { ...draft, keyEditing: false, apiKey: "" };
    showError(keyError, undefined);
    refreshKeyField();
    refreshSaveBar();
  });

  keyToggle.addEventListener("click", () => {
    const visible = keyInput.type === "text";
    keyInput.type = visible ? "password" : "text";
    keyToggle.textContent = visible ? "显示" : "隐藏";
  });

  keyInput.addEventListener("input", () => {
    showError(keyError, undefined);
    afterInput();
  });
  extraParamsInput.addEventListener("input", () => {
    showError(extraParamsError, undefined);
    afterInput();
  });

  for (const control of [
    modelNameInput,
    displayNameInput,
    contextWindowInput,
    reasoningParamsInput,
  ]) {
    control.addEventListener("input", refreshSaveBar);
  }
  for (const [input, toggle] of advancedInputs) {
    input.addEventListener("input", refreshSaveBar);
    toggle.addEventListener("change", refreshSaveBar);
  }
  for (const toggle of [multimodal.input, showReasoning.input]) {
    toggle.addEventListener("change", refreshSaveBar);
  }

  profileAdd.addEventListener("click", () => {
    if (creating) {
      return;
    }
    if (isDirty()) {
      report("请先保存或取消当前修改", "warning");
      return;
    }
    creating = true;
    draft = newProfileDraft();
    clearErrors();
    fillFormFromDraft();
    fillModelForm();
    render();
    report("", "ok");
    nameInput.focus();
  });

  cancelButton.addEventListener("click", () => {
    openSavedProfile(profileId, true);
    report("", "ok");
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
      openSavedProfile(profileId, false);
      report("已删除配置及其模型", "ok");
    })();
  });

  modelAdd.addEventListener("click", () => {
    if (!profileId || creating) {
      return;
    }
    // 只进内存：空模型名落盘会留下一条既不能提问也不能删除的脏模型，
    // 由保存时的 emptyModelNameError 拦住。
    const model = createModel({ modelName: "" });
    current = upsertModel(current, profileId, model);
    modelId = model.id;
    render();
    fillModelForm();
    report("已新增模型，填写接口模型名后保存", "ok");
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
      openSavedProfile(profileId, false);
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
      openSavedProfile(profileId, true);
      report("已设为默认模型", "ok");
    })();
  });

  saveButton.addEventListener("click", () => {
    void (async () => {
      if (!draft) {
        return;
      }
      syncDraftFromInputs();
      const saved = creating ? undefined : selectedProfile();
      const extraParams = parseJSONObjectField(draft.extraParamsText);
      if (!extraParams.ok) {
        showError(extraParamsError, extraParams.message);
        invalid(extraParamsInput);
        report("请先修正标出的字段", "danger");
        return;
      }
      const errors = validateProfileDraft(draft);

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

      const model = creating ? undefined : selectedModel();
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

      if (Object.keys(errors).length) {
        showError(endpointError, errors.baseURL);
        showError(keyError, errors.apiKey);
        if (errors.baseURL) {
          invalid(endpointInput);
        }
        if (errors.apiKey) {
          invalid(keyInput);
        }
        report("请先修正标出的字段", "danger");
        return;
      }

      let keyCipher = saved?.keyCipher ?? "";
      let plaintextFallback = false;
      const keyText = draft.keyEditing ? draft.apiKey.trim() : "";
      if (keyText) {
        const encrypted = await encryptKey(keyText);
        keyCipher = encrypted.keyCipher;
        plaintextFallback = !encrypted.encrypted;
      }

      const name = profileNameOrDefault(draft.name);
      const baseURL = draft.baseURL.trim();
      const nextProfile: Profile = saved
        ? {
            ...saved,
            name,
            baseURL,
            keyCipher,
            advanced,
            extraParams: extraParams.value,
          }
        : {
            ...createProfile({ name, baseURL, keyCipher }),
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
        next = upsertModel(next, nextProfile.id, {
          ...applyModelFields(model),
          modelName: modelName || model.modelName,
        });
      } else if (modelName && !creating) {
        const created = createModel({
          modelName,
          displayName: displayNameInput.value.trim() || undefined,
          contextWindow:
            typeof contextWindow === "number" ? contextWindow : undefined,
        });
        next = upsertModel(next, nextProfile.id, applyModelFields(created));
        newModelId = created.id;
      }

      const emptyError = emptyModelNameError(modelsOf(next, nextProfile.id));
      if (emptyError) {
        invalid(modelNameInput);
        report(emptyError, "danger");
        return;
      }
      const shouldFetch = draftConnectionChanged(draft, saved);
      if (!(await persist(next))) {
        return;
      }
      const wasCreating = creating;
      profileId = nextProfile.id;
      creating = false;
      if (newModelId) {
        modelId = newModelId;
      }
      openSavedProfile(profileId, true);
      if (wasCreating && readLastProfileId() !== profileId) {
        writeLastProfileId(profileId);
      }
      if (plaintextFallback) {
        showNotice(KEY_STORE_UNAVAILABLE, "warning");
        report("已保存。密钥以明文保存在插件数据目录", "warning");
      } else {
        showNotice("", "ok");
      }
      flashSaved(shouldFetch ? "已保存，正在自动拉取模型" : "已保存");
      if (shouldFetch) {
        win.dispatchEvent(new win.CustomEvent("zah-profiles-saved"));
      }
    })();
  });

  mountDiagnostics(win, {
    profileId: () => profileId,
    onDocumentChanged: (document) => {
      current = document;
      syncModelSelection();
      if (draft) {
        // 添加模型只改模型列表，表单里的草稿值原样保留。
        render();
        fillModelForm();
      } else {
        openSavedProfile(profileId, true);
      }
    },
  });

  if (!keyStoreAvailable()) {
    showNotice(KEY_STORE_UNAVAILABLE, "warning");
  }

  void readProfiles()
    .then((document) => {
      current = document;
      selectFallback();
      openSavedProfile(profileId, false);
    })
    .catch(() => report("读取配置失败，详情见 Zotero 日志", "danger"));
}
