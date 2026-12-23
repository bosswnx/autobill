import type { Entry, ReturnKind, Subscription, SubscriptionTime, LedgerRecord, Tag } from '@autobill/shared'
import { getSession, mutate } from './api'
import { migrateSmartViews } from './lib/tags'

export function setSavings(cents: number) {
  return mutate('setSavings', { cents })
}

export function createTag(name: string, color?: string, icon: string | null = null, linkedTagIds: string[] = []) {
  return mutate<Tag>('createTag', { name, color, icon, linkedTagIds })
}

export function updateTag(
  id: string,
  input: Partial<Pick<Tag, 'name' | 'color' | 'icon' | 'archived' | 'linkedTagIds'>>,
) {
  return mutate('updateTag', input, id)
}

export function deleteTag(id: string) {
  return mutate('deleteTag', undefined, id)
}

export async function mergeTags(id: string, targetId: string) {
  await mutate('mergeTags', { targetId }, id)
  const book = getSession().ledger?.book
  if (book) migrateSmartViews(book.id, id, targetId)
}

type EntryDraft = Omit<Entry, keyof LedgerRecord | 'bookId' | 'returnKind' | 'originalEntryId'>
type ReturnDraft = Pick<Entry, 'amountCents' | 'note' | 'remark' | 'occurredAt'> & { returnKind: ReturnKind }

export function createEntry(input: EntryDraft) {
  return mutate<Entry>('createEntry', input)
}

export function updateEntry(id: string, input: EntryDraft) {
  return mutate('updateEntry', input, id)
}

export function deleteEntry(id: string) {
  return mutate('deleteEntry', undefined, id)
}

export function createLinkedReturn(originalId: string, input: ReturnDraft) {
  return mutate<Entry>('createLinkedReturn', input, originalId)
}

export function updateLinkedReturn(id: string, input: ReturnDraft) {
  return mutate('updateLinkedReturn', input, id)
}

export function linkExistingReturn(id: string, originalEntryId: string, input: ReturnDraft) {
  return mutate('linkExistingReturn', { ...input, originalEntryId }, id)
}

type SubscriptionDraft = Pick<Subscription, 'type' | 'amountCents' | 'currency' | 'tagIds' | 'note' | 'enabled'> & {
  times: SubscriptionTime[]
}

export function createSubscription(input: SubscriptionDraft) {
  return mutate<Subscription>('createSubscription', input)
}

export function updateSubscription(id: string, input: SubscriptionDraft) {
  return mutate('updateSubscription', input, id)
}

export function deleteSubscription(id: string) {
  return mutate('deleteSubscription', undefined, id)
}
