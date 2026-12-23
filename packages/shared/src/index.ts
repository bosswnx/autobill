import { inheritReturnTags, type ReturnKind } from './returns.ts'
export * from './returns.ts'
export * from './subscriptionSchedule.ts'

export type EntryType = 'expense' | 'income' | 'transfer'

export type MoneyKind = 'expense' | 'income'

export type AccountKind = 'cash' | 'bank' | 'alipay' | 'wechat' | 'credit' | 'other'

export type EntityType = 'book' | 'account' | 'category' | 'tag' | 'entry' | 'subscription'

export type SubscriptionCadence = 'weekly' | 'monthly' | 'yearly'

export type SubscriptionTime = {
  id: string
  cadence?: SubscriptionCadence
  month: number
  day: number
  fromEnd?: boolean
  hour: number
  minute: number
}

export type LedgerRecord = {
  id: string
  rev: number
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export type Book = LedgerRecord & {
  name: string
  currency: string
  openingBalanceCents: number
}

export type Account = LedgerRecord & {
  bookId: string
  name: string
  kind: AccountKind
}

export type Tag = LedgerRecord & {
  bookId: string
  /** A merged tombstone redirects historical references to the surviving tag. */
  mergedIntoId?: string
  archived?: boolean
  linkedTagIds?: string[]
  name: string
  color: string
  icon?: string | null
}

/** Only for projecting imported category-based ledgers. */
export type LegacyCategory = LedgerRecord & {
  bookId: string
  kind: MoneyKind
  name: string
  parentId: string | null
  color: string
  icon?: string | null
}

export type Entry = LedgerRecord & {
  bookId: string
  type: EntryType
  entryKind?: 'regular' | 'reimbursement'
  originalEntryId?: string
  returnKind?: ReturnKind
  amountCents: number
  currency: string
  accountId: string
  toAccountId: string | null
  tagIds: string[]
  note: string
  remark?: string
  occurredAt: string
}

export function isReimbursement(entry: Pick<Entry, 'type' | 'entryKind'>): boolean {
  return entry.type === 'income' && entry.entryKind === 'reimbursement'
}

export type ReviewDescription = { zh: string; en: string }

export type AssistantRequest = {
  id: string
  bookId: string
  deviceName: string
  reason: string
  createdAt: string
  expiresAt: string
  decidedAt: string | null
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'stale'
  items: {
    action: string
    before: ReviewDescription | null
    after: ReviewDescription | null
    impact: { entries: number; subscriptions: number; tags: number }
  }[]
}

export type AssistantDevice = { id: string; name: string; createdAt: string }

export type LegacyEntry = Entry & { categoryId?: string | null }

export type Subscription = LedgerRecord & {
  bookId: string
  type: Exclude<EntryType, 'transfer'>
  amountCents: number
  currency: string
  tagIds: string[]
  note: string
  cadence: SubscriptionCadence
  month: number
  day: number
  fromEnd?: boolean
  hour: number
  minute: number
  times?: SubscriptionTime[]
  enabled: boolean
  startsAt: string
}

export type LedgerSnapshot = {
  book: Book
  entries: Entry[]
  tags: Tag[]
  subscriptions: Subscription[]
  redirects: Record<string, string>
  version: number
}

export const TAG_COLOR_PALETTE = [
  '#c05a3e',
  '#c2702c',
  '#9c7526',
  '#6f8140',
  '#3f7d5a',
  '#2f7f7a',
  '#3a6ea5',
  '#5560a8',
  '#8a5a9e',
  '#a8547c',
  '#b5484f',
  '#6b6f76',
] as const

export type TagFilter = {
  tagIds?: string[]
  match?: 'all' | 'any'
  requireTagIds?: string[]
  excludeTagIds?: string[]
  untagged?: boolean
}

export function matchesTagFilter(entry: Pick<Entry, 'tagIds'>, filter: TagFilter): boolean {
  const has = (id: string) => entry.tagIds.includes(id)
  if (filter.untagged && entry.tagIds.length) return false
  if (filter.excludeTagIds?.some(has)) return false
  if (filter.requireTagIds && !filter.requireTagIds.every(has)) return false
  const ids = filter.tagIds
  return !ids?.length || (filter.match === 'any' ? ids.some(has) : ids.every(has))
}

/** Expand on selection only. Users can remove a suggestion before saving. */
export function expandLinkedTags(ids: string[], tags: Tag[]): string[] {
  const byId = new Map(tags.filter((tag) => !tag.deletedAt && !tag.archived).map((tag) => [tag.id, tag]))
  const result = new Set(ids)
  for (const id of result) {
    for (const linked of byId.get(id)?.linkedTagIds ?? []) {
      if (byId.has(linked)) result.add(linked)
    }
  }
  return [...result]
}

export const LEGACY_CATEGORY_PREFIX = 'legacy-category:'

export function legacyCategoryTagId(id: string): string {
  return LEGACY_CATEGORY_PREFIX + id
}

/**
 * Preserve imported categories. An explicit tag with the deterministic ID
 * overrides its projection, even when soft-deleted.
 */
export function projectLedger(tags: Tag[], categories: LegacyCategory[], entries: LegacyEntry[]) {
  const byId = new Map<string, Tag>()
  for (const raw of tags) {
    const { kind: _kind, ...tag } = raw as Tag & { kind?: MoneyKind }
    byId.set(tag.id, tag)
  }
  const legacy = new Map(categories.map((category) => [category.id, category]))
  for (const category of categories) {
    const id = legacyCategoryTagId(category.id)
    if (byId.has(id)) continue
    const parent = category.parentId ? legacy.get(category.parentId) : null
    const { parentId: _parent, kind: _kind, ...base } = category
    const style = parent && parent.bookId === category.bookId && !parent.deletedAt ? parent : category
    byId.set(id, { ...base, id, color: style.color, icon: style.icon })
  }

  function resolveTagIds(ids: string[], bookId: string): string[] {
    const result = new Set<string>()
    for (const id of ids) {
      let tag = byId.get(id)
      let hops = 0
      while (tag?.bookId === bookId && tag.deletedAt && tag.mergedIntoId && hops++ < byId.size) {
        tag = byId.get(tag.mergedIntoId)
      }
      if (tag && !tag.deletedAt && tag.bookId === bookId) result.add(tag.id)
    }
    return [...result]
  }

  for (const tag of byId.values()) {
    if (tag.linkedTagIds) {
      tag.linkedTagIds = resolveTagIds(tag.linkedTagIds, tag.bookId).filter((id) => id !== tag.id)
    }
  }

  const projected = entries.map(({ categoryId, ...entry }) => {
    const ids = new Set(entry.tagIds ?? [])
    const category = categoryId ? legacy.get(categoryId) : undefined
    if (category && !category.deletedAt && category.bookId === entry.bookId) {
      if (category.parentId) ids.add(legacyCategoryTagId(category.parentId))
      ids.add(legacyCategoryTagId(category.id))
    }
    return { ...entry, tagIds: resolveTagIds([...ids], entry.bookId) }
  })
  return { tags: [...byId.values()], entries: inheritReturnTags(projected), resolveTagIds }
}
