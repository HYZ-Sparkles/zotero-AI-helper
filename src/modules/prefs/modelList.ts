import type { RemoteModel } from "./diagnostics";

/** 产品每页只渲染 20 条，DOM 节点数恒定；原型截图用的 8 条不进产品。 */
export const MODEL_PAGE_SIZE = 20;

export interface RemoteBadge {
  text: string;
  muted: boolean;
}

export interface ModelRow {
  id: string;
  name: string;
  sub: string;
  hover: string;
  badges: RemoteBadge[];
  added: boolean;
  checked: boolean;
}

export interface ModelListState {
  models: RemoteModel[];
  known: Set<string>;
  selected: Set<string>;
  query: string;
  page: number;
}

export interface ModelPage {
  rows: ModelRow[];
  total: number;
  selectedCount: number;
  page: number;
  pageCount: number;
  emptyText: string;
}

/** 接口只返回 id 时没有任何能力元数据，按插件默认值处理。 */
function hasCapabilityMetadata(remote: RemoteModel): boolean {
  return (
    !!remote.displayName ||
    (typeof remote.contextWindow === "number" && remote.contextWindow > 0) ||
    remote.multimodal ||
    remote.reasoningLevels.length > 0 ||
    remote.showReasoning === false
  );
}

/** 徽标只标「有」的能力，绝不出现「不支持图片 / 无思考」这类否定徽标。 */
export function remoteBadges(remote: RemoteModel): RemoteBadge[] {
  if (!hasCapabilityMetadata(remote)) {
    return [{ text: "仅 ID · 能力未知", muted: true }];
  }
  const badges: RemoteBadge[] = [];
  if (typeof remote.contextWindow === "number" && remote.contextWindow > 0) {
    badges.push({
      text: `${Math.round(remote.contextWindow / 1000)}K`,
      muted: false,
    });
  }
  if (remote.multimodal) {
    badges.push({ text: "图片", muted: false });
  }
  if (remote.showReasoning) {
    badges.push({ text: "思考", muted: false });
  }
  return badges.length
    ? badges
    : [{ text: "仅 ID · 能力未知", muted: true }];
}

/** 完整能力说明只放悬停；不再出现「（不自动填写）」。 */
export function remoteHint(remote: RemoteModel): string {
  const parts = [`接口模型名 ${remote.id}`];
  parts.push(
    typeof remote.contextWindow === "number" && remote.contextWindow > 0
      ? `上下文窗口 ${remote.contextWindow} tokens`
      : "上下文窗口未提供",
  );
  parts.push(remote.multimodal ? "支持图片输入" : "不含图片输入");
  parts.push(remote.showReasoning ? "已声明思考能力" : "未声明思考能力");
  if (remote.reasoningLevels.length) {
    parts.push(`可用思考档位 ${remote.reasoningLevels.join(" / ")}`);
  }
  if (!hasCapabilityMetadata(remote)) {
    parts.push("接口只返回 ID，能力按默认值处理");
  }
  return parts.join(" · ");
}

export function formatCount(total: number, selectedCount: number): string {
  return `共 ${total} 个 · 已选 ${selectedCount} 个`;
}

export function filterModels(
  models: RemoteModel[],
  query: string,
): RemoteModel[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return models;
  }
  return models.filter(
    (model) =>
      model.id.toLowerCase().includes(q) ||
      (model.displayName ?? "").toLowerCase().includes(q),
  );
}

export function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / MODEL_PAGE_SIZE));
}

export function clampPage(page: number, total: number): number {
  return Math.min(Math.max(page, 0), pageCount(total) - 1);
}

/** 搜索与分页都只影响当前渲染，勾选状态留在 state.selected 里跨页/跨搜索保留。 */
export function buildModelPage(state: ModelListState): ModelPage {
  const filtered = filterModels(state.models, state.query);
  const total = filtered.length;
  const pages = pageCount(total);
  const page = clampPage(state.page, total);
  const visible = filtered.slice(
    page * MODEL_PAGE_SIZE,
    (page + 1) * MODEL_PAGE_SIZE,
  );
  const rows = visible.map((remote) => {
    const added = state.known.has(remote.id);
    const idOnly = !hasCapabilityMetadata(remote);
    return {
      id: remote.id,
      name: `${remote.displayName || remote.id}${added ? " · 已添加" : ""}`,
      sub: added
        ? "已添加，不重复创建"
        : idOnly
          ? "仅返回 ID，能力按默认值处理"
          : remote.displayName
            ? remote.id
            : "接口模型名即显示名",
      hover: remoteHint(remote),
      badges: remoteBadges(remote),
      added,
      checked: !added && state.selected.has(remote.id),
    };
  });
  const emptyText = !state.models.length
    ? "尚未拉取模型；保存接口地址与密钥后会自动拉取"
    : !total
      ? "没有匹配的模型"
      : "";
  return {
    rows,
    total,
    selectedCount: state.selected.size,
    page,
    pageCount: pages,
    emptyText,
  };
}

/** 「全选当前结果」只作用于当前筛选结果，且跳过已添加项。 */
export function selectAllFiltered(state: ModelListState): Set<string> {
  const next = new Set(state.selected);
  for (const model of filterModels(state.models, state.query)) {
    if (!state.known.has(model.id)) {
      next.add(model.id);
    }
  }
  return next;
}

export function selectedModels(
  models: RemoteModel[],
  selected: Set<string>,
): RemoteModel[] {
  return models.filter((model) => selected.has(model.id));
}
