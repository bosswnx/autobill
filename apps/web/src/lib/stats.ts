import { isReimbursement, type Entry, type Tag, type TagFilter } from '@autobill/shared'
import { getLocale } from '../i18n'
import { sameCurrency } from './money'
import { filterEntries } from './tags'
import { dayKey, daysInMonth, elapsedMonthsInYear, monthKey } from './time'

export type StatsMode = 'month' | 'year'

export type SeriesPoint = {
  key: string
  label: string
  cents: number
}

export type TagAmount = {
  tag: Tag
  cents: number
  count: number
}

export type TagSlice = {
  items: TagAmount[]
  total: number
  remainderCents: number
  remainderCount: number
  requiredCount: number
}

function statsKind(entry: Entry) {
  return isReimbursement(entry) ? 'reimbursement' : entry.type
}

export function summarizeEntries(entries: Entry[], currency = 'CNY') {
  const totals = { expense: 0, income: 0, reimbursement: 0 }
  let excludedCurrencyCount = 0
  for (const entry of entries) {
    if (!sameCurrency(entry.currency, currency)) {
      excludedCurrencyCount++
      continue
    }
    const kind = statsKind(entry)
    if (kind !== 'transfer') totals[kind] += entry.amountCents
  }
  // A repayment can arrive in a later period than the original outlay.
  const netExpense = totals.expense - totals.reimbursement
  return {
    ...totals,
    netExpense,
    net: totals.income - netExpense,
    count: entries.length - excludedCurrencyCount,
    excludedCurrencyCount,
  }
}

function signedAmount(entry: Entry): number {
  if (entry.type === 'income') return entry.amountCents
  if (entry.type === 'expense') return -entry.amountCents
  return 0
}

export function formatShare(cents: number, total: number): string {
  if (total <= 0) return '0%'
  const rounded = Math.round((cents / total) * 1000) / 10
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
  return `${text}%`
}

export function buildPeriodStats(
  mode: StatsMode,
  period: string,
  entries: Entry[],
  tags: Tag[],
  openingBalanceCents: number,
  {
    filter = {},
    query = '',
    now = new Date(),
    currency = 'CNY',
  }: {
    filter?: TagFilter
    query?: string
    now?: Date
    currency?: string
  } = {},
) {
  const monthly = mode === 'month'
  const [year, month = 1] = period.split('-').map(Number)
  const start = new Date(year, month - 1, 1).getTime()
  const end = new Date(year, monthly ? month : 12, 1).getTime()
  const divisor = monthly ? daysInMonth(period) : elapsedMonthsInYear(period, now)
  const buckets = Array.from({ length: monthly ? divisor : 12 }, (_, index) => ({
    key: period + '-' + String(index + 1).padStart(2, '0'),
    label: String(index + 1),
  }))
  const bucketKey = (entry: Entry) =>
    monthly ? dayKey(entry.occurredAt) : monthKey(new Date(entry.occurredAt))

  // Track whole-book assets independently, without re-sorting the history on each keystroke.
  let running = openingBalanceCents
  const changes = new Map<string, number>()
  const inPeriod: Entry[] = []
  for (const entry of entries) {
    const time = Date.parse(entry.occurredAt)
    if (time < start) {
      if (sameCurrency(entry.currency, currency)) running += signedAmount(entry)
    } else if (time < end) {
      inPeriod.push(entry)
      if (!sameCurrency(entry.currency, currency)) continue
      const key = bucketKey(entry)
      changes.set(key, (changes.get(key) ?? 0) + signedAmount(entry))
    }
  }
  const assetSeries = buckets.map((bucket) => {
    running += changes.get(bucket.key) ?? 0
    return { ...bucket, cents: running }
  })

  const matches = filterEntries(inPeriod, tags, filter, query)
  const totals = summarizeEntries(matches, currency)
  const periodEntries = totals.excludedCurrencyCount
    ? matches.filter((entry) => sameCurrency(entry.currency, currency))
    : matches
  const byKind = {
    expense: new Map<string, number>(),
    income: new Map<string, number>(),
    reimbursement: new Map<string, number>(),
  }
  for (const entry of periodEntries) {
    const kind = statsKind(entry)
    if (kind === 'transfer') continue
    const key = bucketKey(entry)
    byKind[kind].set(key, (byKind[kind].get(key) ?? 0) + entry.amountCents)
  }
  const series = (kind: keyof typeof byKind) =>
    buckets.map((bucket) => ({ ...bucket, cents: byKind[kind].get(bucket.key) ?? 0 }))

  return {
    ...totals,
    avgExpense: divisor ? Math.round(totals.expense / divisor) : 0,
    avgIncome: divisor ? Math.round(totals.income / divisor) : 0,
    expenseSeries: series('expense'),
    incomeSeries: series('income'),
    reimbursementSeries: series('reimbursement'),
    assetSeries,
    expenseTagSlice: buildTagSlice(periodEntries, tags, 'expense', filter),
    incomeTagSlice: buildTagSlice(periodEntries, tags, 'income', filter),
    reimbursementTagSlice: buildTagSlice(periodEntries, tags, 'reimbursement', filter),
  }
}

function buildTagSlice(
  periodEntries: Entry[],
  tags: Tag[],
  kind: 'expense' | 'income' | 'reimbursement',
  filter: TagFilter,
): TagSlice {
  const required = new Set(filter.requireTagIds)
  const selected = filter.tagIds ?? []
  if (filter.match !== 'any' || selected.length === 1) {
    for (const id of selected) required.add(id)
  }

  const tagMap = new Map(tags.map((tag) => [tag.id, tag]))
  const amounts = new Map<string, TagAmount>()
  let total = 0
  let remainderCents = 0
  let remainderCount = 0
  for (const entry of periodEntries) {
    if (statsKind(entry) !== kind) continue
    total += entry.amountCents
    let hasOther = false
    for (const id of entry.tagIds) {
      const tag = tagMap.get(id)
      if (!tag || required.has(id)) continue
      hasOther = true
      const amount = amounts.get(id) ?? { tag, cents: 0, count: 0 }
      amount.cents += entry.amountCents
      amount.count++
      amounts.set(id, amount)
    }
    if (!hasOther) {
      remainderCents += entry.amountCents
      remainderCount++
    }
  }
  const items = [...amounts.values()].sort(
    (a, b) => b.cents - a.cents || a.tag.name.localeCompare(b.tag.name, getLocale()),
  )
  return { items, total, remainderCents, remainderCount, requiredCount: required.size }
}
