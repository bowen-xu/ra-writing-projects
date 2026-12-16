// @vitest-environment happy-dom

import { act, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@research-assistant/workbench-sdk/workspace-state", () => ({
  useWorkspaceState: <T,>(_key: string, initial: T) => useState<T>(initial),
  workspaceStringSet: {},
}));
vi.mock("@research-assistant/workbench-sdk/configuration-hooks", () => ({
  usePluginSetting: () => useState(true),
}));

import { parseManuscriptPath, type ManuscriptFile } from "../../../domain/writing/index";
import { ManuscriptExplorer } from "./ManuscriptExplorer";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createFile(path: string, kind: ManuscriptFile["kind"] = "tex"): ManuscriptFile {
  return {
    manuscriptId: "m-1",
    relativePath: parseManuscriptPath(path),
    kind,
    sizeBytes: 120,
    sha256: "a".repeat(64),
    modifiedAt: "2026-12-16T00:00:00Z",
  };
}

describe("ManuscriptExplorer file tree rows", () => {
  let host: HTMLDivElement;
  let root: Root;
  let props: ComponentProps<typeof ManuscriptExplorer>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    props = {
      manuscriptId: "m-1",
      files: [createFile("main.tex"), createFile("sections/intro.tex")],
      directories: [{ relativePath: parseManuscriptPath("sections") }],
      activePath: "main.tex",
      rootPath: "main.tex",
      onSelectFile: vi.fn(),
      onPinFile: vi.fn(),
      onCreateFile: vi.fn(),
      onRenameFile: vi.fn(),
      onDeleteFile: vi.fn(),
      onSetRoot: vi.fn(),
      onCreateDirectory: vi.fn(),
      onRenameDirectory: vi.fn(),
      onDeleteDirectory: vi.fn(),
      outline: [],
      onSelectOutline: vi.fn(),
    };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("renders active root row with compact tree button, transparent root icon indicator, and Rhea context menu", async () => {
    await act(async () => root.render(<ManuscriptExplorer {...props} />));

    const activeRow = host.querySelector<HTMLElement>("#writing-explorer-panel-files .writing-file-row.active");
    expect(activeRow).not.toBeNull();
    expect(activeRow?.getAttribute("data-active")).toBe("true");
    expect(activeRow?.getAttribute("draggable")).toBe("true");

    const rowButton = activeRow?.querySelector<HTMLButtonElement>('button[aria-label="main.tex"]');
    expect(rowButton).not.toBeNull();
    expect(rowButton?.className).toContain("writing-file-row-button");
    expect(rowButton?.getAttribute("aria-current")).toBe("page");
    expect(rowButton?.querySelector("button")).toBeNull();
    expect(rowButton?.querySelector('[data-slot="badge"]')).toBeNull();

    const rootIndicator = activeRow?.querySelector<HTMLElement>('.writing-file-root-indicator[aria-label="主文档"]');
    expect(rootIndicator).not.toBeNull();
    expect(rootIndicator?.tagName).toBe("SPAN");
    expect(rootIndicator?.closest("button")).toBeNull();
    expect(rootIndicator?.querySelector("svg")).not.toBeNull();

    const menuTrigger = activeRow?.querySelector<HTMLButtonElement>('button[aria-label="文件操作 main.tex"]');
    expect(menuTrigger).not.toBeNull();
    expect(menuTrigger?.className).toContain("writing-file-menu-trigger");

    await act(async () => {
      menuTrigger?.click();
    });
    expect(menuTrigger?.getAttribute("aria-expanded")).toBe("true");
    const menu = activeRow?.querySelector<HTMLElement>('[role="menu"]');
    expect(menu?.className).toContain("writing-menu-popover");
    expect(menu?.querySelector('[data-slot="dropdown-menu-separator"]')).not.toBeNull();
    const deleteItem = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].find((item) => item.textContent === "删除");
    expect(deleteItem?.getAttribute("data-destructive")).toBe("true");
    const rootItem = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].find((item) => item.textContent === "当前主文档");
    expect(rootItem?.disabled).toBe(true);
  });

  it("preserves directory toggle, file selection, and pinning behaviors", async () => {
    await act(async () => root.render(<ManuscriptExplorer {...props} />));

    const dirButton = host.querySelector<HTMLButtonElement>('button[aria-label="sections"]');
    expect(dirButton?.className).toContain("writing-file-row-button");
    expect(dirButton?.getAttribute("aria-expanded")).toBe("true");

    const introButton = host.querySelector<HTMLButtonElement>('button[aria-label="sections/intro.tex"]');
    await act(async () => {
      introButton?.click();
    });
    expect(props.onSelectFile).toHaveBeenCalledWith("sections/intro.tex");

    await act(async () => {
      introButton?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(props.onPinFile).toHaveBeenCalledWith("sections/intro.tex");

    await act(async () => {
      dirButton?.click();
    });
    expect(dirButton?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('button[aria-label="sections/intro.tex"]')).toBeNull();
  });
});
