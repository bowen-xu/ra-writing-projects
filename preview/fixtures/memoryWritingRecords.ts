import {allWritingRecordStores, writingRecordRevision, type BrowserWritingRecords, type WritingRecordSnapshot, type WritingRecordStore} from "../../src/features/writing/storage/browserWritingRecords";
import {registerWritingRecords} from "../../src/features/writing/storage/browserWritingRecords";

export {registerWritingRecords};
export function memoryWritingState() {
  return {revision: 0, checkpointRevision: 0, stores: new Map(allWritingRecordStores.map(name => [name, new Map<string, unknown>()]))};
}
export function memoryWritingRecords(state: ReturnType<typeof memoryWritingState>, beforeCommit: () => Promise<void> = async () => undefined): BrowserWritingRecords & {
  readonly reads: {readonly store: WritingRecordStore; readonly count: number}[];
} {
  let stopped = false;
  const pending = new Set<Promise<unknown>>();
  const listeners = new Set<() => void>();
  const reads: {store: WritingRecordStore; count: number}[] = [];
  const check = () => {if (stopped) throw new Error("writing_storage_closed");};
  return {
    reads,
    get pending() {return pending.size > 0;},
    subscribe(listener) {listeners.add(listener); return () => {listeners.delete(listener);};},
    async flush() {while (pending.size) await Promise.all([...pending]);},
    stop() {stopped = true;},
    read: async selections => {
      check();
      const domain = domainRevision(selections.map(selection => selection.store));
      const rows: WritingRecordSnapshot["rows"] = {};
      for (const selection of selections) {
        const store = state.stores.get(selection.store)!;
        const values = selection.keys ? selection.keys.flatMap(key => store.has(key) ? [store.get(key)] : [])
          : [...store.values()].filter(value => selection.manuscriptId === undefined || (selection.store === "writingCheckpoints"
            ? (value as {checkpoint: {manuscriptId: string}}).checkpoint.manuscriptId
            : (value as {manuscriptId: string}).manuscriptId) === selection.manuscriptId);
        reads.push({store: selection.store, count: values.length});
        rows[selection.store] = structuredClone(values);
      }
      return {revision: domain === "writingRevision" ? state.revision : state.checkpointRevision, rows};
    },
    commit: (expectedRevision, changes) => {
      try {check();} catch (reason) {return Promise.reject(reason);}
      const result = (async () => {
        const domain = domainRevision(changes.map(change => change.store));
        await beforeCommit();
        if (expectedRevision !== (domain === "writingRevision" ? state.revision : state.checkpointRevision))
          throw Object.assign(new Error("writing_revision_conflict"), {code: "writing_revision_conflict"});
        for (const change of changes) {
          const store = state.stores.get(change.store)!;
          if (change.value === undefined) store.delete(change.key); else store.set(change.key, structuredClone(change.value));
        }
        if (domain === "writingRevision") state.revision++; else state.checkpointRevision++;
      })();
      pending.add(result); for (const listener of listeners) listener();
      const complete = () => {pending.delete(result); for (const listener of listeners) listener();};
      void result.then(complete, complete); return result;
    },
  };
  function domainRevision(stores: readonly WritingRecordStore[]): "writingRevision" | "checkpointRevision" {
    return writingRecordRevision(stores);
  }
}
