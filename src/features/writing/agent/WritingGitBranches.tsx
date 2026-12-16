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
import type { ManuscriptGitBranches } from "../../../public/contracts/gitVersionGateway";

interface Props {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly value: ManuscriptGitBranches | undefined;
  readonly loading: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly onCreate: (branch: string) => Promise<void>;
  readonly onDelete: (branch: string) => Promise<void>;
}

export function WritingGitBranches(props: Props): React.JSX.Element | null {
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  if (!props.open) return null;
  const run = async (action: () => Promise<void>): Promise<void> => { setBusy(true); try { await action(); } finally { setBusy(false); } };
  return (
    <UiDialog open onOpenChange={(next) => { if (!next && !busy) props.onClose(); }} size="md" className="writing-rename-dialog" aria-label="Git 分支">
      <UiDialogHeader>
        <UiDialogTitle>Git 分支</UiDialogTitle>
      </UiDialogHeader>
      <form onSubmit={(event) => { event.preventDefault(); props.onClose(); }}>
        {props.loading ? <p className="writing-dialog-empty">正在读取分支…</p> : props.value?.branches.length ? <ul className="writing-git-list">
          {props.value.branches.map((item) => <li key={item} className="writing-git-row-header">
            <span className="writing-git-row-meta">
              <strong>{item}</strong>
              {item === props.value?.current && <Badge variant="secondary">当前分支</Badge>}
            </span>
            {item !== props.value?.current && <Button variant="destructive" size="xs" type="button" disabled={busy} onClick={() => void run(() => props.onDelete(item))}>删除</Button>}
          </li>)}
        </ul> : <p className="writing-dialog-empty">暂无本地分支。</p>}
        <label className="writing-rename-field">
          <span>新分支名称</span>
          <Input value={branch} maxLength={255} disabled={busy} onChange={(event) => setBranch(event.target.value)} />
        </label>
        <UiDialogFooter className="writing-rename-actions">
          <Button variant="outline" size="sm" type="button" disabled={busy || !branch.trim()} onClick={() => void run(async () => { await props.onCreate(branch.trim()); setBranch(""); })}>创建分支</Button>
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => void run(props.onRefresh)}>刷新</Button>
          <Button variant="default" size="sm" type="submit" disabled={busy}>关闭</Button>
        </UiDialogFooter>
      </form>
    </UiDialog>
  );
}
