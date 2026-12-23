import {
  duePeriods,
  matchesLegacySlot,
  occurrenceAt,
  recurrencesOf,
  scheduledEntryId,
  slotKey,
  type Entry,
} from '@autobill/shared'
import { getEntityRow, putEntity } from './db.ts'
import { getBook, subscriptions, tagSnapshot, type Agent } from './mcp/store.ts'

// Called in the same SQLite transaction as the web action. Concurrent tabs
// use the same local calendar and see both live rows and deleted occurrences.
export function fireDueSubscriptions(owner: Agent, now = new Date()) {
  const book = getBook(owner)
  const snapshot = tagSnapshot(owner)
  const timestamp = now.toISOString()
  let posted = 0
  for (const sub of subscriptions(owner, snapshot)) {
    if (!sub.enabled) continue
    const startsAt = new Date(sub.startsAt || sub.createdAt)
    for (const rec of recurrencesOf(sub)) {
      const key = slotKey(rec)
      for (const period of duePeriods(rec, startsAt, now)) {
        const id = scheduledEntryId(sub.id, period, key)
        if (getEntityRow(id)) continue
        if (matchesLegacySlot(sub, rec) && getEntityRow(scheduledEntryId(sub.id, period))) continue

        // A recurring purchase keeps its exact tags (including archived
        // tags) and its legacy currency. The deterministic ID is never a
        // user-provided value and a tombstone must never be overwritten.
        putEntity<Entry>('entry', {
          id,
          bookId: book.id,
          type: sub.type,
          amountCents: sub.amountCents,
          currency: sub.currency || book.currency,
          accountId: '',
          toAccountId: null,
          tagIds: sub.tagIds,
          note: sub.note,
          remark: '',
          occurredAt: occurrenceAt(rec, period).toISOString(),
          rev: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
        })
        posted++
      }
    }
  }
  return posted
}
