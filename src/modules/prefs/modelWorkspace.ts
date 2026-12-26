import {
  describeError,
  logError,
  logKeyDecryptFailure,
  KEY_DECRYPT_SUMMARY,
  SAVE_FAILED_SUMMARY,
} from "../pipeline/errors";
import type { Transport } from "../pipeline/transport";
import { resolveModel } from "../profiles/resolve";
import type { Model, ProfilesDocument } from "../profiles/schema";
import {
  findProfile,
  GENERATION_PARAM_KEYS,
  insertModelAt,
  modelsOf,
  removeModel,
  setDefaultModel,
  upsertModel,
} from "../profiles/schema";
import { decryptKey } from "../profiles/secrets";
import { readLastProfileId, writeProfiles } from "../profiles/store";
import {
  addFromModelList,
  modelTest,
  MODEL_TEST_GUIDANCE,
  fetchModelsForProfile,
  formatAddReport,
  formatFailure,
  formatFetchReport,
  PARAMETER_INCOMPATIBILITY_HINT,
  profileForModelTest,
  syncAddedModelReasoning,
  type ModelListEntry,
} from "./modelTest";
import {
  generationEditFromParams,
  generationEditIsDirty,
  generationEditSummary,
  generationParamPlaceholder,
  generationParamsFromEdit,
  type UnsavedGenerationParamsEdit,
} from "./generationParams";
import {
  addedModelRows,
  buildModelPage,
  clampPage,
  formatCount,
  selectAllUnadded,
  selectedModels,
  splitModelSub,
  type ModelBadge,
  type ModelPage,
  type ModelVerifyInfo,
} from "./modelList";
import { openPrefsDialog } from "./dialog";
import {
  reasoningFieldState,
  STANDARD_REASONING_LEVELS,
} from "./reasoningLevels";
import {
  actionButton,
  checkbox,
  field,
  fieldError,
  htmlElement,
  iconButton,
  showError,
  textInput,
} from "./form";
import { savedConfigFingerprint, staleModelIds } from "./savedConfig";
import type { SavedRevisions } from "./savedConfig";

export const MODEL_WORKSPACE_ID = "zah-model-picker";
export const MODEL_ITEMS_ID = "zah-model-items";
export const MODEL_TEST_STATUS_ID = "zah-model-test-status";
export const FETCH_MODELS_BUTTON_ID = "zah-fetch-models";
export const SELECT_ALL_ID = "zah-select-all";
export const CLEAR_SELECTION_ID = "zah-clear-selection";
export const ADD_MODELS_ID = "zah-add-models";
export const SHOW_ADDED_ID = "zah-show-added";
export const MODEL_VIEW_ADDED_ID = "zah-model-view-added";
export const MODEL_VIEW_LIST_ID = "zah-model-view-list";

const MODELS_SLOT_ID = "zah-models-slot";
const ADD_HINT = "第一个添加的模型会成为默认模型。";
const UNNAMED_MODEL = "（未命名模型）";

/**
 * 副行的「· 512K」不能自己落到行首：包成不可断开的单元，长接口模型名折行时
 * 它跟着前一段一起走。
 */
function appendModelSub(doc: Document, host: HTMLElement, sub: string): void {
  const { head, tail } = splitModelSub(sub);
  if (!tail) {
    host.textContent = head;
    return;
  }
  const name = htmlElement(doc, "span");
  name.textContent = head;
  const meta = htmlElement(doc, "span", "zah-model-sub-meta");
  meta.textContent = tail;
  host.append(name, meta);
}

type FeedbackKind = "ok" | "warning" | "danger";

function badgeClass(badge: ModelBadge): string {
  return badge.tone ? `zah-badge zah-badge--${badge.tone}` : "zah-badge";
}

interface TestResult {
  kind: "ok" | "danger";
  text: string;
  parameterIncompatible: boolean;
  elapsedMs?: number;
}

/** 一个模型最近一次测试的记录：指纹是测试当时的已保存配置指纹。 */
interface ModelTestRecord {
  fingerprint: string;
  verified: boolean;
  result: TestResult;
}

/** 单个配置的异步结果与就近反馈：切换、新建、取消都不互相污染。 */
interface ProfileViewState {
  list: ModelListEntry[];
  selected: Set<string>;
  /** 拉取失败的文案：只出现在拉取按钮旁，成功或相关输入变化后清空。 */
  fetchError: string;
  /** 该配置正在拉取：只禁用它的拉取按钮。 */
  fetching: boolean;
  /** 正在测试的模型：只禁用那一行的测试按钮。 */
  testingModelId: string;
  /** 按模型记录的测试结果与验证状态：指纹变了的模型作废，其余保留。 */
  testRecords: Map<string, ModelTestRecord>;
}

function modelName(model: Model): string {
  return model.displayName || model.modelName || UNNAMED_MODEL;
}

function verifyInfoOf(state: ProfileViewState, model: Model): ModelVerifyInfo {
  if (state.testingModelId === model.id) {
    return { state: "testing" };
  }
  const record = state.testRecords.get(model.id);
  if (!record) {
    return { state: "unverified" };
  }
  return record.verified
    ? { state: "verified", elapsedMs: record.result.elapsedMs }
    : { state: "failed", failureText: record.result.text };
}

/** 模型详情的唯一未保存修改：与供应商配置编辑器互斥，同一时刻只有一份未保存内容。 */
interface UnsavedModelEdit {
  modelId: string;
  displayName: string;
  contextWindow: string;
  multimodal: boolean;
  showReasoning: boolean;
  reasoningEffort: string;
  manualReasoningEffort: boolean;
  generation: UnsavedGenerationParamsEdit;
}

/** 移除后的撤销记录：位置与默认都要能原样恢复。 */
interface ModelRemoval {
  profileId: string;
  model: Model;
  index: number;
  wasDefault: boolean;
}

export interface ModelWorkspaceHost {
  /** 偏好面板里当前选中的配置。 */
  profileId(): string;
  /** 待保存的新建配置：模型区只留标题与一句说明。 */
  creating(): boolean;
  /** 与偏好面板同源的配置文档：拉取与测试只读它，不读屏幕上的未保存修改。 */
  document(): ProfilesDocument;
  /** 当前配置有未保存修改：请求仍读已保存值，但要持续提示来源。 */
  dirty(): boolean;
  /** 每个配置的保存修订号：响应只有同身份同保存修订号才能落地。 */
  revisions: SavedRevisions;
  /**
   * 供应商配置编辑器是否持有未保存修改：有未保存修改时先处理它才能进模型详情。
   */
  profileEditDirty?(): boolean;
  /**
   * 进详情前处理供应商配置的未保存修改的三选一（保存并继续 / 放弃修改 / 取消）。
   * 返回 true 表示未保存修改已处理完、可以进详情。
   */
  resolveProfileEdit?(): Promise<boolean>;
  onDocumentChanged?(document: ProfilesDocument, profileId: string): void;
  /** 模型详情与配置编辑器互斥：进详情时锁定配置表单，返回时解除。 */
  onDetailChanged?(open: boolean): void;
  transport?: Transport;
  now?: () => number;
}

export interface ModelWorkspaceHandle {
  refresh(): void;
  /** 地址或密钥一改，上一次拉取的错误就不再对应当前配置。 */
  clearFetchError(): void;
  /** 模型详情里是否有未保存内容：偏好面板据此判断能否切配置或删除。 */
  detailDirty(): boolean;
  /** 放弃模型详情的未保存修改：收起详情，不落盘。 */
  discardDetail(): void;
  /** 保存模型详情：与「保存模型」同一条路径，成功返回 true。 */
  saveDetail(): Promise<boolean>;
  dispose(): void;
}

const savedListeners = new WeakMap<Window, EventListener>();

/**
 * 模型区只在「已添加」与「模型清单」两个内部视图切换：已添加视图列出落盘模型，
 * 模型清单视图负责搜索、分页与批量勾选；拉取与测试都从这两个视图里发起。
 */
export function mountModelWorkspace(
  win: Window,
  host: ModelWorkspaceHost,
): ModelWorkspaceHandle {
  const doc = win.document;
  const slot = doc.getElementById(MODELS_SLOT_ID);
  const status = doc.getElementById(MODEL_TEST_STATUS_ID) as HTMLElement | null;
  const noop: ModelWorkspaceHandle = {
    refresh() {},
    clearFetchError() {},
    detailDirty: () => false,
    discardDetail() {},
    saveDetail: async () => false,
    dispose() {},
  };
  if (!slot || !status) {
    return noop;
  }
  // 偏好面板可能重复 load，同一状态槽只绑定一次。
  if (status.dataset.zahModelWorkspace === "1") {
    return noop;
  }
  status.dataset.zahModelWorkspace = "1";

  const root = htmlElement(doc, "div");
  root.id = MODEL_WORKSPACE_ID;
  const head = htmlElement(doc, "div", "zah-model-head");
  const heading = htmlElement(doc, "h3", "zah-pref-heading");
  heading.textContent = "模型";
  const views = htmlElement(doc, "div", "zah-model-views");
  views.setAttribute("role", "group");
  views.setAttribute("aria-label", "模型视图");
  const note = htmlElement(doc, "span", "zah-model-note");
  note.textContent = "保存后自动拉取模型";
  head.append(heading, views, note);
  const dirtyHint = htmlElement(doc, "div", "zah-model-dirty-hint");
  dirtyHint.textContent = "使用已保存配置；当前有未保存更改";
  dirtyHint.hidden = true;
  const body = htmlElement(doc, "div", "zah-model-body");
  root.append(head, dirtyHint, body);
  slot.append(root);

  const addedViewButton = actionButton(doc, "已添加", "zah-model-view");
  addedViewButton.id = MODEL_VIEW_ADDED_ID;
  const addViewButton = actionButton(doc, "模型清单", "zah-model-view");
  addViewButton.id = MODEL_VIEW_LIST_ID;

  const addedRoot = htmlElement(doc, "div", "zah-model-added");
  const addRoot = htmlElement(doc, "div", "zah-model-add");

  const searchBar = htmlElement(doc, "div", "zah-model-toolbar");
  searchBar.classList.add("zah-model-search-toolbar");
  const search = htmlElement(doc, "input", "zah-model-search");
  search.type = "search";
  search.placeholder = "搜索模型名或 ID";
  const count = htmlElement(doc, "span", "zah-model-count");
  const fetchButton = actionButton(doc, "拉取");
  fetchButton.id = FETCH_MODELS_BUTTON_ID;
  const fetchStatus = htmlElement(doc, "span", "zah-model-fetch-status");
  fetchStatus.setAttribute("role", "status");
  fetchStatus.dataset.kind = "danger";
  fetchStatus.hidden = true;
  searchBar.append(search, count, fetchButton, fetchStatus);

  const toolbar = htmlElement(doc, "div", "zah-model-toolbar");
  const showAddedLabel = htmlElement(doc, "label", "zah-pref-checkbox");
  const showAddedBox = htmlElement(doc, "input");
  showAddedBox.type = "checkbox";
  showAddedBox.id = SHOW_ADDED_ID;
  const showAddedText = htmlElement(doc, "span");
  showAddedLabel.append(showAddedBox, showAddedText);
  const selectAllLink = actionButton(doc, "全选", "zah-pref-link");
  selectAllLink.id = SELECT_ALL_ID;
  const clearLink = actionButton(doc, "清空选择", "zah-pref-link");
  clearLink.id = CLEAR_SELECTION_ID;
  toolbar.append(showAddedLabel, selectAllLink, clearLink);

  const listHost = htmlElement(doc, "div", "zah-model-list-host");
  const empty = htmlElement(doc, "div", "zah-model-empty");
  empty.hidden = true;
  const list = htmlElement(doc, "div", "zah-model-list");
  list.id = MODEL_ITEMS_ID;
  list.hidden = true;
  listHost.append(empty, list);

  const pager = htmlElement(doc, "div", "zah-pager");
  pager.hidden = true;
  const prevButton = htmlElement(doc, "button");
  prevButton.type = "button";
  prevButton.textContent = "上一页";
  const pageLabel = htmlElement(doc, "span");
  const nextButton = htmlElement(doc, "button");
  nextButton.type = "button";
  nextButton.textContent = "下一页";
  pager.append(prevButton, pageLabel, nextButton);

  const footer = htmlElement(doc, "div", "zah-model-footer");
  const addButton = actionButton(doc, "添加勾选的模型");
  addButton.id = ADD_MODELS_ID;
  const addHint = htmlElement(doc, "span", "zah-pref-hint");
  addHint.textContent = ADD_HINT;
  footer.append(addButton, addHint);

  addRoot.append(searchBar, toolbar, listHost, pager, footer);

  const detailRoot = htmlElement(doc, "div", "zah-model-detail");
  const detailTitle = htmlElement(doc, "h3", "zah-pref-heading");
  detailTitle.textContent = "编辑模型";
  const detailNameInput = textInput(doc, { placeholder: "可选，侧边栏显示用" });
  const detailNameField = field(doc, "显示名", detailNameInput);
  const detailIdValue = htmlElement(doc, "div", "zah-model-detail-id");
  const detailIdField = htmlElement(doc, "div", "zah-pref-field");
  const detailIdLabel = htmlElement(doc, "span", "zah-pref-label");
  const detailIdLabelText = htmlElement(doc, "span");
  detailIdLabelText.textContent = "接口模型名";
  detailIdLabel.append(detailIdLabelText);
  const detailIdHint = htmlElement(doc, "div", "zah-pref-hint");
  detailIdHint.textContent = "模型只能从模型清单里添加，接口模型名不可改。";
  detailIdField.append(detailIdLabel, detailIdValue, detailIdHint);
  const detailContextInput = textInput(doc, { placeholder: "可选，token 数" });
  const detailContextError = fieldError(doc);
  const detailContextField = field(doc, "上下文窗口", detailContextInput);
  detailContextField.append(detailContextError);
  const detailMultimodal = checkbox(doc, "支持图片输入");
  const detailShowReasoning = checkbox(doc, "显示思考过程");
  const detailToggleRow = htmlElement(doc, "div", "zah-pref-actions");
  detailToggleRow.append(detailMultimodal.wrapper, detailShowReasoning.wrapper);
  const detailReasoningSelect = htmlElement(doc, "select", "zah-pref-select");
  const detailReasoningLabel = htmlElement(doc, "div", "zah-pref-label");
  const detailReasoningLabelText = htmlElement(doc, "span");
  detailReasoningLabelText.textContent = "思考强度";
  const detailReasoningBox = htmlElement(doc, "div", "zah-manual-effort-box");
  const detailManualEffort = checkbox(doc, "手动启用思考强度");
  detailReasoningLabel.append(detailReasoningLabelText, detailReasoningBox);
  const detailReasoningField = htmlElement(doc, "div", "zah-pref-field");
  detailReasoningField.append(detailReasoningLabel);
  const detailGenField = htmlElement(
    doc,
    "div",
    "zah-pref-field zah-model-detail-gen",
  );
  const detailGenLabel = htmlElement(doc, "span", "zah-pref-label");
  const detailGenLabelText = htmlElement(doc, "span");
  detailGenLabelText.textContent = "生成参数";
  detailGenLabel.append(detailGenLabelText);
  const detailGenSummary = htmlElement(doc, "span", "zah-model-detail-summary");
  const detailGenRow = htmlElement(doc, "div", "zah-pref-row");
  const generationControls = GENERATION_PARAM_KEYS.map((key) => {
    const wrapper = htmlElement(doc, "div", "zah-param-toggle");
    wrapper.dataset.genKey = key;
    const label = htmlElement(doc, "label", "zah-pref-label");
    const labelText = htmlElement(doc, "span");
    labelText.textContent = key;
    const input = textInput(doc, {
      placeholder: generationParamPlaceholder(key),
    });
    input.dataset.genValue = key;
    input.disabled = true;
    label.append(labelText, input);
    const toggle = checkbox(doc, "发送此参数");
    toggle.input.dataset.genSend = key;
    const error = fieldError(doc);
    wrapper.append(label, toggle.wrapper, error);
    detailGenRow.append(wrapper);
    return { key, input, toggle: toggle.input, error };
  });
  const detailGenHint = htmlElement(doc, "div", "zah-pref-hint");
  detailGenHint.textContent =
    "只影响当前模型；勾选后才发送。未勾选时输入框里的数值只是占位参考，不会进入请求体。";
  detailGenField.append(
    detailGenLabel,
    detailGenSummary,
    detailGenRow,
    detailGenHint,
  );
  const detailSaveHint = htmlElement(doc, "span", "zah-save-hint");
  const detailCancel = actionButton(doc, "取消");
  const detailSave = actionButton(doc, "保存模型", "zah-pref-save");
  const detailSaveBar = htmlElement(
    doc,
    "div",
    "zah-pref-actions zah-save-bar",
  );
  detailSaveBar.setAttribute("role", "group");
  detailSaveBar.setAttribute("aria-label", "保存模型");
  detailSaveBar.append(detailSaveHint, detailCancel, detailSave);
  detailRoot.append(
    detailTitle,
    detailNameField,
    detailIdField,
    detailContextField,
    detailToggleRow,
    detailReasoningField,
    detailGenField,
    detailSaveBar,
  );

  const backButton = actionButton(doc, "← 返回模型列表", "zah-model-view");
  backButton.id = "zah-model-detail-back";

  const profileViews = new Map<string, ProfileViewState>();
  const viewOf = (profileId: string): ProfileViewState => {
    let state = profileViews.get(profileId);
    if (!state) {
      state = {
        list: [],
        selected: new Set<string>(),
        fetchError: "",
        fetching: false,
        testingModelId: "",
        testRecords: new Map<string, ModelTestRecord>(),
      };
      profileViews.set(profileId, state);
    }
    return state;
  };

  let query = "";
  let page = 0;
  let showAdded = false;
  let view: "added" | "add" = "added";
  let mountedView: "added" | "add" | "detail" | null = null;
  let adding = false;
  let visibleTotal = 0;
  /** 设默认、移除、撤销与保存模型都在写盘：写盘期间不再接受第二个操作。 */
  let mutating = false;
  let removal: ModelRemoval | null = null;
  let detail: UnsavedModelEdit | null = null;
  let detailProfileId = "";
  let requestSeq = 0;
  /** 某个配置最近一次拉取的请求序号：只有它还拥有按钮的进行中状态。 */
  const activeFetch = new Map<string, number>();

  const report = (text: string, kind: FeedbackKind) => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const activeProfile = () =>
    profileForModelTest(host.document(), host.profileId(), readLastProfileId());

  /** 当前视图所属配置；没有配置（新建态）时为空串。 */
  const activeId = (): string =>
    host.creating() ? "" : (activeProfile()?.id ?? "");

  const addedModels = (): Model[] => {
    const profile = activeProfile();
    return profile ? modelsOf(host.document(), profile.id) : [];
  };

  const renderHead = (creating: boolean, addedCount: number) => {
    addedViewButton.textContent = `已添加 (${addedCount})`;
    addedViewButton.setAttribute("aria-pressed", String(view === "added"));
    addViewButton.setAttribute("aria-pressed", String(view === "add"));
    if (creating) {
      views.replaceChildren();
    } else if (detail) {
      // 详情态不提供视图切换：只有一条回列表的路。
      if (views.firstElementChild !== backButton) {
        views.replaceChildren(backButton);
      }
    } else if (views.firstElementChild === backButton) {
      views.replaceChildren(addedViewButton, addViewButton);
    } else if (!views.childElementCount) {
      views.append(addedViewButton, addViewButton);
    }
    note.hidden = !creating;
  };

  const renderAddedView = (profileId: string, models: Model[]) => {
    const state = viewOf(profileId);
    const document = host.document();
    for (const modelId of staleModelIds(
      document,
      profileId,
      state.testRecords,
    )) {
      state.testRecords.delete(modelId);
    }
    addedRoot.replaceChildren();
    if (!models.length) {
      const hint = htmlElement(doc, "div", "zah-model-empty");
      const text = htmlElement(doc, "span");
      text.textContent = "还没有添加模型。";
      const goAdd = actionButton(doc, "去添加模型", "zah-pref-link");
      goAdd.addEventListener("click", () => {
        view = "add";
        render();
      });
      hint.append(text, goAdd);
      addedRoot.append(hint);
      if (removal) {
        addedRoot.append(renderUndoBar());
      }
      return;
    }
    const list = htmlElement(doc, "div", "zah-model-list");
    const rows = addedModelRows(models, (model) => verifyInfoOf(state, model));
    models.forEach((model, index) => {
      const row = rows[index];
      const record = state.testRecords.get(model.id);
      const element = htmlElement(doc, "div", "zah-model-added-row");
      element.dataset.modelId = model.id;
      element.dataset.verifyState = row.verifyState;
      const top = htmlElement(
        doc,
        "div",
        row.hasSecondLine
          ? "zah-model-added-top zah-model-added-top--twoline"
          : "zah-model-added-top",
      );
      const dotWrap = htmlElement(doc, "span", "zah-status-dot-wrap");
      dotWrap.title = row.verifyHint;
      dotWrap.setAttribute("aria-label", row.verifyHint);
      dotWrap.append(
        htmlElement(
          doc,
          "span",
          row.verifyState === "unverified"
            ? "zah-dot"
            : `zah-dot zah-dot--${row.verifyState}`,
        ),
      );
      const main = htmlElement(doc, "div", "zah-model-row-main");
      const line1 = htmlElement(doc, "div", "zah-model-line1");
      const name = htmlElement(doc, "span", "zah-model-name-text");
      name.textContent = row.name;
      name.title = row.name;
      line1.append(name);
      if (row.isDefault) {
        const badge = htmlElement(doc, "span", "zah-badge zah-badge--default");
        badge.textContent = "默认";
        badge.title = "当前默认模型";
        line1.append(badge);
      }
      main.append(line1);
      if (row.hasSecondLine) {
        const line2 = htmlElement(doc, "div", "zah-model-line2");
        if (row.sub) {
          const sub = htmlElement(doc, "span", "zah-model-sub-text");
          appendModelSub(doc, sub, row.sub);
          line2.append(sub);
        }
        if (row.badges.length) {
          const badges = htmlElement(doc, "span", "zah-model-badges");
          for (const badge of row.badges) {
            const tag = htmlElement(doc, "span", badgeClass(badge));
            tag.textContent = badge.text;
            tag.title = badge.title;
            badges.append(tag);
          }
          line2.append(badges);
        }
        main.append(line2);
      }
      const actions = htmlElement(doc, "div", "zah-model-added-actions");
      const star = iconButton(doc, {
        icon: "star",
        title: row.isDefault ? "当前默认模型" : "设为默认",
        label: row.isDefault ? "当前默认模型" : `将 ${row.name} 设为默认`,
        className: row.isDefault
          ? "zah-icon-btn--star-active"
          : "zah-icon-btn--star",
        filled: row.isDefault,
      });
      star.dataset.action = "default";
      star.disabled = row.isDefault || mutating;
      star.addEventListener(
        "click",
        () => void runSetDefault(profileId, model.id),
      );
      const testing = row.verifyState === "testing";
      const testButton = iconButton(doc, {
        icon: testing ? "loader" : "play",
        title: testing ? "正在测试此模型…" : "测试此模型（使用已保存配置）",
        label: `测试模型 ${row.name}`,
        className: testing ? "zah-icon-btn--testing" : "zah-icon-btn--test",
      });
      testButton.dataset.action = "test";
      testButton.disabled = testing;
      if (testing) {
        testButton.firstElementChild?.classList.add("zah-spin");
      }
      testButton.addEventListener(
        "click",
        () => void runTest(profileId, row.id),
      );
      const edit = iconButton(doc, {
        icon: "pencil",
        title: "编辑模型",
        label: `编辑模型 ${row.name}`,
      });
      edit.dataset.action = "edit";
      edit.disabled = mutating;
      edit.addEventListener("click", () => openDetail(model.id));
      const removeButton = iconButton(doc, {
        icon: "trash-2",
        title: "移除模型",
        label: `移除模型 ${row.name}`,
        className: "zah-icon-btn--danger",
      });
      removeButton.dataset.action = "remove";
      removeButton.disabled = mutating;
      removeButton.addEventListener(
        "click",
        () => void runRemove(profileId, model.id),
      );
      actions.append(star, testButton, edit, removeButton);
      top.append(dotWrap, main, actions);
      element.append(top);
      if (record) {
        const line = htmlElement(doc, "div", "zah-model-row-status");
        line.setAttribute("role", "status");
        line.dataset.kind = record.result.kind;
        line.textContent = record.result.text;
        if (record.result.parameterIncompatible) {
          const hint = htmlElement(doc, "span", "zah-model-row-hint");
          hint.textContent = PARAMETER_INCOMPATIBILITY_HINT;
          line.append(" ", hint);
        }
        element.append(line);
      }
      list.append(element);
    });
    addedRoot.append(list);
    if (removal) {
      addedRoot.append(renderUndoBar());
    }
  };

  /** 移除后告诉用户已有对话会怎么走：接棒的默认模型，或该配置暂时问不了。 */
  const removalText = (): string => {
    if (!removal) {
      return "";
    }
    const models = modelsOf(host.document(), removal.profileId);
    const fallback = models.find((model) => model.isDefault) ?? models[0];
    const name = modelName(removal.model);
    return fallback
      ? `已移除「${name}」。已有对话会回退到默认模型「${modelName(fallback)}」。`
      : `已移除「${name}」。已有对话会保留，但该配置下暂不可提问。`;
  };

  const renderUndoBar = (): HTMLElement => {
    const bar = htmlElement(doc, "div", "zah-model-undo");
    bar.setAttribute("role", "status");
    const text = htmlElement(doc, "span", "zah-model-undo-text");
    text.textContent = removalText();
    const undo = actionButton(doc, "撤销", "zah-pref-link");
    undo.disabled = mutating;
    undo.addEventListener("click", () => void runUndo());
    bar.append(text, undo);
    return bar;
  };

  const addPageState = (profileId: string) => {
    const state = viewOf(profileId);
    return buildModelPage({
      models: state.list,
      baseURL: findProfile(host.document(), profileId)?.baseURL ?? "",
      known: new Set(addedModels().map((model) => model.modelName)),
      selected: state.selected,
      query,
      page,
      showAdded,
    });
  };

  /** 只刷新计数、按钮与分页：勾选/搜索时不重建行，键盘焦点留在原控件上。 */
  const updateAddControls = (pageView: ModelPage, profileId: string) => {
    const state = viewOf(profileId);
    page = pageView.page;
    visibleTotal = pageView.total;
    count.textContent = formatCount(pageView.total, pageView.selectedCount);
    fetchButton.textContent = state.fetching
      ? "正在拉取…"
      : state.fetchError || state.list.length
        ? "重新拉取"
        : "拉取";
    fetchButton.disabled = state.fetching;
    fetchStatus.textContent = state.fetchError;
    fetchStatus.hidden = !state.fetchError;
    showAddedBox.checked = showAdded;
    showAddedText.textContent = `显示已添加（${pageView.addedCount}）`;
    selectAllLink.disabled = state.list.length === 0;
    clearLink.disabled = pageView.selectedCount === 0;
    addButton.disabled = adding || pageView.selectedCount === 0;
    pager.hidden = pageView.total === 0;
    pageLabel.textContent = `${pageView.page + 1} / ${pageView.pageCount}`;
    prevButton.disabled = pageView.page <= 0;
    nextButton.disabled = pageView.page >= pageView.pageCount - 1;
  };

  const renderAddRows = (pageView: ModelPage, profileId: string) => {
    const state = viewOf(profileId);
    list.replaceChildren();
    list.hidden = pageView.rows.length === 0;
    empty.hidden = pageView.rows.length > 0;
    empty.textContent = pageView.emptyText;
    for (const row of pageView.rows) {
      const label = htmlElement(
        doc,
        "label",
        row.added ? "zah-model-row zah-model-row--added" : "zah-model-row",
      );
      label.title = row.hover;
      const box = htmlElement(doc, "input");
      box.type = "checkbox";
      box.value = row.id;
      box.checked = row.checked;
      box.disabled = row.added;
      box.addEventListener("change", () => {
        if (box.checked) {
          state.selected.add(row.id);
        } else {
          state.selected.delete(row.id);
        }
        updateAddControls(addPageState(profileId), profileId);
      });
      const name = htmlElement(doc, "div", "zah-model-name");
      name.textContent = row.name;
      const sub = htmlElement(doc, "div", "zah-model-sub");
      appendModelSub(doc, sub, row.sub);
      name.append(sub);
      label.append(box, name);
      for (const badge of row.badges) {
        const tag = htmlElement(doc, "span", badgeClass(badge));
        tag.textContent = badge.text;
        tag.title = badge.title;
        label.append(tag);
      }
      list.append(label);
    }
  };

  const renderAddView = (profileId: string) => {
    const pageView = addPageState(profileId);
    updateAddControls(pageView, profileId);
    renderAddRows(pageView, profileId);
  };

  const render = () => {
    const creating = host.creating();
    const profile = creating ? null : activeProfile();
    const models = profile ? modelsOf(host.document(), profile.id) : [];
    // 切配置或模型被删后详情不再成立：先收起未保存修改再告知偏好面板解除锁定。
    if (
      detail &&
      (!profile ||
        profile.id !== detailProfileId ||
        !models.some((model) => model.id === detail!.modelId))
    ) {
      detail = null;
      host.onDetailChanged?.(false);
    }
    if (removal && profile && removal.profileId !== profile.id) {
      removal = null;
    }
    renderHead(creating, models.length);
    // 有未保存修改时拉取与测试仍读已保存配置，但来源要一直可见。
    dirtyHint.hidden = !profile || !!detail || !host.dirty();
    if (!profile) {
      body.replaceChildren();
      mountedView = null;
      return;
    }
    if (detail) {
      if (mountedView !== "detail") {
        body.replaceChildren(detailRoot);
        mountedView = "detail";
        fillDetailForm();
      }
      refreshDetailBar();
      return;
    }
    if (mountedView !== view) {
      body.replaceChildren(view === "added" ? addedRoot : addRoot);
      mountedView = view;
    }
    if (view === "added") {
      renderAddedView(profile.id, models);
    } else {
      renderAddView(profile.id);
    }
  };

  const decryptOf = async (keyCipher: string): Promise<string | null> => {
    try {
      return await decryptKey(keyCipher);
    } catch (error) {
      logKeyDecryptFailure(error);
      report(KEY_DECRYPT_SUMMARY, "danger");
      return null;
    }
  };

  /** 拉取与测试只读配置文档：有未保存修改时仍然发请求，但请求值不变。 */
  const runFetch = async (supersede = false) => {
    const profile = activeProfile();
    if (!profile) {
      report(MODEL_TEST_GUIDANCE, "warning");
      return;
    }
    const state = viewOf(profile.id);
    if (state.fetching && !supersede) {
      return;
    }
    const ticket = host.revisions.ticket(profile.id);
    const seq = ++requestSeq;
    activeFetch.set(profile.id, seq);
    state.fetching = true;
    state.fetchError = "";
    render();
    try {
      const apiKey = await decryptOf(profile.keyCipher);
      if (apiKey === null) {
        return;
      }
      const result = await fetchModelsForProfile({
        document: host.document(),
        profileId: profile.id,
        lastProfileId: readLastProfileId(),
        apiKey,
        transport: host.transport,
      });
      // 保存过、配置已删或被更新的请求取代：旧响应静默丢弃，不报错也不改视图。
      if (!host.revisions.isCurrent(ticket, host.document())) {
        return;
      }
      if (result.status === "error") {
        state.list = [];
        state.fetchError = result.text;
        state.selected.clear();
        return;
      }
      state.list = result.models;
      const known = new Set(
        modelsOf(host.document(), profile.id).map((model) => model.modelName),
      );
      const ids = new Set(state.list.map((model) => model.id));
      for (const id of Array.from(state.selected)) {
        if (!ids.has(id) || known.has(id)) {
          state.selected.delete(id);
        }
      }
      const sync = syncAddedModelReasoning(
        host.document(),
        profile.id,
        state.list,
      );
      let saved = true;
      if (sync.changed) {
        saved = await persist(sync.document, profile.id);
      }
      // 视图、分页与搜索是当前配置共享的：响应回来时已切到别的配置就不动它们。
      if (activeId() !== profile.id) {
        return;
      }
      page = 0;
      // 还没有模型时清单就是下一步该做的事：直接进添加视图。
      if (!known.size) {
        view = "add";
      }
      if (saved) {
        report(
          formatFetchReport(result.models.length, result.existing.length),
          "ok",
        );
      }
    } catch (error) {
      if (!host.revisions.isCurrent(ticket, host.document())) {
        return;
      }
      logError(error);
      state.fetchError = formatFailure(
        "拉取失败",
        describeError(error).summary,
      );
    } finally {
      if (activeFetch.get(profile.id) === seq) {
        activeFetch.delete(profile.id);
        state.fetching = false;
      }
      render();
    }
  };

  const runAdd = async () => {
    const profile = activeProfile();
    if (!profile) {
      report(MODEL_TEST_GUIDANCE, "warning");
      return;
    }
    if (adding) {
      return;
    }
    const state = viewOf(profile.id);
    const chosen = selectedModels(state.list, state.selected);
    if (!chosen.length) {
      report("请先勾选要添加的模型", "warning");
      return;
    }
    adding = true;
    render();
    try {
      const outcome = addFromModelList(host.document(), profile.id, chosen);
      try {
        await writeProfiles(outcome.document);
      } catch (error) {
        logError(error);
        report(SAVE_FAILED_SUMMARY, "danger");
        return;
      }
      for (const model of outcome.added) {
        state.selected.delete(model.modelName);
      }
      for (const id of outcome.skipped) {
        state.selected.delete(id);
      }
      host.onDocumentChanged?.(outcome.document, profile.id);
      view = "added";
      report(
        formatAddReport(outcome.added.length, outcome.skipped.length),
        outcome.added.length ? "ok" : "warning",
      );
    } finally {
      adding = false;
      render();
    }
  };

  const runTest = async (profileId: string, modelId: string) => {
    const state = viewOf(profileId);
    if (state.testingModelId) {
      return;
    }
    const target = resolveModel(
      host.document(),
      profileId,
      modelId,
      readLastProfileId(),
    );
    if (!target) {
      report(MODEL_TEST_GUIDANCE, "warning");
      return;
    }
    const ticket = host.revisions.ticket(profileId);
    const fingerprint = savedConfigFingerprint(
      host.document(),
      profileId,
      modelId,
    );
    state.testingModelId = modelId;
    render();
    try {
      const apiKey = await decryptOf(target.profile.keyCipher);
      if (apiKey === null) {
        return;
      }
      const result = await modelTest({
        document: host.document(),
        profileId,
        modelId,
        lastProfileId: readLastProfileId(),
        apiKey,
        transport: host.transport,
        now: host.now,
      });
      if (!host.revisions.isCurrent(ticket, host.document())) {
        return;
      }
      state.testRecords.set(modelId, {
        fingerprint,
        verified: result.ok,
        result: {
          kind: result.ok ? "ok" : "danger",
          text: result.text,
          parameterIncompatible: result.parameterIncompatible,
          elapsedMs: result.elapsedMs,
        },
      });
    } catch (error) {
      if (!host.revisions.isCurrent(ticket, host.document())) {
        return;
      }
      logError(error);
      state.testRecords.set(modelId, {
        fingerprint,
        verified: false,
        result: {
          kind: "danger",
          text: formatFailure("测试失败", describeError(error).summary),
          parameterIncompatible: false,
        },
      });
    } finally {
      if (state.testingModelId === modelId) {
        state.testingModelId = "";
      }
      render();
    }
  };

  /** 模型区自己的写盘出口：失败只在一处报错，成功后把新文档与配置身份交回偏好面板。 */
  const persist = async (
    next: ProfilesDocument,
    profileId: string,
  ): Promise<boolean> => {
    try {
      await writeProfiles(next);
    } catch (error) {
      logError(error);
      report(SAVE_FAILED_SUMMARY, "danger");
      return false;
    }
    host.onDocumentChanged?.(next, profileId);
    return true;
  };

  /** 设默认的唯一入口：已添加行，立即落盘，侧边栏下次解析就是新默认。 */
  const runSetDefault = async (profileId: string, modelId: string) => {
    if (mutating) {
      return;
    }
    mutating = true;
    render();
    try {
      const next = setDefaultModel(host.document(), profileId, modelId);
      if (!(await persist(next, profileId))) {
        return;
      }
      removal = null;
    } finally {
      mutating = false;
      render();
    }
  };

  const runRemove = async (profileId: string, modelId: string) => {
    if (mutating) {
      return;
    }
    const models = modelsOf(host.document(), profileId);
    const index = models.findIndex((model) => model.id === modelId);
    if (index < 0) {
      return;
    }
    const model = models[index];
    mutating = true;
    render();
    try {
      const next = removeModel(host.document(), profileId, modelId);
      if (!(await persist(next, profileId))) {
        return;
      }
      removal = { profileId, model, index, wasDefault: model.isDefault };
    } finally {
      mutating = false;
      render();
    }
  };

  const runUndo = async () => {
    if (mutating || !removal) {
      return;
    }
    const { profileId: target, model, index, wasDefault } = removal;
    mutating = true;
    try {
      let next = insertModelAt(host.document(), target, model, index);
      if (wasDefault) {
        next = setDefaultModel(next, target, model.id);
      }
      if (!(await persist(next, target))) {
        return;
      }
      removal = null;
    } finally {
      mutating = false;
      render();
    }
  };

  const detailModel = (): Model | undefined =>
    detail
      ? modelsOf(host.document(), detailProfileId).find(
          (model) => model.id === detail!.modelId,
        )
      : undefined;

  const detailDirty = (): boolean => {
    const model = detailModel();
    if (!detail || !model) {
      return false;
    }
    const savedContext =
      typeof model.contextWindow === "number"
        ? String(model.contextWindow)
        : "";
    return (
      detail.displayName.trim() !== (model.displayName ?? "") ||
      detail.contextWindow.trim() !== savedContext ||
      detail.multimodal !== model.multimodal ||
      detail.showReasoning !== model.showReasoning ||
      detail.manualReasoningEffort !== (model.manualReasoningEffort === true) ||
      detail.reasoningEffort !== (model.reasoningEffort ?? "") ||
      generationEditIsDirty(detail.generation, model.generationParams)
    );
  };

  const clearDetailErrors = () => {
    showError(detailContextError, undefined);
    delete detailContextInput.dataset.invalid;
    for (const control of generationControls) {
      showError(control.error, undefined);
      delete control.input.dataset.invalid;
    }
  };

  const refreshGenerationSummary = () => {
    detailGenSummary.textContent = detail
      ? generationEditSummary(detail.generation)
      : "";
  };

  const fillReasoningOptions = (
    levels: readonly string[],
    selected: string,
  ) => {
    const unset = htmlElement(doc, "option");
    unset.value = "";
    unset.textContent = "未设置（按接口默认）";
    detailReasoningSelect.replaceChildren(
      unset,
      ...levels.map((level) => {
        const option = htmlElement(doc, "option");
        option.value = level;
        option.textContent = level;
        return option;
      }),
    );
    detailReasoningSelect.value = selected;
  };

  const fillReasoningField = (model: Model, selected: string) => {
    const state = reasoningFieldState(model);
    if (state.manual) {
      detailReasoningBox.replaceChildren(
        detailManualEffort.wrapper,
        detailReasoningSelect,
      );
    } else {
      detailReasoningBox.replaceChildren(detailReasoningSelect);
    }
    detailManualEffort.input.checked = state.checked;
    fillReasoningOptions(
      state.checked ? STANDARD_REASONING_LEVELS : state.levels,
      selected,
    );
    if (!state.showSelect) {
      detailReasoningSelect.remove();
    }
  };

  const fillDetailForm = () => {
    const model = detailModel();
    if (!detail || !model) {
      return;
    }
    detailIdValue.textContent = model.modelName || UNNAMED_MODEL;
    detailNameInput.value = detail.displayName;
    detailContextInput.value = detail.contextWindow;
    detailMultimodal.input.checked = detail.multimodal;
    detailShowReasoning.input.checked = detail.showReasoning;
    fillReasoningField(model, detail.reasoningEffort);
    for (const control of generationControls) {
      const item = detail.generation[control.key];
      control.input.value = item.value;
      control.input.disabled = !item.enabled;
      control.toggle.checked = item.enabled;
    }
    refreshGenerationSummary();
    clearDetailErrors();
  };

  const refreshDetailBar = () => {
    const dirty = detailDirty();
    detailSaveHint.textContent = dirty ? "有未保存的更改" : "没有更改";
    detailSave.disabled = !dirty || mutating;
    detailCancel.disabled = mutating;
    backButton.disabled = mutating;
  };

  const openDetail = (modelId: string) => {
    if (mutating || detail) {
      return;
    }
    if (!host.profileEditDirty?.()) {
      enterDetail(modelId);
      return;
    }
    // 同一时刻只允许一份未保存修改：配置编辑器的未保存内容先由它自己走三选一。
    void (host.resolveProfileEdit?.() ?? Promise.resolve(false)).then(
      (proceed) => {
        if (proceed) {
          enterDetail(modelId);
        }
      },
    );
  };

  const enterDetail = (modelId: string) => {
    const profile = activeProfile();
    const model = profile
      ? modelsOf(host.document(), profile.id).find(
          (candidate) => candidate.id === modelId,
        )
      : undefined;
    if (!profile || !model) {
      return;
    }
    detailProfileId = profile.id;
    detail = {
      modelId: model.id,
      displayName: model.displayName ?? "",
      contextWindow:
        typeof model.contextWindow === "number"
          ? String(model.contextWindow)
          : "",
      multimodal: model.multimodal,
      showReasoning: model.showReasoning,
      reasoningEffort: model.reasoningEffort ?? "",
      manualReasoningEffort: model.manualReasoningEffort === true,
      generation: generationEditFromParams(model.generationParams),
    };
    view = "added";
    render();
    host.onDetailChanged?.(true);
  };

  const closeDetail = () => {
    detail = null;
    clearDetailErrors();
    host.onDetailChanged?.(false);
    render();
  };

  /** 保存模型：提交范围只有显示名、上下文窗口、能力、思考强度与生成参数。 */
  const runSaveDetail = async (): Promise<boolean> => {
    const profile = activeProfile();
    const model = detailModel();
    if (mutating || !detail || !profile || !model) {
      return false;
    }
    clearDetailErrors();
    const contextText = detail.contextWindow.trim();
    const contextWindow = contextText ? Number(contextText) : undefined;
    if (contextWindow !== undefined && !Number.isFinite(contextWindow)) {
      detailContextInput.dataset.invalid = "true";
      showError(detailContextError, "上下文窗口必须是数字");
      report("请先修正标出的字段", "danger");
      return false;
    }
    const generation = generationParamsFromEdit(detail.generation);
    if (Object.keys(generation.errors).length) {
      for (const control of generationControls) {
        const message = generation.errors[control.key];
        if (message) {
          control.input.dataset.invalid = "true";
          showError(control.error, message);
        }
      }
      report("请先修正标出的字段", "danger");
      return false;
    }
    const nextModel: Model = {
      ...model,
      multimodal: detail.multimodal,
      showReasoning: detail.showReasoning,
    };
    if (detail.manualReasoningEffort) {
      nextModel.manualReasoningEffort = true;
      nextModel.reasoningLevels = [...STANDARD_REASONING_LEVELS];
    } else {
      delete nextModel.manualReasoningEffort;
      if (reasoningFieldState(model).manual) {
        nextModel.reasoningLevels = [];
      }
    }
    if (detail.reasoningEffort) {
      nextModel.reasoningEffort = detail.reasoningEffort;
    } else {
      delete nextModel.reasoningEffort;
    }
    if (Object.keys(generation.params).length) {
      nextModel.generationParams = generation.params;
    } else {
      delete nextModel.generationParams;
    }
    const displayName = detail.displayName.trim();
    if (displayName) {
      nextModel.displayName = displayName;
    } else {
      delete nextModel.displayName;
    }
    if (typeof contextWindow === "number") {
      nextModel.contextWindow = contextWindow;
    } else {
      delete nextModel.contextWindow;
    }
    mutating = true;
    try {
      const next = upsertModel(host.document(), profile.id, nextModel);
      if (!(await persist(next, profile.id))) {
        return false;
      }
      detail = null;
      host.onDetailChanged?.(false);
      return true;
    } finally {
      mutating = false;
      render();
    }
  };

  /** 返回列表前先处理未保存内容：保存并继续 / 放弃修改 / 留在详情。 */
  const requestCloseDetail = async () => {
    if (!detail) {
      return;
    }
    if (!detailDirty()) {
      closeDetail();
      return;
    }
    const choice = await openPrefsDialog(doc, root, {
      title: "还有未保存的更改",
      body: ["正在编辑的模型还没有保存。"],
      choices: [
        { value: "save", label: "保存并继续" },
        { value: "discard", label: "放弃修改" },
        { value: "cancel", label: "取消", autofocus: true },
      ],
    });
    if (choice === "save") {
      await runSaveDetail();
    } else if (choice === "discard") {
      closeDetail();
    }
  };

  detailNameInput.addEventListener("input", () => {
    if (!detail) {
      return;
    }
    detail = { ...detail, displayName: detailNameInput.value };
    refreshDetailBar();
  });
  detailContextInput.addEventListener("input", () => {
    if (!detail) {
      return;
    }
    detail = { ...detail, contextWindow: detailContextInput.value };
    refreshDetailBar();
  });
  detailReasoningSelect.addEventListener("change", () => {
    if (!detail) {
      return;
    }
    detail = { ...detail, reasoningEffort: detailReasoningSelect.value };
    refreshDetailBar();
  });
  detailMultimodal.input.addEventListener("change", () => {
    if (!detail) {
      return;
    }
    detail = { ...detail, multimodal: detailMultimodal.input.checked };
    refreshDetailBar();
  });
  detailShowReasoning.input.addEventListener("change", () => {
    if (!detail) {
      return;
    }
    detail = { ...detail, showReasoning: detailShowReasoning.input.checked };
    refreshDetailBar();
  });
  detailManualEffort.input.addEventListener("change", () => {
    if (!detail) {
      return;
    }
    const enabled = detailManualEffort.input.checked;
    detail = {
      ...detail,
      manualReasoningEffort: enabled,
      reasoningEffort: "",
    };
    if (enabled) {
      detailReasoningBox.replaceChildren(
        detailManualEffort.wrapper,
        detailReasoningSelect,
      );
      fillReasoningOptions(STANDARD_REASONING_LEVELS, "");
    } else {
      detailReasoningSelect.remove();
    }
    refreshDetailBar();
  });
  for (const control of generationControls) {
    control.input.addEventListener("input", () => {
      if (!detail) {
        return;
      }
      detail = {
        ...detail,
        generation: {
          ...detail.generation,
          [control.key]: {
            enabled: detail.generation[control.key].enabled,
            value: control.input.value,
          },
        },
      };
      refreshGenerationSummary();
      refreshDetailBar();
    });
    control.toggle.addEventListener("change", () => {
      if (!detail) {
        return;
      }
      const enabled = control.toggle.checked;
      detail = {
        ...detail,
        generation: {
          ...detail.generation,
          [control.key]: {
            enabled,
            value: detail.generation[control.key].value,
          },
        },
      };
      control.input.disabled = !enabled;
      showError(control.error, undefined);
      delete control.input.dataset.invalid;
      refreshGenerationSummary();
      refreshDetailBar();
    });
  }
  detailCancel.addEventListener("click", () => void requestCloseDetail());
  detailSave.addEventListener("click", () => void runSaveDetail());
  backButton.addEventListener("click", () => void requestCloseDetail());

  addedViewButton.addEventListener("click", () => {
    if (view === "added") {
      return;
    }
    view = "added";
    render();
  });
  addViewButton.addEventListener("click", () => {
    if (view === "add") {
      return;
    }
    view = "add";
    render();
  });
  fetchButton.addEventListener("click", () => void runFetch());
  addButton.addEventListener("click", () => void runAdd());
  search.addEventListener("input", () => {
    query = search.value;
    page = 0;
    renderAddView(activeId());
  });
  showAddedBox.addEventListener("change", () => {
    showAdded = showAddedBox.checked;
    page = 0;
    renderAddView(activeId());
  });
  selectAllLink.addEventListener("click", () => {
    const profileId = activeId();
    const state = viewOf(profileId);
    const next = selectAllUnadded({
      models: state.list,
      known: new Set(addedModels().map((model) => model.modelName)),
      selected: state.selected,
      query,
      page,
      showAdded,
    });
    state.selected.clear();
    for (const id of next) {
      state.selected.add(id);
    }
    renderAddView(profileId);
  });
  clearLink.addEventListener("click", () => {
    viewOf(activeId()).selected.clear();
    renderAddView(activeId());
  });
  prevButton.addEventListener("click", () => {
    page = clampPage(page - 1, visibleTotal);
    renderAddView(activeId());
  });
  nextButton.addEventListener("click", () => {
    page = clampPage(page + 1, visibleTotal);
    renderAddView(activeId());
  });

  const previous = savedListeners.get(win);
  if (previous) {
    win.removeEventListener("zah-profiles-saved", previous);
  }
  // 保存后自动拉取用新的保存修订号取代在飞的旧请求：最新保存值胜出。
  const onSaved: EventListener = () => void runFetch(true);
  savedListeners.set(win, onSaved);
  win.addEventListener("zah-profiles-saved", onSaved);

  render();

  return {
    refresh: render,
    detailDirty,
    clearFetchError() {
      const profile = activeProfile();
      // 新建态的输入属于还没落盘的未保存修改，不该动旧配置的提示。
      if (!profile || host.creating()) {
        return;
      }
      const state = viewOf(profile.id);
      if (!state.fetchError) {
        return;
      }
      state.fetchError = "";
      render();
    },
    dispose() {
      win.removeEventListener("zah-profiles-saved", onSaved);
      if (savedListeners.get(win) === onSaved) {
        savedListeners.delete(win);
      }
      if (status.dataset.zahModelWorkspace === "1") {
        delete status.dataset.zahModelWorkspace;
      }
      root.remove();
    },
    discardDetail: closeDetail,
    saveDetail: runSaveDetail,
  };
}
