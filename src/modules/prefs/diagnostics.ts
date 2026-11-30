import { clearAllConversations } from "../conversation/trash";
import {
  describeError,
  describeHttpStatus,
  KEY_DECRYPT_SUMMARY,
  logError,
  logKeyDecryptFailure,
  PipelineError,
} from "../pipeline/errors";
import { httpTransport } from "../pipeline/httpTransport";
import { completeOnce, connectionTestBody } from "../pipeline/nonStreaming";
import { chatCompletionsURL } from "../pipeline/requestBuilder";
import type { Transport } from "../pipeline/transport";
import { resolveModel } from "../profiles/resolve";
import type { Model, Profile, ProfilesDocument } from "../profiles/schema";
import {
  createModel,
  findProfile,
  modelsOf,
  upsertModel,
} from "../profiles/schema";
import { decryptKey } from "../profiles/secrets";
import {
  readLastProfileId,
  readProfiles,
  writeProfiles,
} from "../profiles/store";
import { resetPanelsAfterClearAll } from "../ui/panel";
import {
  buildModelPage,
  clampPage,
  formatCount,
  selectAllFiltered,
  selectedModels,
} from "./modelList";

export const DIAGNOSTICS_GUIDANCE =
  "尚未配置模型：请先新增配置、填写接口地址并添加模型";
export const FETCH_FALLBACK_HINT =
  "可在「高级设置」点「新增模型」手填接口模型名";
export const NO_KEY_REPORT = "尚未设置密钥：请先填写密钥并保存";

export const FETCH_MODELS_BUTTON_ID = "zah-fetch-models";
export const TEST_CONNECTION_BUTTON_ID = "zah-test-connection";
export const DIAGNOSTICS_STATUS_ID = "zah-diagnostics-status";
export const CLEAR_CONVERSATIONS_BUTTON_ID = "zah-clear-conversations";
export const CLEAR_STATUS_ID = "zah-clear-status";
export const CLEAR_CONFIRM_SUMMARY =
  "再次点击确认清空全部对话（含回收站），模型配置会保留";
const CLEAR_BUTTON_LABEL = "清空全部对话";
const CLEAR_CONFIRM_LABEL = "确认清空全部对话";
const MODELS_SLOT_ID = "zah-models-slot";
const MODEL_PICKER_ID = "zah-model-picker";
export const ADD_MODELS_ID = "zah-add-models";
const SELECT_ALL_ID = "zah-select-all";
const CLEAR_SELECTION_ID = "zah-clear-selection";
const MODEL_ITEMS_ID = "zah-model-items";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** 接口只返回 id 时，其余能力按插件默认值保守处理。 */
export interface RemoteModel {
  id: string;
  displayName?: string;
  contextWindow?: number;
  multimodal: boolean;
  showReasoning: boolean;
  reasoningLevels: string[];
}

export function modelsURL(profile: Profile): string {
  const base = profile.baseURL.trim().replace(/\/+$/, "");
  return `${base}/models`;
}

export function parseModelList(payload: unknown): RemoteModel[] {
  const entries = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(entries)) {
    return [];
  }
  const models: RemoteModel[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const raw = entry as Record<string, any>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const model: RemoteModel = {
      id,
      multimodal:
        Array.isArray(raw.modalities?.input) &&
        raw.modalities.input.includes("image"),
      showReasoning: raw.reasoning !== false,
      reasoningLevels: Array.isArray(raw.reasoning_levels)
        ? raw.reasoning_levels.filter(
            (level: unknown): level is string => typeof level === "string",
          )
        : [],
    };
    if (typeof raw.display_name === "string" && raw.display_name.trim()) {
      model.displayName = raw.display_name.trim();
    }
    if (typeof raw.context_window === "number" && raw.context_window > 0) {
      model.contextWindow = raw.context_window;
    }
    models.push(model);
  }
  return models;
}

export function modelFromRemote(remote: RemoteModel): Model {
  const model = createModel({
    modelName: remote.id,
    displayName: remote.displayName,
    contextWindow: remote.contextWindow,
    multimodal: remote.multimodal,
  });
  model.showReasoning = remote.showReasoning;
  return model;
}

export interface AddModelsOutcome {
  document: ProfilesDocument;
  added: Model[];
  skipped: string[];
}

/** 稳定的接口模型名即去重键：已存在的模型不重复创建。 */
export function addRemoteModels(
  document: ProfilesDocument,
  profileId: string,
  remotes: RemoteModel[],
): AddModelsOutcome {
  const known = new Set(
    modelsOf(document, profileId).map((model) => model.modelName),
  );
  const added: Model[] = [];
  const skipped: string[] = [];
  let next = document;
  for (const remote of remotes) {
    if (known.has(remote.id)) {
      skipped.push(remote.id);
      continue;
    }
    known.add(remote.id);
    const model = modelFromRemote(remote);
    next = upsertModel(next, profileId, model);
    added.push(model);
  }
  return { document: next, added, skipped };
}

/** 所选配置被删除时按「上次使用 → 第一个有效配置」回退。 */
export function profileForDiagnostics(
  document: ProfilesDocument,
  profileId: string,
  lastProfileId: string,
): Profile | null {
  return (
    resolveModel(document, profileId, undefined, lastProfileId)?.profile ??
    findProfile(document, profileId) ??
    (lastProfileId ? findProfile(document, lastProfileId) : undefined) ??
    document.profiles[0] ??
    null
  );
}

export function formatFetchReport(total: number, existing: number): string {
  return existing
    ? `拉取到 ${total} 个模型，其中 ${existing} 个已添加`
    : `拉取到 ${total} 个模型，可勾选添加`;
}

export function formatAddReport(added: number, skipped: number): string {
  if (!added) {
    return skipped ? `没有新增模型，${skipped} 个已存在` : "没有新增模型";
  }
  return skipped
    ? `已添加 ${added} 个模型，跳过 ${skipped} 个已存在`
    : `已添加 ${added} 个模型`;
}

export function formatConnectionSuccess(
  modelLabel: string,
  elapsedMs: number,
): string {
  return `连接成功：${modelLabel}，耗时 ${elapsedMs} ms`;
}

/** 摘要里已含状态码时不重复追加。 */
export function formatFailure(
  prefix: string,
  errorText: string,
  httpStatus?: number,
): string {
  const suffix =
    httpStatus === undefined || errorText.includes(String(httpStatus))
      ? ""
      : `（HTTP ${httpStatus}）`;
  return `${prefix}：${errorText}${suffix}`;
}

export interface DiagnosticsInput {
  document: ProfilesDocument;
  profileId: string;
  lastProfileId: string;
  apiKey: string;
  transport?: Transport;
  signal?: AbortSignal;
}

export type FetchModelsReport =
  | {
      status: "ok";
      profileId: string;
      models: RemoteModel[];
      existing: string[];
    }
  | { status: "error"; text: string };

export async function fetchModelsForProfile(
  input: DiagnosticsInput,
): Promise<FetchModelsReport> {
  const profile = profileForDiagnostics(
    input.document,
    input.profileId,
    input.lastProfileId,
  );
  if (!profile) {
    return { status: "error", text: DIAGNOSTICS_GUIDANCE };
  }
  if (!profile.baseURL.trim()) {
    return { status: "error", text: "请先填写接口地址并保存" };
  }
  if (!input.apiKey.trim()) {
    return { status: "error", text: NO_KEY_REPORT };
  }

  const transport = input.transport ?? httpTransport;
  try {
    const response = await transport(modelsURL(profile), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
      signal: input.signal,
    });
    if (!response.ok) {
      const described = describeHttpStatus(response.status);
      logError(new PipelineError(described.summary, described.detail), [
        input.apiKey,
      ]);
      return {
        status: "error",
        text: formatFailure("拉取失败", described.summary, response.status),
      };
    }
    const models = parseModelList(await response.json());
    if (!models.length) {
      return { status: "error", text: "拉取失败：接口没有返回可用模型" };
    }
    const known = new Set(
      modelsOf(input.document, profile.id).map((model) => model.modelName),
    );
    return {
      status: "ok",
      profileId: profile.id,
      models,
      existing: models
        .filter((model) => known.has(model.id))
        .map((model) => model.id),
    };
  } catch (error) {
    logError(error, [input.apiKey]);
    return {
      status: "error",
      text: formatFailure("拉取失败", describeError(error).summary),
    };
  }
}

function modelLabel(model: Model): string {
  return model.displayName || model.modelName;
}

export interface ConnectionTestInput extends DiagnosticsInput {
  now?: () => number;
}

export interface ConnectionTestReport {
  ok: boolean;
  text: string;
}

/** 用配置默认模型发一次非流式的「只回复 OK」，成功显示模型名与耗时。 */
export async function connectionTest(
  input: ConnectionTestInput,
): Promise<ConnectionTestReport> {
  const target = resolveModel(
    input.document,
    input.profileId,
    undefined,
    input.lastProfileId,
  );
  if (!target) {
    return { ok: false, text: DIAGNOSTICS_GUIDANCE };
  }
  if (!input.apiKey.trim()) {
    return { ok: false, text: NO_KEY_REPORT };
  }

  const now = input.now ?? (() => Date.now());
  const started = now();
  const outcome = await completeOnce({
    url: chatCompletionsURL(target.profile),
    apiKey: input.apiKey,
    body: connectionTestBody(target.profile, target.model),
    transport: input.transport,
    signal: input.signal,
  });
  const elapsedMs = now() - started;

  if (outcome.status === "error") {
    return {
      ok: false,
      text: formatFailure("连接失败", outcome.errorText, outcome.httpStatus),
    };
  }
  return {
    ok: true,
    text: formatConnectionSuccess(modelLabel(target.model), elapsedMs),
  };
}

type FeedbackKind = "ok" | "warning" | "danger";

export interface DiagnosticsHost {
  /** 偏好面板里当前选中的配置。 */
  profileId(): string;
  transport?: Transport;
  now?: () => number;
  onDocumentChanged?(document: ProfilesDocument): void;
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

/**
 * 「清空全部对话」需要二次确认：首次点击只把按钮切到确认态，第二次才执行。
 * 反馈全部是面板内纯文字，不弹 modal，也不碰模型配置文档。
 */
export function mountClearConversations(win: Window): void {
  const doc = win.document;
  const button = doc.getElementById(
    CLEAR_CONVERSATIONS_BUTTON_ID,
  ) as HTMLButtonElement | null;
  const status = doc.getElementById(CLEAR_STATUS_ID) as HTMLElement | null;
  if (!button || !status) {
    return;
  }
  // 偏好面板可能重复 load，同一状态槽只绑定一次。
  if (status.dataset.zahClear === "1") {
    return;
  }
  status.dataset.zahClear = "1";

  const report = (text: string, kind: FeedbackKind) => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  button.addEventListener("click", () => {
    if (button.disabled) {
      return;
    }
    if (button.dataset.confirm !== "1") {
      button.dataset.confirm = "1";
      button.textContent = CLEAR_CONFIRM_LABEL;
      report(CLEAR_CONFIRM_SUMMARY, "warning");
      return;
    }
    button.dataset.confirm = "";
    button.textContent = CLEAR_BUTTON_LABEL;
    void (async () => {
      button.disabled = true;
      try {
        const result = await clearAllConversations();
        resetPanelsAfterClearAll();
        report(
          result.attachments
            ? `已清空 ${result.attachments} 个附件的对话，模型配置保留`
            : "没有可清空的对话",
          "ok",
        );
      } catch (error) {
        logError(error);
        report("清空失败，详情见 Zotero 日志", "danger");
      } finally {
        button.disabled = false;
      }
    })();
  });
}

const savedListeners = new WeakMap<Window, EventListener>();

/** 模型拉取、勾选添加与连接测试的内联反馈；不改动 #15 放好的按钮与状态槽。 */
export function mountDiagnostics(win: Window, host: DiagnosticsHost): void {
  mountClearConversations(win);
  const doc = win.document;
  const fetchButton = doc.getElementById(
    FETCH_MODELS_BUTTON_ID,
  ) as HTMLButtonElement | null;
  const testButton = doc.getElementById(
    TEST_CONNECTION_BUTTON_ID,
  ) as HTMLButtonElement | null;
  const status = doc.getElementById(
    DIAGNOSTICS_STATUS_ID,
  ) as HTMLElement | null;
  if (!fetchButton || !testButton || !status) {
    return;
  }
  // 偏好面板可能重复 load，同一状态槽只绑定一次。
  if (status.dataset.zahDiagnostics === "1") {
    return;
  }
  status.dataset.zahDiagnostics = "1";

  const fetchLabel = fetchButton.textContent || "重新拉取";
  const picker = htmlElement(doc, "div");
  picker.id = MODEL_PICKER_ID;
  const slot = doc.getElementById(MODELS_SLOT_ID) as HTMLElement | null;
  if (slot) {
    slot.append(picker);
  } else {
    status.parentElement?.insertBefore(picker, status);
  }

  const search = htmlElement(doc, "input", "zah-model-search");
  search.type = "text";
  search.placeholder = "搜索模型名或 ID";
  const toolbar = htmlElement(doc, "div", "zah-model-toolbar");
  const count = htmlElement(doc, "span", "zah-model-count");
  const selectAllLink = htmlElement(doc, "button", "zah-pref-link");
  selectAllLink.id = SELECT_ALL_ID;
  selectAllLink.type = "button";
  selectAllLink.textContent = "全选当前结果";
  const clearLink = htmlElement(doc, "button", "zah-pref-link");
  clearLink.id = CLEAR_SELECTION_ID;
  clearLink.type = "button";
  clearLink.textContent = "清空选择";
  toolbar.append(count, selectAllLink, clearLink);

  const list = htmlElement(doc, "div", "zah-model-list");
  list.id = MODEL_ITEMS_ID;
  const pager = htmlElement(doc, "div", "zah-pager");
  const prevButton = htmlElement(doc, "button");
  prevButton.type = "button";
  prevButton.textContent = "上一页";
  const pageLabel = htmlElement(doc, "span");
  const nextButton = htmlElement(doc, "button");
  nextButton.type = "button";
  nextButton.textContent = "下一页";
  pager.append(prevButton, pageLabel, nextButton);

  const addButton = htmlElement(doc, "button", "zah-pref-button");
  addButton.id = ADD_MODELS_ID;
  addButton.type = "button";
  addButton.textContent = "添加勾选的模型";
  picker.append(search, toolbar, list, pager, addButton);

  let pending: RemoteModel[] = [];
  let known = new Set<string>();
  const selected = new Set<string>();
  let query = "";
  let page = 0;
  let busy = false;
  let visibleTotal = 0;

  const report = (text: string, kind: FeedbackKind) => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const updateCount = () => {
    count.textContent = formatCount(visibleTotal, selected.size);
    addButton.disabled = busy || selected.size === 0;
    clearLink.disabled = busy || selected.size === 0;
  };

  const renderPicker = () => {
    const view = buildModelPage({
      models: pending,
      known,
      selected,
      query,
      page,
    });
    page = view.page;
    visibleTotal = view.total;
    updateCount();
    list.replaceChildren();
    if (view.emptyText) {
      const empty = htmlElement(doc, "div", "zah-model-sub");
      empty.textContent = view.emptyText;
      list.append(empty);
    } else {
      view.rows.forEach((row) => {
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
          updateCount();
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
      });
    }
    pageLabel.textContent = `${view.page + 1} / ${view.pageCount}`;
    prevButton.disabled = busy || view.page <= 0;
    nextButton.disabled = busy || view.page >= view.pageCount - 1;
    selectAllLink.disabled = busy || view.total === 0;
    fetchButton.disabled = busy;
    testButton.disabled = busy;
    search.disabled = busy;
  };

  const setBusy = (value: boolean) => {
    busy = value;
    renderPicker();
  };

  const decryptOf = async (profile: Profile): Promise<string | null> => {
    try {
      return await decryptKey(profile.keyCipher);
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
    setBusy(true);
    fetchButton.textContent = "拉取中…";
    try {
      const document = await readProfiles();
      const profile = profileForDiagnostics(
        document,
        host.profileId(),
        readLastProfileId(),
      );
      if (!profile) {
        report(DIAGNOSTICS_GUIDANCE, "warning");
        return;
      }
      const apiKey = await decryptOf(profile);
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
        pending = [];
        known = new Set();
        selected.clear();
        renderPicker();
        report(`${result.text}；${FETCH_FALLBACK_HINT}`, "danger");
        return;
      }
      pending = result.models;
      known = new Set(result.existing);
      const ids = new Set(pending.map((model) => model.id));
      for (const id of Array.from(selected)) {
        if (!ids.has(id) || known.has(id)) {
          selected.delete(id);
        }
      }
      page = 0;
      renderPicker();
      report(
        formatFetchReport(result.models.length, result.existing.length),
        "ok",
      );
    } catch (error) {
      logError(error);
      report(
        `${formatFailure("拉取失败", describeError(error).summary)}；${FETCH_FALLBACK_HINT}`,
        "danger",
      );
    } finally {
      fetchButton.textContent = fetchLabel;
      setBusy(false);
    }
  };

  const runAdd = async () => {
    if (busy) {
      return;
    }
    const chosen = selectedModels(pending, selected);
    if (!chosen.length) {
      report("请先勾选要添加的模型", "warning");
      return;
    }
    setBusy(true);
    try {
      const document = await readProfiles();
      const profile = profileForDiagnostics(
        document,
        host.profileId(),
        readLastProfileId(),
      );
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
        known.add(model.modelName);
        selected.delete(model.modelName);
      }
      for (const id of outcome.skipped) {
        known.add(id);
        selected.delete(id);
      }
      renderPicker();
      host.onDocumentChanged?.(outcome.document);
      report(
        formatAddReport(outcome.added.length, outcome.skipped.length),
        outcome.added.length ? "ok" : "warning",
      );
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      const document = await readProfiles();
      const target = resolveModel(
        document,
        host.profileId(),
        undefined,
        readLastProfileId(),
      );
      if (!target) {
        report(DIAGNOSTICS_GUIDANCE, "warning");
        return;
      }
      const apiKey = await decryptOf(target.profile);
      if (apiKey === null) {
        return;
      }
      const result = await connectionTest({
        document,
        profileId: host.profileId(),
        lastProfileId: readLastProfileId(),
        apiKey,
        transport: host.transport,
        now: host.now,
      });
      report(result.text, result.ok ? "ok" : "danger");
    } catch (error) {
      logError(error);
      report(formatFailure("连接失败", describeError(error).summary), "danger");
    } finally {
      setBusy(false);
    }
  };

  fetchButton.addEventListener("click", () => void runFetch());
  addButton.addEventListener("click", () => void runAdd());
  testButton.addEventListener("click", () => void runTest());
  search.addEventListener("input", () => {
    query = search.value;
    page = 0;
    renderPicker();
  });
  selectAllLink.addEventListener("click", () => {
    const next = selectAllFiltered({
      models: pending,
      known,
      selected,
      query,
      page,
    });
    selected.clear();
    for (const id of next) {
      selected.add(id);
    }
    renderPicker();
  });
  clearLink.addEventListener("click", () => {
    selected.clear();
    renderPicker();
  });
  prevButton.addEventListener("click", () => {
    page = clampPage(page - 1, visibleTotal);
    renderPicker();
  });
  nextButton.addEventListener("click", () => {
    page = clampPage(page + 1, visibleTotal);
    renderPicker();
  });
  const previous = savedListeners.get(win);
  if (previous) {
    win.removeEventListener("zah-profiles-saved", previous);
  }
  const onSaved: EventListener = () => void runFetch();
  savedListeners.set(win, onSaved);
  win.addEventListener("zah-profiles-saved", onSaved);

  renderPicker();
}
