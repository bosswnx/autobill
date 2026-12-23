import type {
  Book,
  Change,
  Entry,
  ReturnKind,
  Subscription,
  SubscriptionCadence,
  SubscriptionTime,
  Syncable,
  Tag,
} from '@autobill/shared'
import {
  isLinkedReturn,
  isReimbursement,
  ReturnError,
  TAG_COLOR_PALETTE,
  validateEntryChange,
} from '@autobill/shared'
import { db } from './database'
import { pendingDeletedExpense, readEntryContext, readLedger, tagBookId } from './projection'
import { deviceId, nid } from '../lib/id'
import { summarizeEntries } from '../lib/stats'
import { migrateSmartViews } from '../lib/tags'
import { nowIso } from '../lib/time'
import { requestSync } from '../sync/engine'

// Keep the row and its change in one transaction, including multi-row edits.
// Schedule sync only after commit so another tab never sees a partial merge.
async function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const result = await db.transaction(
    'rw',
    [db.books, db.tags, db.categories, db.entries, db.subscriptions, db.changes],
    operation,
  )
  requestSync()
  return result
}

type Rows = { book: Book; tag: Tag; entry: Entry; subscription: Subscription }

const tables: { [K in keyof Rows]: { put(row: Rows[K]): Promise<unknown> } } = {
  book: db.books,
  tag: db.tags,
  entry: db.entries,
  subscription: db.subscriptions,
}

async function save<K extends keyof Rows>(entity: K, payload: Rows[K]): Promise<Rows[K]> {
  await tables[entity].put(payload)
  const change: Change = {
    id: nid(),
    bookId: 'bookId' in payload ? payload.bookId : payload.id,
    entity,
    entityId: payload.id,
    rev: payload.rev,
    payload,
    deviceId: deviceId(),
    createdAt: nowIso(),
    seq: null,
  }
  await db.changes.add(change)
  return payload
}

function initial(id = nid()): Syncable {
  const now = nowIso()
  return { id, rev: 1, createdAt: now, updatedAt: now, deletedAt: null }
}

function revise<T extends Syncable>(current: T, patch: Partial<NoInfer<T>>): T {
  const now = nowIso()
  return {
    ...current,
    ...patch,
    rev: current.rev + 1,
    // Preserve LWW order if a previous device had a clock ahead of ours.
    updatedAt: current.updatedAt > now ? current.updatedAt : now,
  }
}

export function createBook(name: string, currency = 'CNY'): Promise<Book> {
  return mutate(() => save('book', { ...initial(), name, currency, openingBalanceCents: 0 }))
}

export function updateBook(
  id: string,
  patch: Partial<Pick<Book, 'name' | 'openingBalanceCents'>>,
): Promise<void> {
  return mutate(async () => {
    const current = await db.books.get(id)
    if (!current || current.deletedAt) return
    await save('book', revise(current, patch))
  })
}

export function setSavings(bookId: string, currentCents: number): Promise<void> {
  return mutate(async () => {
    const book = await db.books.get(bookId)
    if (!book || book.deletedAt) return
    const rows = await db.entries.where('bookId').equals(bookId).toArray()
    const { net } = summarizeEntries(rows.filter((entry) => !entry.deletedAt), book.currency)
    await save('book', revise(book, { openingBalanceCents: currentCents - net }))
  })
}

function validateLinks(tags: Tag[], ids: string[], current?: Tag) {
  for (const id of ids) {
    if (id === current?.id) throw new Error('a tag cannot link to itself')
    if (tags.find((tag) => tag.id === id)?.archived && !current?.linkedTagIds?.includes(id)) {
      throw new Error('tag is archived')
    }
  }
  return ids
}

export function createTag(
  bookId: string,
  name: string,
  color?: string,
  icon?: string | null,
  linkedTagIds: string[] = [],
): Promise<Tag> {
  return mutate(async () => {
    const { tags, resolveTagIds } = await readLedger(bookId, { tagsOnly: true })
    const label = name.trim()
    if (!label) throw new Error('tag name is required')
    const existing = tags.filter((tag) => tag.name.toLowerCase() === label.toLowerCase())
    if (existing.length > 1 || existing[0]?.archived) throw new Error('tag name already exists')
    if (existing.length) return existing[0]

    const used = new Set(tags.map((tag) => tag.color))
    return save('tag', {
      ...initial(),
      bookId,
      name: label,
      color: color ?? TAG_COLOR_PALETTE.find((item) => !used.has(item)) ?? TAG_COLOR_PALETTE[0],
      icon: icon ?? null,
      linkedTagIds: validateLinks(tags, resolveTagIds(linkedTagIds)),
    })
  })
}

export function updateTag(
  id: string,
  patch: Partial<Pick<Tag, 'name' | 'color' | 'icon' | 'archived' | 'linkedTagIds'>>,
): Promise<void> {
  return mutate(async () => {
    const bookId = await tagBookId(id)
    if (!bookId) return
    const { tags, resolveTagIds } = await readLedger(bookId, { tagsOnly: true })
    const current = tags.find((tag) => tag.id === id)
    if (!current) return
    const name = patch.name?.trim() ?? current.name
    if (!name) throw new Error('tag name is required')
    if (
      name !== current.name &&
      tags.some((tag) => tag.id !== id && tag.name.toLowerCase() === name.toLowerCase())
    ) {
      throw new Error('tag name already exists')
    }
    const linkedTagIds =
      patch.linkedTagIds === undefined
        ? current.linkedTagIds
        : validateLinks(tags, resolveTagIds(patch.linkedTagIds), current)
    await save('tag', revise(current, { ...patch, name, linkedTagIds }))
  })
}

export function deleteTag(id: string): Promise<void> {
  return replaceTag(id)
}

export function mergeTags(sourceId: string, targetId: string): Promise<void> {
  return replaceTag(sourceId, targetId)
}

async function replaceTag(sourceId: string, targetId?: string): Promise<void> {
  const changedBook = await mutate(async () => {
    const bookId = await tagBookId(sourceId)
    if (!bookId) return
    const { tags, entries, resolveTagIds } = await readLedger(bookId)
    const source = tags.find((tag) => tag.id === sourceId)
    if (!source) return
    const target = tags.find((tag) => tag.id === targetId)
    if (targetId !== undefined && (!target || target.archived || targetId === sourceId)) {
      throw new Error('invalid merge target')
    }

    const replace = (ids: string[]) => [
      ...new Set(ids.flatMap((id) => (id !== sourceId ? [id] : target ? [target.id] : []))),
    ]
    for (const entry of entries) {
      if (!entry.tagIds.includes(sourceId)) continue
      await save('entry', revise(entry, { tagIds: replace(entry.tagIds) }))
    }
    const subscriptions = await db.subscriptions.where('bookId').equals(bookId).toArray()
    for (const sub of subscriptions) {
      if (sub.deletedAt) continue
      const ids = resolveTagIds(sub.tagIds)
      if (ids.includes(sourceId)) await save('subscription', revise(sub, { tagIds: replace(ids) }))
    }
    for (const tag of tags) {
      if (tag.id === sourceId) continue
      const links = tag.linkedTagIds ?? []
      const inherited = tag.id === targetId ? (source.linkedTagIds ?? []) : []
      if (!links.includes(sourceId) && !inherited.length) continue
      const linkedTagIds = replace([...links, ...inherited]).filter((id) => id !== tag.id)
      await save('tag', revise(tag, { linkedTagIds }))
    }
    // A tombstone also shadows a tag projected from a legacy category.
    await save('tag', revise(source, { deletedAt: nowIso(), mergedIntoId: targetId }))
    return bookId
  })
  if (changedBook && targetId) migrateSmartViews(changedBook, sourceId, targetId)
}

export type EntryDraft = Omit<Entry, keyof Syncable> & { id?: string }
export type LinkedReturnDraft = Pick<Entry, 'amountCents' | 'note' | 'remark' | 'occurredAt'> & {
  returnKind: ReturnKind
}

// Validate against the transaction's snapshot, never the currently visible
// month or a previously opened form. The lock covers both the row and log.
function saveEntry(entries: Entry[], next: Entry): Promise<Entry> {
  validateEntryChange(entries, next)
  return save('entry', next)
}

function checkRegularDraft(draft: EntryDraft, current?: Entry) {
  // Standalone reimbursements remain editable, but new returns need a source.
  if (
    draft.originalEntryId !== undefined ||
    draft.returnKind !== undefined ||
    (current && isLinkedReturn(current)) ||
    (draft.entryKind === 'reimbursement' && (draft.type !== 'income' || !current || !isReimbursement(current)))
  ) {
    throw new ReturnError('invalid_link')
  }
}

export function createEntry(draft: EntryDraft): Promise<Entry> {
  return mutate(async () => {
    if (draft.id) {
      // Recurrences have deterministic ids. Never resurrect a deleted one.
      const existing = await db.entries.get(draft.id)
      if (existing) return existing
    }
    checkRegularDraft(draft)
    const { resolveTagIds } = await readLedger(draft.bookId, { tagsOnly: true })
    // A fresh regular entry cannot have linked returns yet.
    return saveEntry([], {
      ...draft,
      ...initial(draft.id),
      tagIds: resolveTagIds(draft.tagIds),
    })
  })
}

export function updateEntry(id: string, draft: Omit<EntryDraft, 'bookId' | 'id'>): Promise<void> {
  return mutate(async () => {
    const context = await readEntryContext(id)
    if (!context) return
    const { entry, entries, resolveTagIds } = context
    const next = revise(entry, { ...draft, tagIds: resolveTagIds(draft.tagIds) })
    checkRegularDraft(next, entry)
    await saveEntry(entries, next)
  })
}

export function deleteEntry(id: string): Promise<void> {
  return mutate(async () => {
    const context = await readEntryContext(id)
    if (context) await saveEntry(context.entries, revise(context.entry, { deletedAt: nowIso() }))
  })
}

export function restoreDeletedExpense(id: string): Promise<void> {
  return mutate(async () => {
    const pending = await pendingDeletedExpense(id)
    if (!pending) throw new ReturnError('missing_original')
    const { cloud, local } = pending
    const { entries } = await readLedger(cloud.bookId)
    // A compensating change keeps the rejected deletion and its history
    // intact. Restore the confirmed amount, date, currency and tags.
    const current = {
      ...cloud,
      rev: Math.max(local.rev, cloud.rev),
      updatedAt: local.updatedAt > cloud.updatedAt ? local.updatedAt : cloud.updatedAt,
    }
    await saveEntry(entries, revise(current, { deletedAt: null }))
  })
}

function returnFields(draft: LinkedReturnDraft) {
  return {
    returnKind: draft.returnKind,
    amountCents: draft.amountCents,
    note: draft.note.trim(),
    remark: draft.remark?.trim() ?? '',
    occurredAt: draft.occurredAt,
  }
}

export function createLinkedReturn(originalEntryId: string, draft: LinkedReturnDraft): Promise<Entry> {
  return mutate(async () => {
    const context = await readEntryContext(originalEntryId)
    if (!context) throw new ReturnError('missing_original')
    const { entries, entry: original } = context
    return saveEntry(entries, {
      ...initial(),
      ...returnFields(draft),
      originalEntryId,
      bookId: original.bookId,
      currency: original.currency,
      accountId: original.accountId,
      toAccountId: null,
      type: 'income',
      entryKind: 'reimbursement',
      tagIds: original.tagIds,
    })
  })
}

export function updateLinkedReturn(id: string, draft: LinkedReturnDraft): Promise<void> {
  return mutate(async () => {
    const context = await readEntryContext(id)
    if (!context || !isLinkedReturn(context.entry)) throw new ReturnError('invalid_link')
    // Keep the original id, currency and inherited tags. These fields cannot
    // be replaced by stale values from the editor.
    await saveEntry(context.entries, revise(context.entry, returnFields(draft)))
  })
}

export function linkExistingReturn(
  id: string,
  originalEntryId: string,
  draft: LinkedReturnDraft,
): Promise<void> {
  return mutate(async () => {
    const context = await readEntryContext(id)
    if (
      !context ||
      !isReimbursement(context.entry) ||
      context.entry.originalEntryId !== undefined ||
      context.entry.returnKind !== undefined
    ) {
      throw new ReturnError('invalid_link', id)
    }
    const { entries, entry } = context
    const original = entries.find((row) => row.id === originalEntryId)
    if (original?.type !== 'expense') throw new ReturnError('missing_original', id)
    // Preserve the old receipt's identity and currency. Validation rejects a
    // mismatched currency instead of silently treating it as a conversion.
    const next = revise(entry, { ...returnFields(draft), originalEntryId, tagIds: original.tagIds })
    await saveEntry(entries, next)
  })
}

export type SubscriptionDraft = {
  bookId: string
  type: Subscription['type']
  amountCents: number
  currency: string
  tagIds: string[]
  note: string
  times: SubscriptionTime[]
  enabled: boolean
}

function resolveCadence(value?: string): SubscriptionCadence {
  return value === 'yearly' || value === 'weekly' ? value : 'monthly'
}

function clampSlot(slot: SubscriptionDraft['times'][number], fallback?: SubscriptionCadence) {
  const cadence = resolveCadence(slot.cadence ?? fallback)
  const day =
    cadence === 'weekly'
      ? Math.min(6, Math.max(0, Math.trunc(slot.day) || 0))
      : Math.min(31, Math.max(1, Math.trunc(slot.day) || 1))
  return {
    id: slot.id || nid(),
    cadence,
    month: Math.min(12, Math.max(1, Math.trunc(slot.month) || 1)),
    day,
    fromEnd: cadence === 'monthly' && Boolean(slot.fromEnd),
    hour: Math.min(23, Math.max(0, Math.trunc(slot.hour) || 0)),
    minute: Math.min(59, Math.max(0, Math.trunc(slot.minute) || 0)),
  }
}

function clampTimes(times: SubscriptionDraft['times'], fallback?: SubscriptionCadence) {
  const slots = times.map((slot) => clampSlot(slot, fallback))
  const first =
    slots[0] ?? clampSlot({ id: '', month: 1, day: 1, fromEnd: false, hour: 0, minute: 0 }, fallback)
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

function timesFallback(current: Subscription): SubscriptionDraft['times'] {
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

export function createSubscription(draft: SubscriptionDraft): Promise<Subscription> {
  return mutate(async () => {
    const { resolveTagIds } = await readLedger(draft.bookId, { tagsOnly: true })
    const meta = initial()
    return save('subscription', {
      ...draft,
      ...meta,
      ...clampTimes(draft.times),
      tagIds: resolveTagIds(draft.tagIds),
      startsAt: meta.createdAt,
    })
  })
}

export function updateSubscription(
  id: string,
  patch: Partial<Omit<SubscriptionDraft, 'bookId'>>,
): Promise<void> {
  return mutate(async () => {
    const current = await db.subscriptions.get(id)
    if (!current || current.deletedAt) return
    const { resolveTagIds } = await readLedger(current.bookId, { tagsOnly: true })
    const times = patch.times ?? current.times
    const recurrence = clampTimes(times?.length ? times : timesFallback(current), current.cadence)
    await save(
      'subscription',
      revise(current, {
        ...patch,
        ...recurrence,
        tagIds: resolveTagIds(patch.tagIds ?? current.tagIds),
        startsAt: patch.enabled && !current.enabled ? nowIso() : current.startsAt,
      }),
    )
  })
}

export function deleteSubscription(id: string): Promise<void> {
  return mutate(async () => {
    const current = await db.subscriptions.get(id)
    if (!current || current.deletedAt) return
    await save('subscription', revise(current, { deletedAt: nowIso() }))
  })
}
