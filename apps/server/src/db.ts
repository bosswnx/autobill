import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { Book, EntityType, LedgerRecord } from '@autobill/shared'
import { APPROVAL_SCHEMA } from './mcp/approval-schema.ts'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
type Sqlite = import('better-sqlite3').Database

// The single ledger row owns the only permissible book ID. Derive the FK
// from the payload, so no caller can give a row two different owners.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS ledger (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  book_id TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ledger_entities (
  id TEXT PRIMARY KEY NOT NULL,
  entity TEXT NOT NULL CHECK (entity IN ('book', 'entry', 'tag', 'subscription', 'account', 'category')),
  payload TEXT NOT NULL CHECK (id IS json_extract(payload, '$.id')),
  book_id TEXT GENERATED ALWAYS AS (
    CASE WHEN entity = 'book' THEN id ELSE json_extract(payload, '$.bookId') END
  ) STORED NOT NULL REFERENCES ledger(book_id),
  rev INTEGER GENERATED ALWAYS AS (json_extract(payload, '$.rev')) STORED NOT NULL,
  updated_at TEXT GENERATED ALWAYS AS (json_extract(payload, '$.updatedAt')) STORED NOT NULL,
  deleted_at TEXT GENERATED ALWAYS AS (json_extract(payload, '$.deletedAt')) STORED,
  CHECK (entity <> 'book' OR COALESCE(deleted_at, '') = '')
);
CREATE INDEX IF NOT EXISTS ledger_by_type ON ledger_entities(entity, updated_at);

CREATE TRIGGER IF NOT EXISTS ledger_inserted AFTER INSERT ON ledger_entities
BEGIN
  UPDATE ledger SET version = version + 1;
END;
CREATE TRIGGER IF NOT EXISTS ledger_updated AFTER UPDATE ON ledger_entities
BEGIN
  UPDATE ledger SET version = version + 1;
END;

CREATE TABLE IF NOT EXISTS web_password (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  salt TEXT NOT NULL CHECK (length(salt) = 32),
  digest TEXT NOT NULL CHECK (length(digest) = 128)
);

CREATE TABLE IF NOT EXISTS assistant_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assistant_receipts (
  device_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  PRIMARY KEY (device_id, request_id)
);
`

export type EntityRow = {
  id: string
  entity: EntityType
  book_id: string
  updated_at: string
  rev: number
  deleted_at: string | null
  payload: string
}

let db: Sqlite

function hasTable(conn: Sqlite, name: string) {
  return Boolean(conn.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name))
}

// Read the old tables once, leaving the original data (including other
// accounts) untouched. No legacy device, user or space can select a book
// once the new ledger has been initialized.
function initialize(conn: Sqlite, importBookId?: string) {
  const existing = conn.prepare('SELECT book_id FROM ledger').pluck().get()
  if (existing) {
    if (importBookId && importBookId !== existing) {
      throw new Error('AUTOBILL_IMPORT_BOOK_ID does not match the initialized ledger.')
    }
    if (!conn.prepare("SELECT 1 FROM ledger_entities WHERE entity = 'book' AND id = ?").get(existing)) {
      throw new Error('Missing ledger metadata. Restore the database from backup.')
    }
    return
  }

  const legacy = hasTable(conn, 'entities')
  const books = legacy
    ? conn.prepare(`
        SELECT id, space_id FROM entities
        WHERE entity = 'book' AND COALESCE(deleted_at, '') = ''
      `).all() as { id: string; space_id: string }[]
    : []
  if (books.length > 1 && !importBookId) {
    throw new Error('Multiple legacy books found. Set AUTOBILL_IMPORT_BOOK_ID to the book to keep.')
  }
  const source = importBookId ? books.find((row) => row.id === importBookId) : books[0]
  if (importBookId && !source) {
    throw new Error('AUTOBILL_IMPORT_BOOK_ID did not match an active legacy book.')
  }
  if (!source) {
    if (legacy && conn.prepare("SELECT 1 FROM entities WHERE COALESCE(deleted_at, '') = '' LIMIT 1").get()) {
      throw new Error('Active legacy data without a book. Restore the original book before upgrading.')
    }
    const now = new Date().toISOString()
    const book: Book = {
      id: randomUUID(),
      name: '日常',
      currency: 'CNY',
      openingBalanceCents: 0,
      rev: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }
    conn.prepare('INSERT INTO ledger(singleton, book_id) VALUES (1, ?)').run(book.id)
    conn.prepare("INSERT INTO ledger_entities(id, entity, payload) VALUES (?, 'book', ?)").run(
      book.id,
      JSON.stringify(book),
    )
    return
  }

  conn.prepare('INSERT INTO ledger(singleton, book_id) VALUES (1, ?)').run(source.id)
  conn.prepare(`
    INSERT INTO ledger_entities (id, entity, payload)
    SELECT id, entity, payload FROM entities WHERE space_id = ? AND book_id = ?
  `).run(source.space_id, source.id)
  if (!conn.prepare("SELECT 1 FROM ledger_entities WHERE entity = 'book' AND id = ?").get(source.id)) {
    throw new Error('Invalid legacy book metadata. Restore the original book before upgrading.')
  }

  // Web and unscoped credentials must never become assistant credentials.
  if (conn.prepare("SELECT 1 FROM pragma_table_info('devices') WHERE name = 'scope'").get()) {
    conn.prepare(`
      INSERT INTO assistant_tokens (id, name, token_hash, created_at)
      SELECT device_id, name, token_hash, created_at FROM devices
      WHERE space_id = ? AND scope = 'assistant'
    `).run(source.space_id)
  }
  if (hasTable(conn, 'mcp_receipts')) {
    // Preserve insertion order for immediate corrections and retries, including
    // receipts for soft-deleted entries.
    conn.prepare(`
      INSERT INTO assistant_receipts (device_id, request_id, payload, entry_id)
      SELECT device_id, request_id, r.payload, entry_id FROM mcp_receipts r
      JOIN ledger_entities e ON e.id = r.entry_id AND e.entity = 'entry'
      WHERE r.space_id = ? ORDER BY r.rowid
    `).run(source.space_id)
  }
  if (hasTable(conn, 'assistant_requests')) {
    // A preview from the old version cannot authorize a write after migration.
    conn.prepare(`
      INSERT INTO assistant_reviews (
        id, device_id, device_name, base_version, reason, actions, preview,
        status, created_at, expires_at, decided_at
      )
      SELECT id, device_id, device_name, 0, reason, actions, preview,
        CASE status WHEN 'pending' THEN 'stale' ELSE status END,
        created_at, expires_at, decided_at
      FROM assistant_requests
      WHERE space_id = ? AND book_id = ? AND device_id IN (SELECT id FROM assistant_tokens)
    `).run(source.space_id, source.id)
  }
}

export function openDb(path: string, importBookId?: string): Sqlite {
  const conn = new Database(path)
  try {
    conn.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    conn.transaction(() => {
      conn.exec(SCHEMA)
      conn.exec(APPROVAL_SCHEMA)
      initialize(conn, importBookId)
    }).immediate()
    db = conn
    return conn
  } catch (error) {
    conn.close()
    throw error
  }
}

export function getDb(): Sqlite {
  return db
}

export function ledgerVersion(): number {
  return db.prepare('SELECT version FROM ledger').pluck().get() as number
}

export function readBook(): Book {
  const payload = db.prepare("SELECT payload FROM ledger_entities WHERE entity = 'book'").pluck().get()
  if (typeof payload !== 'string') throw new Error('Missing ledger metadata.')
  return JSON.parse(payload) as Book
}

export function listEntityRows(entity: EntityType): EntityRow[] {
  return db
    .prepare('SELECT * FROM ledger_entities WHERE entity = ? ORDER BY updated_at ASC')
    .all(entity) as EntityRow[]
}

export function getEntityRow(id: string): EntityRow | undefined {
  return db.prepare('SELECT * FROM ledger_entities WHERE id = ?').get(id) as EntityRow | undefined
}

export function putEntity<T extends LedgerRecord>(entity: EntityType, payload: T): void {
  const result = db.prepare(`
    INSERT INTO ledger_entities(id, entity, payload) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload
    WHERE ledger_entities.entity = excluded.entity
  `).run(payload.id, entity, JSON.stringify(payload))
  if (result.changes !== 1) throw new Error('conflicting entity id')
}

export function withTxn<T>(fn: () => T): T {
  return db.transaction(fn).immediate()
}
