import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import Database from 'better-sqlite3'
import { legacyCategoryTagId } from '@autobill/shared'
import { hashSecret } from '../src/crypto.ts'
import { getDb, ledgerVersion, listEntityRows, openDb, putEntity, readBook } from '../src/db.ts'
import { resolveAgent } from '../src/mcp/auth.ts'
import { createEntry, ledgerInfo, listEntries, setSavings } from '../src/mcp/store.ts'

const now = '2026-01-12T07:30:00.000Z'
const meta = { rev: 1, createdAt: now, updatedAt: now, deletedAt: null }
const agent = { deviceKey: 'web' }

function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'autobill-single-'))
  const file = join(folder, 'autobill.sqlite')
  t.after(() => {
    if (getDb()?.open) getDb().close()
    rmSync(folder, { recursive: true, force: true })
  })
  return file
}

function legacy(file: string) {
  const db = new Database(file)
  db.exec(`
    CREATE TABLE entities (id TEXT PRIMARY KEY, space_id TEXT, entity TEXT, book_id TEXT, deleted_at TEXT, payload TEXT);
    CREATE TABLE devices (device_id TEXT, name TEXT, token_hash TEXT, scope TEXT, created_at TEXT, space_id TEXT);
    CREATE TABLE mcp_receipts (space_id TEXT, device_id TEXT, request_id TEXT, entry_id TEXT, payload TEXT);
    CREATE TABLE assistant_requests (
      id TEXT, space_id TEXT, book_id TEXT, device_id TEXT, device_name TEXT, reason TEXT,
      actions TEXT, preview TEXT, status TEXT, created_at TEXT, expires_at TEXT, decided_at TEXT
    );
  `)
  function row(space: string, bookId: string, kind: string, id: string, value: Record<string, unknown>) {
    const payload = { id, ...meta, ...(kind === 'book' ? {} : { bookId }), ...value }
    db.prepare('INSERT INTO entities VALUES (?, ?, ?, ?, ?, ?)').run(
      id, space, kind, bookId, payload.deletedAt, JSON.stringify(payload),
    )
  }
  function book(space: string, id: string) {
    row(space, id, 'book', id, { currency: 'CNY', name: '日常', openingBalanceCents: 125 })
  }
  function token(space: string, id: string, scope: string) {
    db.prepare('INSERT INTO devices VALUES (?, ?, ?, ?, ?, ?)').run(id, id, hashSecret(id), scope, now, space)
  }
  function entry(space: string, bookId: string, id: string) {
    row(space, bookId, 'entry', id, {
      type: 'expense', amountCents: 10, occurredAt: now, note: 'Tea', categoryId: 'food', tagIds: [],
    })
  }
  return { db, row, book, entry, token }
}

test('a new database initializes once, forbids a second book and never needs devices or a log', (t) => {
  const file = fixture(t)
  const conn = openDb(file)
  const book = readBook()
  const version = ledgerVersion()
  assert.equal(book.name, '日常')
  assert.equal(conn.prepare(`
    SELECT count(*) FROM sqlite_schema WHERE name IN ('spaces', 'devices', 'changes', 'entities')
  `).pluck().get(), 0)
  assert.throws(() => putEntity('book', { ...book, id: 'other' }), /FOREIGN KEY/)
  assert.throws(() => putEntity('book', { ...book, deletedAt: now }), /CHECK constraint/)
  assert.throws(() => putEntity('entry', { ...meta, id: 'x', bookId: 'other' }), /FOREIGN KEY/)
  assert.equal(ledgerVersion(), version)
  setSavings(agent, 1000)
  conn.close()
  openDb(file)
  assert.equal(readBook().id, book.id)
  assert.equal(ledgerInfo(agent).savingsCents, 1000)
  assert.equal(ledgerVersion(), version + 1)
})

test('a single legacy book migrates once, preserving IDs, categories and credentials for assistants only', (t) => {
  const file = fixture(t)
  const old = legacy(file)
  old.book('first', 'active')
  old.row('first', 'active', 'category', 'food', { name: 'Food', kind: 'expense', parentId: null })
  old.row('first', 'active', 'tag', 'tag', { name: 'Trip', color: '#123456' })
  old.row('first', 'active', 'subscription', 'sub', { tagIds: ['tag'], enabled: false })
  old.entry('first', 'active', 'one')
  old.entry('first', 'active', 'two')
  old.entry('first', 'active', 'three')
  old.row('first', 'active', 'entry', 'deleted', { deletedAt: now, tagIds: [] })
  old.token('first', 'mcp-first', 'assistant')
  old.token('first', 'browser', 'web')
  old.token('first', 'legacy', 'legacy')
  old.token('unrelated', 'mcp-other', 'assistant')
  old.db.exec(`
    INSERT INTO mcp_receipts VALUES ('first', 'mcp-first', 'r1', 'one', '{}');
    INSERT INTO mcp_receipts VALUES ('first', 'mcp-first', 'r2', 'deleted', '{}');
    INSERT INTO assistant_requests VALUES (
      'review', 'first', 'active', 'mcp-first', 'assistant', 'test', '[]', '[]', 'pending', 'now', 'later', NULL
    );
  `)
  old.db.close()

  const conn = openDb(file)
  assert.equal(readBook().id, 'active')
  const auth = resolveAgent('Bearer mcp-first')
  assert.ok(auth)
  assert.equal(auth.deviceKey, 'mcp-first')
  for (const token of ['browser', 'legacy', 'mcp-other']) assert.equal(resolveAgent('Bearer ' + token), undefined)
  const info = ledgerInfo(auth)
  assert.deepEqual(info.counts, { entries: 3, tags: 2, subscriptions: 1 })
  assert.equal(info.savingsCents, 95)
  assert.deepEqual(listEntries(auth, {})[0].tagIds, [legacyCategoryTagId('food')])
  assert.equal(listEntityRows('entry').length, 4)
  assert.deepEqual(conn.prepare('SELECT request_id FROM assistant_receipts ORDER BY rowid').pluck().all(), ['r1', 'r2'])
  assert.equal(conn.prepare('SELECT status FROM assistant_reviews').pluck().get(), 'stale')
  createEntry(agent, { amountCents: 25 })
  conn.prepare('DELETE FROM assistant_tokens WHERE id = ?').run(auth.deviceKey)
  conn.close()
  openDb(file, 'active')
  assert.equal(ledgerInfo(agent).counts.entries, 4)
  assert.equal(resolveAgent('Bearer mcp-first'), undefined)
  assert.equal(getDb().prepare('SELECT COUNT(*) FROM assistant_reviews').pluck().get(), 0)
})

test('an ambiguous upgrade requires an explicit book and cannot mix or subsequently switch books', (t) => {
  const file = fixture(t)
  const old = legacy(file)
  old.book('one', 'a')
  old.book('two', 'b')
  old.book('two', 'c')
  old.entry('one', 'a', 'private')
  old.entry('two', 'b', 'chosen')
  old.entry('two', 'c', 'other')
  old.token('one', 'mcp-first', 'assistant')
  old.token('two', 'mcp-second', 'assistant')
  old.db.close()
  assert.throws(() => openDb(file), /AUTOBILL_IMPORT_BOOK_ID/)
  assert.throws(() => openDb(file, 'missing'), /AUTOBILL_IMPORT_BOOK_ID/)
  const conn = openDb(file, 'b')
  assert.equal(readBook().id, 'b')
  assert.deepEqual(listEntries(agent, {}).map((entry) => entry.id), ['chosen'])
  assert.equal(resolveAgent('Bearer mcp-first'), undefined)
  assert.equal(resolveAgent('Bearer mcp-second')?.deviceKey, 'mcp-second')
  assert.equal(conn.prepare("SELECT COUNT(*) FROM entities WHERE entity = 'entry'").pluck().get(), 3)
  conn.close()
  assert.throws(() => openDb(file, 'a'), /AUTOBILL_IMPORT_BOOK_ID/)
  openDb(file)
  assert.equal(readBook().id, 'b')
})

test('a missing legacy book fails closed without deleting orphaned entries', (t) => {
  const file = fixture(t)
  const old = legacy(file)
  old.entry('one', 'lost', 'entry')
  old.db.close()
  assert.throws(() => openDb(file), /without a book/)
  const original = new Database(file)
  assert.equal(original.prepare('SELECT COUNT(*) FROM entities').pluck().get(), 1)
  assert.equal(original.prepare("SELECT COUNT(*) FROM sqlite_schema WHERE name='ledger'").pluck().get(), 0)
  original.close()
})
