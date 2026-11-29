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

export const DIAGNOSTICS_GUIDANCE =
  "尚未配置模型：请先新增配置、填写接口地址并添加模型";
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
const MODEL_PICKER_ID = "zah-model-picker";
export const ADD_MODELS_ID = "zah-add-models";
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

function remoteHint(remote: RemoteModel): string {
  const parts = [`接口模型名 ${remote.id}`];
  parts.push(
    typeof remote.contextWindow === "number"
      ? `上下文 ${remote.contextWindow}`
      : "上下文窗口未提供",
  );
  parts.push(remote.multimodal ? "支持图片输入" : "不含图片输入");
  parts.push(
    remote.showReasoning ? "显示思考过程" : "未声明思考能力，默认不显示思考",
  );
  if (remote.reasoningLevels.length) {
    parts.push(
      `可用思考档位 ${remote.reasoningLevels.join("/")}（不自动填写）`,
    );
  } else if (
    !remote.displayName &&
    typeof remote.contextWindow !== "number" &&
    !remote.multimodal &&
    remote.showReasoning
  ) {
    parts.push("接口只返回 id，其余使用默认值");
  }
  return parts.join(" · ");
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

/** 模型拉取、勾选添加与连接测试的内联反馈；不改动 #15 放好的按钮与状态槽。 */
export function mountDiagnostics(win: Window, host: DiagnosticsHost): void {
  mountClearConversations(win);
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

  const picker = htmlElement(doc, "div", "zah-pref-field");
  picker.id = MODEL_PICKER_ID;
  picker.hidden = true;
  const addButton = htmlElement(doc, "button", "zah-pref-button");
  addButton.id = ADD_MODELS_ID;
  addButton.type = "button";
  addButton.textContent = "添加勾选的模型";
  picker.append(addButton);
  status.parentElement?.insertBefore(picker, status);

  let pending: RemoteModel[] = [];
  let known = new Set<string>();
  let busy = false;

  const report = (text: string, kind: FeedbackKind) => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const renderPicker = () => {
    picker.replaceChildren();
    picker.hidden = pending.length === 0;
    if (!pending.length) {
      return;
    }
    for (const remote of pending) {
      const item = htmlElement(doc, "div", "zah-pref-field");
      const row = htmlElement(doc, "label", "zah-pref-checkbox");
      const box = htmlElement(doc, "input");
      box.type = "checkbox";
      box.value = remote.id;
      box.disabled = known.has(remote.id);
      const name = htmlElement(doc, "span");
      name.textContent = known.has(remote.id)
        ? `${remote.displayName || remote.id}（已添加）`
        : remote.displayName || remote.id;
      row.append(box, name);
      const hint = htmlElement(doc, "div", "zah-pref-hint");
      hint.textContent = remoteHint(remote);
      item.append(row, hint);
      picker.append(item);
    }
    picker.append(addButton);
  };

  const setBusy = (value: boolean) => {
    busy = value;
    fetchButton.disabled = value;
    testButton.disabled = value;
    addButton.disabled = value;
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
        renderPicker();
        report(result.text, "danger");
        return;
      }
      pending = result.models;
      known = new Set(result.existing);
      renderPicker();
      report(
        formatFetchReport(result.models.length, result.existing.length),
        "ok",
      );
    } catch (error) {
      logError(error);
      report(formatFailure("拉取失败", describeError(error).summary), "danger");
    } finally {
      setBusy(false);
    }
  };

  const runAdd = async () => {
    if (busy || !pending.length) {
      return;
    }
    const checked = new Set(
      Array.from(picker.querySelectorAll("input[type=checkbox]:checked")).map(
        (input) => (input as HTMLInputElement).value,
      ),
    );
    const selected = pending.filter((remote) => checked.has(remote.id));
    if (!selected.length) {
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
      const outcome = addRemoteModels(document, profile.id, selected);
      try {
        await writeProfiles(outcome.document);
      } catch (error) {
        logError(error);
        report("保存失败，详情见 Zotero 日志", "danger");
        return;
      }
      pending = [];
      known = new Set();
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
}
