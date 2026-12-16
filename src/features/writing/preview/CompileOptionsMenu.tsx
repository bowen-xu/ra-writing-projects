import { WritingMenuItem, WritingMenuLabel, WritingMenuSeparator } from "../WritingMenu";
import { buttonVariants } from "@research-assistant/workbench-sdk/ui";
import { Check, ChevronDown } from "lucide-react";
import type { CompilePreferences } from "../compilePreferences";
import { PreviewMenu } from "./PreviewMenu";

interface Props {
  readonly autoCompile: boolean;
  readonly onAutoCompileChange: (value: boolean) => void;
  readonly preferences: CompilePreferences;
  readonly onPreferencesChange: (value: CompilePreferences) => void;
  readonly isCompiling: boolean;
  readonly available: boolean;
  readonly onCancel: () => void;
  readonly onFromScratch: () => void;
}

export function CompileOptionsMenu(props: Props): React.JSX.Element {
  function choice(label: string, checked: boolean, action: () => void): React.JSX.Element {
    return (
      <WritingMenuItem
        type="button"
        role="menuitemradio"
        aria-checked={checked}
        className="writing-preview-menu-item"
        onClick={action}
      >
        <span className="writing-preview-menu-item-label">{label}</span>
        {checked && <Check size={14} aria-hidden="true" className="writing-preview-menu-check" />}
      </WritingMenuItem>
    );
  }
  const change = (key: keyof CompilePreferences, value: boolean): void => props.onPreferencesChange({ ...props.preferences, [key]: value });
  return (
    <PreviewMenu
      label="编译选项"
      className="compile-options"
      triggerClassName={buttonVariants({ variant: "default", size: "sm", className: "writing-compile-options-trigger" })}
      trigger={<ChevronDown size={14} aria-hidden="true" />}
    >
      <div className="writing-compile-options">
        <div role="group" aria-label="自动编译">
          <WritingMenuLabel className="writing-preview-menu-label">自动编译</WritingMenuLabel>
          {choice("开启", props.autoCompile, () => props.onAutoCompileChange(true))}
          {choice("关闭", !props.autoCompile, () => props.onAutoCompileChange(false))}
        </div>
        <WritingMenuSeparator className="writing-preview-menu-separator" />
        <div role="group" aria-label="编译模式">
          <WritingMenuLabel className="writing-preview-menu-label">编译模式</WritingMenuLabel>
          {choice("正常", !props.preferences.draft, () => change("draft", false))}
          {choice("快速（草稿）", props.preferences.draft, () => change("draft", true))}
        </div>
        <WritingMenuSeparator className="writing-preview-menu-separator" />
        <div role="group" aria-label="Code Check">
          <WritingMenuLabel className="writing-preview-menu-label">Code Check</WritingMenuLabel>
          {choice("开启", props.preferences.codeCheck, () => change("codeCheck", true))}
          {choice("关闭", !props.preferences.codeCheck, () => change("codeCheck", false))}
          <p className="writing-compile-option-hint">输入时检查 LaTeX 结构；发现问题时暂停自动编译。</p>
        </div>
        <WritingMenuSeparator className="writing-preview-menu-separator" />
        <div role="group" aria-label="编译错误处理">
          <WritingMenuLabel className="writing-preview-menu-label">编译错误处理</WritingMenuLabel>
          {choice("遇到第一个错误时停止", props.preferences.stopOnFirstError, () => change("stopOnFirstError", true))}
          {choice("遇到错误仍尝试编译", !props.preferences.stopOnFirstError, () => change("stopOnFirstError", false))}
        </div>
        <WritingMenuSeparator className="writing-preview-menu-separator" />
        <div role="group" aria-label="编译操作">
          <WritingMenuItem type="button" role="menuitem" className="writing-preview-menu-item" disabled={!props.isCompiling} onClick={props.onCancel}>停止编译</WritingMenuItem>
          <WritingMenuItem type="button" role="menuitem" className="writing-preview-menu-item" disabled={props.isCompiling || !props.available} onClick={props.onFromScratch}>从头重新编译</WritingMenuItem>
        </div>
      </div>
    </PreviewMenu>
  );
}
