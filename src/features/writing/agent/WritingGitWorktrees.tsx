import {
  Badge,
  Button,
  Input,
  UiDialog,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from "@research-assistant/workbench-sdk/ui";
import { useState } from "react";
import type { ManuscriptGitWorktree } from "../../../public/contracts/gitWorktreeGateway";

interface Props {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly worktrees: readonly ManuscriptGitWorktree[];
  readonly loading: boolean;
  readonly onCreate: (revision: string) => Promise<void>;
  readonly onRemove: (id: string, discardChanges: boolean) => Promise<void>;
}

export function WritingGitWorktrees(props: Props): React.JSX.Element | null {
  const [revision, setRevision] = useState("HEAD");
  const [busy, setBusy] = useState(false);
  if (!props.open) return null;
  const run = async (action: () => Promise<void>): Promise<void> => { setBusy(true); try { await action(); } finally { setBusy(false); } };
  return (
    <UiDialog open onOpenChange={(next) => { if (!next && !busy) props.onClose(); }} size="md" className="writing-rename-dialog" aria-label="Git 隔离工作区">
      <UiDialogHeader>
        <UiDialogTitle>Git 隔离工作区</UiDialogTitle>
      </UiDialogHeader>
      <form onSubmit={(event) => { event.preventDefault(); props.onClose(); }}>
        {props.loading ? <p className="writing-dialog-empty">正在读取工作区…</p> : props.worktrees.length === 0 ? <p className="writing-dialog-empty">暂无应用创建的隔离工作区。</p> : <ul className="writing-git-list">
          {props.worktrees.map((item) => <li key={item.id}>
            <div className="writing-git-row-meta">
              <strong>{item.revision}</strong>
              <Badge variant={item.state === "recovery_required" ? "destructive" : "secondary"}>{item.state === "recovery_required" ? "需要恢复" : item.state === "released" ? "已释放" : "活动"}</Badge>
              {item.status && <span>{item.status.dirty ? `有变更（暂存 ${item.status.stagedCount}，未暂存 ${item.status.unstagedCount}，未跟踪 ${item.status.untrackedCount}）` : "干净"}</span>}
            </div>
            <small>{item.worktreePath}</small>
            {item.state !== "released" && <div className="writing-worktree-actions">
              <Button variant="outline" size="xs" type="button" disabled={busy} onClick={() => void run(() => props.onRemove(item.id, false))}>释放</Button>
              <Button variant="destructive" size="xs" type="button" disabled={busy} onClick={() => void run(() => props.onRemove(item.id, true))}>丢弃并释放</Button>
            </div>}
          </li>)}
        </ul>}
        <label className="writing-rename-field">
          <span>基于版本</span>
          <Input value={revision} maxLength={128} disabled={busy} onChange={(event) => setRevision(event.target.value)} />
        </label>
        <UiDialogFooter className="writing-rename-actions">
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => void run(() => props.onCreate(revision.trim() || "HEAD"))}>创建工作区</Button>
          <Button variant="default" size="sm" type="submit" disabled={busy}>关闭</Button>
        </UiDialogFooter>
      </form>
    </UiDialog>
  );
}
