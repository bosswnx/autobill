import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import { legacyCategoryTagId, type EntityType } from '@autobill/shared'
import { getDb, getEntityRow, ledgerVersion, listEntityRows, openDb, putEntity } from '../src/db.ts'
import { issueAssistant, mountAssistants } from '../src/mcp/devices.ts'
import { mountApprovals } from '../src/mcp/approvals.ts'
import { mountMcp } from '../src/mcp/http.ts'
import {
  createEntry,
  createSubscription,
  createTag,
  deleteTag,
  getBook,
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

const agent = { deviceKey: 'test-device' }
const occurredAt = '2026-04-10 11:30'
const timestamp = new Date().toISOString()

beforeEach(() => {
  openDb(':memory:')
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

test('linking, archiving, merging and deleting preserve money and subscriptions in one transaction', () => {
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
  const version = ledgerVersion()
  mergeTag(agent, sushi.id, roll.id)
  assert.equal(ledgerVersion(), version + 5)
  for (const { id } of [entry, sub, takeaway, roll, sushi]) {
    assert.ok(getEntityRow(id)!.rev > 1)
  }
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

test('a failed merge rolls back rows and the ledger version', () => {
  const first = createTag(agent, { name: '咖啡' })
  const second = createTag(agent, { name: '饮品' })
  const entry = createEntry(agent, { amountCents: 1900, tagIds: [first.id] })
  const version = ledgerVersion()
  getDb().exec(`
    CREATE TRIGGER fail_tag_write BEFORE INSERT ON ledger_entities WHEN NEW.entity = 'tag'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;
  `)
  assert.throws(() => mergeTag(agent, first.id, second.id), /simulated failure/)
  assert.deepEqual(getEntry(agent, entry.id).tagIds, [first.id])
  assert.equal(listTags(agent).length, 2)
  assert.equal(ledgerVersion(), version)
})

test('legacy categories are projected without rewriting history, and a tombstone wins', () => {
  const bookId = getBook(agent).id
  const base = { bookId, createdAt: timestamp, updatedAt: timestamp, rev: 9, deletedAt: null }
  function legacy(entity: EntityType, id: string, data: Record<string, unknown>) {
    putEntity(entity, { ...data, ...base, id })
  }
  legacy('tag', 'income', { name: '旅行', kind: 'income', color: '#333333' })
  legacy('category', 'root', { name: '旅行', parentId: null, kind: 'expense', color: '#555555' })
  legacy('category', 'child', { name: '机票', parentId: 'root', kind: 'expense', color: '#888888' })
  legacy('entry', 'flight', {
    type: 'expense', currency: 'CNY', amountCents: 42000, note: '往返机票', occurredAt: timestamp,
    categoryId: 'child', tagIds: ['missing'],
  })
  const version = ledgerVersion()
  const parent = legacyCategoryTagId('root')
  const child = legacyCategoryTagId('child')
  assert.deepEqual(getEntry(agent, 'flight').tagIds, [parent, child])
  assert.equal(listTags(agent).length, 3)
  assert.ok(listTags(agent).every((tag) => !('kind' in tag)))
  assert.throws(() => createEntry(agent, { tagNames: ['旅行'], amountCents: 42 }), /ambiguous/)
  assert.throws(() => createTag(agent, { name: '旅行' }), /ambiguous/)
  assert.equal(ledgerVersion(), version)

  updateTag(agent, child, { name: '航班' })
  assert.equal(getEntityRow(child)?.rev, 10)
  assert.deepEqual(getEntry(agent, 'flight').tagNames, ['旅行', '航班'])
  mergeTag(agent, parent, 'income')
  assert.deepEqual(getEntry(agent, 'flight').tagIds, ['income', child])
  assert.ok(!('categoryId' in getEntry(agent, 'flight')))
  deleteTag(agent, child)
  assert.equal(listTags(agent).length, 1)
  assert.deepEqual(getEntry(agent, 'flight').tagIds, ['income'])
  assert.equal(ledgerInfo(agent).savingsCents, -42000)
  assert.ok(listEntityRows('category').every((row) => row.rev === base.rev))
})

test('legacy references follow merge chains across entries and schedules', () => {
  const bookId = getBook(agent).id
  const a = createTag(agent, { name: 'A' })
  const b = createTag(agent, { name: 'B' })
  const c = createTag(agent, { name: 'C' })
  mergeTag(agent, a.id, b.id)
  mergeTag(agent, b.id, c.id)
  function legacy(entity: EntityType, id: string, data: Record<string, unknown>) {
    putEntity(entity, {
      ...data, id, bookId, rev: 2, createdAt: timestamp, updatedAt: timestamp, deletedAt: null,
    })
  }
  const late = { type: 'expense', currency: 'CNY', amountCents: 120, note: '', tagIds: [a.id, b.id] }
  legacy('entry', 'late-entry', { ...late, occurredAt: timestamp })
  legacy('subscription', 'late-sub', { ...late, enabled: false })
  legacy('tag', 'late-tag', { name: 'Late', color: '#000000', linkedTagIds: [a.id, b.id] })
  assert.deepEqual(listSubscriptions(agent)[0].tagIds, [c.id])
  assert.deepEqual(listEntries(agent, {})[0].tagIds, [c.id])
  assert.deepEqual(listTags(agent, 'Late')[0].linkedTagIds, [c.id])
  deleteTag(agent, c.id)
  assert.deepEqual(listSubscriptions(agent)[0].tagIds, [])
  assert.deepEqual(listEntries(agent, { untagged: true })[0].tagIds, [])
})

function mcpClient() {
  const app = new Hono()
  mountMcp(app)
  const { token } = issueAssistant('test')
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
        structuredContent?: Record<string, unknown>
        isError?: boolean
      }
    }
    return result
  }
  return { app, rpc }
}

test('MCP create_tag creates tags without entries and reuses existing tags unchanged', async () => {
  const { rpc } = mcpClient()
  const create = (args: Record<string, unknown>) => rpc('tools/call', { name: 'create_tag', arguments: args })
  const food = await create({ name: '餐饮' })
  assert.ok(!food.isError, food.content[0].text)
  const foodId = JSON.parse(food.content[0].text).tag.id
  const result = await create({ name: ' Coffee ', color: '#123456', icon: 'coffee', linkedTagIds: [foodId] })
  assert.ok(!result.isError, result.content[0].text)
  const { tag, created } = JSON.parse(result.content[0].text)
  assert.equal(created, true)
  assert.deepEqual(result.structuredContent, { tag, created })
  assert.equal(tag.name, 'Coffee')
  assert.equal(tag.color, '#123456')
  assert.equal(tag.icon, 'coffee')
  assert.deepEqual(tag.linkedTagIds, [foodId])
  const listed = await rpc('tools/call', { name: 'list_tags', arguments: { query: 'coffee' } })
  assert.deepEqual(listed.structuredContent, { tags: [tag] })
  const version = ledgerVersion()
  const duplicate = await create({ name: 'COFFEE', color: '#ffffff', linkedTagIds: [] })
  assert.deepEqual(duplicate.structuredContent, { tag, created: false })
  assert.equal(ledgerVersion(), version)
  assert.deepEqual(ledgerInfo(agent).counts, { tags: 2, entries: 0, subscriptions: 0 })
})

test('MCP create_tag rejects invalid or privileged fields and cannot restore an archived tag', async () => {
  const { rpc } = mcpClient()
  const tag = createTag(agent, { name: 'Coffee' })
  updateTag(agent, tag.id, { archived: true })
  const archivedVersion = ledgerVersion()
  const archived = await rpc('tools/call', { name: 'create_tag', arguments: { name: 'coffee' } })
  assert.equal(archived.isError, true)
  assert.match(archived.content[0].text, /archived/i)
  for (const args of [
    { name: '   ' },
    { name: 'Tea', color: 'invalid' },
    { name: 'Tea', linkedTagIds: ['missing'] },
    { name: 'Tea', kind: 'expense' },
    { name: 'Tea', id: tag.id },
    { name: 'Tea', archived: true },
    { name: 'Tea', linkedTagIds: [tag.id] },
  ]) {
    const result = await rpc('tools/call', { name: 'create_tag', arguments: args })
    assert.equal(result.isError, true, JSON.stringify(args))
  }
  assert.equal(ledgerVersion(), archivedVersion)
  assert.equal(listTags(agent, 'Coffee', true)[0].archived, true)
})

test('MCP HTTP exposes shared tag tools and rejects retired fields before writing', async () => {
  const { app, rpc } = mcpClient()
  const version = ledgerVersion()
  assert.equal((await app.request('/mcp', { method: 'POST' })).status, 401)
  const { tools } = await rpc('tools/list')
  const names = tools.map((tool) => tool.name)
  assert.ok(names.includes('propose_changes'))
  assert.ok(names.includes('create_tag'), 'missing create_tag tool')
  for (const name of ['update_tag', 'merge_tag', 'delete_tag']) assert.ok(!names.includes(name))
  assert.doesNotMatch(JSON.stringify(tools), /categor(y|ies)/)
  const invalid = await rpc('tools/call', {
    name: 'record_transaction', arguments: { requestId:'old', note:'旅行', type: 'expense', amountCents: 123, categoryId: 'obsolete' },
  })
  assert.equal(invalid.isError, true)
  assert.equal(ledgerVersion(), version)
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

test('MCP and owner share the only book, while receipts and approvals remain per assistant', async () => {
  const app = new Hono()
  mountAssistants(app)
  mountApprovals(app)
  mountMcp(app)
  const first = issueAssistant('First')
  const second = issueAssistant('Second')
  const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    assert.equal(res.status, 200)
    const { result } = await res.json() as {
      result: { content: { text: string }[]; isError?: boolean }
    }
    if (result.isError) throw new Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const input = { requestId: 'one', type: 'expense', note: 'tea', amountCents: 120 }
  const { entry } = await rpc(first.token, 'record_transaction', input)
  assert.equal(entry.bookId, getBook(agent).id)
  assert.equal((await rpc(first.token, 'record_transaction', input)).replayed, true)
  const separate = await rpc(second.token, 'record_transaction', input)
  assert.notEqual(separate.entry.id, entry.id)
  assert.equal(separate.entry.bookId, entry.bookId)
  assert.equal(listEntries(agent, {}).length, 2)
  const proposal = { reason: 'fix typo', changes: [{ action: 'update_entry', id: entry.id, note: 'Tea' }] }
  const version = ledgerVersion()
  const { request } = await rpc(first.token, 'propose_changes', proposal)
  assert.deepEqual(await (await app.request('/v1/assistant/pending')).json(), { count: 1, version })
  assert.equal(getEntry(agent, entry.id).note, 'tea')
  await assert.rejects(rpc(second.token, 'get_change_request', { id: request.id }), /not found/)
  const approve = (id: string) =>
    app.request('/v1/assistant/requests/' + id + '/decision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    })
  createEntry(agent, { amountCents: 90 })
  assert.equal((await approve(request.id)).status, 409)
  assert.equal(getEntry(agent, entry.id).note, 'tea')
  const fresh = (await rpc(first.token, 'propose_changes', proposal)).request
  assert.equal((await approve(fresh.id)).status, 200)
  assert.equal(getEntry(agent, entry.id).note, 'Tea')
  assert.equal((await approve(fresh.id)).status, 409)
  await app.request('/v1/assistant/devices/' + first.deviceId + '/revoke', { method: 'POST' })
  assert.deepEqual(await (await app.request('/v1/assistant/requests')).json(), { requests: [] })
  assert.equal((await app.request('/mcp', { method: 'POST', headers: {
    Authorization: 'Bearer ' + first.token,
  } })).status, 401)
  assert.equal((await rpc(second.token, 'get_entry', { id: entry.id })).entry.note, 'Tea')
})
