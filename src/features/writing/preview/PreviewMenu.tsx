import type { ReactNode } from "react";
import { WritingMenu } from "../WritingMenu";

export function PreviewMenu({
  label,
  trigger,
  children,
  className = "",
  triggerClassName,
}: {
  readonly label: string;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly triggerClassName?: string;
}): React.JSX.Element {
  return (
    <WritingMenu
      label={label}
      trigger={trigger}
      className={`writing-preview-menu ${className}`}
      {...(triggerClassName === undefined ? {} : { triggerClassName })}
      contentClassName="writing-preview-menu-content"
    >
      {children}
    </WritingMenu>
  );
}
