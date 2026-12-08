// 两阶段重启的阶段文件：阶段 A 的用例写入，阶段 B 的用例读回。
// 路径相对仓库根（scripts/restartHandoff.mjs 与驱动脚本共用同一份），
// 测试侧从测试数据目录上溯三层得到仓库根：`.scaffold/test/data` 是 scaffold 的 TESTER_DATA_DIR。
import {
  RESTART_HANDOFF_DIR,
  RESTART_HANDOFF_FILE,
} from "../../scripts/restartHandoff.mjs";

/** 阶段文件的字段表：字段名与类型只在这里定义一次，缺字段校验从它派生。 */
const HANDOFF_FIELDS = {
  /** 有对话的那个 PDF 附件。 */
  attachmentKey: "",
  /** 另一个 PDF 附件：重启后仍不该看到这段对话。 */
  otherAttachmentKey: "",
  conversationId: "",
  profileId: "",
  modelId: "",
  imageHash: "",
  questions: [] as string[],
  answers: [] as string[],
};

export type RestartHandoff = typeof HANDOFF_FIELDS;

const REQUIRED_FIELDS = Object.keys(HANDOFF_FIELDS) as (keyof RestartHandoff)[];

function handoffPath(): string {
  let root = Zotero.DataDirectory.dir as string;
  for (let level = 0; level < 3; level += 1) {
    root = PathUtils.parent(root) as string;
  }
  return PathUtils.join(root, RESTART_HANDOFF_DIR, RESTART_HANDOFF_FILE);
}

export async function writeRestartHandoff(
  handoff: RestartHandoff,
): Promise<void> {
  const path = handoffPath();
  await IOUtils.makeDirectory(PathUtils.parent(path) as string, {
    createAncestors: true,
    ignoreExisting: true,
  });
  await IOUtils.writeUTF8(path, `${JSON.stringify(handoff, null, 2)}\n`);
}

export async function readRestartHandoff(): Promise<RestartHandoff> {
  const path = handoffPath();
  if (!(await IOUtils.exists(path))) {
    throw new Error(
      `阶段文件不存在：${path}；先完整跑一次 npm run test:e2e（两阶段）再单跑阶段 B。`,
    );
  }
  const parsed = JSON.parse(await IOUtils.readUTF8(path)) as Partial<
    Record<keyof RestartHandoff, unknown>
  >;
  const missing = REQUIRED_FIELDS.filter(
    (field) => parsed[field] === undefined,
  );
  if (missing.length) {
    throw new Error(`阶段文件缺字段：${missing.join(", ")}（${path}）`);
  }
  return parsed as unknown as RestartHandoff;
}
