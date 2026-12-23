import {
  isLinkedReturn,
  linkedOriginal,
  matchesTagFilter,
  type Entry,
  type Tag,
  type TagFilter,
} from '@autobill/shared'

export function hasFilters(filter: TagFilter, query: string): boolean {
  return Boolean(
    query.trim() ||
    filter.untagged ||
    filter.tagIds?.length ||
    filter.requireTagIds?.length ||
    filter.excludeTagIds?.length,
  )
}

export function indexExpenses(entries: Entry[]) {
  return new Map(
    entries.filter((entry) => entry.type === 'expense' && !entry.deletedAt).map((entry) => [entry.id, entry]),
  )
}

export function originalForReturn(entry: Entry, expenses: Map<string, Entry>) {
  return isLinkedReturn(entry) ? linkedOriginal(entry, expenses) : undefined
}

export function filterEntries(
  entries: Entry[],
  tags: Tag[],
  filter: TagFilter,
  query: string,
  expenses: Map<string, Entry> = indexExpenses(entries),
): Entry[] {
  const live = new Set(tags.map((tag) => tag.id))
  const needle = query.trim().toLowerCase()
  const results: Entry[] = []
  const matches = (item: Entry) =>
    item.note.toLowerCase().includes(needle) || item.remark?.toLowerCase().includes(needle)
  for (const entry of entries) {
    const original = originalForReturn(entry, expenses)
    if (needle && !matches(entry) && !(original && matches(original))) continue
    // Ignore stale references after a merge and count a repeated tag only once per entry.
    const tagIds = [...new Set((original ?? entry).tagIds.filter((id) => live.has(id)))]
    if (matchesTagFilter({ tagIds }, filter)) results.push({ ...entry, tagIds })
  }
  return results
}

export function toggleFilterTag(filter: TagFilter, id: string, exclude = false): TagFilter {
  const without = (ids?: string[]) => (ids ?? []).filter((item) => item !== id)
  const tagIds = without(filter.tagIds)
  const requireTagIds = without(filter.requireTagIds)
  const excludeTagIds = without(filter.excludeTagIds)
  if (exclude) {
    if (!filter.excludeTagIds?.includes(id)) excludeTagIds.push(id)
  } else if (!filter.tagIds?.includes(id) && !filter.requireTagIds?.includes(id)) {
    tagIds.push(id)
  }
  return { match: filter.match, tagIds, requireTagIds, excludeTagIds }
}

export function drillIntoTag(filter: TagFilter, id: string): TagFilter {
  const { tagIds = [], requireTagIds = [], excludeTagIds } = filter
  // Preserve (A OR B) when narrowing the results to entries that also have C.
  if (filter.match === 'any' && tagIds.length > 1 && !tagIds.includes(id)) {
    return { ...filter, requireTagIds: [...requireTagIds, id] }
  }
  const previous = filter.match === 'any' && tagIds.includes(id) ? [] : tagIds
  return { tagIds: [...previous, ...requireTagIds, id], excludeTagIds, match: 'all' }
}

export function sortByUsage(tags: Tag[], usage: Record<string, number>): Tag[] {
  return [...tags].sort((a, b) => {
    const byCount = (usage[b.id] ?? 0) - (usage[a.id] ?? 0)
    return byCount || a.name.localeCompare(b.name, 'zh')
  })
}

export function firstSortedTagName(
  tagIds: string[],
  tags: Tag[],
  usage: Record<string, number>,
): string | undefined {
  const selected = new Set(tagIds)
  return sortByUsage(
    tags.filter((tag) => selected.has(tag.id)),
    usage,
  )[0]?.name
}

export type SmartView = { name: string; filter: TagFilter; query: string }

function validView(item: unknown): item is SmartView {
  if (!item || typeof item !== 'object') return false
  const { name, filter, query } = item as Partial<SmartView>
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof query !== 'string' ||
    !filter ||
    typeof filter !== 'object'
  )
    return false
  return (
    (filter.match === undefined || filter.match === 'all' || filter.match === 'any') &&
    (filter.untagged === undefined || typeof filter.untagged === 'boolean') &&
    [filter.tagIds, filter.requireTagIds, filter.excludeTagIds].every(
      (ids) => ids === undefined || (Array.isArray(ids) && ids.every((id) => typeof id === 'string')),
    )
  )
}

export function loadSmartViews(bookId: string): SmartView[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(`autobill.smartViews.${bookId}`) ?? '[]')
    return Array.isArray(items) ? items.filter(validView) : []
  } catch {
    return []
  }
}

export function saveSmartViews(bookId: string, views: SmartView[]): boolean {
  try {
    localStorage.setItem(`autobill.smartViews.${bookId}`, JSON.stringify(views))
    return true
  } catch {
    return false
  }
}

export function redirectFilter(filter: TagFilter, redirects: Record<string, string>): TagFilter {
  const redirected = [filter.tagIds, filter.requireTagIds, filter.excludeTagIds].some((ids) =>
    ids?.some((id) => Object.hasOwn(redirects, id)),
  )
  if (!redirected) return filter
  function resolve(id: string) {
    const seen = new Set<string>()
    while (Object.hasOwn(redirects, id) && !seen.has(id)) {
      seen.add(id)
      id = redirects[id]
    }
    return id
  }
  const replace = (ids?: string[]) => ids && [...new Set(ids.map(resolve))]
  const tagIds = replace(filter.tagIds)
  const requireTagIds = replace(filter.requireTagIds)
  const excludeTagIds = replace(filter.excludeTagIds)
  if (requireTagIds && tagIds?.some((id) => requireTagIds.includes(id))) {
    const required = filter.match === 'any' ? requireTagIds : [...new Set([...tagIds, ...requireTagIds])]
    return { ...filter, match: 'all', tagIds: required, requireTagIds: [], excludeTagIds }
  }
  return { ...filter, tagIds, requireTagIds, excludeTagIds }
}

export function migrateSmartViews(bookId: string, sourceId: string, targetId: string): void {
  const views = loadSmartViews(bookId)
  if (!views.length) return
  const redirects = { [sourceId]: targetId }
  saveSmartViews(
    bookId,
    views.map((view) => ({
      ...view,
      filter: redirectFilter(view.filter, redirects),
    })),
  )
}
