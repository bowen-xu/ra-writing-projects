import type { ManuscriptImportPreview } from "../../../domain/writing/index";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Input,
  UiDialog,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
  UiSelect,
  type UiSelectOption,
} from "@research-assistant/workbench-sdk/ui";

interface ManuscriptImportDialogProps {
  readonly initialTitle: string;
  readonly preview: ManuscriptImportPreview;
  readonly sourceLabel: string;
  readonly onCancel: () => void;
  readonly onConfirm: (title: string, rootPath: string) => Promise<boolean>;
}

export function ManuscriptImportDialog(props: ManuscriptImportDialogProps): React.JSX.Element {
  const previousFocusRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const [title, setTitle] = useState(props.initialTitle);
  const [rootPath, setRootPath] = useState(props.preview.rootCandidates[0] ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const canImport = title.trim().length > 0 && rootPath.length > 0 && !isSubmitting;
  const rootOptions = useMemo<readonly UiSelectOption<string>[]>(
    () => props.preview.rootCandidates.map((candidate) => ({ value: candidate, label: candidate })),
    [props.preview.rootCandidates],
  );

  useEffect(() => () => previousFocusRef.current?.focus(), []);

  async function confirm(): Promise<void> {
    if (!canImport) return;
    setIsSubmitting(true);
    if (await props.onConfirm(title.trim(), rootPath)) {
      props.onCancel();
      return;
    }
    setIsSubmitting(false);
  }

  return (
    <UiDialog
      open
      onOpenChange={(open) => { if (!open && !isSubmitting) props.onCancel(); }}
      size="md"
      closeLabel="取消导入"
      hideOnInteractOutside={false}
      hideOnEscape={!isSubmitting}
      finalFocus={previousFocusRef}
      className="writing-import-dialog"
      aria-label="确认导入 LaTeX 工程"
    >
      <UiDialogHeader>
        <UiDialogTitle>确认 LaTeX 工程</UiDialogTitle>
      </UiDialogHeader>
      <form
        className="writing-import-form"
        onSubmit={(event) => {
          event.preventDefault();
          void confirm();
        }}
      >
        <div className="writing-import-summary">
          <strong>{props.sourceLabel}</strong>
          <span>{props.preview.fileCount} 个文件 · {formatBytes(props.preview.byteSize)}</span>
        </div>
        <label className="writing-import-field">
          <span>稿件标题</span>
          <Input
            autoFocus
            maxLength={180}
            disabled={isSubmitting}
            onChange={(event) => setTitle(event.target.value)}
            value={title}
          />
        </label>
        <div className="writing-import-field">
          <span>根文档</span>
          <UiSelect
            label="根文档"
            size="md"
            disabled={isSubmitting || rootOptions.length === 0}
            value={rootPath || undefined}
            placeholder="未检测到根文档"
            options={rootOptions}
            onValueChange={setRootPath}
            className="writing-import-select"
            triggerClassName="writing-import-select-trigger"
          />
        </div>
        {props.preview.rootCandidates.length === 0 && (
          <div className="writing-import-warning" role="alert">
            未发现包含 <code>\documentclass</code> 的根文档，不能作为 LaTeX 工程导入。
          </div>
        )}
        {props.preview.rootCandidates.length > 1 && (
          <div className="writing-import-note">
            检测到多个可编译入口。请选择打开工作区后默认编译的根文档。
          </div>
        )}
        <UiDialogFooter>
          <Button variant="outline" size="sm" disabled={isSubmitting} onClick={props.onCancel} type="button">取消</Button>
          <Button variant="default" size="sm" disabled={!canImport} type="submit">
            {isSubmitting ? "正在复制…" : "复制到受管工程"}
          </Button>
        </UiDialogFooter>
      </form>
    </UiDialog>
  );
}

function formatBytes(value: number): string {
  return value < 1024 * 1024
    ? `${Math.ceil(value / 1024)} KiB`
    : `${(value / 1024 / 1024).toFixed(1)} MiB`;
}
