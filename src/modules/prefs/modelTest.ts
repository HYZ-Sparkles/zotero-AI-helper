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
import { reasoningLevelsFor } from "./reasoningLevels";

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
  reasoningEffort?: { levels: string[]; defaultLevel?: string };
}

export function modelsURL(profile: Profile): string {
  const base = profile.baseURL.trim().replace(/\/+$/, "");
  return `${base}/models`;
}

/** 接口元数据给的思考强度档位；格式不合法或为空时视为没给，由内置表回退。 */
function parseEffortMetadata(
  raw: unknown,
): { levels: string[]; defaultLevel?: string } | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const effort = raw as Record<string, unknown>;
  const levels = Array.isArray(effort.supported_levels)
    ? effort.supported_levels.filter(
        (level: unknown): level is string =>
          typeof level === "string" && level.trim() !== "",
      )
    : [];
  if (!levels.length) {
    return undefined;
  }
  const defaultLevel =
    typeof effort.default_level === "string" ? effort.default_level.trim() : "";
  return defaultLevel ? { levels, defaultLevel } : { levels };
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
    const effort = parseEffortMetadata(raw.effort);
    if (effort) {
      model.reasoningEffort = effort;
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
    reasoningLevels: entry.reasoningEffort?.levels.length
      ? entry.reasoningEffort.levels
      : reasoningLevelsFor(baseURL, entry.id),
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
  now?: () => number;
}

export interface ModelTestReport {
  ok: boolean;
  text: string;
  parameterIncompatible: boolean;
}

export const PARAMETER_INCOMPATIBILITY_HINT =
  "接口拒绝了当前生成参数，请修正后保存再手动重测";

/** 用配置默认模型发一次非流式的「只输出 OK」，成功显示模型名与耗时。 */
export async function modelTest(
  input: ModelTestRunInput,
): Promise<ModelTestReport> {
  const target = resolveModel(
    input.document,
    input.profileId,
    undefined,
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
    body: modelTestBody(target.profile, target.model),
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
  };
}
