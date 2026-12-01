import {
  describeError,
  logError,
  logKeyDecryptFailure,
  KEY_DECRYPT_SUMMARY,
} from "../pipeline/errors";
import type { Transport } from "../pipeline/transport";
import { resolveModel } from "../profiles/resolve";
import type { Model, ProfilesDocument } from "../profiles/schema";
import { modelsOf } from "../profiles/schema";
import { decryptKey } from "../profiles/secrets";
import { readLastProfileId, writeProfiles } from "../profiles/store";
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
import { savedConfigFingerprint } from "./savedConfig";
import type { SavedRevisions } from "./savedConfig";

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

type FeedbackKind = "ok" | "warning" | "danger";

interface TestResult {
  modelId: string;
  kind: "ok" | "danger";
  text: string;
}

/** 单个配置的异步结果与就近反馈：切换、新建、取消都不互相污染。 */
interface ProfileViewState {
  remote: RemoteModel[];
  selected: Set<string>;
  /** 拉取失败的文案：只出现在拉取按钮旁，成功或相关输入变化后清空。 */
  fetchError: string;
  /** 该配置正在拉取：只禁用它的拉取按钮。 */
  fetching: boolean;
  /** 正在测试的模型：只禁用那一行的测试按钮。 */
  testingModelId: string;
  testResult: TestResult | null;
  /** 上次测试成功时的已保存配置指纹；与当前指纹不同就是「未验证」。 */
  verifiedFingerprint: string;
}

export interface ModelWorkspaceHost {
  /** 偏好面板里当前选中的配置。 */
  profileId(): string;
  /** 待保存的新建配置：模型区只留标题与一句说明。 */
  creating(): boolean;
  /** 与面板同源的已保存文档：拉取与测试只读它，不读屏幕草稿。 */
  document(): ProfilesDocument;
  /** 当前配置有未保存修改：请求仍读已保存值，但要持续提示来源。 */
  dirty(): boolean;
  /** 每个配置的保存修订号：响应只有同身份同修订号才能落地。 */
  revisions: SavedRevisions;
  onDocumentChanged?(document: ProfilesDocument, profileId: string): void;
  transport?: Transport;
  now?: () => number;
}

export interface ModelWorkspaceHandle {
  refresh(): void;
  /** 地址或密钥一改，上一次拉取的错误就不再对应当前配置。 */
  clearFetchError(): void;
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
    clearFetchError() {},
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

  const profileViews = new Map<string, ProfileViewState>();
  const viewOf = (profileId: string): ProfileViewState => {
    let state = profileViews.get(profileId);
    if (!state) {
      state = {
        remote: [],
        selected: new Set<string>(),
        fetchError: "",
        fetching: false,
        testingModelId: "",
        testResult: null,
        verifiedFingerprint: "",
      };
      profileViews.set(profileId, state);
    }
    return state;
  };

  let query = "";
  let page = 0;
  let showAdded = false;
  let view: "added" | "add" = "added";
  let mountedView: "added" | "add" | null = null;
  let adding = false;
  let visibleTotal = 0;
  let requestSeq = 0;
  /** 某个配置最近一次拉取的请求序号：只有它还拥有按钮的进行中状态。 */
  const activeFetch = new Map<string, number>();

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
    } else if (!views.childElementCount) {
      views.append(addedViewButton, addViewButton);
    }
    note.hidden = !creating;
  };

  const renderAddedView = (profileId: string, models: Model[]) => {
    const state = viewOf(profileId);
    const verified =
      state.verifiedFingerprint !== "" &&
      state.verifiedFingerprint ===
        savedConfigFingerprint(host.document(), profileId);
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
      return;
    }
    const list = htmlElement(doc, "div", "zah-model-list");
    for (const row of addedModelRows(models, verified)) {
      const element = htmlElement(doc, "div", "zah-model-added-row");
      const main = htmlElement(doc, "div", "zah-model-added-main");
      const name = htmlElement(doc, "div", "zah-model-name");
      name.textContent = row.name;
      const sub = htmlElement(doc, "div", "zah-model-sub");
      sub.textContent = row.sub;
      main.append(name, sub);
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
      if (row.isDefault) {
        const testing = state.testingModelId === row.id;
        const testButton = actionButton(doc, testing ? "正在测试…" : "测试");
        testButton.disabled = testing;
        testButton.addEventListener(
          "click",
          () => void runTest(profileId, row.id),
        );
        element.append(testButton);
      }
      if (state.testResult && state.testResult.modelId === row.id) {
        const line = htmlElement(doc, "div", "zah-model-row-status");
        line.setAttribute("role", "status");
        line.dataset.kind = state.testResult.kind;
        line.textContent = state.testResult.text;
        element.append(line);
      }
      list.append(element);
    }
    addedRoot.append(list);
  };

  const addPageState = (profileId: string) => {
    const state = viewOf(profileId);
    return buildModelPage({
      models: state.remote,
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
      : state.fetchError
        ? "重试"
        : state.remote.length
          ? "重新拉取模型列表"
          : "拉取模型列表";
    fetchButton.disabled = state.fetching;
    fetchStatus.textContent = state.fetchError;
    fetchStatus.hidden = !state.fetchError;
    showAddedBox.checked = showAdded;
    showAddedText.textContent = `显示已添加（${pageView.addedCount}）`;
    selectAllLink.disabled = state.remote.length === 0;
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

  const renderAddView = (profileId: string) => {
    const pageView = addPageState(profileId);
    updateAddControls(pageView, profileId);
    renderAddRows(pageView, profileId);
  };

  const render = () => {
    const creating = host.creating();
    const profile = creating ? null : activeProfile();
    const models = profile ? modelsOf(host.document(), profile.id) : [];
    renderHead(creating, models.length);
    // 有未保存修改时拉取与测试仍读已保存配置，但来源要一直可见。
    dirtyHint.hidden = !profile || !host.dirty();
    if (!profile) {
      body.replaceChildren();
      mountedView = null;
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

  /** 拉取与测试只读已保存文档：有未保存修改时仍然发请求，但请求值不变。 */
  const runFetch = async (supersede = false) => {
    const profile = activeProfile();
    if (!profile) {
      report(DIAGNOSTICS_GUIDANCE, "warning");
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
        state.remote = [];
        state.fetchError = result.text;
        state.selected.clear();
        return;
      }
      state.remote = result.models;
      const known = new Set(
        modelsOf(host.document(), profile.id).map((model) => model.modelName),
      );
      const ids = new Set(state.remote.map((model) => model.id));
      for (const id of Array.from(state.selected)) {
        if (!ids.has(id) || known.has(id)) {
          state.selected.delete(id);
        }
      }
      page = 0;
      // 还没有模型时清单就是下一步该做的事：直接进添加视图。
      if (!known.size) {
        view = "add";
      }
      if (activeId() === profile.id) {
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
      report(DIAGNOSTICS_GUIDANCE, "warning");
      return;
    }
    if (adding) {
      return;
    }
    const state = viewOf(profile.id);
    const chosen = selectedModels(state.remote, state.selected);
    if (!chosen.length) {
      report("请先勾选要添加的模型", "warning");
      return;
    }
    adding = true;
    render();
    try {
      const outcome = addRemoteModels(host.document(), profile.id, chosen);
      try {
        await writeProfiles(outcome.document);
      } catch (error) {
        logError(error);
        report("保存失败，详情见 Zotero 日志", "danger");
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
      report(DIAGNOSTICS_GUIDANCE, "warning");
      return;
    }
    const ticket = host.revisions.ticket(profileId);
    const fingerprint = savedConfigFingerprint(host.document(), profileId);
    state.testingModelId = modelId;
    state.testResult = null;
    render();
    try {
      const apiKey = await decryptOf(target.profile.keyCipher);
      if (apiKey === null) {
        return;
      }
      const result = await connectionTest({
        document: host.document(),
        profileId,
        lastProfileId: readLastProfileId(),
        apiKey,
        transport: host.transport,
        now: host.now,
      });
      if (!host.revisions.isCurrent(ticket, host.document())) {
        return;
      }
      state.testResult = {
        modelId,
        kind: result.ok ? "ok" : "danger",
        text: result.text,
      };
      if (result.ok) {
        state.verifiedFingerprint = fingerprint;
      }
    } catch (error) {
      if (!host.revisions.isCurrent(ticket, host.document())) {
        return;
      }
      logError(error);
      state.testResult = {
        modelId,
        kind: "danger",
        text: formatFailure("连接失败", describeError(error).summary),
      };
    } finally {
      if (state.testingModelId === modelId) {
        state.testingModelId = "";
      }
      render();
    }
  };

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
      models: state.remote,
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
  // 保存后自动拉取用新修订号取代在飞的旧请求：最新保存值胜出。
  const onSaved: EventListener = () => void runFetch(true);
  savedListeners.set(win, onSaved);
  win.addEventListener("zah-profiles-saved", onSaved);

  render();

  return {
    refresh: render,
    clearFetchError() {
      const profile = activeProfile();
      // 新建态的输入属于还没落盘的草稿，不该动旧配置的提示。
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
  };
}
