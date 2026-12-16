import type { ComponentProps } from "react";
import { ActionMenu, ActionMenuItem } from "@research-assistant/workbench-sdk/overlay";

/** Writing commands may own a follow-up input or transfer surface inside the menu. */
export function WritingMenu({ contentClassName, ...props }: ComponentProps<typeof ActionMenu>): React.JSX.Element {
  return (
    <ActionMenu
      keepMounted
      {...props}
      contentClassName={contentClassName ? `writing-menu-popover ${contentClassName}` : "writing-menu-popover"}
    />
  );
}

export type WritingMenuItemProps = ComponentProps<typeof ActionMenuItem> & {
  readonly destructive?: boolean;
};

export function WritingMenuItem({ destructive = false, className, ...props }: WritingMenuItemProps): React.JSX.Element {
  const itemClass = [
    "writing-menu-item",
    destructive ? "writing-menu-item--destructive" : "",
    className ?? "",
  ].filter(Boolean).join(" ");
  return (
    <ActionMenuItem
      {...props}
      className={itemClass}
      data-destructive={destructive ? "true" : undefined}
    />
  );
}

export function WritingMenuSeparator({ className, ...props }: ComponentProps<"div">): React.JSX.Element {
  return (
    <div
      role="separator"
      data-slot="dropdown-menu-separator"
      className={className ? `writing-menu-separator ${className}` : "writing-menu-separator"}
      {...props}
    />
  );
}

export function WritingMenuLabel({ className, ...props }: ComponentProps<"div">): React.JSX.Element {
  return (
    <div
      data-slot="dropdown-menu-label"
      className={className ? `writing-menu-label ${className}` : "writing-menu-label"}
      {...props}
    />
  );
}
