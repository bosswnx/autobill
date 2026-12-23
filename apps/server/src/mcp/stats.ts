import { calendarDay, dateBounds } from './dates.ts'
import {
  entriesForStats,
  isLinkedReturn,
  isReimbursement,
  matchesTagFilter,
  type Entry,
  type StatsBasis,
  type Tag,
  type TagFilter,
} from '@autobill/shared'

/** Mirrors apps/web/src/lib/stats.ts, without locale-dependent labels. */

export type StatsMode = 'month' | 'year' | 'range'

export type LedgerFilter = TagFilter & {
  query?: string
  entryKind?: Entry['entryKind']
  originalEntryId?: string
  returnKind?: Entry['returnKind']
  basis?: StatsBasis
  includeSeries?: boolean
}

export function matchesLedgerFilter(entry: Entry, filter: LedgerFilter, byId?: Map<string, Entry>): boolean {
  if (filter.entryKind && filter.entryKind !== (entry.entryKind ?? 'regular')) return false
  if (filter.originalEntryId && filter.originalEntryId !== entry.originalEntryId) return false
  if (filter.returnKind && filter.returnKind !== entry.returnKind) return false
  const needle = filter.query?.trim().toLowerCase()
  if (needle) {
    const purchase = isLinkedReturn(entry) ? byId?.get(entry.originalEntryId) : undefined
    const fields = [entry.note, entry.remark, purchase?.note, purchase?.remark]
    if (!fields.some((text) => text?.toLowerCase().includes(needle))) return false
  }
  return matchesTagFilter(entry, filter)
}

export type SeriesPoint = {
  key: string
  label: string
  cents: number
}

type Totals = {
  count: number
  expenseCents: number
  incomeCents: number
  reimbursementCents: number
  netExpenseCents: number
  netCents: number
  returnBreakdown?: ReturnBreakdown
}

type ReturnBreakdown = {
  refundCents: number
  aaCents: number
  reimbursementCents: number
  unlinkedCents: number
}

type TagTotals = Totals & {
  tagId: string
  name: string
  expenseShare: number
  incomeShare: number
}

export type PeriodStats = Totals & {
  returnBreakdown: ReturnBreakdown
  avgExpenseCents: number
  avgNetExpenseCents: number
  avgIncomeCents: number
  expenseSeries: SeriesPoint[]
  incomeSeries: SeriesPoint[]
  reimbursementSeries: SeriesPoint[]
  netExpenseSeries: SeriesPoint[]
  assetSeries: SeriesPoint[]
  tags: TagTotals[]
  untagged: Totals
}

export function buildPeriodStats(
  mode: StatsMode,
  period: string,
  entries: Entry[],
  tags: Tag[],
  openingBalanceCents: number,
  filter: LedgerFilter = {},
  now = new Date(),
): PeriodStats {
  const [from, to] = period.split('..')
  const bounds = mode === 'range' ? dateBounds(from, to) : undefined
  // Attribute returns before period selection. A payment received next month
  // can reduce this month's purchase cost without changing this month's cash.
  const attributed = entriesForStats(entries, filter.basis ?? 'purchase')
  const originals = filter.query?.trim() ? new Map(entries.map((entry) => [entry.id, entry])) : undefined
  const periodEntries = attributed.filter(
    (entry) =>
      !entry.deletedAt &&
      entry.type !== 'transfer' &&
      (bounds
        ? Date.parse(entry.occurredAt) >= bounds.start && Date.parse(entry.occurredAt) < bounds.until
        : inPeriod(entry, mode, period)) &&
      matchesLedgerFilter(entry, filter, originals),
  )
  const total = emptyTotals()
  const untagged = emptyTotals()
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  const amounts = new Map<string, Totals>()
  for (const entry of periodEntries) {
    // The ledger counts a transaction once. Each matching tag covers the
    // full amount and the resulting shares need not add up to 100%.
    add(total, entry)
    if (!entry.tagIds.length) add(untagged, entry)
    for (const id of new Set(entry.tagIds)) {
      const row = amounts.get(id) ?? emptyTotals()
      add(row, entry)
      amounts.set(id, row)
    }
  }
  const breakdown = [...amounts]
    .map(([tagId, row]) => ({
      ...row,
      tagId,
      name: byId.get(tagId)?.name ?? tagId,
      expenseShare: percentage(row.expenseCents, total.expenseCents),
      incomeShare: percentage(row.incomeCents, total.incomeCents),
    }))
    .sort(
      (a, b) =>
        b.expenseCents +
          b.incomeCents +
          b.reimbursementCents -
          (a.expenseCents + a.incomeCents + a.reimbursementCents) || a.name.localeCompare(b.name),
    )

  const divisor =
    mode === 'range'
      ? (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1
      : mode === 'month'
        ? daysInMonth(period)
        : elapsedMonthsInYear(period, now)
  const buckets =
    filter.includeSeries === false
      ? []
      : mode === 'range'
        ? rangeBuckets(from, divisor)
        : mode === 'month'
          ? monthBuckets(period)
          : yearBuckets(period)
  const expenseByKey = new Map<string, number>()
  const incomeByKey = new Map<string, number>()
  const reimbursementByKey = new Map<string, number>()
  for (const entry of periodEntries) {
    const key = mode !== 'year' ? dayKey(entry.occurredAt) : monthKeyOf(entry.occurredAt)
    if (entry.type === 'expense') {
      expenseByKey.set(key, (expenseByKey.get(key) ?? 0) + entry.amountCents)
    }
    if (entry.type === 'income') {
      const totals = isReimbursement(entry) ? reimbursementByKey : incomeByKey
      totals.set(key, (totals.get(key) ?? 0) + entry.amountCents)
    }
  }

  // Savings always represent the entire ledger, independent of the tag filter.
  const sorted =
    buckets.length === 0
      ? []
      : entries
          .filter((entry) => !entry.deletedAt)
          .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
  let running = openingBalanceCents
  let cursor = 0
  const assetSeries: SeriesPoint[] = []
  for (const bucket of buckets) {
    while (cursor < sorted.length && new Date(sorted[cursor].occurredAt).getTime() <= bucket.endMs) {
      running += signedAmount(sorted[cursor])
      cursor += 1
    }
    assetSeries.push({ key: bucket.key, label: bucket.label, cents: running })
  }

  return {
    ...total,
    returnBreakdown: total.returnBreakdown ?? emptyBreakdown(),
    avgExpenseCents: divisor ? Math.round(total.expenseCents / divisor) : 0,
    avgNetExpenseCents: divisor ? Math.round(total.netExpenseCents / divisor) : 0,
    avgIncomeCents: divisor ? Math.round(total.incomeCents / divisor) : 0,
    expenseSeries: buckets.map((item) => ({
      key: item.key,
      label: item.label,
      cents: expenseByKey.get(item.key) ?? 0,
    })),
    incomeSeries: buckets.map((item) => ({
      key: item.key,
      label: item.label,
      cents: incomeByKey.get(item.key) ?? 0,
    })),
    reimbursementSeries: buckets.map((item) => ({
      key: item.key,
      label: item.label,
      cents: reimbursementByKey.get(item.key) ?? 0,
    })),
    netExpenseSeries: buckets.map((item) => ({
      key: item.key,
      label: item.label,
      cents: (expenseByKey.get(item.key) ?? 0) - (reimbursementByKey.get(item.key) ?? 0),
    })),
    assetSeries,
    tags: breakdown,
    untagged,
  }
}

function emptyTotals(): Totals {
  return { count: 0, expenseCents: 0, incomeCents: 0, reimbursementCents: 0, netExpenseCents: 0, netCents: 0 }
}

function emptyBreakdown(): ReturnBreakdown {
  return { refundCents: 0, aaCents: 0, reimbursementCents: 0, unlinkedCents: 0 }
}

function add(totals: Totals, entry: Entry): void {
  totals.count++
  if (entry.type === 'expense') totals.expenseCents += entry.amountCents
  if (isReimbursement(entry)) {
    totals.reimbursementCents += entry.amountCents
    const breakdown = (totals.returnBreakdown ??= emptyBreakdown())
    if (isLinkedReturn(entry)) breakdown[`${entry.returnKind}Cents`] += entry.amountCents
    else breakdown.unlinkedCents += entry.amountCents
  } else if (entry.type === 'income') totals.incomeCents += entry.amountCents
  totals.netExpenseCents = totals.expenseCents - totals.reimbursementCents
  totals.netCents = totals.incomeCents - totals.netExpenseCents
}

function percentage(amount: number, total: number): number {
  return total > 0 ? Math.round((amount / total) * 1000) / 10 : 0
}

export function savingsCents(openingBalanceCents: number, entries: Entry[]): number {
  let net = 0
  for (const entry of entries) if (!entry.deletedAt) net += signedAmount(entry)
  return openingBalanceCents + net
}

export function monthKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

export function yearKey(date = new Date()): string {
  return String(date.getFullYear())
}

function signedAmount(entry: Entry): number {
  if (entry.type === 'income') return entry.amountCents
  if (entry.type === 'expense') return -entry.amountCents
  return 0
}

function inPeriod(entry: Entry, mode: StatsMode, period: string): boolean {
  return mode === 'month' ? inMonth(entry.occurredAt, period) : inYear(entry.occurredAt, period)
}

export function inMonth(iso: string, key: string): boolean {
  return monthKeyOf(iso) === key
}

export function inYear(iso: string, year: string): boolean {
  return new Date(iso).getFullYear() === Number(year)
}

function monthKeyOf(iso: string): string {
  return monthKey(new Date(iso))
}

function daysInMonth(key: string): number {
  const [year, month] = key.split('-').map(Number)
  return new Date(year, month, 0).getDate()
}

function elapsedMonthsInYear(year: string, now: Date): number {
  const value = Number(year)
  if (value < now.getFullYear()) return 12
  if (value > now.getFullYear()) return 0
  return now.getMonth() + 1
}

function dayKey(iso: string): string {
  const date = new Date(iso)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function endOfDayMs(year: number, month: number, day: number): number {
  return new Date(year, month - 1, day, 23, 59, 59, 999).getTime()
}

function endOfMonthMs(year: number, month: number): number {
  return new Date(year, month, 0, 23, 59, 59, 999).getTime()
}

function monthBuckets(month: string): { key: string; label: string; endMs: number }[] {
  const [year, mon] = month.split('-').map(Number)
  const days = daysInMonth(month)
  return Array.from({ length: days }, (_, index) => {
    const day = index + 1
    return {
      key: `${month}-${String(day).padStart(2, '0')}`,
      label: String(day),
      endMs: endOfDayMs(year, mon, day),
    }
  })
}

function yearBuckets(year: string): { key: string; label: string; endMs: number }[] {
  const value = Number(year)
  return Array.from({ length: 12 }, (_, index) => {
    const month = index + 1
    return {
      key: `${year}-${String(month).padStart(2, '0')}`,
      label: String(month),
      endMs: endOfMonthMs(value, month),
    }
  })
}

function rangeBuckets(from: string, days: number) {
  if (days > 3660) throw new Error('For more than 3660 days set includeSeries to false')
  const cursor = calendarDay(from)
  return Array.from({ length: days }, () => {
    const key = dayKey(cursor.toISOString())
    cursor.setDate(cursor.getDate() + 1)
    return { key, label: key, endMs: cursor.getTime() - 1 }
  })
}
