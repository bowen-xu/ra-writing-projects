import {useEffect, type RefObject} from "react";
import type {AgentInputQueueGateway} from "@research-assistant/data/agent";
import {writingQueuedStartQueue} from "./submission";
import type {WritingSubmissionAdmission, WritingSubmissionController} from "./submission";
/** Restored intents stay pending until explicit read-only inspection. */
export function useWritingQueuedStartRecovery({controller, acquireQueue, gateway, onAdmitted}: {
  readonly controller: RefObject<WritingSubmissionController | null>;
  readonly acquireQueue: Parameters<typeof writingQueuedStartQueue>[0];
  readonly gateway: AgentInputQueueGateway;
  readonly onAdmitted: ((value: WritingSubmissionAdmission) => void) | undefined;
}) {
  useEffect(() => {
    const owner = controller.current; if (!owner) return;
    owner.configureQueuedStart(writingQueuedStartQueue(acquireQueue, async scope => {
      const {resourceId, ...rest} = await gateway.read({conversationId: scope.conversationId, resourceId: scope.manuscriptId});
      return {...rest, manuscriptId: resourceId};
    }), onAdmitted);
  }, [controller, acquireQueue, gateway, onAdmitted]);
}
