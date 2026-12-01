import {
  describeError,
  logError,
  logKeyDecryptFailure,
  KEY_DECRYPT_SUMMARY,
} from "../pipeline/errors";
import type { Transport } from "../pipeline/transport";
import { resolveModel } from "../profiles/resolve";
import type { Model, ProfilesDocument } from "../profiles/schema";
import {
  insertModelAt,
  modelsOf,
  parseJSONObjectField,
  removeModel,
  setDefaultModel,
  upsertModel,
} from "../profiles/schema";
import { decryptKey } from "../profiles/secrets";
import { readLastProfileId, writeProfiles } from "../profiles/store";
import { openPrefsDialog } from "./dialog";
import {
  addRemoteModels,
  connectionTest,
  DIAGNOSTICS_GUIDANCE,
  fetchModelsForProfile,
  formatAddReport,
  formatFailure,
  formatFetchReport,
  profileForDiagnostics,
  type RemoteModel,
} from "./diagnostics";
import {
  addedModelRows,
  buildModelPage,
  clampPage,
  formatCount,
  selectAllUnadded,
  selectedModels,
  type ModelPage,
} from "./modelList";

export const MODEL_WORKSPACE_ID = "zah-model-picker";
export const MODEL_ITEMS_ID = "zah-model-items";
export const DIAGNOSTICS_STATUS_ID = "zah-diagnostics-status";
export const FETCH_MODELS_BUTTON_ID = "zah-fetch-models";
export const SELECT_ALL_ID = "zah-select-all";
export const CLEAR_SELECTION_ID = "zah-clear-selection";
export const ADD_MODELS_ID = "zah-add-models";
export const SHOW_ADDED_ID = "zah-show-added";
export const MODEL_VIEW_ADDED_ID = "zah-model-view-added";
export const MODEL_VIEW_ADD_ID = "zah-model-view-add";

const MODELS_SLOT_ID = "zah-models-slot";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const ADD_HINT = "第一个添加的模型会成为默认模型。";
const UNNAMED_MODEL = "（未命名模型）";
/** ADR 0002 的可读摘要：启用开关与数值属于 #35，这里只说当前没有自定义。 */
const GENERATION_PARAMS_SUMMARY = "未自定义（使用接口默认）";

type FeedbackKind = "ok" | "warning" | "danger";

export interface ModelWorkspaceHost {
  /** 偏好面板里当前选中的配置。 */
  profileId(): string;
  /** 待保存的新建配置：模型区只留标题与一句说明。 */
  creating(): boolean;
  /** 与面板同源的已保存文档。 */
  document(): ProfilesDocument;
  /** 供应商配置编辑器是否持有未保存草稿：有草稿时先处理它才能进模型详情。 */
  profileDraftDirty?(): boolean;
  onDocumentChanged?(document: ProfilesDocument): void;
  /** 模型详情与配置编辑器互斥：进详情时锁定配置表单，返回时解除。 */
  onDetailChanged?(open: boolean): void;
  transport?: Transport;
  now?: () => number;
}

export interface ModelWorkspaceHandle {
  refresh(): void;
  /** 模型详情里是否有未保存内容：面板据此判断能否切配置或删除。 */
  detailDirty(): boolean;
  dispose(): void;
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

function actionButton(
  doc: Document,
  text: string,
  className = "zah-pref-button",
): HTMLButtonElement {
  const button = htmlElement(doc, "button", className);
  button.type = "button";
  button.textContent = text;
  return button;
}

function modelName(model: Model): string {
  return model.displayName || model.modelName || UNNAMED_MODEL;
}

function jsonString(value: Record<string, unknown>): string {
  return Object.keys(value).length ? JSON.stringify(value, null, 2) : "";
}

function prefInput(doc: Document, placeholder: string): HTMLInputElement {
  const input = htmlElement(doc, "input", "zah-pref-input");
  input.type = "text";
  input.placeholder = placeholder;
  input.addEventListener("input", () => {
    delete input.dataset.invalid;
  });
  return input;
}

function prefTextarea(doc: Document, placeholder: string): HTMLTextAreaElement {
  const area = htmlElement(doc, "textarea", "zah-pref-textarea");
  area.placeholder = placeholder;
  area.rows = 2;
  area.addEventListener("input", () => {
    delete area.dataset.invalid;
  });
  return area;
}

function checkRow(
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

function labeledField(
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

function inlineError(doc: Document): HTMLElement {
  const slot = htmlElement(doc, "div", "zah-pref-error");
  slot.setAttribute("role", "alert");
  slot.hidden = true;
  return slot;
}

function showError(slot: HTMLElement, message: string | undefined): void {
  slot.textContent = message ?? "";
  slot.hidden = !message;
  slot.dataset.kind = "danger";
}

/** 模型详情的唯一草稿：与供应商配置编辑器互斥，同一时刻只有一份未保存内容。 */
interface ModelDraft {
  modelId: string;
  displayName: string;
  contextWindow: string;
  multimodal: boolean;
  showReasoning: boolean;
  reasoningParamsText: string;
}

/** 移除后的撤销记录：位置与默认都要能原样恢复。 */
interface ModelRemoval {
  profileId: string;
  model: Model;
  index: number;
  wasDefault: boolean;
}

const savedListeners = new WeakMap<Window, EventListener>();

/**
 * 模型区只在「已添加」与「添加模型」两个内部视图切换：已添加视图列出落盘模型，
 * 添加视图负责搜索、分页与批量勾选；拉取与测试都从这两个视图里发起。
 */
export function mountModelWorkspace(
  win: Window,
  host: ModelWorkspaceHost,
): ModelWorkspaceHandle {
  const doc = win.document;
  const slot = doc.getElementById(MODELS_SLOT_ID);
  const status = doc.getElementById(
    DIAGNOSTICS_STATUS_ID,
  ) as HTMLElement | null;
  const noop: ModelWorkspaceHandle = {
    refresh() {},
    detailDirty: () => false,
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
  const body = htmlElement(doc, "div", "zah-model-body");
  root.append(head, body);
  slot.append(root);

  const addedViewButton = actionButton(doc, "已添加", "zah-model-view");
  addedViewButton.id = MODEL_VIEW_ADDED_ID;
  const addViewButton = actionButton(doc, "添加模型", "zah-model-view");
  addViewButton.id = MODEL_VIEW_ADD_ID;

  const addedRoot = htmlElement(doc, "div", "zah-model-added");
  const addRoot = htmlElement(doc, "div", "zah-model-add");

  const searchBar = htmlElement(doc, "div", "zah-model-toolbar");
  searchBar.classList.add("zah-model-search-toolbar");
  const search = htmlElement(doc, "input", "zah-model-search");
  search.type = "search";
  search.placeholder = "搜索模型名或 ID";
  const count = htmlElement(doc, "span", "zah-model-count");
  const fetchButton = actionButton(doc, "拉取模型列表");
  fetchButton.id = FETCH_MODELS_BUTTON_ID;
  searchBar.append(search, count, fetchButton);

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
  const detailNameInput = prefInput(doc, "可选，侧边栏显示用");
  const detailNameField = labeledField(doc, "显示名", detailNameInput);
  const detailIdValue = htmlElement(doc, "div", "zah-model-detail-id");
  const detailIdField = htmlElement(doc, "div", "zah-pref-field");
  const detailIdLabel = htmlElement(doc, "span", "zah-pref-label");
  const detailIdLabelText = htmlElement(doc, "span");
  detailIdLabelText.textContent = "接口模型名";
  detailIdLabel.append(detailIdLabelText);
  const detailIdHint = htmlElement(doc, "div", "zah-pref-hint");
  detailIdHint.textContent = "模型只能从拉取结果里添加，接口模型名不可改。";
  detailIdField.append(detailIdLabel, detailIdValue, detailIdHint);
  const detailContextInput = prefInput(doc, "可选，token 数");
  const detailContextError = inlineError(doc);
  const detailContextField = labeledField(
    doc,
    "上下文窗口",
    detailContextInput,
  );
  detailContextField.append(detailContextError);
  const detailMultimodal = checkRow(doc, "支持图片输入");
  const detailShowReasoning = checkRow(doc, "显示思考过程");
  const detailToggleRow = htmlElement(doc, "div", "zah-pref-actions");
  detailToggleRow.append(detailMultimodal.wrapper, detailShowReasoning.wrapper);
  const detailReasoningInput = prefTextarea(
    doc,
    '思考参数 JSON 对象，例如 {"reasoning_effort":"medium"}；留空不发送',
  );
  const detailReasoningError = inlineError(doc);
  const detailReasoningField = labeledField(
    doc,
    "思考参数",
    detailReasoningInput,
  );
  detailReasoningField.append(detailReasoningError);
  const detailGenField = htmlElement(
    doc,
    "div",
    "zah-pref-field zah-model-detail-gen",
  );
  const detailGenLabel = htmlElement(doc, "span", "zah-pref-label");
  const detailGenLabelText = htmlElement(doc, "span");
  detailGenLabelText.textContent = "高级生成参数";
  detailGenLabel.append(detailGenLabelText);
  const detailGenSummary = htmlElement(doc, "span", "zah-model-detail-summary");
  detailGenSummary.textContent = GENERATION_PARAMS_SUMMARY;
  detailGenField.append(detailGenLabel, detailGenSummary);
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

  let remote: RemoteModel[] = [];
  const selected = new Set<string>();
  let query = "";
  let page = 0;
  let showAdded = false;
  let view: "added" | "add" = "added";
  let mountedView: "added" | "add" | "detail" | null = null;
  let busy = false;
  let fetchFailed = false;
  let testingId = "";
  let visibleTotal = 0;
  let removal: ModelRemoval | null = null;
  let detail: ModelDraft | null = null;
  let detailProfileId = "";
  let testResult: {
    modelId: string;
    kind: "ok" | "danger";
    text: string;
  } | null = null;

  const report = (text: string, kind: FeedbackKind) => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const activeProfile = () =>
    profileForDiagnostics(
      host.document(),
      host.profileId(),
      readLastProfileId(),
    );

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

  const renderAddedView = (models: Model[]) => {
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
    const rows = new Map(addedModelRows(models).map((row) => [row.id, row]));
    for (const model of models) {
      const row = rows.get(model.id)!;
      const element = htmlElement(doc, "div", "zah-model-added-row");
      element.dataset.modelId = model.id;
      const main = htmlElement(doc, "div", "zah-model-added-main");
      const open = actionButton(doc, "", "zah-model-row-main");
      open.setAttribute("aria-label", `编辑模型 ${row.name}`);
      const name = htmlElement(doc, "div", "zah-model-name");
      name.textContent = row.name;
      const sub = htmlElement(doc, "div", "zah-model-sub");
      sub.textContent = row.sub;
      open.append(name, sub);
      open.addEventListener("click", () => void openDetail(model.id));
      main.append(open);
      element.append(main);
      for (const badge of row.badges) {
        const tag = htmlElement(
          doc,
          "span",
          badge.muted ? "zah-badge zah-badge--muted" : "zah-badge",
        );
        tag.textContent = badge.text;
        element.append(tag);
      }
      const actions = htmlElement(doc, "div", "zah-model-added-actions");
      if (row.isDefault) {
        const testButton = actionButton(
          doc,
          testingId === row.id ? "正在测试…" : "测试",
        );
        testButton.disabled = busy;
        testButton.addEventListener("click", () => void runTest());
        actions.append(testButton);
      } else {
        const makeDefault = actionButton(doc, "设为默认");
        makeDefault.disabled = busy;
        makeDefault.addEventListener(
          "click",
          () => void runSetDefault(model.id),
        );
        actions.append(makeDefault);
      }
      const edit = actionButton(doc, "编辑");
      edit.disabled = busy;
      edit.addEventListener("click", () => void openDetail(model.id));
      const removeButton = actionButton(
        doc,
        "移除",
        "zah-pref-button zah-pref-danger",
      );
      removeButton.disabled = busy;
      removeButton.addEventListener("click", () => void runRemove(model.id));
      actions.append(edit, removeButton);
      element.append(actions);
      if (testResult && testResult.modelId === row.id) {
        const line = htmlElement(doc, "div", "zah-model-row-status");
        line.setAttribute("role", "status");
        line.dataset.kind = testResult.kind;
        line.textContent = testResult.text;
        element.append(line);
      }
      list.append(element);
    }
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
    undo.disabled = busy;
    undo.addEventListener("click", () => void runUndo());
    bar.append(text, undo);
    return bar;
  };

  const addPageState = () =>
    buildModelPage({
      models: remote,
      known: new Set(addedModels().map((model) => model.modelName)),
      selected,
      query,
      page,
      showAdded,
    });

  /** 只刷新计数、按钮与分页：勾选/搜索时不重建行，键盘焦点留在原控件上。 */
  const updateAddControls = (pageView: ModelPage) => {
    page = pageView.page;
    visibleTotal = pageView.total;
    count.textContent = formatCount(pageView.total, pageView.selectedCount);
    fetchButton.textContent = busy
      ? "正在拉取…"
      : fetchFailed
        ? "重试"
        : remote.length
          ? "重新拉取模型列表"
          : "拉取模型列表";
    fetchButton.disabled = busy;
    search.disabled = busy;
    showAddedBox.checked = showAdded;
    showAddedText.textContent = `显示已添加（${pageView.addedCount}）`;
    selectAllLink.disabled = busy || remote.length === 0;
    clearLink.disabled = busy || pageView.selectedCount === 0;
    addButton.disabled = busy || pageView.selectedCount === 0;
    pager.hidden = pageView.total === 0;
    pageLabel.textContent = `${pageView.page + 1} / ${pageView.pageCount}`;
    prevButton.disabled = busy || pageView.page <= 0;
    nextButton.disabled = busy || pageView.page >= pageView.pageCount - 1;
  };

  const renderAddRows = (pageView: ModelPage) => {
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
      box.disabled = row.added || busy;
      box.addEventListener("change", () => {
        if (box.checked) {
          selected.add(row.id);
        } else {
          selected.delete(row.id);
        }
        updateAddControls(addPageState());
      });
      const name = htmlElement(doc, "div", "zah-model-name");
      name.textContent = row.name;
      const sub = htmlElement(doc, "div", "zah-model-sub");
      sub.textContent = row.sub;
      name.append(sub);
      label.append(box, name);
      for (const badge of row.badges) {
        const tag = htmlElement(
          doc,
          "span",
          badge.muted ? "zah-badge zah-badge--muted" : "zah-badge",
        );
        tag.textContent = badge.text;
        label.append(tag);
      }
      list.append(label);
    }
  };

  const renderAddView = () => {
    const pageView = addPageState();
    updateAddControls(pageView);
    renderAddRows(pageView);
  };

  const render = () => {
    const creating = host.creating();
    const profile = creating ? null : activeProfile();
    const models = profile ? modelsOf(host.document(), profile.id) : [];
    // 切配置或模型被删后详情不再成立：先收起草稿再告知面板解除锁定。
    if (
      detail &&
      (!profile ||
        profile.id !== detailProfileId ||
        !models.some((model) => model.id === detail!.modelId))
    ) {
      detail = null;
      host.onDetailChanged?.(false);
    }
    renderHead(creating, models.length);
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
      renderAddedView(models);
    } else {
      renderAddView();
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

  const runFetch = async () => {
    if (busy) {
      return;
    }
    busy = true;
    fetchFailed = false;
    render();
    try {
      const document = host.document();
      const profile = activeProfile();
      if (!profile) {
        report(DIAGNOSTICS_GUIDANCE, "warning");
        return;
      }
      const apiKey = await decryptOf(profile.keyCipher);
      if (apiKey === null) {
        return;
      }
      const result = await fetchModelsForProfile({
        document,
        profileId: profile.id,
        lastProfileId: readLastProfileId(),
        apiKey,
        transport: host.transport,
      });
      if (result.status === "error") {
        remote = [];
        fetchFailed = true;
        selected.clear();
        report(result.text, "danger");
        return;
      }
      remote = result.models;
      const known = new Set(
        modelsOf(document, profile.id).map((model) => model.modelName),
      );
      const ids = new Set(remote.map((model) => model.id));
      for (const id of Array.from(selected)) {
        if (!ids.has(id) || known.has(id)) {
          selected.delete(id);
        }
      }
      page = 0;
      // 还没有模型时清单就是下一步该做的事：直接进添加视图。
      if (!known.size) {
        view = "add";
      }
      report(
        formatFetchReport(result.models.length, result.existing.length),
        "ok",
      );
    } catch (error) {
      logError(error);
      fetchFailed = true;
      report(formatFailure("拉取失败", describeError(error).summary), "danger");
    } finally {
      busy = false;
      render();
    }
  };

  /** 模型区自己的写盘出口：失败只在一处报错，成功后把新文档交回面板。 */
  const persist = async (next: ProfilesDocument): Promise<boolean> => {
    try {
      await writeProfiles(next);
    } catch (error) {
      logError(error);
      report("保存失败，详情见 Zotero 日志", "danger");
      return false;
    }
    host.onDocumentChanged?.(next);
    return true;
  };

  const runAdd = async () => {
    if (busy) {
      return;
    }
    const chosen = selectedModels(remote, selected);
    if (!chosen.length) {
      report("请先勾选要添加的模型", "warning");
      return;
    }
    busy = true;
    render();
    try {
      const document = host.document();
      const profile = activeProfile();
      if (!profile) {
        report(DIAGNOSTICS_GUIDANCE, "warning");
        return;
      }
      const outcome = addRemoteModels(document, profile.id, chosen);
      if (!(await persist(outcome.document))) {
        return;
      }
      for (const model of outcome.added) {
        selected.delete(model.modelName);
      }
      for (const id of outcome.skipped) {
        selected.delete(id);
      }
      view = "added";
      report(
        formatAddReport(outcome.added.length, outcome.skipped.length),
        outcome.added.length ? "ok" : "warning",
      );
    } finally {
      busy = false;
      render();
    }
  };

  /** 设默认的唯一入口：已添加行，立即落盘，侧边栏下次解析就是新默认。 */
  const runSetDefault = async (modelId: string) => {
    if (busy) {
      return;
    }
    const profile = activeProfile();
    if (!profile) {
      report(DIAGNOSTICS_GUIDANCE, "warning");
      return;
    }
    busy = true;
    render();
    try {
      const next = setDefaultModel(host.document(), profile.id, modelId);
      if (!(await persist(next))) {
        return;
      }
      testResult = null;
      removal = null;
    } finally {
      busy = false;
      render();
    }
  };

  const runRemove = async (modelId: string) => {
    if (busy) {
      return;
    }
    const profile = activeProfile();
    const models = profile ? modelsOf(host.document(), profile.id) : [];
    const index = models.findIndex((model) => model.id === modelId);
    if (!profile || index < 0) {
      return;
    }
    const model = models[index];
    busy = true;
    render();
    try {
      const next = removeModel(host.document(), profile.id, modelId);
      if (!(await persist(next))) {
        return;
      }
      removal = {
        profileId: profile.id,
        model,
        index,
        wasDefault: model.isDefault,
      };
      testResult = null;
    } finally {
      busy = false;
      render();
    }
  };

  const runUndo = async () => {
    if (busy || !removal) {
      return;
    }
    const { profileId: target, model, index, wasDefault } = removal;
    busy = true;
    try {
      let next = insertModelAt(host.document(), target, model, index);
      if (wasDefault) {
        next = setDefaultModel(next, target, model.id);
      }
      if (!(await persist(next))) {
        return;
      }
      removal = null;
    } finally {
      busy = false;
      render();
    }
  };

  const runTest = async () => {
    if (busy) {
      return;
    }
    const target = resolveModel(
      host.document(),
      host.profileId(),
      undefined,
      readLastProfileId(),
    );
    if (!target) {
      report(DIAGNOSTICS_GUIDANCE, "warning");
      return;
    }
    busy = true;
    testingId = target.model.id;
    testResult = null;
    render();
    try {
      const apiKey = await decryptOf(target.profile.keyCipher);
      if (apiKey === null) {
        return;
      }
      const result = await connectionTest({
        document: host.document(),
        profileId: host.profileId(),
        lastProfileId: readLastProfileId(),
        apiKey,
        transport: host.transport,
        now: host.now,
      });
      testResult = {
        modelId: target.model.id,
        kind: result.ok ? "ok" : "danger",
        text: result.text,
      };
    } catch (error) {
      logError(error);
      testResult = {
        modelId: target.model.id,
        kind: "danger",
        text: formatFailure("连接失败", describeError(error).summary),
      };
    } finally {
      busy = false;
      testingId = "";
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
      detail.reasoningParamsText !== jsonString(model.reasoningParams)
    );
  };

  const clearDetailErrors = () => {
    showError(detailContextError, undefined);
    showError(detailReasoningError, undefined);
    delete detailContextInput.dataset.invalid;
    delete detailReasoningInput.dataset.invalid;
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
    detailReasoningInput.value = detail.reasoningParamsText;
    clearDetailErrors();
  };

  const refreshDetailBar = () => {
    const dirty = detailDirty();
    detailSaveHint.textContent = dirty ? "有未保存的更改" : "没有更改";
    detailSave.disabled = !dirty || busy;
    detailCancel.disabled = busy;
    backButton.disabled = busy;
  };

  const openDetail = (modelId: string) => {
    if (busy || detail) {
      return;
    }
    const profile = activeProfile();
    const model = profile
      ? modelsOf(host.document(), profile.id).find(
          (candidate) => candidate.id === modelId,
        )
      : undefined;
    if (!profile || !model) {
      return;
    }
    // 同一时刻只允许一份草稿：配置编辑器有未保存内容时先处理它。
    if (host.profileDraftDirty?.()) {
      report("请先保存或取消当前修改", "warning");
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
      reasoningParamsText: jsonString(model.reasoningParams),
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

  /** 保存模型：提交范围只有显示名、上下文窗口、能力与思考参数。 */
  const runSaveDetail = async (): Promise<boolean> => {
    const profile = activeProfile();
    const model = detailModel();
    if (busy || !detail || !profile || !model) {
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
    const reasoning = parseJSONObjectField(detail.reasoningParamsText);
    if (!reasoning.ok) {
      detailReasoningInput.dataset.invalid = "true";
      showError(detailReasoningError, reasoning.message);
      report("请先修正标出的字段", "danger");
      return false;
    }
    const nextModel: Model = {
      ...model,
      multimodal: detail.multimodal,
      showReasoning: detail.showReasoning,
      reasoningParams: reasoning.value,
    };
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
    busy = true;
    try {
      const next = upsertModel(host.document(), profile.id, nextModel);
      if (!(await persist(next))) {
        return false;
      }
      testResult = null;
      detail = null;
      host.onDetailChanged?.(false);
      return true;
    } finally {
      busy = false;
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
  detailReasoningInput.addEventListener("input", () => {
    if (!detail) {
      return;
    }
    detail = { ...detail, reasoningParamsText: detailReasoningInput.value };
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
    renderAddView();
  });
  showAddedBox.addEventListener("change", () => {
    showAdded = showAddedBox.checked;
    page = 0;
    renderAddView();
  });
  selectAllLink.addEventListener("click", () => {
    const next = selectAllUnadded({
      models: remote,
      known: new Set(addedModels().map((model) => model.modelName)),
      selected,
      query,
      page,
      showAdded,
    });
    selected.clear();
    for (const id of next) {
      selected.add(id);
    }
    renderAddView();
  });
  clearLink.addEventListener("click", () => {
    selected.clear();
    renderAddView();
  });
  prevButton.addEventListener("click", () => {
    page = clampPage(page - 1, visibleTotal);
    renderAddView();
  });
  nextButton.addEventListener("click", () => {
    page = clampPage(page + 1, visibleTotal);
    renderAddView();
  });

  const previous = savedListeners.get(win);
  if (previous) {
    win.removeEventListener("zah-profiles-saved", previous);
  }
  const onSaved: EventListener = () => void runFetch();
  savedListeners.set(win, onSaved);
  win.addEventListener("zah-profiles-saved", onSaved);

  render();

  return {
    refresh: render,
    detailDirty,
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
  };
}
