import type { Entry, Tag } from '@autobill/shared'

function normalized(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

/** Local, opt-in suggestions. A note match is stronger than a partial match. */
export function suggestedTagIds(note: string, entries: Entry[], tags: Tag[]): string[] {
  const query = normalized(note)
  if (!query) return []
  const scores = new Map<string, number>()
  for (const entry of entries) {
    if (!entry.note || entry.deletedAt) continue
    const prev = normalized(entry.note)
    const exact = prev === query
    if (
      !exact &&
      (Math.min(prev.length, query.length) < 2 || !(prev.includes(query) || query.includes(prev)))
    )
      continue
    for (const id of entry.tagIds) scores.set(id, (scores.get(id) ?? 0) + (exact ? 4 : 1))
  }
  return tags
    .filter((tag) => !tag.archived && !tag.deletedAt && scores.has(tag.id))
    .sort((a, b) => scores.get(b.id)! - scores.get(a.id)!)
    .slice(0, 4)
    .map((tag) => tag.id)
}

/** Distinguish same-name imports without implicitly renaming or merging them. */
export function displayTags(tags: Tag[]): Tag[] {
  const count = new Map<string, number>()
  for (const tag of tags) count.set(tag.name.toLowerCase(), (count.get(tag.name.toLowerCase()) ?? 0) + 1)
  return tags.map((tag) =>
    count.get(tag.name.toLowerCase())! > 1 ? { ...tag, name: tag.name + ' · ' + tag.id.slice(-6) } : tag,
  )
}
