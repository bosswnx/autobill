import type {
  Account,
  Book,
  Change,
  LegacyCategory,
  LegacyEntry,
  Subscription,
  Tag,
} from '@autobill/shared'
import Dexie, { type EntityTable } from 'dexie'

export type SyncMeta = {
  key: 'sync'
  serverUrl: string
  spaceId: string
  deviceToken: string
  cursor: string | null
  lastSyncedAt: string | null
  lastError: string | null
  conflictEntryId?: string | null
}

export class AutoBillDB extends Dexie {
  books!: EntityTable<Book, 'id'>
  accounts!: EntityTable<Account, 'id'>
  // Historical sync still replays categories. Read through projectLedger
  // instead of manufacturing changes on each device during an upgrade.
  categories!: EntityTable<LegacyCategory, 'id'>
  tags!: EntityTable<Tag, 'id'>
  entries!: EntityTable<LegacyEntry, 'id'>
  subscriptions!: EntityTable<Subscription, 'id'>
  changes!: EntityTable<Change, 'id'>
  meta!: EntityTable<SyncMeta | { key: 'skipLegacyImport' }, 'key'>

  constructor() {
    super('autobill')
    this.version(1).stores({
      books: 'id, updatedAt',
      accounts: 'id, bookId, updatedAt',
      tags: 'id, bookId, name, updatedAt',
      entries: 'id, bookId, occurredAt, accountId, *tagIds, updatedAt',
      changes: 'id, bookId, createdAt, entity, entityId',
    })
    // Keep the old schema versions for upgrades. The former v2 backfill
    // of income/expense kinds is obsolete now that all tags are shared.
    this.version(2).stores({
      tags: 'id, bookId, kind, name, updatedAt',
    })
    this.version(3).stores({
      books: 'id, updatedAt',
      accounts: 'id, bookId, updatedAt',
      tags: 'id, bookId, kind, name, updatedAt',
      entries: 'id, bookId, occurredAt, accountId, *tagIds, updatedAt',
      changes: 'id, bookId, createdAt, entity, entityId, seq',
      meta: 'key',
    })
    this.version(4).stores({
      subscriptions: 'id, bookId, updatedAt',
    })
    this.version(5).stores({
      categories: 'id, bookId, parentId, kind, name, updatedAt',
    })
    this.version(6).stores({
      tags: 'id, bookId, name, updatedAt',
    })
  }
}

export const db = new AutoBillDB()

const LEGACY_DBS = ['tagbill', 'tagledger']

/**
 * Copies a pre-rename IndexedDB database into the new one. Runs before the
 * first render; the legacy database is left untouched.
 */
export async function migrateLegacyDb(): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  try {
    const legacyName = await firstExistingDb()
    if (!legacyName) return
    await db.open()
    if ((await db.meta.get('skipLegacyImport')) || (await db.books.count())) return
    const legacy = await openLegacyDb(legacyName)
    try {
      const tables = db.tables.filter((table) => legacy.objectStoreNames.contains(table.name))
      const snapshots = await Promise.all(tables.map((table) => readAll(legacy, table.name)))
      await db.transaction('rw', db.tables, async () => {
        if ((await db.meta.get('skipLegacyImport')) || (await db.books.count())) return
        for (const [index, table] of tables.entries()) {
          if (snapshots[index].length) await table.bulkPut(snapshots[index])
        }
        await db.meta.put({ key: 'skipLegacyImport' })
      })
    } finally {
      legacy.close()
    }
  } catch (error) {
    console.warn('legacy -> autobill migration skipped', error)
  }
}

async function firstExistingDb(): Promise<string | null> {
  for (const name of LEGACY_DBS) {
    if (await Dexie.exists(name)) return name
  }
  return null
}

function openLegacyDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function readAll(database: IDBDatabase, store: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store, 'readonly')
    const request = transaction.objectStore(store).getAll()
    request.onsuccess = () => resolve(request.result as unknown[])
    request.onerror = () => reject(request.error)
  })
}
