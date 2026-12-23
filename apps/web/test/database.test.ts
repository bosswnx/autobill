import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { legacyCategoryTagId, type Change, type LegacyEntry } from '@autobill/shared'
import Dexie from 'dexie'
import { db, migrateLegacyDb } from '../src/db/database'
import { fireDueSubscriptions } from '../src/db/fireSubscriptions'
import {
  createBook,
  createEntry,
  createSubscription,
  createTag,
  deleteTag,
  mergeTags,
  updateEntry,
  updateTag,
} from '../src/db/mutations'
import { readEntry, readLedger, readTagRedirects, readTags } from '../src/db/projection'
import { wipeAllLocalData } from '../src/db/wipe'
import { loadSmartViews, saveSmartViews } from '../src/lib/tags'
import { applyChange, unsyncedChanges } from '../src/sync/apply'
import { finishConnect, runSync } from '../src/sync/engine'
import { clearSession, getSession, saveSession } from '../src/sync/session'

const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
})

const when = '2025-06-01T10:00:00.000Z'
const meta = { bookId: 'legacy', rev: 1, createdAt: when, updatedAt: when, deletedAt: null }
const draft = {
  amountCents: 1250,
  currency: 'CNY',
  accountId: '',
  toAccountId: null,
  note: 'Lunch',
  remark: 'receipt',
  occurredAt: when,
  type: 'expense' as const,
}

test('v5 ledger reopens with shared tags and keeps distinct identities, raw rows and sync cursor', async () => {
  const old = new Dexie('autobill')
  old.version(5).stores({
    books: 'id, updatedAt',
    accounts: 'id, bookId, updatedAt',
    tags: 'id, bookId, kind, name, updatedAt',
    categories: 'id, bookId, parentId, kind, name, updatedAt',
    entries: 'id, bookId, occurredAt, accountId, *tagIds, updatedAt',
    changes: 'id, bookId, createdAt, entity, entityId, seq',
    subscriptions: 'id, bookId, updatedAt',
    meta: 'key',
  })
  const root = { ...meta, id: 'food', name: 'Food', kind: 'expense', color: '#123456', parentId: null }
  await old.table('categories').bulkPut([root, { ...root, id: 'cafe', parentId: 'food', name: 'Cafe' }])
  const tag = { ...meta, id: 'meal', name: 'Food', kind: 'income', color: '#654321' }
  await old.table('tags').bulkPut([tag, { ...tag, id: 'other', kind: 'expense' }])
  const entry = { ...meta, ...draft, id: 'e', tagIds: ['meal', 'meal'], categoryId: 'cafe' }
  await old.table('entries').put(entry)
  await old.table('meta').put({ key: 'sync', cursor: '9' })
  await old.table('changes').put({
    id: 'first',
    entity: 'entry',
    entityId: 'e',
    payload: entry,
    rev: 1,
    bookId: 'legacy',
    deviceId: 'old',
    createdAt: when,
    seq: 9,
  })
  old.close()

  const parentId = legacyCategoryTagId('food')
  const childId = legacyCategoryTagId('cafe')
  const ledger = await readLedger('legacy')
  assert.equal(ledger.tags.filter((row) => row.name === 'Food').length, 3)
  assert.deepEqual(ledger.entries[0].tagIds, ['meal', parentId, childId])
  assert.ok(ledger.tags.every((row) => !('kind' in row)))
  assert.ok(!('categoryId' in ledger.entries[0]))
  assert.deepEqual(await db.entries.get('e'), entry)
  assert.equal((await getSession())?.cursor, '9')
  assert.equal((await db.changes.get('first'))?.seq, 9)
  assert.deepEqual(await unsyncedChanges(), [])

  await updateTag(childId, { name: 'Coffee', archived: true })
  assert.deepEqual((await readEntry('e'))?.tagIds, ['meal', parentId, childId])
  await mergeTags(parentId, 'meal')
  await updateEntry('e', { ...draft, type: 'income', tagIds: [childId] })
  assert.deepEqual((await readEntry('e'))?.tagIds, [childId])
  assert.ok(!('categoryId' in (await db.entries.get('e'))!))
  assert.ok((await db.tags.get(parentId))?.deletedAt)
  assert.equal((await readTags('legacy')).find((row) => row.id === childId)?.name, 'Coffee')
  assert.equal((await readTags('legacy')).length, 3)
  assert.ok((await unsyncedChanges()).every((row) => row.seq === null && row.entity !== 'category'))
})

test('old sync data can arrive out of order, replay safely, and respect tag tombstones', async () => {
  const entry: LegacyEntry = { ...meta, ...draft, id: 'remote', categoryId: 'bus', tagIds: [] }
  const category = { ...meta, id: 'bus', parentId: null, kind: 'expense', name: 'Bus', color: '#123456' }
  const changes: Change[] = [entry, category].map((row, index) => ({
    id: 'remote-' + row.id,
    bookId: row.bookId,
    entity: index ? 'category' : 'entry',
    entityId: row.id,
    payload: row,
    rev: 1,
    deviceId: 'remote',
    createdAt: when,
    seq: 10 + index,
  }))
  const before = (await unsyncedChanges()).length
  await applyChange(changes[0])
  assert.deepEqual((await readEntry('remote'))?.tagIds, [])
  await applyChange(changes[1])
  const tagId = legacyCategoryTagId('bus')
  assert.deepEqual((await readEntry('remote'))?.tagIds, [tagId])
  assert.equal((await unsyncedChanges()).length, before)
  await deleteTag(tagId)
  for (const change of changes) await applyChange(change)
  assert.deepEqual((await readEntry('remote'))?.tagIds, [])
  assert.ok(!(await readTags('legacy')).some((row) => row.id === tagId))
  assert.equal((await db.changes.get('remote-bus'))?.seq, 11)
})

test('merge and delete preserve entries and update links, subscriptions and saved filters', async () => {
  const { id: bookId } = await createBook('Shared')
  const extra = await createTag(bookId, 'Travel')
  const source = await createTag(bookId, 'Coffee', undefined, null, [extra.id])
  const target = await createTag(bookId, 'Drinks', undefined, null, [source.id])
  await updateTag(extra.id, { linkedTagIds: [source.id, target.id] })
  const expense = await createEntry({ ...draft, bookId, tagIds: [source.id, target.id] })
  const income = await createEntry({ ...draft, bookId, type: 'income', tagIds: [source.id] })
  const today = new Date()
  const sub = await createSubscription({
    bookId,
    tagIds: [source.id],
    note: 'Subscription',
    type: 'income',
    amountCents: 20,
    currency: 'CNY',
    enabled: true,
    times: [{ id: 'time', month: 1, day: today.getDate(), hour: 0, minute: 0 }],
  })
  saveSmartViews(bookId, [{ name: 'Trip', filter: { tagIds: [source.id, target.id] }, query: '' }])

  await updateTag(target.id, { archived: true })
  await assert.rejects(mergeTags(source.id, target.id))
  assert.equal((await readLedger(bookId)).tags.length, 3)
  await updateTag(target.id, { archived: false })
  await mergeTags(source.id, target.id)
  assert.deepEqual((await db.tags.get(extra.id))?.linkedTagIds, [target.id])
  assert.deepEqual((await db.tags.get(target.id))?.linkedTagIds, [extra.id])
  assert.deepEqual((await readEntry(income.id))?.tagIds, [target.id])
  assert.deepEqual((await readEntry(expense.id))?.tagIds, [target.id])
  assert.deepEqual((await db.subscriptions.get(sub.id))?.tagIds, [target.id])
  assert.deepEqual(loadSmartViews(bookId)[0].filter.tagIds, [target.id])

  await fireDueSubscriptions(today)
  await fireDueSubscriptions(today)
  const rows = (await readLedger(bookId)).entries
  assert.equal(rows.length, 3)
  assert.ok(rows.every((row) => row.tagIds.length === 1 && row.tagIds[0] === target.id))
  await deleteTag(target.id)
  const after = (await readLedger(bookId)).entries
  assert.equal(after.length, 3)
  assert.ok(after.every((row) => !row.tagIds.length))
  assert.deepEqual((await db.subscriptions.get(sub.id))?.tagIds, [])
  assert.deepEqual((await db.tags.get(extra.id))?.linkedTagIds, [])
  assert.equal(
    after.reduce((total, row) => total + row.amountCents, 0),
    2520,
  )
})

test('delayed edits and subscriptions follow a chain of merges on another device', async () => {
  const { id: bookId } = await createBook('Delayed changes')
  const old = await createTag(bookId, 'Café')
  assert.equal((await createTag(bookId, ' CAFÉ ')).id, old.id)
  const middle = await createTag(bookId, 'Coffee')
  const final = await createTag(bookId, 'Food')
  const entry = await createEntry({ ...draft, bookId, tagIds: [old.id] })
  const date = new Date()
  const sub = await createSubscription({
    bookId,
    tagIds: [old.id],
    note: 'Subscription',
    type: 'expense',
    amountCents: 200,
    currency: 'CNY',
    enabled: true,
    times: [{ id: 'time', month: 1, day: date.getDate(), hour: 0, minute: 0 }],
  })

  await mergeTags(old.id, middle.id)
  await mergeTags(middle.id, final.id)
  assert.equal((await db.tags.get(old.id))?.mergedIntoId, middle.id)
  assert.deepEqual(await readTagRedirects(bookId), { [old.id]: final.id, [middle.id]: final.id })
  const timestamp = new Date(Date.now() + 60_000).toISOString()
  for (const row of [entry, sub]) {
    await applyChange({
      id: 'delayed-' + row.id,
      bookId,
      entity: 'enabled' in row ? 'subscription' : 'entry',
      entityId: row.id,
      payload: { ...row, updatedAt: timestamp, rev: 5 },
      rev: 5,
      deviceId: 'other',
      createdAt: timestamp,
      seq: 50,
    })
  }
  assert.deepEqual((await readEntry(entry.id))?.tagIds, [final.id])
  await fireDueSubscriptions(date)
  const records = (await readLedger(bookId)).entries
  assert.equal(records.length, 2)
  assert.ok(records.every((row) => row.tagIds.length === 1 && row.tagIds[0] === final.id))
  await updateEntry(entry.id, { ...draft, tagIds: [old.id, middle.id, final.id] })
  const edited = await db.entries.get(entry.id)
  assert.deepEqual(edited?.tagIds, [final.id])
  assert.equal(edited?.updatedAt, timestamp)
  assert.equal(edited?.rev, 6)
  await deleteTag(final.id)
  assert.deepEqual(await readTagRedirects(bookId), {})
  assert.deepEqual((await db.subscriptions.get(sub.id))?.tagIds, [])
})

test('failed change logging rolls back the entire merge and leaves saved filters intact', async () => {
  const { id: bookId } = await createBook('Rollback')
  const source = await createTag(bookId, 'Transport')
  const target = await createTag(bookId, 'Travel')
  const expense = await createEntry({ ...draft, bookId, tagIds: [source.id] })
  saveSmartViews(bookId, [{ name: 'Travel', filter: { tagIds: [source.id] }, query: '' }])
  const count = await db.changes.count()
  let logged = 0
  function failSecondChange() {
    if (++logged === 2) throw new Error('Write failed')
  }
  db.changes.hook('creating', failSecondChange)
  try {
    await assert.rejects(mergeTags(source.id, target.id), /Write failed/)
  } finally {
    db.changes.hook('creating').unsubscribe(failSecondChange)
  }
  assert.equal(await db.changes.count(), count)
  assert.deepEqual(await db.entries.get(expense.id), expense)
  assert.deepEqual(await db.tags.get(source.id), source)
  assert.deepEqual(loadSmartViews(bookId)[0].filter.tagIds, [source.id])
})

test('a failed cloud download cannot activate uploads or replace local changes', async () => {
  await clearSession()
  const local = await createBook('Unsynced')
  const connected = {
    deviceToken: 'test',
    spaceId: 'cloud',
    isNewSpace: false,
    hasCloudData: true,
    cloudBookId: 'remote',
  }
  const fetch = globalThis.fetch
  const requests: object[] = []
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)).changes)
    return Response.json({ error: 'failed' }, { status: 500 })
  }
  try {
    await assert.rejects(finishConnect('https://autobill.invalid', connected, 'cloud'))
    await runSync()
  } finally {
    globalThis.fetch = fetch
  }
  assert.deepEqual(requests, [[]])
  assert.equal(await getSession(), undefined)
  assert.deepEqual(await db.books.get(local.id), local)
})

test('hosted wipe stays empty after a delayed sync and a restart with a pre-rename database', async () => {
  const local = await createBook('Original')
  saveSmartViews(local.id, [{ name: 'Inbox', filter: { untagged: true }, query: '' }])
  const old = new Dexie('tagbill')
  old.version(1).stores({ books: 'id' })
  await old.table('books').put(local)
  old.close()
  await saveSession({ serverUrl: 'https://autobill.invalid', deviceToken: 'test' })
  const fetch = globalThis.fetch
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  globalThis.fetch = async () => {
    started.resolve()
    return response.promise
  }
  try {
    const inFlight = runSync()
    await started.promise
    await wipeAllLocalData(true)
    response.resolve(
      Response.json({
        cursor: '125',
        acked: [],
        changes: [
          {
            id: 'stale',
            entity: 'book',
            entityId: local.id,
            bookId: local.id,
            payload: local,
            rev: 1,
            deviceId: 'remote',
            createdAt: when,
            seq: 125,
          },
        ],
      }),
    )
    await inFlight
  } finally {
    globalThis.fetch = fetch
  }
  await migrateLegacyDb()
  assert.equal(await getSession(), undefined)
  assert.equal(await db.books.count(), 0)
  assert.equal(await db.changes.count(), 0)
  assert.deepEqual(loadSmartViews(local.id), [])
  await wipeAllLocalData(false)
  assert.equal(await db.books.count(), 1)
  assert.equal(await db.entries.count(), 0)
})
