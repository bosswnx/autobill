import { LEGACY_CATEGORY_PREFIX, projectLedger, type LegacyEntry, type Tag } from '@autobill/shared'
import { db } from './database'

// Always project from the current snapshot. An older client can sync an entry
// before its category arrives, or an edit may override a former category tag.
async function snapshot(bookId: string, rows?: LegacyEntry[]) {
  const [tags, categories, entries] = await Promise.all([
    db.tags.where('bookId').equals(bookId).toArray(),
    db.categories.where('bookId').equals(bookId).toArray(),
    rows ?? db.entries.where('bookId').equals(bookId).toArray(),
  ])
  return projectLedger(tags, categories, entries)
}

export async function readLedger(bookId: string, rows?: LegacyEntry[]) {
  const ledger = await snapshot(bookId, rows)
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
  return (await readLedger(bookId, [])).tags
}

export async function tagBookId(id: string): Promise<string | undefined> {
  const tag = await db.tags.get(id)
  if (tag) return tag.bookId
  if (id.startsWith(LEGACY_CATEGORY_PREFIX)) {
    return (await db.categories.get(id.slice(LEGACY_CATEGORY_PREFIX.length)))?.bookId
  }
}

export async function readEntry(id: string) {
  const row = await db.entries.get(id)
  if (!row || row.deletedAt) return undefined
  return (await readLedger(row.bookId, [row])).entries[0]
}
