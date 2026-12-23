import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import { legacyCategoryTagId, type Change } from '@autobill/shared'
import { hashSecret } from '../src/crypto.ts'
import {
  applyEntity,
  changesAfter,
  getDb,
  insertChange,
  insertSpace,
  maxSeq,
  openDb,
  upsertDevice,
} from '../src/db.ts'
import { mountMcp } from '../src/mcp/http.ts'
import {
  createEntry,
  createSubscription,
  createTag,
  deleteTag,
  ensureBook,
  getEntry,
  ledgerInfo,
  listEntries,
  listSubscriptions,
  listTags,
  mergeTag,
  stats,
  updateEntry,
  updateSubscription,
  updateTag,
} from '../src/mcp/store.ts'

const agent = { spaceId: 'test-space', deviceKey: 'test-device' }
const occurredAt = '2026-04-10 11:30'
const timestamp = new Date().toISOString()

beforeEach(() => {
  openDb(':memory:')
  insertSpace({ id: agent.spaceId, space_key: 'test', created_at: timestamp })
})
afterEach(() => {
  getDb().close()
})

test('income and expense share tags, matching any or all never double counts a transaction', () => {
  const trip = createTag(agent, { name: '日本旅行' })
  const meal = createTag(agent, { name: '餐饮' })
  const train = createTag(agent, { name: '交通' })
  const lunch = createEntry(agent, {
    occurredAt, amountCents: 50000, tagIds: [meal.id, trip.id, meal.id],
  })
  assert.deepEqual(lunch.tagIds, [meal.id, trip.id])
  createEntry(agent, { occurredAt, amountCents: 200000, tagIds: [train.id, trip.id] })
  createEntry(agent, { occurredAt, amountCents: 10000, tagIds: [meal.id] })
  createEntry(agent, { occurredAt, type: 'income', amountCents: 150000, tagNames: [trip.name] })
  createEntry(agent, { occurredAt, amountCents: 500, remark: 'Coffee' })

  const report = stats(agent, 'month', '2026-04')
  assert.equal(report.expenseCents, 260500)
  assert.equal(report.incomeCents, 150000)
  assert.equal(report.count, 5)
  assert.equal(report.netCents, -110500)
  assert.equal(report.tags.find((row) => row.tagId === trip.id)?.netCents, -100000)
  assert.deepEqual(report.untagged, { count: 1, expenseCents: 500, incomeCents: 0, reimbursementCents: 0, netExpenseCents: 500, netCents: -500 })

  const any = { tagIds: [trip.id, meal.id], match: 'any' as const }
  assert.equal(listEntries(agent, { tagIds: any.tagIds })[0].id, lunch.id)
  assert.equal(listEntries(agent, { tagIds: any.tagIds }).length, 1)
  assert.equal(listEntries(agent, any).length, 4)
  assert.equal(listEntries(agent, { ...any, requireTagIds: [train.id] }).length, 1)
  assert.equal(listEntries(agent, { untagged: true }).length, 1)
  assert.equal(stats(agent, 'year', '2026', { query: 'COFFEE' }).expenseCents, 500)
  const filtered = stats(agent, 'year', '2026', { ...any, excludeTagIds: [meal.id] })
  assert.equal(filtered.netCents, -50000)
  assert.equal(filtered.count, 2)
  assert.equal(filtered.expenseSeries[3].cents, 200000)
  assert.equal(filtered.assetSeries[3].cents, report.netCents)
  assert.equal(filtered.savingsCents, report.netCents)
  assert.throws(() => stats(agent, 'year', '2026', { tagIds: ['missing'] }), /not found/)
  assert.deepEqual(updateEntry(agent, lunch.id, { type: 'income' }).tagIds, lunch.tagIds)
})

test('linking, archiving, merging and deleting preserve money and subscriptions in the sync log', () => {
  const meal = createTag(agent, { name: '餐饮' })
  const sushi = createTag(agent, { name: '寿司', linkedTagIds: [meal.id] })
  const takeaway = createTag(agent, { name: '外卖', linkedTagIds: [sushi.id] })
  const roll = createTag(agent, { name: '手卷' })
  const entry = createEntry(agent, { amountCents: 1200, tagIds: [takeaway.id, roll.id] })
  assert.deepEqual(entry.tagIds, [takeaway.id, roll.id, sushi.id, meal.id])
  const sub = createSubscription(agent, {
    amountCents: 100, times: [{ cadence: 'weekly', day: 4 }], tagIds: [sushi.id],
    applyLinkedTags: false,
  })
  assert.deepEqual(updateSubscription(agent, sub.id, { type: 'income' }).tagIds, [sushi.id])
  updateTag(agent, sushi.id, { archived: true })
  assert.equal(listTags(agent).length, 3)
  assert.equal(listTags(agent, '', true).length, 4)
  assert.equal(listEntries(agent, { tagIds: [sushi.id] }).length, 1)
  assert.throws(() => createEntry(agent, { amountCents: 5, tagIds: [sushi.id] }), /archived/)
  assert.throws(() => mergeTag(agent, roll.id, sushi.id), /restore/)
  const cursor = maxSeq(agent.spaceId)
  mergeTag(agent, sushi.id, roll.id)
  const changes = changesAfter(agent.spaceId, cursor)
  assert.deepEqual(new Set(changes.map((row) => row.entityId)),
    new Set([entry.id, sub.id, takeaway.id, roll.id, sushi.id]))
  assert.ok(changes.every((change) => change.rev > 1 && change.seq > cursor))
  assert.deepEqual(getEntry(agent, entry.id).tagIds, [takeaway.id, roll.id, meal.id])
  assert.deepEqual(listSubscriptions(agent)[0].tagIds, [roll.id])
  assert.deepEqual(listTags(agent, takeaway.name)[0].linkedTagIds, [roll.id])
  assert.deepEqual(listTags(agent, roll.name)[0].linkedTagIds, [meal.id])
  deleteTag(agent, roll.id)
  assert.deepEqual(getEntry(agent, entry.id).tagIds, [takeaway.id, meal.id])
  assert.deepEqual(listSubscriptions(agent)[0].tagIds, [])
  assert.deepEqual(listTags(agent, takeaway.name)[0].linkedTagIds, [])
  assert.equal(ledgerInfo(agent).savingsCents, -1200)
})

test('archived links are preserved, new links skip archived tags and tag names ignore case', () => {
  const beverage = createTag(agent, { name: 'Drink' })
  const coffee = createTag(agent, { name: 'Coffee', linkedTagIds: [beverage.id] })
  assert.equal(createTag(agent, { name: 'COFFEE' }).id, coffee.id)
  assert.throws(() => updateTag(agent, beverage.id, { name: 'coffee' }), /already exists/)
  updateTag(agent, coffee.id, { name: 'COFFEE' })
  updateTag(agent, beverage.id, { archived: true })
  updateTag(agent, coffee.id, { linkedTagIds: [beverage.id] })
  const entry = createEntry(agent, { amountCents: 500, tagNames: ['coffee'] })
  assert.deepEqual(entry.tagIds, [coffee.id])
  updateTag(agent, beverage.id, { archived: false })
  assert.deepEqual(updateEntry(agent, entry.id, { tagIds: [coffee.id] }).tagIds, [coffee.id])
  assert.deepEqual(createEntry(agent, { amountCents: 500, tagNames: ['coffee'] }).tagIds,
    [coffee.id, beverage.id])
})

test('a failed merge rolls back every row and every change', () => {
  const first = createTag(agent, { name: '咖啡' })
  const second = createTag(agent, { name: '饮品' })
  const entry = createEntry(agent, { amountCents: 1900, tagIds: [first.id] })
  const cursor = maxSeq(agent.spaceId)
  getDb().exec(`
    CREATE TRIGGER fail_tag_write BEFORE INSERT ON changes WHEN NEW.entity = 'tag'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;
  `)
  assert.throws(() => mergeTag(agent, first.id, second.id), /simulated failure/)
  assert.deepEqual(getEntry(agent, entry.id).tagIds, [first.id])
  assert.equal(listTags(agent).length, 2)
  assert.equal(maxSeq(agent.spaceId), cursor)
})

test('legacy categories are projected without rewriting history, and a tombstone wins', () => {
  const bookId = ensureBook(agent).id
  const base = { bookId, createdAt: timestamp, updatedAt: timestamp, rev: 9, deletedAt: null }
  function legacy(entity: Change['entity'], id: string, data: Record<string, unknown>) {
    const change: Change = {
      id: randomUUID(), bookId, entity, entityId: id, rev: base.rev,
      payload: { ...data, ...base, id }, deviceId: 'older-web', createdAt: timestamp,
    }
    insertChange(agent.spaceId, change)
    applyEntity(agent.spaceId, change)
  }
  legacy('tag', 'income', { name: '旅行', kind: 'income', color: '#333333' })
  legacy('category', 'root', { name: '旅行', parentId: null, kind: 'expense', color: '#555555' })
  legacy('category', 'child', { name: '机票', parentId: 'root', kind: 'expense', color: '#888888' })
  legacy('entry', 'flight', {
    type: 'expense', currency: 'CNY', amountCents: 42000, note: '往返机票', occurredAt: timestamp,
    categoryId: 'child', tagIds: ['missing'],
  })
  const cursor = maxSeq(agent.spaceId)
  const parent = legacyCategoryTagId('root')
  const child = legacyCategoryTagId('child')
  assert.deepEqual(getEntry(agent, 'flight').tagIds, [parent, child])
  assert.equal(listTags(agent).length, 3)
  assert.ok(listTags(agent).every((tag) => !('kind' in tag)))
  assert.throws(() => createEntry(agent, { tagNames: ['旅行'], amountCents: 42 }), /ambiguous/)
  assert.equal(maxSeq(agent.spaceId), cursor)

  updateTag(agent, child, { name: '航班' })
  assert.equal(changesAfter(agent.spaceId, cursor)[0].rev, 10)
  assert.deepEqual(getEntry(agent, 'flight').tagNames, ['旅行', '航班'])
  mergeTag(agent, parent, 'income')
  assert.deepEqual(getEntry(agent, 'flight').tagIds, ['income', child])
  assert.ok(!('categoryId' in getEntry(agent, 'flight')))
  deleteTag(agent, child)
  assert.equal(listTags(agent).length, 1)
  assert.deepEqual(getEntry(agent, 'flight').tagIds, ['income'])
  assert.equal(ledgerInfo(agent).savingsCents, -42000)
  assert.ok(changesAfter(agent.spaceId, cursor).every((row) => row.entity !== 'category'))
})

test('late changes from an offline browser follow merge chains across entries and schedules', () => {
  const bookId = ensureBook(agent).id
  const a = createTag(agent, { name: 'A' })
  const b = createTag(agent, { name: 'B' })
  const c = createTag(agent, { name: 'C' })
  mergeTag(agent, a.id, b.id)
  mergeTag(agent, b.id, c.id)
  function sync(entity: Change['entity'], id: string, data: Record<string, unknown>) {
    const change: Change = {
      id: randomUUID(), bookId, entity, entityId: id, rev: 2,
      payload: {
        ...data, id, bookId, rev: 2, createdAt: timestamp, updatedAt: timestamp, deletedAt: null,
      },
      deviceId: 'offline-web', createdAt: timestamp,
    }
    insertChange(agent.spaceId, change)
    applyEntity(agent.spaceId, change)
  }
  const late = { type: 'expense', currency: 'CNY', amountCents: 120, note: '', tagIds: [a.id, b.id] }
  sync('entry', 'late-entry', { ...late, occurredAt: timestamp })
  sync('subscription', 'late-sub', { ...late, enabled: false })
  sync('tag', 'late-tag', { name: 'Late', color: '#000000', linkedTagIds: [a.id, b.id] })
  assert.deepEqual(listSubscriptions(agent)[0].tagIds, [c.id])
  assert.deepEqual(listEntries(agent, {})[0].tagIds, [c.id])
  assert.deepEqual(listTags(agent, 'Late')[0].linkedTagIds, [c.id])
  deleteTag(agent, c.id)
  assert.deepEqual(listSubscriptions(agent)[0].tagIds, [])
  assert.deepEqual(listEntries(agent, { untagged: true })[0].tagIds, [])
})

test('MCP HTTP exposes shared tag tools and rejects retired fields before writing', async () => {
  const app = new Hono()
  mountMcp(app)
  const token = randomUUID()
  upsertDevice({
    id: randomUUID(), device_id: agent.deviceKey, space_id: agent.spaceId, scope: 'assistant',
    token_hash: hashSecret(token), name: 'test', created_at: timestamp, last_seen: timestamp,
  })
  assert.equal((await app.request('/mcp', { method: 'POST' })).status, 401)
  async function rpc(method: string, params: Record<string, unknown> = {}) {
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    assert.equal(response.status, 200)
    const { result } = await response.json() as {
      result: {
        tools: { name: string }[]
        content: { text: string }[]
        isError?: boolean
      }
    }
    return result
  }
  const { tools } = await rpc('tools/list')
  const names = tools.map((tool) => tool.name)
  assert.ok(names.includes('propose_changes') && !names.includes('merge_tag'))
  assert.doesNotMatch(JSON.stringify(tools), /categor(y|ies)/)
  const invalid = await rpc('tools/call', {
    name: 'record_transaction', arguments: { requestId:'old', note:'旅行', type: 'expense', amountCents: 123, categoryId: 'obsolete' },
  })
  assert.equal(invalid.isError, true)
  assert.equal(maxSeq(agent.spaceId), 0)
  const tag = createTag(agent, { name: '旅行' })
  for (const type of ['income', 'expense']) {
    const saved = await rpc('tools/call', {
      name: 'record_transaction', arguments: { requestId:type, note:'旅行', type, tagIds: [tag.id], amountCents: 123, occurredAt },
    })
    assert.deepEqual(JSON.parse(saved.content[0].text).entry.tagNames, [tag.name])
  }
  const report = await rpc('tools/call', {
    name: 'ledger_stats', arguments: { tagIds: [tag.id], period: '2026-04', includeSeries: false },
  })
  const result = JSON.parse(report.content[0].text)
  assert.equal(result.count, 2)
  assert.equal(result.tags[0].netCents, 0)
  assert.ok(!('assetSeries' in result))
})
