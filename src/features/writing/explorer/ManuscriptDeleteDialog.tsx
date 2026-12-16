import { useNotificationState } from "@research-assistant/workbench-sdk/feedback";
import { UiAlertDialog } from "@research-assistant/workbench-sdk/ui";
import { useEffect, useRef, useState } from "react";
import type { Manuscript } from "../../../domain/writing/index";

interface Props {
  manuscript: Manuscript;
  onDelete: (manuscript: Manuscript) => Promise<void>;
  onClose: () => void;
  returnFocus?: HTMLElement | null;
}

export function ManuscriptDeleteDialog({ manuscript, onDelete, onClose, returnFocus }: Props): React.JSX.Element {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [, setError] = useNotificationState("error");
  useEffect(() => {
    const previous = returnFocus ?? document.activeElement;
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [returnFocus]);
  async function remove(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try { await onDelete(manuscript); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  return (
    <UiAlertDialog
      open
      onOpenChange={(open) => { if (!open && !busyRef.current) onClose(); }}
      title={`永久删除“${manuscript.title}”？`}
      description="此操作无法撤销。稿件源码、资源、写作笔记、恢复稿及编译记录将被清除。"
      variant="destructive"
      cancelLabel="取消"
      confirmLabel={busy ? "正在删除…" : "永久删除"}
      confirmDisabled={busy}
      onCancel={() => { if (!busyRef.current) onClose(); }}
      onConfirm={remove}
    >
      <p className="writing-delete-note">文献库、全局笔记和已下载的文件不受影响。需要保留副本时，请先导出源码 ZIP。</p>
    </UiAlertDialog>
  );
}
