import type { GenerationParamKey, GenerationParams } from "../profiles/schema";
import { GENERATION_PARAM_KEYS } from "../profiles/schema";

/** 模型详情里一项生成参数的未保存修改：勾选后才校验数值并进入请求体。 */
export interface UnsavedGenerationParamEdit {
  enabled: boolean;
  value: string;
}

export type UnsavedGenerationParamsEdit = Record<
  GenerationParamKey,
  UnsavedGenerationParamEdit
>;

export type GenerationParamErrors = Partial<Record<GenerationParamKey, string>>;

interface GenerationParamRule {
  min: number;
  max: number;
  integer: boolean;
  /** 输入框占位只说明范围，不给推荐值。 */
  placeholder: string;
  error: string;
}

const RULES: Record<GenerationParamKey, GenerationParamRule> = {
  temperature: {
    min: 0,
    max: 2,
    integer: false,
    placeholder: "0–2",
    error: "temperature 需要 0 到 2 之间的数字",
  },
  top_p: {
    min: 0,
    max: 1,
    integer: false,
    placeholder: "0–1",
    error: "top_p 需要 0 到 1 之间的数字",
  },
  max_tokens: {
    min: 1,
    max: Number.POSITIVE_INFINITY,
    integer: true,
    placeholder: "大于 0 的整数",
    error: "max_tokens 需要大于 0 的整数",
  },
};

/** ADR 0002 的可读摘要：没有启用项时不声称接口支持或不支持某项。 */
export const GENERATION_PARAMS_EMPTY_SUMMARY = "未自定义（使用接口默认）";

export function generationParamPlaceholder(key: GenerationParamKey): string {
  return RULES[key].placeholder;
}

function summaryOf(enabledCount: number): string {
  return enabledCount
    ? `已启用 ${enabledCount} 项`
    : GENERATION_PARAMS_EMPTY_SUMMARY;
}

export function generationParamSummary(
  params: GenerationParams | undefined,
): string {
  return summaryOf(
    GENERATION_PARAM_KEYS.filter((key) => typeof params?.[key] === "number")
      .length,
  );
}

/** 未保存修改的摘要按勾选数算：还没填数值也先让用户看到自己勾了几项。 */
export function generationEditSummary(
  edit: UnsavedGenerationParamsEdit,
): string {
  return summaryOf(
    GENERATION_PARAM_KEYS.filter((key) => edit[key]?.enabled).length,
  );
}

function parseValue(key: GenerationParamKey, text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return undefined;
  }
  const rule = RULES[key];
  if (value < rule.min || value > rule.max) {
    return undefined;
  }
  return rule.integer && !Number.isInteger(value) ? undefined : value;
}

/** 保存模型的唯一入口：只收启用且通过范围校验的项，错误留在对应项。 */
export function generationParamsFromEdit(edit: UnsavedGenerationParamsEdit): {
  params: GenerationParams;
  errors: GenerationParamErrors;
} {
  const params: GenerationParams = {};
  const errors: GenerationParamErrors = {};
  for (const key of GENERATION_PARAM_KEYS) {
    if (!edit[key]?.enabled) {
      continue;
    }
    const value = parseValue(key, edit[key].value);
    if (value === undefined) {
      errors[key] = RULES[key].error;
    } else {
      params[key] = value;
    }
  }
  return { params, errors };
}

export function generationEditFromParams(
  params: GenerationParams | undefined,
): UnsavedGenerationParamsEdit {
  const edit = {} as UnsavedGenerationParamsEdit;
  for (const key of GENERATION_PARAM_KEYS) {
    const value = params?.[key];
    edit[key] =
      typeof value === "number"
        ? { enabled: true, value: String(value) }
        : { enabled: false, value: "" };
  }
  return edit;
}

/** 未启用项里的文本不参与比较：它不会被发送，也就不算改动。 */
export function generationEditIsDirty(
  edit: UnsavedGenerationParamsEdit,
  params: GenerationParams | undefined,
): boolean {
  for (const key of GENERATION_PARAM_KEYS) {
    const saved = params?.[key];
    const enabled = typeof saved === "number";
    const item = edit[key];
    if (item.enabled !== enabled) {
      return true;
    }
    if (!enabled) {
      continue;
    }
    const text = item.value.trim();
    if (!text || Number(text) !== saved) {
      return true;
    }
  }
  return false;
}
