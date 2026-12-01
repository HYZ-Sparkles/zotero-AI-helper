import {
  describeError,
  describeHttpStatus,
  logError,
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

export const DIAGNOSTICS_GUIDANCE =
  "尚未配置模型：请先新建供应商配置、填写接口地址与密钥，保存后添加模型";
export const NO_KEY_REPORT = "尚未设置密钥：请先填写密钥并保存";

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
  /** 参数被接口拒绝：界面只在测试反馈处给「编辑这个模型」，不删参不重试。 */
  parameterIncompatible: boolean;
}

export const PARAMETER_INCOMPATIBILITY_HINT =
  "接口拒绝了当前生成参数，请修正后保存再手动重测";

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
    return {
      ok: false,
      text: DIAGNOSTICS_GUIDANCE,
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
    body: connectionTestBody(target.profile, target.model),
    transport: input.transport,
    signal: input.signal,
  });
  const elapsedMs = now() - started;

  if (outcome.status === "error") {
    return {
      ok: false,
      text: formatFailure("连接失败", outcome.errorText, outcome.httpStatus),
      parameterIncompatible: outcome.parameterRejected === true,
    };
  }
  return {
    ok: true,
    text: formatConnectionSuccess(modelLabel(target.model), elapsedMs),
    parameterIncompatible: false,
  };
}
