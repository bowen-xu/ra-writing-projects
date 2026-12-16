// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { open } from "@research-assistant/workbench-sdk/platform";
import type { WritingGateway } from "../gateway";
import { ManuscriptTransferActions } from "./ManuscriptTransferActions";

vi.mock("@research-assistant/workbench-sdk/platform", () => ({ open: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function mountImportOnly(supportsCompilation: boolean): Promise<HTMLDivElement> {
  const gateway = { supportsCompilation } as unknown as WritingGateway;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <ManuscriptTransferActions
      importOnly
      activeManuscript={undefined}
      gateway={gateway}
      hasPdf={false}
      onError={vi.fn()}
      onImported={vi.fn()}
      onResourcesImported={vi.fn()}
    />,
  ));
  return host;
}

it("renders shadcn outline icon buttons without legacy transfer-button overrides and triggers pickers", async () => {
  vi.mocked(open).mockResolvedValue(null);
  const host = await mountImportOnly(true);
  const directoryButton = host.querySelector<HTMLButtonElement>('button[aria-label="导入目录"]');
  const zipButton = host.querySelector<HTMLButtonElement>('button[aria-label="导入 ZIP"]');

  expect(directoryButton).not.toBeNull();
  expect(zipButton).not.toBeNull();
  for (const button of [directoryButton!, zipButton!]) {
    expect(button.dataset.slot).toBe("button");
    expect(button.dataset.variant).toBe("outline");
    expect(button.dataset.size).toBe("icon");
    expect(button.classList.contains("transfer-button")).toBe(false);
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.disabled).toBe(false);
  }

  await act(async () => directoryButton!.click());
  expect(open).toHaveBeenCalledWith({ directory: true, multiple: false });

  await act(async () => zipButton!.click());
  expect(open).toHaveBeenCalledWith({
    multiple: false,
    filters: [{ name: "LaTeX ZIP", extensions: ["zip"] }],
  });
});

it("shows ControlHint tooltips on hover even when compilation/import is disabled", async () => {
  vi.useFakeTimers();
  const host = await mountImportOnly(false);
  const anchors = host.querySelectorAll<HTMLElement>(".control-hint-anchor");
  expect(anchors).toHaveLength(2);
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="导入目录"]')?.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="导入 ZIP"]')?.disabled).toBe(true);

  await act(async () => {
    anchors[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    anchors[0]!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(document.querySelector('[role="tooltip"]:not([hidden])')?.textContent).toBe("导入目录");

  await act(async () => {
    anchors[0]!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    anchors[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    anchors[1]!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(document.querySelector('[role="tooltip"]:not([hidden])')?.textContent).toBe("导入 ZIP");
});

it("renders dropdown menu transfer items without legacy transfer-button class", async () => {
  const gateway = { supportsCompilation: false } as unknown as WritingGateway;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <ManuscriptTransferActions
      activeManuscript={undefined}
      gateway={gateway}
      hasPdf={false}
      onError={vi.fn()}
      onImported={vi.fn()}
      onResourcesImported={vi.fn()}
    />,
  ));
  const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.map(button => button.textContent)).toEqual([
    "导入目录",
    "导入 ZIP",
    "上传资源",
    "下载 PDF",
    "下载源码（.zip）",
  ]);
  for (const button of buttons) {
    expect(button.classList.contains("transfer-button")).toBe(false);
    expect(button.disabled).toBe(true);
  }
});
