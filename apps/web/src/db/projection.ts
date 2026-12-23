import {
  incomingWins,
  LEGACY_CATEGORY_PREFIX,
  projectLedger,
  type LegacyEntry,
  type Tag,
} from '@autobill/shared'
import { db } from './database'

// Always project from the current snapshot. An older client can sync an entry
// before its category arrives, or an edit may override a former category tag.
async function snapshot(bookId: string, rows?: LegacyEntry[]) {
  const [tags, categories, entries] = await Promise.all([
    db.tags.where('bookId').equals(bookId).toArray(),
    db.categories.where('bookId').equals(bookId).toArray(),
    rows ?? db.entries.where('bookId').equals(bookId).toArray(),
  ])
  if (entries.some((entry) => !entry.currency)) {
    const currency = (await db.books.get(bookId))?.currency || 'CNY'
    for (const entry of entries) entry.currency ||= currency
  }
  return projectLedger(tags, categories, entries)
}

// Project the whole book before filtering by date or id. The original expense
// and its returns can be months apart, and the expense owns their tags.
export async function readLedger(bookId: string, options?: { tagsOnly: boolean }) {
  const ledger = await snapshot(bookId, options?.tagsOnly ? [] : undefined)
  return {
    tags: ledger.tags.filter((tag) => !tag.deletedAt),
    entries: ledger.entries.filter((entry) => !entry.deletedAt),
    resolveTagIds: (ids: string[]) => ledger.resolveTagIds(ids, bookId),
  }
}

export async function readTagRedirects(bookId: string): Promise<Record<string, string>> {
  const { tags, resolveTagIds } = await snapshot(bookId, [])
  const redirects: [string, string][] = []
  for (const tag of tags) {
    if (!tag.deletedAt || !tag.mergedIntoId) continue
    const [target] = resolveTagIds([tag.id], bookId)
    if (target) redirects.push([tag.id, target])
  }
  return Object.fromEntries(redirects)
}

export async function readTags(bookId: string): Promise<Tag[]> {
  return (await readLedger(bookId, { tagsOnly: true })).tags
}

export async function tagBookId(id: string): Promise<string | undefined> {
  const tag = await db.tags.get(id)
  if (tag) return tag.bookId
  if (id.startsWith(LEGACY_CATEGORY_PREFIX)) {
    return (await db.categories.get(id.slice(LEGACY_CATEGORY_PREFIX.length)))?.bookId
  }
}

export async function readEntryContext(id: string) {
  const row = await db.entries.get(id)
  if (!row || row.deletedAt) return undefined
  const ledger = await readLedger(row.bookId)
  const entry = ledger.entries.find((item) => item.id === id)
  if (entry) return { ...ledger, entry }
}

export async function readEntry(id: string) {
  return (await readEntryContext(id))?.entry
}

// Replay confirmed changes only for a disputed purchase. Until the local
// correction syncs, a rejected return must not change the totals or savings.
async function confirmedVersions(bookId: string, ids: string[]) {
  const history = await db.changes
    .where('entityId')
    .anyOf(ids)
    .filter((row) => row.entity === 'entry' && row.bookId === bookId && row.seq != null)
    .sortBy('seq')
  const versions = new Map<string, LegacyEntry>()
  for (const change of history) {
    const row = change.payload as LegacyEntry
    if (incomingWins(row, versions.get(row.id))) versions.set(row.id, row)
  }
  return versions
}

export async function readBookSnapshot(bookId: string) {
  const entries = (await readLedger(bookId)).entries
  const meta = await db.meta.get('sync')
  const conflictId = meta?.key === 'sync' ? meta.conflictEntryId : undefined
  if (!conflictId) return { entries, report: entries }
  const conflict = await db.entries.get(conflictId)
  if (!conflict || conflict.bookId !== bookId) return { entries, report: entries }
  const expenseId = conflict.originalEntryId ?? conflict.id
  const rows = await db.entries.where('bookId').equals(bookId).toArray()
  const ids = rows
    .filter((row) => row.id === expenseId || row.originalEntryId === expenseId)
    .map((row) => row.id)
  const confirmed = await confirmedVersions(bookId, ids)
  const affected = new Set(ids)
  const verified = [...rows.filter((row) => !affected.has(row.id)), ...confirmed.values()]
  const report = (await snapshot(bookId, verified)).entries.filter((row) => !row.deletedAt)
  return { entries, report }
}

export async function pendingDeletedExpense(id: string) {
  const local = await db.entries.get(id)
  if (!local?.deletedAt) return
  const confirmed = (await confirmedVersions(local.bookId, [id])).get(id)
  if (!confirmed || confirmed.deletedAt || confirmed.type !== 'expense') return
  const [cloud] = (await snapshot(local.bookId, [confirmed])).entries
  return { local, cloud }
}
