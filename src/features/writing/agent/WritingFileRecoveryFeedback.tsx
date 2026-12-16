import { ControlHint } from "@research-assistant/workbench-sdk/overlay";
import { Button, UiPopover } from "@research-assistant/workbench-sdk/ui";
import { useState, type ReactNode } from "react";
import { FileClock } from "lucide-react";
import "./WritingUndoRecovery.css";

/** One workspace feedback stack, shared with the mock gateway harness. */
export function WritingFileRecoveryFeedback({ delivery, undo, hasItems = true, defaultOpen = false }: {
  readonly delivery: ReactNode;
  readonly undo: ReactNode;
  readonly hasItems?: boolean;
  readonly defaultOpen?: boolean;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(defaultOpen);
  if (!hasItems) return null;
  return (
    <div className="writing-file-recovery-stack">
      <UiPopover
        open={open}
        onOpenChange={setOpen}
        placement="bottom-end"
        ariaLabel="文件操作恢复"
        unmountOnHide={false}
        className="writing-file-recovery-popover"
        triggerRender={
          <Button
            variant="ghost"
            size="icon-sm"
            className="writing-file-recovery-trigger"
            aria-label="文件修改待处理"
            type="button"
          />
        }
        trigger={
          <ControlHint content="查看待处理的 Agent 文件修改与恢复操作；普通编辑可继续">
            <span className="writing-file-recovery-icon">
              <FileClock size={16} aria-hidden="true" />
            </span>
          </ControlHint>
        }
      >
        <div className="writing-file-recovery-header">
          <strong>文件修改待处理</strong>
          <p>普通编辑可继续；完成核对前暂停后续 Agent 文件修改。</p>
        </div>
        <div className="writing-file-recovery-content">
          {delivery}
          {undo}
        </div>
      </UiPopover>
    </div>
  );
}
