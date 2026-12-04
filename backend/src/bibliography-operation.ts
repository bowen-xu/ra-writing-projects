import type {OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {BibliographyRuntime} from "./bibliography-runtime.ts";
import {WritingError} from "./writing-error.ts";

/** How a write operation of the bibliography workflows runs. */

/** A rejected operation as the failure its gateway already maps. */
export const reported = (cause: unknown): unknown => cause instanceof WritingError ? cause.failure() : cause;

/** One write operation on a manuscript's bibliography. It first settles what
 * an earlier operation left behind, records its own file writes as applied,
 * and puts its files back when it fails; its SQL rolls back with it.
 *
 * A manuscript that this operation is still creating has nothing to recover
 * and no earlier content to put back: the caller removes its directory when
 * the operation fails, so its files are written without a log. */
export async function writeOperation<T>(
  context: OperationContext,
  manuscriptId: string,
  body: (runtime: BibliographyRuntime) => Promise<T>,
  options: {readonly journaled?: boolean} = {},
): Promise<T> {
  const journaled = options.journaled !== false;
  const runtime = new BibliographyRuntime(context, manuscriptId, options);
  try {
    if (journaled) await runtime.files.recover();
    const value = await body(runtime);
    if (runtime.files.touched) await runtime.files.markApplied();
    return value;
  } catch (cause) {
    if (journaled) await runtime.files.compensate().catch(() => undefined);
    throw reported(cause);
  }
}
