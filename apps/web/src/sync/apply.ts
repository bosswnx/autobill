import type {
  Account,
  Book,
  Change,
  EntityType,
  LegacyCategory,
  LegacyEntry,
  Subscription,
  Tag,
} from '@autobill/shared'
import { incomingWins, MAX_CHANGES_PER_SYNC } from '@autobill/shared'
import { db } from '../db/database'
import { deviceId, nid } from '../lib/id'
import { nowIso } from '../lib/time'

type Entity = Book | Account | LegacyCategory | Tag | LegacyEntry | Subscription

function tableFor(entity: EntityType) {
  switch (entity) {
    case 'book':
      return db.books
    case 'account':
      return db.accounts
    case 'category':
      return db.categories
    case 'tag':
      return db.tags
    case 'entry':
      return db.entries
    case 'subscription':
      return db.subscriptions
  }
}

export function stripSeq(change: Change): Change {
  return {
    id: change.id,
    bookId: change.bookId,
    entity: change.entity,
    entityId: change.entityId,
    rev: change.rev,
    payload: change.payload,
    deviceId: change.deviceId,
    createdAt: change.createdAt,
  }
}

export async function applyChange(change: Change): Promise<void> {
  const incoming = change.payload as Entity
  if (!incoming || typeof incoming !== 'object' || incoming.id !== change.entityId) return
  const table = tableFor(change.entity)
  const current = await table.get(incoming.id)
  if (incomingWins(incoming, current)) {
    await table.put(incoming as never)
  }
  await db.changes.put({ ...change, seq: change.seq ?? null })
}

export async function unsyncedChanges(): Promise<Change[]> {
  const rows = await db.changes.filter((change) => change.seq == null).toArray()
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.rev - b.rev)
}

// A corrected offline return must reach the server alongside the rejected
// version. Keep one expense and its returns together across page boundaries.
export function syncBatch(changes: Change[]): Change[] {
  if (changes.length <= MAX_CHANGES_PER_SYNC) return changes
  const groups = new Map<string, Change[]>()
  for (const change of changes) {
    const key =
      change.entity === 'entry'
        ? 'entry:' + ((change.payload as LegacyEntry).originalEntryId || change.entityId)
        : 'change:' + change.id
    const group = groups.get(key) ?? []
    group.push(change)
    groups.set(key, group)
  }
  const batch: Change[] = []
  for (const group of groups.values()) {
    if (batch.length + group.length > MAX_CHANGES_PER_SYNC) {
      if (batch.length) break
      // A single unusually long history can span several batches. Include
      // the winning revision of each changed entry when they fit together.
      const latest = new Map<string, Change>()
      for (const change of group) {
        const current = latest.get(change.entityId)
        if (!current || incomingWins(change.payload as LegacyEntry, current.payload as LegacyEntry)) {
          latest.set(change.entityId, change)
        }
      }
      if (latest.size > MAX_CHANGES_PER_SYNC) return group.slice(0, MAX_CHANGES_PER_SYNC)
      const earlier = group.filter((change) => latest.get(change.entityId) !== change)
      return [...earlier.slice(0, MAX_CHANGES_PER_SYNC - latest.size), ...latest.values()]
    }
    batch.push(...group)
  }
  return batch
}

export async function clearLedger(): Promise<void> {
  await db.books.clear()
  await db.accounts.clear()
  await db.categories.clear()
  await db.tags.clear()
  await db.entries.clear()
  await db.subscriptions.clear()
  await db.changes.clear()
}

export async function clearSeqs(): Promise<void> {
  await db.changes.toCollection().modify({ seq: null })
}

export async function rebindLocalToBook(canonicalBookId: string): Promise<void> {
  const now = nowIso()
  await db.transaction(
    'rw',
    [db.books, db.categories, db.tags, db.entries, db.accounts, db.subscriptions, db.changes],
    async () => {
      await rewriteCollection(db.categories as never, 'category', canonicalBookId, now)
      await rewriteCollection(db.tags as never, 'tag', canonicalBookId, now)
      await rewriteCollection(db.entries as never, 'entry', canonicalBookId, now)
      await rewriteCollection(db.accounts as never, 'account', canonicalBookId, now)
      await rewriteCollection(db.subscriptions as never, 'subscription', canonicalBookId, now)

      const books = await db.books.toArray()
      for (const book of books) {
        if (book.id === canonicalBookId || book.deletedAt) continue
        const next: Book = {
          ...book,
          deletedAt: now,
          rev: book.rev + 1,
          updatedAt: now,
        }
        await db.books.put(next)
        await db.changes.add({
          id: nid(),
          bookId: book.id,
          entity: 'book',
          entityId: book.id,
          rev: next.rev,
          payload: next,
          deviceId: deviceId(),
          createdAt: now,
          seq: null,
        })
      }
    },
  )
}

async function rewriteCollection<T extends { id: string; bookId: string; rev: number; updatedAt: string }>(
  table: { toArray: () => Promise<T[]>; put: (row: T) => Promise<unknown> },
  entity: EntityType,
  canonicalBookId: string,
  now: string,
): Promise<void> {
  const rows = await table.toArray()
  for (const row of rows) {
    if (row.bookId === canonicalBookId) continue
    const next = { ...row, bookId: canonicalBookId, rev: row.rev + 1, updatedAt: now }
    await table.put(next)
    const unsynced = await db.changes
      .where('entityId')
      .equals(row.id)
      .and((change) => change.seq == null)
      .first()
    if (unsynced) {
      await db.changes.put({
        ...unsynced,
        bookId: canonicalBookId,
        rev: next.rev,
        payload: next,
      })
    } else {
      await db.changes.add({
        id: nid(),
        bookId: canonicalBookId,
        entity,
        entityId: row.id,
        rev: next.rev,
        payload: next,
        deviceId: deviceId(),
        createdAt: now,
        seq: null,
      })
    }
  }
}
