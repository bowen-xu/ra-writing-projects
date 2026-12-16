/** @vitest-environment happy-dom */
import {act, useEffect} from "react";
import {createRoot} from "react-dom/client";
import {beforeEach, describe, expect, it, vi} from "vitest";

const workspaceState = new Map<string, unknown>();

vi.mock("@research-assistant/workbench-sdk/workspace-state", () => ({
  readWorkspaceState: <T,>(key: string, fallback: T) => (workspaceState.has(key) ? workspaceState.get(key) as T : fallback),
  writeWorkspaceState: (key: string, value: unknown) => { workspaceState.set(key, value); },
  workspaceBoolean: (value: unknown) => typeof value === "boolean" ? value : undefined,
  workspaceString: (value: unknown) => typeof value === "string" ? value : undefined,
}));

import {readWorkspaceState, writeWorkspaceState, workspaceBoolean, workspaceString} from "@research-assistant/workbench-sdk/workspace-state";
import {useWritingWorkspaceSession} from "./useWritingWorkspaceSession";
import type {useWritingLayout} from "./useWritingLayout";

describe("useWritingWorkspaceSession stale manuscript recovery", () => {
  beforeEach(() => {
    workspaceState.clear();
  });

  it("drops stale savedId and opens the library when catalog finishes empty before first entry", async () => {
    writeWorkspaceState("writing-active", "missing-manuscript-id");
    writeWorkspaceState("writing-visible", true);

    const layout = {focused: false, exitFocus: vi.fn()} as unknown as ReturnType<typeof useWritingLayout>;
    let snapshot!: ReturnType<typeof useWritingWorkspaceSession>;
    const root = createRoot(document.createElement("div"));

    function Host({visible, ready, manuscripts}: {readonly visible: boolean; readonly ready: boolean; readonly manuscripts: readonly {readonly id: string}[]}) {
      const session = useWritingWorkspaceSession(undefined, layout, undefined, undefined, visible, manuscripts);
      snapshot = session;
      useEffect(() => { session.setCatalogReady(ready); }, [ready, session.setCatalogReady]);
      return null;
    }

    try {
      await act(async () => root.render(<Host visible={false} ready={false} manuscripts={[]} />));
      await act(async () => root.render(<Host visible={false} ready={true} manuscripts={[]} />));
      expect(snapshot.activeManuscriptId).toBeUndefined();

      // Entering writing after catalog already resolved empty must not restore the stale savedId.
      await act(async () => root.render(<Host visible={true} ready={true} manuscripts={[]} />));
      expect(snapshot.activeManuscriptId).toBeUndefined();
      expect(snapshot.isLibraryOpen).toBe(true);
      expect(readWorkspaceState("writing-active", "", workspaceString)).toBe("");
      expect(readWorkspaceState("writing-visible", false, workspaceBoolean)).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("restores savedId on first entry when the manuscript exists in the loaded catalog", async () => {
    writeWorkspaceState("writing-active", "existing-manuscript-id");
    writeWorkspaceState("writing-visible", true);

    const layout = {focused: false, exitFocus: vi.fn()} as unknown as ReturnType<typeof useWritingLayout>;
    let snapshot!: ReturnType<typeof useWritingWorkspaceSession>;
    const root = createRoot(document.createElement("div"));

    function Host({visible, ready, manuscripts}: {readonly visible: boolean; readonly ready: boolean; readonly manuscripts: readonly {readonly id: string}[]}) {
      const session = useWritingWorkspaceSession(undefined, layout, undefined, undefined, visible, manuscripts);
      snapshot = session;
      useEffect(() => { session.setCatalogReady(ready); }, [ready, session.setCatalogReady]);
      return null;
    }

    try {
      const catalog = [{id: "existing-manuscript-id"}];
      await act(async () => root.render(<Host visible={false} ready={true} manuscripts={catalog} />));
      await act(async () => root.render(<Host visible={true} ready={true} manuscripts={catalog} />));
      expect(snapshot.activeManuscriptId).toBe("existing-manuscript-id");
      expect(snapshot.isLibraryOpen).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
