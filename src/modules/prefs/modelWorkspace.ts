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

export interface ModelWorkspaceHost {
  /** 偏好面板里当前选中的配置。 */
  profileId(): string;
  /** 待保存的新建配置：模型区只留标题与一句说明。 */
  creating(): boolean;
  /** 与面板同源的已保存文档。 */
  document(): ProfilesDocument;
  onDocumentChanged?(document: ProfilesDocument): void;
  transport?: Transport;
  now?: () => number;
}

export interface ModelWorkspaceHandle {
  refresh(): void;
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
  const noop: ModelWorkspaceHandle = { refresh() {}, dispose() {} };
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

  let remote: RemoteModel[] = [];
  const selected = new Set<string>();
  let query = "";
  let page = 0;
  let showAdded = false;
  let view: "added" | "add" = "added";
  let mountedView: "added" | "add" | null = null;
  let busy = false;
  let fetchFailed = false;
  let testingId = "";
  let visibleTotal = 0;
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
      return;
    }
    const list = htmlElement(doc, "div", "zah-model-list");
    for (const row of addedModelRows(models)) {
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
        const testButton = actionButton(
          doc,
          testingId === row.id ? "正在测试…" : "测试",
        );
        testButton.disabled = busy;
        testButton.addEventListener("click", () => void runTest());
        element.append(testButton);
      }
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
    renderHead(creating, models.length);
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
      try {
        await writeProfiles(outcome.document);
      } catch (error) {
        logError(error);
        report("保存失败，详情见 Zotero 日志", "danger");
        return;
      }
      for (const model of outcome.added) {
        selected.delete(model.modelName);
      }
      for (const id of outcome.skipped) {
        selected.delete(id);
      }
      host.onDocumentChanged?.(outcome.document);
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
