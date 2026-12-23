import assert from 'node:assert/strict'
import test from 'node:test'
import type { Entry, Tag, TagFilter } from '@autobill/shared'
import { buildPeriodStats, formatShare } from '../src/lib/stats'
import {
  drillIntoTag,
  filterEntries,
  loadSmartViews,
  migrateSmartViews,
  redirectFilter,
  saveSmartViews,
  toggleFilterTag,
} from '../src/lib/tags'

const date = new Date(2026, 2, 5, 12).toISOString()
const meta = { rev: 1, createdAt: date, updatedAt: date, deletedAt: null, bookId: 'book' }
const tags: Tag[] = ['food', 'trip', 'train', 'work'].map((id) => ({
  ...meta,
  id,
  name: id,
  color: '#999999',
  archived: id === 'train',
}))
function entry(id: string, tagIds: string[], amountCents: number, type: Entry['type'] = 'expense'): Entry {
  return {
    ...meta,
    id,
    type,
    note: id,
    tagIds,
    amountCents,
    occurredAt: date,
    currency: 'CNY',
    accountId: '',
    toAccountId: null,
  }
}
const entries = [
  entry('lunch', ['food', 'trip', 'food'], 10000),
  entry('train ticket', ['train', 'trip', 'work'], 3000),
  entry('snacks', ['food'], 400),
  { ...entry('unknown', ['removed'], 1000), remark: 'Paper receipt' },
  entry('refund', ['trip'], 5000, 'income'),
]
function ids(filter: TagFilter, query = '') {
  return filterEntries(entries, tags, filter, query).map((row) => row.id)
}

test('all/any filters, exclusions, archived tags and search use the same scope for income and expense', () => {
  assert.deepEqual(ids({ tagIds: ['food', 'trip'] }), ['lunch'])
  const either: TagFilter = { match: 'any', tagIds: ['trip', 'food'], excludeTagIds: ['train'] }
  assert.deepEqual(ids(either), ['lunch', 'snacks', 'refund'])
  assert.deepEqual(ids({ untagged: true }, ' Receipt '), ['unknown'])
  assert.deepEqual(ids({ tagIds: ['train'] }, 'TRAIN'), ['train ticket'])
  const included = toggleFilterTag({ untagged: true }, 'trip')
  assert.deepEqual(ids(included), ['lunch', 'train ticket', 'refund'])
  const excluded = toggleFilterTag(included, 'trip', true)
  assert.deepEqual(ids(excluded), ['snacks', 'unknown'])
  assert.deepEqual(
    ids(toggleFilterTag(excluded, 'trip', true)),
    entries.map((item) => item.id),
  )
})

test('drilling down preserves the OR group and exclusions while narrowing the selection', () => {
  const filter: TagFilter = { match: 'any', tagIds: ['food', 'train'], excludeTagIds: ['work'] }
  const next = drillIntoTag(filter, 'trip')
  assert.deepEqual(ids(next), ['lunch'])
  assert.deepEqual(next.requireTagIds, ['trip'])
  assert.deepEqual(ids(drillIntoTag(next, 'food')), ['lunch'])
  assert.deepEqual(ids(toggleFilterTag(next, 'trip')), ['lunch', 'snacks'])
})

test('coverage counts each entry in full per tag and only once in totals, including untagged entries', () => {
  const data = buildPeriodStats('month', '2026-03', entries, tags, 100000)
  assert.equal(data.expense, 14400)
  assert.equal(data.income, 5000)
  assert.equal(data.net, -9400)
  assert.equal(data.expenseTagSlice.remainderCents, 1000)
  assert.equal(data.expenseTagSlice.remainderCount, 1)
  assert.deepEqual(
    data.expenseTagSlice.items.map(({ tag, cents, count }) => [tag.id, cents, count]),
    [
      ['trip', 13000, 2],
      ['food', 10400, 2],
      ['train', 3000, 1],
      ['work', 3000, 1],
    ],
  )
  assert.equal(formatShare(13000, data.expenseTagSlice.total), '90.3%')
  assert.deepEqual(
    data.incomeTagSlice.items.map(({ tag }) => tag.id),
    ['trip'],
  )
  const filter = { tagIds: ['trip'] }
  const trip = buildPeriodStats('month', '2026-03', entries, tags, 100000, { filter })
  assert.equal(trip.net, -8000)
  assert.equal(trip.count, 3)
  assert.equal(trip.expenseSeries[4].cents, 13000)
  assert.equal(trip.incomeSeries[4].cents, 5000)
  assert.deepEqual(trip.assetSeries, data.assetSeries)
  assert.equal(trip.assetSeries[4].cents, 90600)
  assert.equal(trip.incomeTagSlice.requiredCount, 1)
  assert.equal(trip.incomeTagSlice.remainderCents, 5000)
  assert.equal(
    trip.expenseTagSlice.items.some(({ tag }) => tag.id === 'trip'),
    false,
  )
})

test('annual statistics limit note search and trend totals to the selected period, retaining opening assets', () => {
  const old = { ...entry('lunch', ['food'], 500), occurredAt: new Date(2025, 11, 31, 23, 59).toISOString() }
  const data = buildPeriodStats('year', '2026', [old, ...entries], tags, 200000, {
    query: 'Lunch',
    now: new Date(2026, 3, 1),
  })
  assert.equal(data.expense, 10000)
  assert.equal(data.avgExpense, 2500)
  assert.equal(data.expenseSeries[2].cents, 10000)
  assert.equal(data.assetSeries[0].cents, 199500)
  assert.equal(data.assetSeries[2].cents, 190100)
})

test('smart views are book-local and resolve local and remote tag merges safely', () => {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
    },
  })
  const view = {
    name: 'Expenses',
    filter: { tagIds: ['food', 'trip'], excludeTagIds: ['work'] },
    query: 'lunch',
  }
  assert.equal(saveSmartViews('A', [view]), true)
  assert.deepEqual(loadSmartViews('B'), [])
  migrateSmartViews('A', 'trip', 'food')
  const saved = loadSmartViews('A')[0]
  assert.deepEqual(saved.filter.tagIds, ['food'])
  assert.equal(saved.query, 'lunch')
  const redirected = redirectFilter(saved.filter, { food: 'cafe', cafe: 'lunch', work: 'office' })
  assert.deepEqual(redirected.tagIds, ['lunch'])
  assert.deepEqual(redirected.excludeTagIds, ['office'])
  assert.deepEqual(redirectFilter(saved.filter, { food: 'cafe', cafe: 'food' }).tagIds, ['food'])
  values.set('autobill.smartViews.A', '[{"filter":{"tagIds":false},"name":"broken","query":""}]')
  assert.deepEqual(loadSmartViews('A'), [])
  assert.equal(saveSmartViews('A', []), true)
  assert.deepEqual(loadSmartViews('A'), [])
  Object.defineProperty(globalThis, 'localStorage', {
    get() {
      throw new Error('blocked')
    },
  })
  assert.deepEqual(loadSmartViews('A'), [])
  assert.equal(saveSmartViews('A', [view]), false)
})

test('history suggestions omit archived and deleted items, shared names remain distinct', async () => {
  const { suggestedTagIds, displayTags } = await import('../src/lib/tagSuggestions')
  const samples = [
    entry('Travel dinner', ['train', 'food', 'trip'], 3000),
    { ...entry('dinner', ['work'], 5000), deletedAt: date },
    entry('DINNER', ['trip'], 400, 'income'),
  ]
  assert.deepEqual(suggestedTagIds(' Dinner ', samples, tags), ['trip', 'food'])
  assert.deepEqual(suggestedTagIds('', samples, tags), [])
  const duplicate = { ...tags[0], name: 'FOOD', id: 'old-category' }
  const labels = displayTags([tags[0], duplicate])
  assert.ok(labels.every((tag) => tag.name.includes(' · ')))
  assert.equal(duplicate.name, 'FOOD')
})
