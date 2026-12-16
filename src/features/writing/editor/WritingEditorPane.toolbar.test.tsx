// @vitest-environment happy-dom

import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../notes/WritingNoteToolbar", () => ({ WritingNoteToolbar: () => null }));
vi.mock("../notes/WritingNoteSessions", () => ({ WritingNoteSessions: () => null }));
vi.mock("@research-assistant/workbench-sdk/workbench", () => ({
  usePublishWorkspaceTabs: () => false,
}));

import { WritingEditorPane } from "./WritingEditorPane";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("WritingEditorPane source toolbar", () => {
  let host: HTMLDivElement;
  let root: Root;
  let props: ComponentProps<typeof WritingEditorPane>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    props = {
      managedTabs: true,
      activeManuscriptId: "m-1",
      activePath: "main.tex",
      completionData: { citationKeys: [], labels: [], files: [] },
      content: "\\section{Intro}",
      cursorOffset: 0,
      diagnostics: [],
      focusRequest: undefined,
      insertionRequest: undefined,
      openPaths: ["main.tex"],
      saveState: "saved",
      onChange: vi.fn(),
      onClose: vi.fn(),
      onCompile: vi.fn(),
      onOpenCommands: vi.fn(),
      onCursorChange: vi.fn(),
      onSelect: vi.fn(),
      preferences: { fontSize: 14, lineWrapping: true, showLineNumbers: true, tabSize: 2 },
      onInsertCitation: vi.fn(),
      syncActions: {
        forward: vi.fn(),
        backward: vi.fn(),
        forwardDisabled: undefined,
        backwardDisabled: undefined,
      },
      codeCheckEnabled: false,
      hasCodeCheckErrors: false,
      onCodeCheckResult: vi.fn(),
    };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("uses shadcn ghost icon-sm Buttons and vertical Separator in the source toolbar", async () => {
    await act(async () => root.render(<WritingEditorPane {...props} />));

    const toolbar = host.querySelector<HTMLElement>('div[aria-label="源码编辑工具"]');
    expect(toolbar).not.toBeNull();

    for (const label of ["撤销", "重做", "粗体", "斜体", "插入引用", "查找替换"]) {
      const button = toolbar?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(button).not.toBeNull();
      expect(button?.getAttribute("data-slot")).toBe("button");
      expect(button?.getAttribute("data-variant")).toBe("ghost");
      expect(button?.getAttribute("data-size")).toBe("icon-sm");
    }

    const separator = toolbar?.querySelector<HTMLElement>('[data-slot="separator"].writing-tool-divider');
    expect(separator).not.toBeNull();
    expect(separator?.getAttribute("data-orientation")).toBe("vertical");

    await act(async () => {
      toolbar?.querySelector<HTMLButtonElement>('button[aria-label="插入引用"]')?.click();
    });
    expect(props.onInsertCitation).toHaveBeenCalledOnce();
  });

  it("disables editing controls for read-only .bib files while keeping search enabled", async () => {
    await act(async () => root.render(<WritingEditorPane {...props} activePath="references.bib" openPaths={["references.bib"]} />));

    const toolbar = host.querySelector<HTMLElement>('div[aria-label="源码编辑工具"]');
    for (const label of ["撤销", "重做", "粗体", "斜体", "插入引用"]) {
      expect(toolbar?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.disabled).toBe(true);
    }
    expect(toolbar?.querySelector<HTMLButtonElement>('button[aria-label="查找替换"]')?.disabled).toBe(false);
  });
});
