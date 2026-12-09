/** Native validation errors are returned before admission. A rejection after
 * an earlier uncertain attempt cannot disprove that earlier admission. */
export function isAgentStartRejection(reason: unknown): boolean {
  if (typeof reason === "string") return ["modelUnavailable", "confirmationMismatch", "conversationUnavailable", "invalidInput"].includes(reason);
  if (!reason || typeof reason !== "object" || !("code" in reason)) return false;
  // writing_start::StartError is a tagged object. A queued admission CAS
  // conflict reaches Preparation(PreviewError::Conflict) before run_prepared.
  return reason.code === "confirmationMismatch" || reason.code === "unsupportedModel"
    || (reason.code === "preparation" && "reason" in reason && reason.reason === "conflict");
}
