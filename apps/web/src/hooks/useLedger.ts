import type { Book, Entry, Subscription, Tag } from '@autobill/shared'
import { useMemo } from 'react'
import { useSession } from '../api'
import { summarizeEntries } from '../lib/stats'

const emptyEntries: Entry[] = []

export function useBook() {
  return useSession().ledger?.book
}

function savingsInfo(book: Book, rows: Entry[]) {
  const { net, excludedCurrencyCount } = summarizeEntries(rows, book.currency)
  return { savings: (book.openingBalanceCents ?? 0) + net, excludedCurrencyCount }
}

export function useSavings(book: Book | undefined, entries: Entry[]): number {
  return useMemo(() => (book ? savingsInfo(book, entries).savings : 0), [book, entries])
}

export function useSavingsInfo(book: Book | undefined) {
  const entries = useBookEntries()
  return useMemo(
    () => (book ? savingsInfo(book, entries) : { savings: 0, excludedCurrencyCount: 0 }),
    [book, entries],
  )
}

export function useTags(): Tag[] {
  const tags = useSession().ledger?.tags
  return useMemo(() => [...(tags ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'zh')), [tags])
}

export function useBookSnapshot() {
  return useSession().ledger
}

export function useBookEntries() {
  return useSession().ledger?.entries ?? emptyEntries
}

export function useTagRedirects() {
  return useSession().ledger?.redirects ?? {}
}

export function useTagUsage(entries: Entry[]): Record<string, number> {
  return useMemo(() => {
    const usage: Record<string, number> = {}
    for (const entry of entries) {
      for (const tagId of entry.tagIds) usage[tagId] = (usage[tagId] ?? 0) + 1
    }
    return usage
  }, [entries])
}

export function useSubscriptions(): Subscription[] {
  const subs = useSession().ledger?.subscriptions
  return useMemo(() => [...(subs ?? [])].sort((a, b) =>
    a.enabled === b.enabled ? a.createdAt.localeCompare(b.createdAt) : a.enabled ? -1 : 1,
  ), [subs])
}
