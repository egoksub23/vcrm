// Lets one test stand its own storage double behind appStorage(), which src/test/storage-mock.ts
// otherwise serves from memory. The setup file puts the in-memory one back before every test.

/** What appStorage() returns, or as much of it as the code under test calls. */
export interface StorageDouble {
  from(bucket: string): unknown
}

const slot = globalThis as { __mockStorageOverride__?: StorageDouble | null }

export function installStorageDouble(storage: StorageDouble | null): void {
  slot.__mockStorageOverride__ = storage
}

export function currentStorageDouble(): StorageDouble | null {
  return slot.__mockStorageOverride__ ?? null
}
