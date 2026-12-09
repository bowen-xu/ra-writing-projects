import { describe, expect, it } from "vitest";
import { writingQueuePreparingPresentation } from "./writingQueuePreparingPresentation";

describe("writing queue preparation presentation", () => {
  const preparation = {phase:"sending", recovered:false, intent:{inputId:"input"}};
  const request = {conversationId:"conversation",requestId:"request"};
  const receipt = {...request,turnId:"turn"};
  const start = {phase:"sending", recovered:false, turnId:"turn", intent:{inputId:"input",start:request}, result:null};
  it("recognizes only the original live writing request and its confirmed start", () => {
    expect(writingQueuePreparingPresentation(null, null)).toBe("none");
    expect(writingQueuePreparingPresentation("input", {phase:"preparing",error:null,preparation})).toBe("sending");
    expect(writingQueuePreparingPresentation("input", {phase:"starting",error:null,startRecovery:start})).toBe("sending");
    expect(writingQueuePreparingPresentation("input", {phase:"started",error:null,startRecovery:{...start,phase:"done",result:receipt}})).toBe("sent");
    expect(writingQueuePreparingPresentation("input", {phase:"started",error:"start",startRecovery:{...start,phase:"localError",result:receipt}})).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", {phase:"started",error:null,startRecovery:{...start,phase:"done",result:{...receipt,turnId:"different"}}})).toBe("recovery");
    expect(writingQueuePreparingPresentation("other", {phase:"preparing",error:null,preparation})).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", {phase:"error",error:"prepare",preparation})).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", {phase:"preparing",error:null,preparation:{...preparation,recovered:true}})).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", {phase:"starting",error:null,startRecovery:{...start,phase:"unknown"}})).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", null)).toBe("recovery");
  });
  it("keeps the active queue input sending across workspace preparation and rejects recovered or unrelated claims", () => {
    for (const phase of ["ready", "persisting", "clearing", "complete"]) {
      const workspacePreparation = {...preparation, phase};
      expect(writingQueuePreparingPresentation("input", {phase:"preview",error:null,preparation:workspacePreparation})).toBe("sending");
      expect(writingQueuePreparingPresentation("other", {phase:"preview",error:null,preparation:workspacePreparation})).toBe("recovery");
      expect(writingQueuePreparingPresentation("input", {phase:"preview",error:null,preparation:{...workspacePreparation,recovered:true}})).toBe("recovery");
      expect(writingQueuePreparingPresentation("input", {phase:"preview",error:"workspace",preparation:workspacePreparation})).toBe("recovery");
    }
    expect(writingQueuePreparingPresentation("input", {phase:"preview",error:null,preparation:{...preparation,phase:"unknown"}})).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", null, "input")).toBe("sending");
    expect(writingQueuePreparingPresentation("input", {phase:"idle",error:null}, "input")).toBe("sending");
    expect(writingQueuePreparingPresentation("input", {phase:"error",error:"prepare"}, "input")).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", {phase:"idle",error:null,preparation}, "input")).toBe("recovery");
    expect(writingQueuePreparingPresentation("input", null, "other")).toBe("recovery");
  });
});
