import {useEffect,useState} from "react";
import {readWorkspaceState,writeWorkspaceState,workspaceBoolean,workspaceString} from "@research-assistant/workbench-sdk/workspace-state";
import {WritingProjectTabs} from "./tabs/WritingProjectTabs";
import {loadWritingTabs} from "./tabs/writingTabSession";
import {useWritingWorkbenchVisibility} from "./useWritingWorkbenchVisibility";
import type {useWritingLayout} from "./useWritingLayout";

/** Window presentation only. File bodies and checkpoints are not duplicated. */
export function useWritingWorkspaceSession(
  openId: string | undefined,
  layout: ReturnType<typeof useWritingLayout>,
  onVisibility: ((visible: boolean) => void) | undefined,
  onFocus: ((focused: boolean) => void) | undefined,
  visible = true,
  manuscripts: readonly {readonly id: string}[] = [],
) {
  const [savedId] = useState(() => readWorkspaceState("writing-active", "", workspaceString) || undefined);
  const [entered, setEntered] = useState(visible);
  const [isLibraryOpen, setIsLibraryOpen] = useState(() => openId === undefined && !readWorkspaceState("writing-visible", false, workspaceBoolean));
  const [activeManuscriptId, setActiveManuscriptId] = useState<string | undefined>(visible && !isLibraryOpen && !openId ? savedId : undefined);
  const [projectTabs] = useState(() => new WritingProjectTabs(loadWritingTabs()));
  const [catalogReady, setCatalogReady] = useState(false);
  useEffect(() => {
    if (visible && !entered) {
      setEntered(true);
      if (!isLibraryOpen && !openId && savedId && (!catalogReady || manuscripts.some(item => item.id === savedId))) {
        setActiveManuscriptId(current => current ?? savedId);
      }
    }
  }, [visible, entered, savedId, isLibraryOpen, openId, catalogReady, manuscripts]);
  useWritingWorkbenchVisibility(isLibraryOpen, onVisibility);
  useEffect(() => { layout.exitFocus(); }, [activeManuscriptId, isLibraryOpen, layout.exitFocus]);
  useEffect(() => { onFocus?.(layout.focused); return () => onFocus?.(false); }, [layout.focused, onFocus]);
  useEffect(() => {
    if (!catalogReady || !entered) return;
    const validId = activeManuscriptId && manuscripts.some(item => item.id === activeManuscriptId) ? activeManuscriptId : undefined;
    if (validId !== activeManuscriptId) {
      setActiveManuscriptId(validId);
      return;
    }
    writeWorkspaceState("writing-active", validId ?? "");
    writeWorkspaceState("writing-visible", !isLibraryOpen && validId !== undefined);
    if (!validId) setIsLibraryOpen(true);
  }, [catalogReady, entered, activeManuscriptId, isLibraryOpen, manuscripts]);
  return {activeManuscriptId, setActiveManuscriptId, projectTabs, isLibraryOpen, setIsLibraryOpen, catalogReady, setCatalogReady};
}
