import { randomUUID } from 'node:crypto'
import type {
  Book,
  Change,
  EntityType,
  Entry,
  EntryType,
  LegacyCategory,
  LegacyEntry,
  Subscription,
  SubscriptionCadence,
  SubscriptionTime,
  Syncable,
  Tag,
  TagFilter,
} from '@autobill/shared'
import {
  entriesForStats,
  expandLinkedTags,
  indexReturns,
  isLinkedReturn,
  isReimbursement,
  projectLedger,
  returnTotals,
  TAG_COLOR_PALETTE,
  validateEntryChange,
} from '@autobill/shared'
import { applyEntity, cloudBookId, getEntityRow, insertChange, listEntityRows, withTxn } from '../db.ts'
import { dateBounds, isoFrom } from './dates.ts'
export { isoFrom } from './dates.ts'
import { nextOccurrenceOf, resolveCadence } from './schedule.ts'
import {
  buildPeriodStats,
  inMonth,
  matchesLedgerFilter,
  monthKey,
  savingsCents,
  yearKey,
  type LedgerFilter,
  type PeriodStats,
  type StatsMode,
} from './stats.ts'

export type Agent = {
  spaceId: string
  deviceKey: string
  credentialKey?: string
}

const DEFAULT_BOOK_NAME = '日常'

type EntryDetails = Entry & {
  amountYuan: number
  tagNames: string[]
}

type ReturnBalance = { returnedCents: number; remainingCents: number }

export type EntryView = EntryDetails &
  Partial<ReturnBalance> & {
    returns?: EntryDetails[]
    originalEntry?: EntryDetails & ReturnBalance
  }

export type TagView = Tag & { entryCount: number }

export type SubscriptionView = Subscription & {
  amountYuan: number
  tagNames: string[]
  nextRunAt: string | null
}

export type LedgerInfo = ReturnType<typeof ledgerInfo>

export function nowIso(): string {
  return new Date().toISOString()
}

/* ------------------------------------------------------------------ */
/* reads                                                              */
/* ------------------------------------------------------------------ */

function payloads<T>(spaceId: string, entity: EntityType): T[] {
  return listEntityRows(spaceId, entity).map((row) => JSON.parse(row.payload) as T)
}

function alive<T extends { deletedAt: string | null }>(rows: T[]): T[] {
  return rows.filter((row) => !row.deletedAt)
}

export function getBook(agent: Agent): Book | undefined {
  // Prefer the book the sync server itself calls canonical, so MCP writes land
  // in the same book a device merges to.
  const canonical = cloudBookId(agent.spaceId)
  if (canonical) {
    const row = getEntityRow(canonical)
    if (row) {
      const book = JSON.parse(row.payload) as Book
      if (!book.deletedAt) return book
    }
  }
  return alive(payloads<Book>(agent.spaceId, 'book')).sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  )[0]
}

export function ensureBook(agent: Agent): Book {
  const book = getBook(agent)
  if (book) return book
  const now = nowIso()
  const created: Book = {
    id: randomUUID(),
    name: DEFAULT_BOOK_NAME,
    currency: 'CNY',
    openingBalanceCents: 0,
    rev: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
  return write(agent, 'book', created, created.id)
}

// Read old and new snapshots through the same projection as the Web client.
// Keep tombstones until after projection so deleted legacy tags stay deleted.
export function ledger(
  agent: Agent,
  bookId = getBook(agent)?.id ?? '',
  rows = payloads<LegacyEntry>(agent.spaceId, 'entry'),
) {
  const bookEntries = rows.filter((entry) => entry.bookId === bookId)
  if (bookEntries.some((entry) => !entry.currency)) {
    const currency = getBook(agent)?.currency ?? 'CNY'
    for (const entry of bookEntries) entry.currency ||= currency
  }
  const { tags, entries, resolveTagIds } = projectLedger(
    payloads<Tag>(agent.spaceId, 'tag').filter((tag) => tag.bookId === bookId),
    payloads<LegacyCategory>(agent.spaceId, 'category').filter((row) => row.bookId === bookId),
    bookEntries,
  )
  return { bookId, tags: alive(tags), entries: alive(entries), resolveTagIds }
}

type LedgerSnapshot = ReturnType<typeof ledger>

// Creating a single entry or editing a subscription only needs tag metadata.
function tagSnapshot(agent: Agent, bookId = getBook(agent)?.id ?? ''): LedgerSnapshot {
  return ledger(agent, bookId, [])
}

function subscriptions(agent: Agent, { bookId, resolveTagIds }: LedgerSnapshot): Subscription[] {
  return alive(payloads<Subscription>(agent.spaceId, 'subscription'))
    .filter((sub) => sub.bookId === bookId)
    .map((sub) => ({ ...sub, tagIds: resolveTagIds(sub.tagIds ?? [], bookId) }))
}

function tagUsage(entries: Entry[]): Map<string, number> {
  const usage = new Map<string, number>()
  for (const entry of entries) {
    for (const tagId of entry.tagIds) usage.set(tagId, (usage.get(tagId) ?? 0) + 1)
  }
  return usage
}

export function listTags(agent: Agent, query = '', includeArchived = false): TagView[] {
  const { tags, entries } = ledger(agent)
  const usage = tagUsage(entries)
  const needle = query.trim().toLowerCase()
  return tags
    .filter((tag) => (includeArchived || !tag.archived) && tag.name.toLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((tag) => tagView(tag, usage))
}

function tagView(tag: Tag, usage: Map<string, number>): TagView {
  return { ...tag, entryCount: usage.get(tag.id) ?? 0 }
}

// Resolve links against the entire book before filtering or paging. Never
// recursively include a parent inside its own returned payments.
function entryPresenter(entries: Entry[], tags: Tag[]) {
  const names = new Map(tags.map((tag) => [tag.id, tag.name]))
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const payments = indexReturns(entries)
  const details = (entry: Entry): EntryDetails => ({
    ...entry,
    amountYuan: entry.amountCents / 100,
    tagNames: entry.tagIds.map((id) => names.get(id) ?? id),
  })
  function purchase(entry: Entry) {
    return { ...details(entry), ...returnTotals(entry, payments.get(entry.id) ?? []) }
  }
  return (entry: Entry): EntryView => {
    if (entry.type === 'expense') {
      const returns = [...(payments.get(entry.id) ?? [])]
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
        .map(details)
      return { ...purchase(entry), returns }
    }
    const original = isLinkedReturn(entry) ? byId.get(entry.originalEntryId) : undefined
    return original?.type === 'expense'
      ? { ...details(entry), originalEntry: purchase(original) }
      : details(entry)
  }
}

export function subscriptionView(sub: Subscription, tags: Tag[], now = new Date()): SubscriptionView {
  const names = new Map(tags.map((tag) => [tag.id, tag.name]))
  const startsAt = new Date(sub.startsAt || sub.createdAt)
  return {
    ...sub,
    amountYuan: sub.amountCents / 100,
    tagNames: sub.tagIds.map((id) => names.get(id) ?? id),
    nextRunAt: sub.enabled ? nextOccurrenceOf(sub, startsAt, now).toISOString() : null,
  }
}

function sameCurrency(entry: Entry, book: Pick<Book, 'currency'>) {
  return !entry.currency || entry.currency.toUpperCase() === book.currency.toUpperCase()
}

export function ledgerInfo(agent: Agent) {
  const book = getBook(agent)
  if (!book)
    return {
      book: null,
      currency: 'CNY',
      openingBalanceCents: 0,
      openingBalanceYuan: 0,
      savingsCents: 0,
      savingsYuan: 0,
      excludedCurrencyCount: 0,
      counts: { entries: 0, tags: 0, subscriptions: 0 },
      serverTime: nowIso(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
  const snapshot = ledger(agent, book.id)
  const { tags, entries } = snapshot
  const local = entries.filter((entry) => sameCurrency(entry, book))
  const savings = savingsCents(book.openingBalanceCents ?? 0, local)
  return {
    book: { ...book, openingBalanceYuan: (book.openingBalanceCents ?? 0) / 100 },
    currency: book.currency,
    openingBalanceCents: book.openingBalanceCents ?? 0,
    excludedCurrencyCount: entries.length - local.length,
    savingsCents: savings,
    savingsYuan: savings / 100,
    counts: {
      entries: entries.length,
      tags: tags.length,
      subscriptions: subscriptions(agent, snapshot).length,
    },
    serverTime: nowIso(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}

export type EntryFilter = LedgerFilter & {
  month?: string
  from?: string
  to?: string
  type?: EntryType
  limit?: number
  offset?: number
}

export function validateFilter(filter: TagFilter, tags: Tag[]): void {
  const known = new Set(tags.map((tag) => tag.id))
  const included = [...(filter.tagIds ?? []), ...(filter.requireTagIds ?? [])]
  for (const id of [...included, ...(filter.excludeTagIds ?? [])]) {
    if (!known.has(id)) throw new Error(`tag not found: ${id}`)
  }
  if (filter.untagged && included.length) {
    throw new Error('untagged cannot be combined with required tags')
  }
}

export function listEntries(agent: Agent, filter: EntryFilter): EntryView[] {
  const { tags, entries } = ledger(agent)
  validateFilter(filter, tags)
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500)
  const offset = Math.max(filter.offset ?? 0, 0)
  if (filter.month !== undefined && !isValidPeriod('month', filter.month)) throw new Error('invalid month')
  const { start, until } = dateBounds(filter.from, filter.to)

  const present = entryPresenter(entries, tags)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  return entriesForStats(entries, filter.basis ?? 'cash')
    .filter((entry) => {
      if (filter.month && !inMonth(entry.occurredAt, filter.month)) return false
      if (filter.type && entry.type !== filter.type) return false
      if (!matchesLedgerFilter(entry, filter, byId)) return false
      const at = new Date(entry.occurredAt).getTime()
      return at >= start && at < until
    })
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
    .slice(offset, offset + limit)
    .map((entry) => present(byId.get(entry.id)!))
}

export function getEntry(agent: Agent, id: string): EntryView {
  const { tags, entries } = ledger(agent)
  const entry = entries.find((row) => row.id === id)
  if (!entry) throw new Error(`entry not found: ${id}`)
  return entryPresenter(entries, tags)(entry)
}

function getTag(tags: Tag[], id: string): Tag {
  const tag = tags.find((row) => row.id === id)
  if (!tag) throw new Error(`tag not found: ${id}`)
  return tag
}

function getSubscription(agent: Agent, id: string, snapshot: LedgerSnapshot): Subscription {
  const sub = subscriptions(agent, snapshot).find((row) => row.id === id)
  if (!sub) throw new Error(`subscription not found: ${id}`)
  return sub
}

export function listSubscriptions(agent: Agent, includeDisabled = true): SubscriptionView[] {
  const snapshot = tagSnapshot(agent)
  const now = new Date()
  return subscriptions(agent, snapshot)
    .filter((sub) => includeDisabled || sub.enabled)
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
      return a.createdAt.localeCompare(b.createdAt)
    })
    .map((sub) => subscriptionView(sub, snapshot.tags, now))
}

export function stats(agent: Agent, mode: StatsMode, period: string, filter: LedgerFilter = {}) {
  const book = getBook(agent) ?? { id: '', currency: 'CNY', openingBalanceCents: 0 }
  const { entries, tags } = ledger(agent, book.id)
  validateFilter(filter, tags)
  const local = entries.filter((entry) => sameCurrency(entry, book))
  const result: PeriodStats = buildPeriodStats(
    mode,
    period,
    local,
    tags,
    book.openingBalanceCents ?? 0,
    filter,
  )
  return {
    ...result,
    basis: filter.basis ?? 'purchase',
    mode,
    period,
    currency: book.currency,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    excludedCurrencyCount: entries.length - local.length,
    savingsCents: savingsCents(book.openingBalanceCents ?? 0, local),
  }
}

export function defaultPeriod(mode: Exclude<StatsMode, 'range'>): string {
  return mode === 'month' ? monthKey() : yearKey()
}

export function isValidPeriod(mode: Exclude<StatsMode, 'range'>, period: string): boolean {
  return mode === 'month' ? /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period) : /^[1-9]\d{3}$/.test(period)
}

/* ------------------------------------------------------------------ */
/* writes                                                             */
/* ------------------------------------------------------------------ */

function write<T extends Syncable>(agent: Agent, entity: EntityType, body: T, bookId: string): T {
  const current = getEntityRow(body.id)
  const now = nowIso()
  if (current && (current.space_id !== agent.spaceId || current.entity !== entity)) {
    throw new Error('conflicting entity id')
  }
  const rev = Math.max(current?.rev ?? 0, body.rev) + 1
  // Never move updatedAt backwards: a device clock ahead of the server must not
  // make this write lose the last-write-wins comparison on every device.
  const latest = current?.updated_at ?? body.updatedAt
  const updatedAt = latest > now ? latest : now
  const payload = { ...body, rev, updatedAt } as T
  const change: Change = {
    id: randomUUID(),
    bookId,
    entity,
    entityId: body.id,
    rev,
    payload,
    deviceId: agent.deviceKey,
    createdAt: now,
  }
  withTxn(() => {
    insertChange(agent.spaceId, change)
    applyEntity(agent.spaceId, change)
  })
  const stored = getEntityRow(body.id)
  return stored ? (JSON.parse(stored.payload) as T) : payload
}

type TagPatch = {
  name?: string
  color?: string
  icon?: string | null
  linkedTagIds?: string[]
  archived?: boolean
}

function checkedLinks(tags: Tag[], links: string[], current?: Tag): string[] {
  const ids = [...new Set(links)]
  for (const id of ids) {
    if (id === current?.id) throw new Error('a tag cannot link to itself')
    if (getTag(tags, id).archived && !current?.linkedTagIds?.includes(id)) {
      throw new Error(`tag "${id}" is archived`)
    }
  }
  return ids
}

function namedTag(tags: Tag[], name: string): Tag | undefined {
  const matches = tags.filter((tag) => tag.name.toLowerCase() === name.toLowerCase())
  if (matches.length > 1) throw new Error(`ambiguous tag "${name}". Use ids from list_tags.`)
  return matches[0]
}

export function createTag(agent: Agent, input: Omit<TagPatch, 'archived'> & { name: string }): TagView {
  const book = ensureBook(agent)
  const name = input.name.trim()
  if (!name) throw new Error('tag name is required')
  const { tags, entries } = ledger(agent, book.id)
  const existing = namedTag(tags, name)
  if (existing?.archived) throw new Error(`tag "${name}" is archived. Restore it with update_tag.`)
  if (existing) return tagView(existing, tagUsage(entries))

  const used = new Set(tags.map((tag) => tag.color))
  const color =
    input.color?.trim() || TAG_COLOR_PALETTE.find((item) => !used.has(item)) || TAG_COLOR_PALETTE[0]
  const now = nowIso()
  const tag: Tag = {
    id: randomUUID(),
    bookId: book.id,
    name,
    color,
    icon: input.icon ?? null,
    linkedTagIds: checkedLinks(tags, input.linkedTagIds ?? []),
    rev: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
  return tagView(write(agent, 'tag', tag, book.id), tagUsage(entries))
}

export function updateTag(agent: Agent, id: string, patch: TagPatch): TagView {
  const { tags, entries } = ledger(agent)
  const current = getTag(tags, id)
  const name = patch.name === undefined ? current.name : patch.name.trim()
  if (!name) throw new Error('tag name is required')
  if (
    name !== current.name &&
    tags.some((tag) => tag.id !== id && tag.name.toLowerCase() === name.toLowerCase())
  ) {
    throw new Error('tag name already exists. Use merge_tag to combine tags.')
  }
  const next: Tag = {
    ...current,
    name,
    color: patch.color?.trim() || current.color,
    icon: patch.icon === undefined ? current.icon : patch.icon,
    archived: patch.archived ?? current.archived,
    linkedTagIds:
      patch.linkedTagIds === undefined
        ? current.linkedTagIds
        : checkedLinks(tags, patch.linkedTagIds, current),
  }
  return tagView(write(agent, 'tag', next, current.bookId), tagUsage(entries))
}

// Each affected row gets its own change in one transaction, including when
// the source exists only as a projected legacy tag.
function replaceTag(agent: Agent, sourceId: string, targetId?: string) {
  return withTxn(() => {
    const snapshot = ledger(agent)
    const { tags, entries } = snapshot
    const source = getTag(tags, sourceId)
    const target = targetId === undefined ? undefined : getTag(tags, targetId)
    if (target?.id === sourceId) throw new Error('source and target must be distinct')
    if (target?.archived) throw new Error('restore the target tag before merging')
    const live = new Set(tags.map((tag) => tag.id))
    const replace = (ids: string[]) => [
      ...new Set(ids.flatMap((id) => (id !== sourceId ? [id] : target ? [target.id] : []))),
    ]

    let entryCount = 0
    let subscriptionCount = 0
    for (const entry of entries) {
      if (!entry.tagIds.includes(sourceId)) continue
      write(agent, 'entry', { ...entry, tagIds: replace(entry.tagIds) }, source.bookId)
      entryCount++
    }
    for (const sub of subscriptions(agent, snapshot)) {
      if (!sub.tagIds.includes(sourceId)) continue
      write(agent, 'subscription', { ...sub, tagIds: replace(sub.tagIds) }, source.bookId)
      subscriptionCount++
    }
    for (const tag of tags) {
      if (tag.id === sourceId) continue
      const links = tag.linkedTagIds ?? []
      const inherited = tag.id === target?.id ? (source.linkedTagIds ?? []) : []
      if (!links.includes(sourceId) && !inherited.length) continue
      const linkedTagIds = replace([...links, ...inherited]).filter((id) => id !== tag.id && live.has(id))
      write(agent, 'tag', { ...tag, linkedTagIds }, source.bookId)
    }
    write(agent, 'tag', { ...source, deletedAt: nowIso(), mergedIntoId: targetId }, source.bookId)
    return { deletedTagId: sourceId, targetId, entryCount, subscriptionCount }
  })
}

export function mergeTag(agent: Agent, sourceId: string, targetId: string) {
  return replaceTag(agent, sourceId, targetId)
}

export function deleteTag(agent: Agent, id: string) {
  return replaceTag(agent, id)
}

export type EntryInput = {
  type?: EntryType
  entryKind?: Entry['entryKind']
  returnKind?: Entry['returnKind']
  originalEntryId?: string
  amountCents?: number
  amountYuan?: number | string
  currency?: string
  tagIds?: string[]
  tagNames?: string[]
  applyLinkedTags?: boolean
  note?: string
  remark?: string
  occurredAt?: string
}

function bookCurrency(book: Book, value?: string) {
  if (value !== undefined && value.trim().toUpperCase() !== book.currency.toUpperCase()) {
    throw new Error(
      'currency must equal ' + book.currency + '. Ask for the actual amount in the book currency.',
    )
  }
  return book.currency
}

function entryKind(type: EntryType, kind: Entry['entryKind']) {
  if (kind === 'reimbursement' && type !== 'income') throw new Error('reimbursement requires type income')
  return kind ?? 'regular'
}

function checkedEntry(entries: Entry[], next: Entry, input: EntryInput, current?: Entry): Entry {
  if (isReimbursement(next) && !isLinkedReturn(next)) {
    // Old standalone reimbursements stay readable and editable. New links
    // must be complete, even for a human-approved change to an older entry.
    if (!current || !isReimbursement(current) || isLinkedReturn(current)) {
      throw new Error('Supply both originalEntryId and returnKind for a return.')
    }
  }
  validateEntryChange(entries, next)
  if (!isLinkedReturn(next)) return next
  if (input.tagIds !== undefined || input.tagNames !== undefined) {
    throw new Error('Returns inherit the original expense tags. Change tags on the original expense.')
  }
  const original = entries.find((entry) => entry.id === next.originalEntryId)
  if (!original) throw new Error('Original expense not found.')
  // Archived tags may still be attached to a purchase. Preserve its exact
  // selection without applying any newer tag links or capture suggestions.
  return { ...next, tagIds: original.tagIds, accountId: original.accountId }
}

export function createEntry(agent: Agent, input: EntryInput): EntryView {
  const book = ensureBook(agent)
  const type = entryType(input.type)
  const amountCents = amountCentsFrom(input, 'amount')
  const { tags, entries } = input.originalEntryId ? ledger(agent, book.id) : tagSnapshot(agent, book.id)
  const tagIds = resolveTags(tags, input)
  const now = nowIso()
  const entry: Entry = {
    id: randomUUID(),
    bookId: book.id,
    type,
    entryKind: entryKind(type, input.entryKind),
    originalEntryId: input.originalEntryId,
    returnKind: input.returnKind,
    amountCents,
    currency: bookCurrency(book, input.currency),
    accountId: '',
    toAccountId: null,
    tagIds,
    note: (input.note ?? '').trim(),
    remark: (input.remark ?? '').trim(),
    occurredAt: isoFrom(input.occurredAt),
    rev: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
  const saved = write(agent, 'entry', checkedEntry(entries, entry, input), book.id)
  return entryPresenter([...entries, saved], tags)(saved)
}

export function updateEntry(agent: Agent, id: string, patch: EntryInput): EntryView {
  const book = ensureBook(agent)
  const { tags, entries } = ledger(agent, book.id)
  const current = entries.find((entry) => entry.id === id)
  if (!current) throw new Error(`entry not found: ${id}`)
  const type = patch.type === undefined ? current.type : entryType(patch.type)
  const tagIds =
    patch.tagIds !== undefined || patch.tagNames !== undefined
      ? resolveTags(tags, patch, current.tagIds)
      : current.tagIds
  const next: Entry = {
    ...current,
    type,
    entryKind: entryKind(type, patch.entryKind ?? (type === current.type ? current.entryKind : 'regular')),
    originalEntryId: patch.originalEntryId ?? current.originalEntryId,
    returnKind: patch.returnKind ?? current.returnKind,
    amountCents:
      patch.amountCents === undefined && patch.amountYuan === undefined
        ? current.amountCents
        : amountCentsFrom(patch, 'amount'),
    currency: bookCurrency(book, patch.currency ?? current.currency),
    tagIds,
    note: patch.note === undefined ? current.note : patch.note.trim(),
    remark: patch.remark === undefined ? (current.remark ?? '') : patch.remark.trim(),
    occurredAt: patch.occurredAt === undefined ? current.occurredAt : isoFrom(patch.occurredAt),
  }
  write(agent, 'entry', checkedEntry(entries, next, patch, current), book.id)
  return getEntry(agent, id)
}

export function deleteEntry(agent: Agent, id: string): { deletedEntryId: string } {
  const book = ensureBook(agent)
  const { entries } = ledger(agent, book.id)
  const current = entries.find((entry) => entry.id === id)
  if (!current) throw new Error(`entry not found: ${id}`)
  const next = { ...current, deletedAt: nowIso() }
  validateEntryChange(entries, next)
  const deleted = write(agent, 'entry', next, book.id)
  return { deletedEntryId: deleted.id }
}

export function setSavings(agent: Agent, cents: number): Book & { openingBalanceYuan: number } {
  const book = ensureBook(agent)
  const { entries } = ledger(agent, book.id)
  const net = savingsCents(
    0,
    entries.filter((entry) => sameCurrency(entry, book)),
  )
  const next: Book = { ...book, openingBalanceCents: cents - net }
  const saved = write(agent, 'book', next, book.id)
  return { ...saved, openingBalanceYuan: saved.openingBalanceCents / 100 }
}

export type SubscriptionTimeInput = {
  id?: string
  cadence?: SubscriptionCadence
  month?: number
  day?: number
  fromEnd?: boolean
  hour?: number
  minute?: number
}

export type SubscriptionInput = {
  type?: 'expense' | 'income'
  amountCents?: number
  amountYuan?: number | string
  currency?: string
  tagIds?: string[]
  tagNames?: string[]
  applyLinkedTags?: boolean
  note?: string
  times?: SubscriptionTimeInput[]
  enabled?: boolean
}

export function createSubscription(agent: Agent, input: SubscriptionInput): SubscriptionView {
  const book = ensureBook(agent)
  const type = input.type === 'income' ? 'income' : 'expense'
  if (!input.times || input.times.length === 0) {
    throw new Error('at least one time is required')
  }
  const { tags } = tagSnapshot(agent, book.id)
  const recurrence = clampTimes(input.times)
  const now = nowIso()
  const subscription: Subscription = {
    id: randomUUID(),
    bookId: book.id,
    type,
    amountCents: amountCentsFrom(input, 'amount'),
    currency: bookCurrency(book, input.currency),
    tagIds: resolveTags(tags, input),
    note: (input.note ?? '').trim(),
    ...recurrence,
    enabled: input.enabled ?? true,
    startsAt: now,
    rev: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
  return subscriptionView(write(agent, 'subscription', subscription, book.id), tags)
}

export function updateSubscription(agent: Agent, id: string, patch: SubscriptionInput): SubscriptionView {
  const book = ensureBook(agent)
  const snapshot = tagSnapshot(agent, book.id)
  const { tags } = snapshot
  const current = getSubscription(agent, id, snapshot)
  const type = patch.type ?? current.type
  const mergedTimes = patch.times ?? current.times
  const recurrence = clampTimes(mergedTimes?.length ? mergedTimes : timesFallback(current), current.cadence)
  const enabled = patch.enabled ?? current.enabled
  const next: Subscription = {
    ...current,
    type,
    amountCents:
      patch.amountCents === undefined && patch.amountYuan === undefined
        ? current.amountCents
        : amountCentsFrom(patch, 'amount'),
    currency: bookCurrency(book, patch.currency ?? current.currency),
    tagIds:
      patch.tagIds !== undefined || patch.tagNames !== undefined
        ? resolveTags(tags, patch, current.tagIds)
        : current.tagIds,
    note: patch.note === undefined ? current.note : patch.note.trim(),
    ...recurrence,
    enabled,
    startsAt: enabled && !current.enabled ? nowIso() : current.startsAt,
  }
  return subscriptionView(write(agent, 'subscription', next, book.id), tags)
}

export function deleteSubscription(agent: Agent, id: string): { deletedSubscriptionId: string } {
  const current = getSubscription(agent, id, tagSnapshot(agent))
  const deleted = write(agent, 'subscription', { ...current, deletedAt: nowIso() }, current.bookId)
  return { deletedSubscriptionId: deleted.id }
}

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */

export function amountCentsFrom(
  input: { amountCents?: number; amountYuan?: number | string },
  label: string,
): number {
  return centsFrom(input, label, false)
}

export function signedCentsFrom(input: { savingsCents?: number; savingsYuan?: number | string }): number {
  return centsFrom(input, 'savings', true)
}

function centsFrom(
  input: Record<string, number | string | undefined>,
  label: string,
  allowNegative: boolean,
): number {
  const centsKey = label === 'savings' ? 'savingsCents' : 'amountCents'
  const yuanKey = label === 'savings' ? 'savingsYuan' : 'amountYuan'
  const raw = input
  const hasCents = raw[centsKey] !== undefined && raw[centsKey] !== null
  const hasYuan = raw[yuanKey] !== undefined && raw[yuanKey] !== null && raw[yuanKey] !== ''
  if (hasCents === hasYuan) {
    throw new Error(`provide exactly one of ${centsKey} or ${yuanKey}`)
  }
  const value = hasCents ? Number(raw[centsKey]) : Number(raw[yuanKey]) * 100
  if (!Number.isFinite(value)) throw new Error(`${label} is not a number`)
  const cents = Math.round(value)
  if (!Number.isSafeInteger(cents) || (hasCents ? value !== cents : Number(raw[yuanKey]) !== cents / 100)) {
    throw new Error('amount must be exact to one cent')
  }
  if (!allowNegative && cents < 0) throw new Error(`${label} must not be negative`)
  return cents
}

function entryType(value?: EntryType): 'expense' | 'income' {
  if (value === 'transfer') throw new Error('transfer entries are not supported')
  return value === 'income' ? 'income' : 'expense'
}

function resolveTags(
  tags: Tag[],
  selector: { tagIds?: string[]; tagNames?: string[]; applyLinkedTags?: boolean },
  current: string[] = [],
): string[] {
  const ids = new Set<string>()
  function add(tag: Tag) {
    if (tag.archived && !current.includes(tag.id)) {
      throw new Error(`tag "${tag.name}" is archived. Restore it with update_tag.`)
    }
    ids.add(tag.id)
  }
  for (const id of selector.tagIds ?? []) add(getTag(tags, id))
  for (const raw of selector.tagNames ?? []) {
    const name = raw.trim()
    const found = namedTag(tags, name)
    if (!found) throw new Error(`tag "${name}" does not exist. Create it first with create_tag.`)
    add(found)
  }
  // Match Web selection behavior. Editing another field must not restore a
  // suggestion the user previously removed from an existing selection.
  if (selector.applyLinkedTags !== false) {
    const added = [...ids].filter((id) => !current.includes(id))
    for (const linked of expandLinkedTags(added, tags)) ids.add(linked)
  }
  return [...ids]
}

function clampSlot(
  slot: SubscriptionTimeInput,
  fallback?: SubscriptionCadence,
): SubscriptionTime & { cadence: SubscriptionCadence } {
  const cadence = resolveCadence(slot.cadence ?? fallback)
  const day =
    cadence === 'weekly'
      ? Math.min(6, Math.max(0, Math.trunc(slot.day ?? 0)))
      : Math.min(31, Math.max(1, Math.trunc(slot.day ?? 1)))
  return {
    id: slot.id || randomUUID(),
    cadence,
    month: Math.min(12, Math.max(1, Math.trunc(slot.month ?? 1))),
    day,
    fromEnd: cadence === 'monthly' && Boolean(slot.fromEnd),
    hour: Math.min(23, Math.max(0, Math.trunc(slot.hour ?? 0))),
    minute: Math.min(59, Math.max(0, Math.trunc(slot.minute ?? 0))),
  }
}

function clampTimes(times: SubscriptionTimeInput[], fallback?: SubscriptionCadence) {
  const slots = times.map((slot) => clampSlot(slot, fallback))
  const first = slots[0] ?? clampSlot({}, fallback)
  return {
    cadence: first.cadence,
    times: slots,
    month: first.month,
    day: first.day,
    fromEnd: first.fromEnd,
    hour: first.hour,
    minute: first.minute,
  }
}

function timesFallback(current: Subscription): SubscriptionTimeInput[] {
  return [
    {
      id: 'legacy',
      cadence: current.cadence,
      month: current.month,
      day: current.day,
      fromEnd: Boolean(current.fromEnd),
      hour: current.hour,
      minute: current.minute,
    },
  ]
}
