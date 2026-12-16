// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WritingToolbar } from "../WritingToolbar";
import { WritingFileRecoveryFeedback } from "./WritingFileRecoveryFeedback";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("places recovery as an accessible UiPopover icon beside save status without a duplicate back button", async () => {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const retry = vi.fn();
  try {
    await act(async () => root.render(<WritingToolbar activeManuscript={undefined} saveState="saved" onSave={vi.fn()} onOpenCommands={vi.fn()} onSettings={vi.fn()} onRename={vi.fn()} projectActions={null} viewMode="split" onViewModeChange={vi.fn()} focused={false} onToggleFocus={vi.fn()} transferActions={null} recoveryActions={<WritingFileRecoveryFeedback defaultOpen delivery={<div className="writing-file-recovery-actions"><button type="button" onClick={retry}>重新读取</button></div>} undo={null} />} />));
    const toolbar = host.querySelector(".writing-toolbar")!;
    const recovery = toolbar.querySelector(".writing-file-recovery-stack")!;
    expect(recovery).not.toBeNull();
    expect(toolbar.querySelector("details")).toBeNull();
    expect(recovery.nextElementSibling?.classList.contains("workbench-workspace-save-state")).toBe(true);
    expect(recovery.nextElementSibling?.getAttribute("role")).toBe("status");
    expect(toolbar.querySelector(".writing-back")).toBeNull();
    const popover = recovery.querySelector('[data-slot="popover"]')!;
    expect(popover.getAttribute("aria-label")).toBe("文件操作恢复");
    const retryButton = [...popover.querySelectorAll("button")].find(button => button.textContent === "重新读取");
    expect(retryButton).toBeTruthy();
    await act(async () => retryButton!.click());
    expect(retry).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("hides recovery trigger when there are no pending or failed recovery items", async () => {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<WritingFileRecoveryFeedback hasItems={false} delivery={null} undo={null} />));
    expect(host.querySelector(".writing-file-recovery-stack")).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
