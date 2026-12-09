import type {StoragePersistence} from "@research-assistant/workbench-sdk/storage";

const persistencePort = Symbol.for("research-assistant.storage-persistence.v1");
export function registerStoragePersistence(storage: Storage, port: StoragePersistence): void {
  Object.defineProperty(storage, persistencePort, {value: port, configurable: true});
}
export function storagePersistence(storage: Storage): StoragePersistence | undefined {
  return (storage as Storage & {readonly [persistencePort]?: StoragePersistence})[persistencePort];
}
export async function flushStorage(storage: Storage): Promise<void> {
  await storagePersistence(storage)?.flush();
}
