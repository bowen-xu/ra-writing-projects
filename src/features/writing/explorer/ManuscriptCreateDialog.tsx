import { useState, type FormEvent } from "react";
import {
  Button,
  Input,
  UiDialog,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from "@research-assistant/workbench-sdk/ui";

interface ManuscriptCreateDialogProps {
  readonly canCancel: boolean;
  readonly onCancel: () => void;
  readonly onCreate: (title: string) => Promise<void>;
}

export function ManuscriptCreateDialog(props: ManuscriptCreateDialogProps): React.JSX.Element {
  const [title, setTitle] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (title.trim().length === 0) return;
    setIsSubmitting(true);
    try {
      await props.onCreate(title.trim());
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <UiDialog
      open
      portal
      size="sm"
      showCloseButton={props.canCancel && !isSubmitting}
      hideOnInteractOutside={false}
      hideOnEscape={props.canCancel && !isSubmitting}
      onOpenChange={(open) => { if (!open && props.canCancel && !isSubmitting) props.onCancel(); }}
      aria-label="创建写作项目"
    >
      <form className="writing-create-form" onSubmit={(event) => void submit(event)}>
        <UiDialogHeader>
          <UiDialogTitle>创建写作项目</UiDialogTitle>
        </UiDialogHeader>
        <Input
          autoFocus
          aria-label="写作项目标题"
          maxLength={180}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="例如：多模态证据检索研究"
          value={title}
        />
        <UiDialogFooter>
          {props.canCancel && (
            <Button variant="ghost" onClick={props.onCancel} type="button">
              取消
            </Button>
          )}
          <Button disabled={title.trim().length === 0 || isSubmitting} type="submit">
            {isSubmitting ? "正在创建…" : "创建稿件"}
          </Button>
        </UiDialogFooter>
      </form>
    </UiDialog>
  );
}
