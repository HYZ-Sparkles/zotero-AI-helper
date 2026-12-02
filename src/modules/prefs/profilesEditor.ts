import type { Transport } from "../pipeline/transport";
import type { Profile, ProfilesDocument } from "../profiles/schema";
import {
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  parseJSONObjectField,
  removeProfile,
  reservedGenerationKeysIn,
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
import {
  KEY_DECRYPT_SUMMARY,
  logKeyDecryptFailure,
  SAVE_FAILED_SUMMARY,
} from "../pipeline/errors";
import { openPrefsDialog } from "./dialog";
import {
  actionButton,
  field,
  fieldError,
  htmlElement,
  jsonString,
  showError,
  textArea,
  textInput,
} from "./form";
import { mountModelWorkspace } from "./modelWorkspace";
import type { ModelWorkspaceHandle } from "./modelWorkspace";
import { SavedRevisions } from "./savedConfig";
import {
  CUSTOM_ENDPOINT,
  ENDPOINT_PRESETS,
  type EndpointPreset,
  endpointLabel,
  presetForBaseURL,
} from "./endpoints";

const CONNECTION_SLOT_ID = "zah-connection-slot";
const NEW_PROFILE_OPTION = "__new__";
const SAVED_FLASH_MS = 2000;

const KEY_STORE_UNAVAILABLE =
  "系统密钥库不可用，密钥只能以明文保存在插件数据目录";
const PLAINTEXT_NOTICE = "密钥以明文保存（系统密钥库不可用）";
const UNNAMED_PROFILE = "未命名配置";

type FeedbackKind = "ok" | "warning" | "danger";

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

function option(doc: Document, value: string, text: string): HTMLOptionElement {
  const element = htmlElement(doc, "option");
  element.value = value;
  element.textContent = text;
  return element;
}

function invalid(target: HTMLElement): void {
  target.dataset.invalid = "true";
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
  } else {
    const reserved = reservedGenerationKeysIn(extra.value);
    if (reserved.length) {
      errors.extraParamsText = `公共参数不能包含 ${reserved.join(" / ")}，请到具体模型的高级生成参数中设置`;
    }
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

export interface ProfilesEditorOptions {
  /** 拉取与测试用的传输层；默认走真实 HTTP。 */
  transport?: Transport;
  now?: () => number;
}

/**
 * 偏好面板的供应商配置编辑器：单页行式表单，只有新建或存在未保存修改时才显示保存栏。
 * 新建先只进内存草稿，首个通过校验的保存才落盘；取消恢复到上次已保存的工作区。
 */
export function mountProfilesEditor(
  win: Window,
  options: ProfilesEditorOptions = {},
): void {
  const doc = win.document;
  const connectionRoot = doc.getElementById(CONNECTION_SLOT_ID);
  if (!connectionRoot) {
    return;
  }
  connectionRoot.replaceChildren();

  const notice = htmlElement(doc, "div", "zah-pref-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const status = htmlElement(doc, "div", "zah-pref-status");
  status.setAttribute("role", "status");

  const profileSelect = htmlElement(doc, "select", "zah-pref-select");
  const profileAdd = actionButton(doc, "新建供应商配置");
  const profileDelete = actionButton(
    doc,
    "删除这个配置…",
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
  // 更换密钥时输入框、显示与取消在同一条控件行上，与掩码行同轴。
  const keyEditRow = htmlElement(doc, "div", "zah-pref-actions");
  keyEditRow.append(keyInput, keyToggle, keyCancel);
  const keyField = selectField(doc, "密钥", keyMaskRow);
  keyField.append(keyEditRow, keyError, keyStatus);

  const extraParamsInput = textArea(
    doc,
    '接口公共参数 JSON 对象，例如 {"extra_body":{}}；temperature、top_p、max_tokens 请到具体模型的高级生成参数中设置',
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

  // 模型详情打开时配置表单只留这份只读摘要：接入参数不会被模型编辑悄悄改掉。
  const summary = htmlElement(doc, "div", "zah-config-summary");
  summary.hidden = true;
  const summaryRows = htmlElement(doc, "div", "zah-config-summary-rows");
  const summaryNote = htmlElement(doc, "div", "zah-pref-hint");
  summaryNote.textContent =
    "正在编辑模型详情，配置和接口公共参数先只读；返回模型列表后可继续修改。";
  summary.append(summaryRows, summaryNote);
  const summaryRow = (labelText: string, valueClass?: string) => {
    const row = htmlElement(doc, "div", "zah-config-summary-row");
    const label = htmlElement(doc, "span", "zah-config-summary-label");
    label.textContent = labelText;
    const value = htmlElement(
      doc,
      "span",
      valueClass
        ? `zah-config-summary-value ${valueClass}`
        : "zah-config-summary-value",
    );
    row.append(label, value);
    return { row, value };
  };

  const configFields = [
    nameField,
    presetField,
    addressField,
    keyField,
    extraParamsField,
  ];

  connectionRoot.append(
    notice,
    profileField,
    nameField,
    presetField,
    addressField,
    keyField,
    extraParamsField,
    summary,
    saveBar,
    status,
  );
  let current: ProfilesDocument = emptyProfilesDocument();
  let profileId = "";
  /** 唯一的未保存内容：null 表示当前没有草稿（已保存且未改动）。 */
  let draft: ProfileDraft | null = null;
  let creating = false;
  let savedFlashTimer: number | undefined;
  let workspace: ModelWorkspaceHandle | null = null;
  /** 每个配置的保存修订号：拉取与测试的响应按它判新旧。 */
  const revisions = new SavedRevisions();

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

  const clearErrors = () => {
    for (const slot of [endpointError, keyError, extraParamsError]) {
      showError(slot, undefined);
    }
    for (const control of [
      nameInput,
      endpointInput,
      keyInput,
      extraParamsInput,
    ]) {
      delete control.dataset.invalid;
    }
    if (status.dataset.kind === "danger") {
      report("", "ok");
    }
  };

  const selectedProfile = (): Profile | undefined =>
    current.profiles.find((profile) => profile.id === profileId);

  /** 只有供应商配置草稿：进模型详情前要处理的正是它。 */
  const profileDirty = (): boolean =>
    !!draft && profileDraftIsDirty(draft, selectedProfile());

  /** 同一时刻只允许一份未保存内容：配置草稿或模型详情草稿。 */
  const isDirty = (): boolean =>
    profileDirty() || workspace?.detailDirty() === true;

  const refreshProfileOptions = () => {
    profileSelect.replaceChildren();
    if (creating) {
      profileSelect.append(
        option(doc, NEW_PROFILE_OPTION, "新建供应商配置（未保存）"),
      );
    }
    for (const profile of current.profiles) {
      profileSelect.append(
        option(doc, profile.id, profileNameOrDefault(profile.name)),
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

  const refreshActions = () => {
    profileDelete.disabled = !selectedProfile() || creating;
    profileAdd.hidden = creating;
  };

  /** 模型详情与配置编辑器互斥：进详情时整块表单换成只读摘要。 */
  const applyDetailLock = (open: boolean) => {
    for (const node of configFields) {
      node.hidden = open;
    }
    profileActions.hidden = open;
    summary.hidden = !open;
    if (open) {
      renderSummary();
    }
    refreshSaveBar();
  };

  const renderSummary = () => {
    const profile = selectedProfile();
    summaryRows.replaceChildren();
    const name = summaryRow("名称");
    name.value.textContent = profileNameOrDefault(profile?.name ?? "");
    const address = summaryRow("接口地址", "zah-config-summary-mono");
    address.value.textContent = profile?.baseURL ?? "";
    const key = summaryRow("密钥");
    const mask = htmlElement(doc, "span", "zah-key-mask");
    mask.textContent = "••••••••";
    const saved = htmlElement(doc, "span", "zah-pref-hint");
    saved.textContent = "已安全保存";
    key.value.append(mask, saved);
    summaryRows.append(name.row, address.row, key.row);
  };

  const refreshSaveBar = () => {
    // 保存栏只表达配置自身的草稿：模型详情的未保存内容由详情自己的保存栏表达。
    const dirty = profileDirty();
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

  /** 脏状态变了：保存栏与模型区（已保存来源提示）一起刷新。 */
  const refreshDirtyState = () => {
    refreshSaveBar();
    workspace?.refresh();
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
    keyEditRow.hidden = !editing;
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
    refreshActions();
    refreshSaveBar();
    updateEndpointHint();
    updateEndpointSelect();
    refreshKeyField();
    void keyStatusFor(selectedProfile());
    workspace?.refresh();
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
    refreshDirtyState();
  };

  const fillFormFromDraft = () => {
    if (!draft) {
      return;
    }
    nameInput.value = draft.name;
    endpointInput.value = draft.baseURL;
    keyInput.value = draft.apiKey;
    extraParamsInput.value = draft.extraParamsText;
  };

  /** 进入某个已保存配置的工作区：表单回到已保存值，没有未保存草稿。 */
  const openSavedProfile = (id: string, rebuildProfileOptions = true) => {
    profileId = id;
    const saved = selectedProfile();
    // 没有可编辑的配置时直接落到普通新建表单（首次安装与删除最后一个配置共用）。
    creating = !saved;
    draft = saved
      ? editDraftFromForm(saved, jsonString(saved.extraParams))
      : newProfileDraft();
    clearErrors();
    fillFormFromDraft();
    if (rebuildProfileOptions) {
      refreshProfileOptions();
    } else {
      // 下拉正在展开时重建它自己的 option 会销毁原生 popup，这里只同步选中项。
      profileSelect.value = profileId;
    }
    refreshActions();
    refreshSaveBar();
    updateEndpointHint();
    updateEndpointSelect();
    refreshKeyField();
    void keyStatusFor(selectedProfile());
    workspace?.refresh();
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

  const persist = async (
    next: ProfilesDocument,
    changedProfileId: string,
  ): Promise<boolean> => {
    try {
      await writeProfiles(next);
    } catch {
      report(SAVE_FAILED_SUMMARY, "danger");
      return false;
    }
    current = next;
    revisions.bump(changedProfileId);
    return true;
  };

  const selectFallback = () => {
    const fallback = fallbackProfileId(current, readLastProfileId());
    profileId = fallback || (current.profiles[0]?.id ?? "");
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

  /** 保存配置草稿：校验、加密密钥、落盘；true 表示已落盘。 */
  const saveProfileDraft = async (): Promise<boolean> => {
    if (!draft) {
      return false;
    }
    syncDraftFromInputs();
    const saved = creating ? undefined : selectedProfile();
    const extraParams = parseJSONObjectField(draft.extraParamsText);
    if (!extraParams.ok) {
      showError(extraParamsError, extraParams.message);
      invalid(extraParamsInput);
      report("请先修正标出的字段", "danger");
      return false;
    }
    const errors = validateProfileDraft(draft);
    if (Object.keys(errors).length) {
      showError(endpointError, errors.baseURL);
      showError(keyError, errors.apiKey);
      showError(extraParamsError, errors.extraParamsText);
      if (errors.baseURL) {
        invalid(endpointInput);
      }
      if (errors.apiKey) {
        invalid(keyInput);
      }
      if (errors.extraParamsText) {
        invalid(extraParamsInput);
      }
      report("请先修正标出的字段", "danger");
      return false;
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
          extraParams: extraParams.value,
        }
      : {
          ...createProfile({ name, baseURL, keyCipher }),
          extraParams: extraParams.value,
        };
    const next = upsertProfile(current, nextProfile);

    const shouldFetch = draftConnectionChanged(draft, saved);
    if (!(await persist(next, nextProfile.id))) {
      return false;
    }
    const wasCreating = creating;
    profileId = nextProfile.id;
    creating = false;
    openSavedProfile(profileId);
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
    return true;
  };

  /**
   * 未保存内容的三选一：保存并继续 / 放弃修改 / 取消。
   * true 表示原意图可以继续；取消或保存失败都中止。
   */
  const resolveUnsavedBefore = async (): Promise<boolean> => {
    if (!isDirty()) {
      return true;
    }
    const editingDetail = workspace?.detailDirty() === true;
    const choice = await openPrefsDialog(doc, connectionRoot, {
      title: "还有未保存的更改",
      body: [
        editingDetail
          ? "正在编辑的模型还没有保存。"
          : "供应商配置的修改还没有保存。",
      ],
      choices: [
        { value: "save", label: "保存并继续" },
        { value: "discard", label: "放弃修改" },
        { value: "cancel", label: "取消", autofocus: true },
      ],
    });
    if (choice === "discard") {
      if (editingDetail) {
        workspace?.discardDetail();
      } else {
        openSavedProfile(profileId);
      }
      return true;
    }
    if (choice !== "save") {
      return false;
    }
    if (!editingDetail) {
      return await saveProfileDraft();
    }
    return (await workspace?.saveDetail()) === true;
  };

  /** 切到另一个已保存配置：有未保存内容时先走三选一。 */
  const switchToProfile = (id: string) => {
    if (!isDirty()) {
      openSavedProfile(id, false);
      return;
    }
    void resolveUnsavedBefore().then((proceed) => {
      if (proceed && current.profiles.some((profile) => profile.id === id)) {
        openSavedProfile(id, false);
      }
    });
  };

  /** 进入新建态。 */
  const startCreate = () => {
    creating = true;
    draft = newProfileDraft();
    clearErrors();
    fillFormFromDraft();
    render();
    report("", "ok");
    nameInput.focus();
  };

  /** 新建配置：有未保存内容时先走三选一。 */
  const requestCreate = () => {
    if (creating) {
      return;
    }
    if (!isDirty()) {
      startCreate();
      return;
    }
    void resolveUnsavedBefore().then((proceed) => {
      if (proceed) {
        startCreate();
      }
    });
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
    // 只有一份未保存内容：先让下拉回到原值，三选一收掉后再按选择切换。
    if (isDirty()) {
      profileSelect.value = creating ? NEW_PROFILE_OPTION : profileId;
    }
    switchToProfile(value);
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
    workspace?.clearFetchError();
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
    workspace?.clearFetchError();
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
    workspace?.clearFetchError();
  });
  extraParamsInput.addEventListener("input", () => {
    showError(extraParamsError, undefined);
    afterInput();
  });

  profileAdd.addEventListener("click", requestCreate);

  cancelButton.addEventListener("click", () => {
    openSavedProfile(profileId);
    report("", "ok");
  });

  /** 删除配置必须先确认：说明模型会被移除，以及已有对话会回退到哪里。 */
  const requestDeleteProfile = async () => {
    if (creating) {
      return;
    }
    if (isDirty() && !(await resolveUnsavedBefore())) {
      return;
    }
    const profile = selectedProfile();
    if (!profile) {
      return;
    }
    const remaining = removeProfile(current, profile.id);
    const fallback = fallbackProfileId(remaining, readLastProfileId());
    const target = remaining.profiles.find((item) => item.id === fallback);
    const lines: string[] = [];
    const modelCount = modelsOf(current, profile.id).length;
    if (modelCount) {
      lines.push(`这个配置下的 ${modelCount} 个模型会一起移除。`);
    }
    lines.push(
      target
        ? `已有对话会保留，但会回退到「${profileNameOrDefault(target.name)}」。`
        : "已有对话会保留，但新建有效配置前不能继续提问。",
    );
    lines.push("删除后无法撤销。");
    const choice = await openPrefsDialog(doc, connectionRoot, {
      title: `删除供应商配置「${profileNameOrDefault(profile.name)}」？`,
      body: lines,
      choices: [
        { value: "cancel", label: "取消", autofocus: true },
        { value: "confirm", label: "删除配置", danger: true },
      ],
    });
    if (choice !== "confirm") {
      return;
    }
    const removed = profile.id;
    if (!(await persist(remaining, removed))) {
      return;
    }
    revisions.forget(removed);
    selectFallback();
    if (readLastProfileId() === removed) {
      writeLastProfileId(profileId);
    }
    openSavedProfile(profileId);
    report("已删除配置及其模型", "ok");
  };

  profileDelete.addEventListener("click", () => void requestDeleteProfile());

  saveButton.addEventListener("click", () => void saveProfileDraft());

  workspace = mountModelWorkspace(win, {
    profileId: () => profileId,
    creating: () => creating,
    document: () => current,
    dirty: isDirty,
    profileDraftDirty: profileDirty,
    resolveProfileDraft: resolveUnsavedBefore,
    revisions,
    onDocumentChanged: (document, changedProfileId) => {
      current = document;
      revisions.bump(changedProfileId);
      if (draft) {
        // 模型操作只改模型列表，表单里的草稿值原样保留。
        render();
      } else {
        openSavedProfile(profileId);
      }
    },
    onDetailChanged: applyDetailLock,
    transport: options.transport,
    now: options.now,
  });

  if (!keyStoreAvailable()) {
    showNotice(KEY_STORE_UNAVAILABLE, "warning");
  }

  void readProfiles()
    .then((document) => {
      current = document;
      selectFallback();
      openSavedProfile(profileId);
    })
    .catch(() => report("读取配置失败，详情见 Zotero 日志", "danger"));
}
