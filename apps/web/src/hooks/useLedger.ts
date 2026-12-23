import type { Book, Entry, Subscription, Tag } from '@autobill/shared'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/database'
import { readEntry, readLedger, readTagRedirects, readTags } from '../db/projection'
import { summarizeEntries } from '../lib/stats'
import { inMonth } from '../lib/time'

function alive<T extends { deletedAt: string | null }>(rows: T[] | undefined): T[] {
  return (rows ?? []).filter((row) => !row.deletedAt)
}

export function useBook(): Book | undefined {
  return useLiveQuery(async () => {
    const books = await db.books.toArray()
    return books.find((book) => !book.deletedAt)
  })
}

export function useSavings(book: Book | undefined): number {
  return useSavingsInfo(book).savings
}

export function useSavingsInfo(book: Book | undefined) {
  return (
    useLiveQuery(async () => {
      if (!book) return { savings: 0, excludedCurrencyCount: 0 }
      const rows = alive(await db.entries.where('bookId').equals(book.id).toArray())
      const { net, excludedCurrencyCount } = summarizeEntries(rows, book.currency)
      return { savings: (book.openingBalanceCents ?? 0) + net, excludedCurrencyCount }
    }, [book?.id, book?.currency, book?.openingBalanceCents]) ?? { savings: 0, excludedCurrencyCount: 0 }
  )
}

export function useTags(bookId: string | undefined): Tag[] {
  return (
    useLiveQuery(async () => {
      if (!bookId) return []
      return (await readTags(bookId)).sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    }, [bookId]) ?? []
  )
}

export function useBookEntries(bookId: string | undefined): Entry[] {
  return (
    useLiveQuery(async () => {
      if (!bookId) return []
      return (await readLedger(bookId)).entries
    }, [bookId]) ?? []
  )
}

export function useEntries(bookId: string | undefined, month: string): Entry[] {
  return (
    useLiveQuery(async () => {
      if (!bookId) return []
      const rows = (await db.entries.where('bookId').equals(bookId).toArray()).filter(
        (entry) => !entry.deletedAt && inMonth(entry.occurredAt, month),
      )
      return (await readLedger(bookId, rows)).entries.sort(
        (a, b) => b.occurredAt.localeCompare(a.occurredAt),
      )
    }, [bookId, month]) ?? []
  )
}

export function useTagRedirects(bookId?: string): Record<string, string> {
  return (
    useLiveQuery(async () => {
      if (!bookId) return {}
      return readTagRedirects(bookId)
    }, [bookId]) ?? {}
  )
}

export function useTagUsage(bookId: string | undefined): Record<string, number> {
  return (
    useLiveQuery(async () => {
      if (!bookId) return {}
      const { entries: rows } = await readLedger(bookId)
      const usage: Record<string, number> = {}
      for (const entry of rows) {
        for (const tagId of entry.tagIds) {
          usage[tagId] = (usage[tagId] ?? 0) + 1
        }
      }
      return usage
    }, [bookId]) ?? {}
  )
}

export function useEntry(id: string | undefined): Entry | undefined | null {
  return useLiveQuery(async () => {
    if (!id) return undefined
    return (await readEntry(id)) ?? null
  }, [id])
}

export function useSubscriptions(bookId: string | undefined): Subscription[] {
  return (
    useLiveQuery(async () => {
      if (!bookId) return []
      const [rows, { resolveTagIds }] = await Promise.all([
        db.subscriptions.where('bookId').equals(bookId).toArray(),
        readLedger(bookId, []),
      ])
      return alive(rows).map((row) => ({
        ...row,
        tagIds: resolveTagIds(row.tagIds),
      })).sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
        return a.createdAt.localeCompare(b.createdAt)
      })
    }, [bookId]) ?? []
  )
}
