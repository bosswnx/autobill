import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import {
  periodOf,
  scheduledEntryId,
  type Entry,
  type LedgerSnapshot,
  type Subscription,
  type Tag,
} from '@autobill/shared'
import { getDb, ledgerVersion, openDb, putEntity } from '../src/db.ts'
import { mountLedger } from '../src/ledger.ts'
import { createEntry, getEntry, ledgerInfo } from '../src/mcp/store.ts'

const app = new Hono()
mountLedger(app)
const assistant = { deviceKey: 'mcp-test' }
const expense = {
  type: 'expense',
  amountCents: 1200,
  currency: 'CNY',
  tagIds: [],
  accountId: '',
  toAccountId: null,
  occurredAt: '2025-01-02T00:00:00.000Z',
  note: 'Lunch',
  remark: 'Receipt',
}
const payment = {
  returnKind: 'aa',
  amountCents: 300,
  occurredAt: '2025-01-02T01:00:00.000Z',
  note: 'Shared lunch',
}

beforeEach(() => {
  openDb(':memory:')
})
afterEach(() => {
  getDb().close()
})

function request(body?: unknown) {
  return app.request('/v1/ledger', body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function read<T = unknown>(action?: string, input?: unknown, id?: string) {
  const response = await request(action ? { action, input, id } : undefined)
  assert.equal(response.status, 200, action)
  return await response.json() as LedgerSnapshot & { result: T }
}

async function reject(body: unknown, error: string) {
  const before = ledgerVersion()
  const response = await request(body)
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { error })
  assert.equal(ledgerVersion(), before)
}

test('the web page and assistant read and write the same server ledger', async () => {
  const empty = await read()
  assert.deepEqual(empty.entries, [])
  const first = createEntry(assistant, { amountCents: 500 })
  const next = await read()
  assert.equal(next.entries[0].id, first.id)
  assert.ok(next.version > empty.version)

  const saved = await read<Entry>('createEntry', expense)
  assert.ok(saved.entries.every((row) => row.bookId === empty.book.id))
  assert.equal(saved.entries.length, 2)
  assert.equal(getEntry(assistant, saved.result.id).remark, expense.remark)
  const edited = await read<Entry>('updateEntry', { type: 'income' }, saved.result.id)
  assert.equal(edited.result.rev, 2)
  assert.equal(edited.result.note, expense.note)
  const adjusted = await read('setSavings', { cents: 5000 })
  assert.equal(adjusted.book.id, empty.book.id)
  assert.equal(adjusted.book.openingBalanceCents, 4300)
  assert.equal(ledgerInfo(assistant).savingsCents, 5000)
  const deleted = await read('deleteEntry', undefined, first.id)
  assert.deepEqual(deleted.entries.map((row) => row.id), [saved.result.id])
})

test('the web API accepts only explicit ledger actions and rejects injected ownership or metadata', async () => {
  for (const action of ['createBook', 'replace', 'sync', 'issueAssistant', 'write']) {
    await reject({ action }, 'invalid_input')
  }
  for (const extra of [
    { bookId: 'other' }, { id: 'other' }, { deletedAt: null }, { rev: 2 },
    { amountCents: 1.5 }, { amountCents: -1 }, { occurredAt: '2025-02-30T00:00:00Z' },
  ]) {
    await reject({ action: 'createEntry', input: { ...expense, ...extra } }, 'invalid_input')
  }
  await reject({ action: 'createEntry', input: { ...expense, tagIds: ['unknown'] } }, 'invalid_operation')
  await reject({ action: 'createEntry', input: { ...expense, entryKind: 'reimbursement' } }, 'invalid_link')
  assert.deepEqual((await read()).entries, [])
  await read('createEntry', expense)
  await reject({ action: 'setSavings', input: { cents: Number.MAX_SAFE_INTEGER } }, 'invalid_operation')
  assert.equal((await read()).book.openingBalanceCents, 0)
})

test('the web return editor cannot over-credit, reparent, or delete a linked purchase', async () => {
  const { result: purchase } = await read<Entry>('createEntry', expense)
  const { result: receipt } = await read<Entry>('createLinkedReturn', payment, purchase.id)
  assert.equal(receipt.originalEntryId, purchase.id)
  assert.equal(getEntry(assistant, purchase.id).remainingCents, 900)
  await reject({ action: 'deleteEntry', id: purchase.id }, 'has_returns')
  await reject({ action: 'updateEntry', id: receipt.id, input: { note: 'edit' } }, 'invalid_link')
  await reject({
    action: 'linkExistingReturn', id: receipt.id, input: { ...payment, originalEntryId: 'other' },
  }, 'invalid_link')
  await reject({
    action: 'createLinkedReturn', id: purchase.id, input: { ...payment, amountCents: 901 },
  }, 'exceeds_original')
  await read('updateLinkedReturn', { ...payment, amountCents: 1200 }, receipt.id)
  assert.equal(getEntry(assistant, purchase.id).remainingCents, 0)
  await read('deleteEntry', undefined, receipt.id)
  assert.equal(getEntry(assistant, purchase.id).remainingCents, 1200)
})

test('legacy foreign entries retain currency and a legacy repayment is linked in place', async () => {
  const { result: source } = await read<Entry>('createEntry', expense)
  const original = { ...source, currency: 'USD' }
  putEntity('entry', original)
  putEntity<Entry>('entry', {
    ...original, id: 'old', type: 'income', amountCents: 200, entryKind: 'reimbursement',
  })
  await read('updateEntry', { note: 'Restaurant', currency: 'USD' }, original.id)
  const linked = await read<Entry>('linkExistingReturn', { ...payment, originalEntryId: original.id }, 'old')
  assert.equal(linked.entries.length, 2)
  assert.equal(linked.result.id, 'old')
  assert.equal(linked.result.currency, 'USD')
  const added = await read<Entry>('createLinkedReturn', payment, original.id)
  assert.equal(added.result.currency, 'USD')
})

test('web tag selection is exact, merges redirect filters, and due postings survive retries and deletion', async () => {
  const { result: target } = await read<Tag>('createTag', { name: 'Meals' })
  const { result: tag } = await read<Tag>('createTag', { name: 'Coffee', linkedTagIds: [target.id] })
  const { result: entry } = await read<Entry>('createEntry', { ...expense, tagIds: [tag.id] })
  assert.deepEqual(entry.tagIds, [tag.id])
  const today = new Date()
  const { result: sub } = await read<Subscription>('createSubscription', {
    type: 'expense',
    amountCents: 200,
    tagIds: [tag.id],
    times: [{ id: 'monthly', month: 1, day: today.getDate(), hour: 0, minute: 0 }],
    enabled: false,
  })
  const merged = await read('mergeTags', { targetId: target.id }, tag.id)
  assert.equal(merged.redirects[tag.id], target.id)
  assert.deepEqual(merged.subscriptions[0].tagIds, [target.id])
  assert.deepEqual(merged.entries[0].tagIds, [target.id])
  assert.equal((await read('fireDueSubscriptions')).result, 0)
  await read('updateSubscription', { enabled: true }, sub.id)
  const archived = await read('updateTag', { archived: true }, target.id)
  assert.equal(archived.tags[0].archived, true)
  const posted = await read('fireDueSubscriptions')
  assert.equal(posted.result, 1)
  const occurrence = posted.entries.find((row) => row.id !== entry.id)!
  assert.ok(occurrence.id.startsWith(sub.id + ':'))
  assert.deepEqual(occurrence.tagIds, [target.id])
  assert.equal((await read('fireDueSubscriptions')).result, 0)
  await read('deleteEntry', undefined, occurrence.id)
  assert.equal((await read('fireDueSubscriptions')).result, 0)
  const removed = await read('deleteTag', undefined, target.id)
  assert.deepEqual(removed.subscriptions[0].tagIds, [])
  assert.deepEqual(removed.entries[0].tagIds, [])
  assert.deepEqual((await read('deleteSubscription', undefined, sub.id)).subscriptions, [])
})

test('the previous subscription id format also prevents posting an occurrence twice', async () => {
  const now = new Date()
  const { result: sub } = await read<Subscription>('createSubscription', {
    type: 'income',
    amountCents: 500,
    times: [{ id: 'weekly', cadence: 'weekly', month: 1, day: now.getDay(), hour: 0, minute: 0 }],
  })
  const { result: existing } = await read<Entry>('createEntry', expense)
  putEntity('entry', { ...existing, id: scheduledEntryId(sub.id, periodOf('weekly', now)), deletedAt: now.toISOString() })
  assert.equal((await read('fireDueSubscriptions')).result, 0)
})
