import type { Book, Entry, Subscription, Tag } from '@autobill/shared'
import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo } from 'react'
import { db } from '../db/database'
import {
  pendingDeletedExpense,
  readBookSnapshot,
  readLedger,
  readTagRedirects,
  readTags,
} from '../db/projection'
import { summarizeEntries } from '../lib/stats'

function alive<T extends { deletedAt: string | null }>(rows: T[] | undefined): T[] {
  return (rows ?? []).filter((row) => !row.deletedAt)
}

export function useBook(): Book | undefined {
  return useLiveQuery(async () => {
    const books = await db.books.toArray()
    return books.find((book) => !book.deletedAt)
  })
}

function savingsInfo(book: Book, rows: Entry[]) {
  const { net, excludedCurrencyCount } = summarizeEntries(rows, book.currency)
  return { savings: (book.openingBalanceCents ?? 0) + net, excludedCurrencyCount }
}

export function useSavings(book: Book | undefined, entries: Entry[]): number {
  return useMemo(() => (book ? savingsInfo(book, entries).savings : 0), [book, entries])
}

export function useSavingsInfo(book: Book | undefined) {
  return (
    useLiveQuery(async () => {
      if (!book) return { savings: 0, excludedCurrencyCount: 0 }
      const { report } = await readBookSnapshot(book.id)
      return savingsInfo(book, report)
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

export function useBookSnapshot(bookId?: string) {
  return useLiveQuery(async () => (bookId ? readBookSnapshot(bookId) : undefined), [bookId])
}

export function useBookEntries(bookId: string | undefined): Entry[] {
  return (
    useLiveQuery(async () => {
      if (!bookId) return []
      return (await readLedger(bookId)).entries
    }, [bookId]) ?? []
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

export function useTagUsage(entries: Entry[]): Record<string, number> {
  return useMemo(() => {
    const usage: Record<string, number> = {}
    for (const entry of entries) {
      for (const tagId of entry.tagIds) {
        usage[tagId] = (usage[tagId] ?? 0) + 1
      }
    }
    return usage
  }, [entries])
}

export function usePendingDeletedExpense(id?: string | null): Entry | undefined {
  const entry = useLiveQuery(async () => {
    if (!id) return undefined
    return (await pendingDeletedExpense(id))?.cloud
  }, [id])
  return entry?.id === id ? entry : undefined
}

export function useSubscriptions(bookId: string | undefined): Subscription[] {
  return (
    useLiveQuery(async () => {
      if (!bookId) return []
      const [rows, { resolveTagIds }] = await Promise.all([
        db.subscriptions.where('bookId').equals(bookId).toArray(),
        readLedger(bookId, { tagsOnly: true }),
      ])
      return alive(rows)
        .map((row) => ({
          ...row,
          tagIds: resolveTagIds(row.tagIds),
        }))
        .sort((a, b) => {
          if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
          return a.createdAt.localeCompare(b.createdAt)
        })
    }, [bookId]) ?? []
  )
}
