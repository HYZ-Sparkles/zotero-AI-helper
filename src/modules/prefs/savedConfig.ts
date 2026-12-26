import type { ProfilesDocument } from "../profiles/schema";
import { findModel, findProfile, modelsOf } from "../profiles/schema";
import { normalizeBaseURL } from "./builtInProviders";

/** 请求绑定「供应商配置身份 + 保存修订号」：只有同身份同保存修订号的响应才能更新视图。 */
export interface SavedRevision {
  profileId: string;
  revision: number;
}

/**
 * 每个供应商配置的保存修订号：每次成功保存 +1，异步响应回来时按它判断是否过期。
 * 保存修订号只活在偏好面板本次打开期间——重新加载后不再有在飞的请求。
 */
export class SavedRevisions {
  private readonly values = new Map<string, number>();

  of(profileId: string): number {
    return this.values.get(profileId) ?? 0;
  }

  bump(profileId: string): number {
    const next = this.of(profileId) + 1;
    this.values.set(profileId, next);
    return next;
  }

  forget(profileId: string): void {
    this.values.delete(profileId);
  }

  /** 请求发起时记下它，响应回来时拿同一份判断是否过期。 */
  ticket(profileId: string): SavedRevision {
    return { profileId, revision: this.of(profileId) };
  }

  /** 配置被删除或之后又保存过，旧响应一律作废。 */
  isCurrent(ticket: SavedRevision, document: ProfilesDocument): boolean {
    return (
      !!findProfile(document, ticket.profileId) &&
      ticket.revision === this.of(ticket.profileId)
    );
  }
}

/**
 * 拉取与测试实际读取的已保存值：变了就把该模型标回「未验证」。
 * 覆盖归一化接口地址、密钥密文、接口模型名、思考强度与生成参数；
 * 配置名、显示名、模型 id、上下文窗口与模型能力不参与请求，改它们不改变验证状态。
 */
export function savedConfigFingerprint(
  document: ProfilesDocument,
  profileId: string,
  modelId: string,
): string {
  const profile = findProfile(document, profileId);
  const model = profile ? findModel(document, profileId, modelId) : undefined;
  if (!profile || !model) {
    return "";
  }
  return JSON.stringify([
    normalizeBaseURL(profile.baseURL),
    profile.keyCipher,
    model.modelName,
    model.reasoningEffort ?? "",
    model.generationParams ?? {},
  ]);
}

/** 记录的验证指纹：测试当时的已保存配置指纹。 */
export interface FingerprintRecord {
  fingerprint: string;
}

/**
 * 保存后哪些模型的验证记录已经失效：当前指纹不再等于记录值，
 * 或模型已不在该配置下。其余模型的状态与结果一律保留。
 */
export function staleModelIds(
  document: ProfilesDocument,
  profileId: string,
  recorded: ReadonlyMap<string, FingerprintRecord>,
): string[] {
  const stale: string[] = [];
  for (const [modelId, record] of recorded) {
    if (
      savedConfigFingerprint(document, profileId, modelId) !==
      record.fingerprint
    ) {
      stale.push(modelId);
    }
  }
  return stale;
}
