import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, test } from 'node:test'
import type { LedgerSnapshot } from '@autobill/shared'
import { createApp } from '../src/app.ts'
import { getDb, openDb } from '../src/db.ts'
import { loadConfig } from '../src/config.ts'

const password = randomUUID()
let app: ReturnType<typeof createApp>
beforeEach(() => {
  openDb(':memory:')
  app = createApp(password)
})
afterEach(() => getDb().close())

function request(path: string, body?: unknown, cookie = '', headers: Record<string, string> = {}) {
  return app.request('/v1/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function login() {
  const res = await request('login', { password }, '', { 'X-Forwarded-Proto': 'https' })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  const header = res.headers.get('set-cookie')!
  for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(header.includes(attr))
  assert.ok(!header.includes(password))
  assert.equal(res.headers.get('cache-control'), 'no-store')
  return header.split(';')[0]
}

test('password is required, old endpoints and web bearer access are removed', async () => {
  assert.throws(() => loadConfig({}), /AUTOBILL_PASSWORD/)
  assert.throws(() => createApp('   '), /AUTOBILL_PASSWORD/)
  for (const path of ['connect', 'replace', 'sync', 'mcp/token']) {
    assert.equal((await request(path, {})).status, 404)
  }
  for (const path of ['ledger', 'assistant/devices', 'assistant/requests', 'assistant/pending']) {
    const res = await request(path, undefined, '', { Authorization: 'Bearer ' + password })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  for (const path of ['ledger', 'assistant/devices', 'assistant/devices/1/revoke', 'assistant/requests/1/decision']) {
    assert.equal((await request(path, {})).status, 401)
  }
  assert.equal((await request('login', { password: 'wrong' })).status, 401)
  assert.equal((await request('login', { password }, '', { 'Content-Type': 'text/plain' })).status, 415)
  const cookie = await login()
  assert.equal((await request('ledger', undefined, cookie)).status, 200)
  assert.equal((await request('ledger', {}, cookie, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  assert.equal((await request('logout', {}, cookie)).status, 200)
  assert.equal((await request('ledger', undefined, cookie)).status, 401)
})

test('password sessions expire, and repeated bad passwords are throttled', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const cookie = await login()
  t.mock.timers.tick(12 * 60 * 60 * 1000)
  assert.equal((await request('ledger', undefined, cookie)).status, 401)
  for (let i = 0; i < 20; i++) assert.equal((await request('login', {})).status, 401)
  assert.equal((await request('login', {})).status, 429)
  t.mock.timers.tick(16 * 60 * 1000)
  await login()
})

test('one live ledger for password sessions and MCP, with independent authentication', async () => {
  const owner = await login()
  const second = await login()
  const read = async (cookie: string) => (await (await request('ledger', undefined, cookie)).json()) as LedgerSnapshot
  const original = await read(owner)
  assert.deepEqual(original.entries, [])
  const assistant = await request('assistant/devices', { name: 'test' }, owner)
  assert.equal(assistant.status, 201)
  const { deviceId, token } = await assistant.json() as { deviceId: string; token: string }
  assert.equal((await request('ledger', undefined, '', { Authorization: 'Bearer ' + token })).status, 401)
  assert.equal((await app.request('/mcp', { method: 'POST', headers: { Cookie: owner } })).status, 401)
  const mcp = (name: string, args: object) => app.request('/mcp', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const tagResponse = await mcp('create_tag', { name: '旅行' })
  const { result: tagResult } = await tagResponse.json() as {
    result: { structuredContent: { tag: { id: string } } }
  }
  const afterTag = await read(second)
  assert.ok(afterTag.version > original.version)
  assert.deepEqual(afterTag.tags.map((t) => t.id), [tagResult.structuredContent.tag.id])
  assert.deepEqual(afterTag.entries, [])
  assert.deepEqual(await (await request('assistant/pending', undefined, owner)).json(), {
    count: 0, version: afterTag.version,
  })
  for (let i = 0; i < 3; i++) {
    const res = await mcp('record_transaction', {
      type: 'expense', requestId: 'test-' + i, amountCents: 1500, note: 'Coffee',
    })
    const result = await res.json() as { result: { structuredContent: { entry: { bookId: string } } } }
    assert.equal(result.result.structuredContent.entry.bookId, original.book.id)
  }
  const updated = await read(second)
  assert.equal(updated.entries.length, 3)
  assert.ok(updated.version > afterTag.version)
  assert.deepEqual(await (await request('assistant/pending', undefined, owner)).json(), {
    count: 0, version: updated.version,
  })
  const saved = await request('ledger', {
    action: 'createEntry',
    input: { type: 'income', amountCents: 5000, note: 'Bonus', tagIds: [], occurredAt: new Date().toISOString() },
  }, second)
  assert.equal(saved.status, 200)
  const result = await (await mcp('ledger_info', {})).json() as {
    result: { structuredContent: { counts: { entries: number } } }
  }
  assert.equal(result.result.structuredContent.counts.entries, 4)
  assert.equal((await request('assistant/devices/' + deviceId + '/revoke', {}, owner)).status, 200)
  assert.equal((await mcp('ledger_info', {})).status, 401)
  assert.equal((await read(owner)).entries.length, 4)
  assert.equal((await read(owner)).book.id, original.book.id)
})
