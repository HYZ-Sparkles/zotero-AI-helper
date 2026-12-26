import {
  describeError,
  describeHttpStatus,
  logError,
  PipelineError,
} from "../pipeline/errors";
import { httpTransport } from "../pipeline/httpTransport";
import { completeOnce, modelTestBody } from "../pipeline/nonStreaming";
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
import {
  reasoningLevelsFor,
  STANDARD_REASONING_LEVELS,
} from "./reasoningLevels";

export const MODEL_TEST_GUIDANCE =
  "尚未配置模型：请先新建供应商配置、填写接口地址与密钥，保存后添加模型";
export const NO_KEY_REPORT = "尚未设置密钥：请先填写密钥并保存";

/** 接口只返回 id 时，其余能力按插件默认值保守处理。 */
export interface ModelListEntry {
  id: string;
  displayName?: string;
  contextWindow?: number;
  multimodal: boolean;
  showReasoning: boolean;
  effort?: ReasoningEffortMetadata;
}

export interface ReasoningEffortMetadata {
  levels: string[];
  defaultLevel?: string;
}

export function modelsURL(profile: Profile): string {
  const base = profile.baseURL.trim().replace(/\/+$/, "");
  return `${base}/models`;
}

function parseEffortMetadata(
  raw: Record<string, unknown>,
): ReasoningEffortMetadata | undefined {
  return (
    legacyEffort(raw.effort) ?? openRouterEffort(raw) ?? liteLLMEffort(raw)
  );
}

function nonEmptyStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (level: unknown): level is string =>
          typeof level === "string" && level.trim() !== "",
      )
    : [];
}

function effortMetadata(
  levels: string[],
  rawDefault: unknown,
): ReasoningEffortMetadata | undefined {
  if (!levels.length) {
    return undefined;
  }
  const fallback = typeof rawDefault === "string" ? rawDefault.trim() : "";
  return fallback ? { levels, defaultLevel: fallback } : { levels };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function legacyEffort(raw: unknown): ReasoningEffortMetadata | undefined {
  const effort = asRecord(raw);
  return effort
    ? effortMetadata(
        nonEmptyStrings(effort.supported_levels),
        effort.default_level,
      )
    : undefined;
}

/**
 * OpenRouter：`supported_parameters` 声明推理且带 `reasoning` 对象，缺 `supported_efforts` 即不限档位。
 * 字段定义见 https://openrouter.ai/docs/api/reference/list-available-models 。
 */
function openRouterEffort(
  raw: Record<string, unknown>,
): ReasoningEffortMetadata | undefined {
  const parameters = raw.supported_parameters;
  if (!Array.isArray(parameters) || !parameters.includes("reasoning")) {
    return undefined;
  }
  const reasoning = asRecord(raw.reasoning);
  if (!reasoning) {
    return undefined;
  }
  const declared = nonEmptyStrings(reasoning.supported_efforts);
  const offered = declared.length ? declared : [...STANDARD_REASONING_LEVELS];
  const levels =
    reasoning.mandatory === true
      ? offered.filter((level) => level !== "none")
      : [...offered];
  return effortMetadata(levels, reasoning.default_effort);
}

/**
 * LiteLLM：`supported_reasoning_levels` 在条目顶层或 `model_info` 里，字段见
 * https://docs.litellm.ai/docs/proxy/model_management ；`/v1/models` 是否带出这两个字段见
 * https://github.com/BerriAI/litellm/issues/57933 。
 */
function liteLLMEffort(
  raw: Record<string, unknown>,
): ReasoningEffortMetadata | undefined {
  const top = effortMetadata(
    nonEmptyStrings(raw.supported_reasoning_levels),
    raw.default_reasoning_level,
  );
  if (top) {
    return top;
  }
  const info = asRecord(raw.model_info);
  return info
    ? effortMetadata(
        nonEmptyStrings(info.supported_reasoning_levels),
        info.default_reasoning_level,
      )
    : undefined;
}

export function parseModelList(payload: unknown): ModelListEntry[] {
  const entries = (payload as { data?: unknown } | null)?.data;
  if (!Array.isArray(entries)) {
    return [];
  }
  const models: ModelListEntry[] = [];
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
    const model: ModelListEntry = {
      id,
      multimodal:
        Array.isArray(raw.modalities?.input) &&
        raw.modalities.input.includes("image"),
      showReasoning: raw.reasoning !== false,
    };
    const effort = parseEffortMetadata(raw);
    if (effort) {
      model.effort = effort;
    }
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

export function modelFromListEntry(
  entry: ModelListEntry,
  baseURL: string,
): Model {
  const model = createModel({
    modelName: entry.id,
    displayName: entry.displayName,
    contextWindow: entry.contextWindow,
    multimodal: entry.multimodal,
    reasoningLevels: reasoningLevelsFor(
      baseURL,
      entry.id,
      entry.effort?.levels,
    ),
  });
  model.showReasoning = entry.showReasoning;
  return model;
}

export interface AddModelsOutcome {
  document: ProfilesDocument;
  added: Model[];
  skipped: string[];
}

/** 稳定的接口模型名即去重键：已存在的模型不重复创建。 */
export function addFromModelList(
  document: ProfilesDocument,
  profileId: string,
  entries: ModelListEntry[],
): AddModelsOutcome {
  const known = new Set(
    modelsOf(document, profileId).map((model) => model.modelName),
  );
  const baseURL = findProfile(document, profileId)?.baseURL ?? "";
  const added: Model[] = [];
  const skipped: string[] = [];
  let next = document;
  for (const entry of entries) {
    if (known.has(entry.id)) {
      skipped.push(entry.id);
      continue;
    }
    known.add(entry.id);
    const model = modelFromListEntry(entry, baseURL);
    next = upsertModel(next, profileId, model);
    added.push(model);
  }
  return { document: next, added, skipped };
}

export interface ReasoningSyncOutcome {
  document: ProfilesDocument;
  changed: boolean;
}

/** 重新拉取成功后的同步：只有解析出推理元数据的条目才刷新档位，无元数据一律不动。 */
export function syncAddedModelReasoning(
  document: ProfilesDocument,
  profileId: string,
  entries: ModelListEntry[],
): ReasoningSyncOutcome {
  const profile = findProfile(document, profileId);
  if (!profile) {
    return { document, changed: false };
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let next = document;
  for (const model of modelsOf(document, profileId)) {
    const entry = byId.get(model.modelName);
    const metadataLevels = entry?.effort?.levels;
    if (!entry || !metadataLevels?.length) {
      continue;
    }
    const levels = reasoningLevelsFor(
      profile.baseURL,
      entry.id,
      metadataLevels,
    );
    const effortInvalid =
      !!model.reasoningEffort && !levels.includes(model.reasoningEffort);
    const manualCleared = model.manualReasoningEffort === true;
    if (
      sameLevels(model.reasoningLevels, levels) &&
      !effortInvalid &&
      !manualCleared
    ) {
      continue;
    }
    const updated: Model = { ...model, reasoningLevels: levels };
    delete updated.manualReasoningEffort;
    if (effortInvalid) {
      delete updated.reasoningEffort;
    }
    next = upsertModel(next, profileId, updated);
  }
  return { document: next, changed: next !== document };
}

function sameLevels(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((level, index) => level === right[index])
  );
}

/** 所选配置被删除时按「上次使用 → 第一个有效配置」回退。 */
export function profileForModelTest(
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

export function formatModelTestSuccess(
  modelLabel: string,
  elapsedMs: number,
): string {
  return `测试通过：${modelLabel}，耗时 ${elapsedMs} ms`;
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

export interface ModelTestInput {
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
      models: ModelListEntry[];
      existing: string[];
    }
  | { status: "error"; text: string };

export async function fetchModelsForProfile(
  input: ModelTestInput,
): Promise<FetchModelsReport> {
  const profile = profileForModelTest(
    input.document,
    input.profileId,
    input.lastProfileId,
  );
  if (!profile) {
    return { status: "error", text: MODEL_TEST_GUIDANCE };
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

export interface ModelTestRunInput extends ModelTestInput {
  /** 要测试的模型：显式指定，不回落到默认模型。 */
  modelId: string;
  now?: () => number;
}

export interface ModelTestReport {
  ok: boolean;
  text: string;
  parameterIncompatible: boolean;
  /** 仅成功的测试带耗时：行首状态圆点的悬停提示要用它。 */
  elapsedMs?: number;
}

export const PARAMETER_INCOMPATIBILITY_HINT =
  "当前思考强度或生成参数不被接口接受，调整保存后可重新测试";

/** 用指定模型发一次非流式的「只输出 OK」，成功显示模型名与耗时。 */
export async function modelTest(
  input: ModelTestRunInput,
): Promise<ModelTestReport> {
  const target = resolveModel(
    input.document,
    input.profileId,
    input.modelId,
    input.lastProfileId,
  );
  if (!target) {
    return {
      ok: false,
      text: MODEL_TEST_GUIDANCE,
      parameterIncompatible: false,
    };
  }
  if (!input.apiKey.trim()) {
    return { ok: false, text: NO_KEY_REPORT, parameterIncompatible: false };
  }

  const now = input.now ?? (() => Date.now());
  const started = now();
  const outcome = await completeOnce({
    url: chatCompletionsURL(target.profile),
    apiKey: input.apiKey,
    body: modelTestBody(target.model),
    transport: input.transport,
    signal: input.signal,
  });
  const elapsedMs = now() - started;

  if (outcome.status === "error") {
    return {
      ok: false,
      text: formatFailure("测试失败", outcome.errorText, outcome.httpStatus),
      parameterIncompatible: outcome.parameterRejected === true,
    };
  }
  return {
    ok: true,
    text: formatModelTestSuccess(modelLabel(target.model), elapsedMs),
    parameterIncompatible: false,
    elapsedMs,
  };
}
