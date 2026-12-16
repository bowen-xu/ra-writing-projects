// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { parseManuscriptPath, type Manuscript } from "../../../domain/writing/index";
import { ManuscriptRowActions } from "./ManuscriptRowActions";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const manuscript: Manuscript = {
  id: "m-1",
  title: "测试稿件",
  status: "active",
  rootPath: parseManuscriptPath("main.tex"),
  createdAt: "2026-09-06T00:00:00Z",
  updatedAt: "2026-09-06T00:00:00Z",
};

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("renders shadcn inline icon actions with wrapped hints and a Rhea overflow menu with separator and destructive delete", async () => {
  vi.useFakeTimers();
  const onStatusChange = vi.fn();
  const onDelete = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  await act(async () => root!.render(
    <ManuscriptRowActions
      item={manuscript}
      onStatusChange={onStatusChange}
      onDelete={onDelete}
    />,
  ));

  const inlineButtons = [...host.querySelectorAll<HTMLButtonElement>(".writing-manuscript-inline button")];
  expect(inlineButtons).toHaveLength(5);
  for (const button of inlineButtons) {
    expect(button.dataset.slot).toBe("button");
    expect(button.dataset.variant).toBe("ghost");
    expect(button.dataset.size).toBe("icon-sm");
  }
  expect(inlineButtons[4]?.classList.contains("writing-manuscript-action-destructive")).toBe(true);

  const anchors = host.querySelectorAll<HTMLElement>(".writing-manuscript-inline .control-hint-anchor");
  expect(anchors).toHaveLength(5);
  await act(async () => {
    anchors[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    anchors[1]!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(document.querySelector('[role="tooltip"]:not([hidden])')?.textContent).toBe("下载 ZIP");

  const overflowTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="稿件操作 测试稿件"]');
  expect(overflowTrigger).not.toBeNull();
  expect(overflowTrigger?.classList.contains("writing-manuscript-trigger")).toBe(true);

  await act(async () => overflowTrigger!.click());
  const menu = document.querySelector<HTMLElement>(".writing-manuscript-menu:not([hidden])");
  expect(menu).not.toBeNull();
  expect(menu?.querySelector('[role="separator"][data-slot="dropdown-menu-separator"]')).not.toBeNull();

  const items = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(items.map(item => item.textContent)).toEqual(["复制稿件", "下载 ZIP", "下载 PDF", "归档", "删除"]);
  expect(items[0]?.disabled).toBe(true);
  expect(items[4]?.dataset.destructive).toBe("true");
  expect(items[4]?.classList.contains("writing-menu-item--destructive")).toBe(true);

  await act(async () => items[3]!.click());
  expect(onStatusChange).toHaveBeenCalledOnce();

  await act(async () => overflowTrigger!.click());
  await act(async () => items[4]!.click());
  expect(onDelete).toHaveBeenCalledWith(overflowTrigger);
});
