import { cleanupDeletedAttachmentConversations } from "../conversation/attachmentKey";
import { sweepExpiredTrash } from "../conversation/trash";
import { logError } from "../pipeline/errors";

const OBSERVER_ID = "zotero-ai-helper-notifier";

let observerID: string | false = false;

/** 只处理永久删除；PDF 附件移入回收站时条目仍在，对话数据照旧保留。 */
function notify(event: string, type: string): void {
  if (type !== "item" || event !== "delete") {
    return;
  }
  void cleanupDeletedAttachmentConversations().catch(logError);
}

const notifier = {
  id: "notifier",
  register(): void {
    observerID = Zotero.Notifier.registerObserver(
      { notify },
      ["item"],
      OBSERVER_ID,
    );
    // 启动时把所有 PDF 附件文档过一遍 30 天懒清理；不做定期 GC。
    void sweepExpiredTrash().catch(logError);
  },
  unregister(): void {
    if (observerID) {
      Zotero.Notifier.unregisterObserver(observerID);
      observerID = false;
    }
  },
};

export default notifier;
