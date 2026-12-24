import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createApp } from '../src/app.ts'
import { getDb, openDb } from '../src/db.ts'
import { resolveAgent } from '../src/mcp/auth.ts'
import { issueAssistant } from '../src/mcp/devices.ts'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'autobill-password-'))
  const path = join(dir, 'autobill.sqlite')
  const initial = randomUUID()
  openDb(path)
  t.after(() => {
    if (getDb().open) getDb().close()
    rmSync(dir, { recursive: true, force: true })
  })
  let app = createApp(initial)
  function restart() {
    getDb().close()
    openDb(path)
    app = createApp(initial)
  }
  function request(route: string, body?: unknown, cookie = '', headers: Record<string, string> = {}) {
    return app.request('/v1/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  }
  async function login(password: string = initial) {
    const response = await request('login', { password })
    assert.equal(response.status, 200)
    return response.headers.get('set-cookie')!.split(';')[0]
  }
  return { path, initial, request, login, restart }
}

test('password changes require a current owner session and the exact current password', async (t) => {
  const { initial, request, login } = fixture(t)
  const owner = await login()
  const { token } = issueAssistant('test')
  const change = { currentPassword: initial, newPassword: randomUUID() }
  assert.equal((await request('password', change)).status, 401)
  assert.equal((await request('password', change, '', { Authorization: 'Bearer ' + token })).status, 401)
  assert.equal((await request('password', change, owner, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
  const wrong = await request('password', { ...change, currentPassword: 'wrong' }, owner)
  assert.equal(wrong.status, 403)
  assert.equal(wrong.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await wrong.json(), { error: 'incorrect_current_password' })

  for (const [body, error] of [
    [{ newPassword: false, currentPassword: initial }, 'invalid_input'],
    [{ ...change, newPassword: 'broken\npassword' }, 'invalid_input'],
    [{ ...change, newPassword: '        ' }, 'weak_password'],
    [{ ...change, newPassword: '🔐'.repeat(7) }, 'weak_password'],
    [{ ...change, newPassword: initial }, 'same_password'],
  ] as const) {
    const response = await request('password', body, owner)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error })
  }
  assert.equal((await request('ledger', undefined, owner)).status, 200)
  await login()
})

test('incorrect current passwords share the login attempt limit', async (t) => {
  const { request, login, initial } = fixture(t)
  const cookie = await login()
  const wrong = { currentPassword: 'wrong', newPassword: randomUUID() }
  for (let i = 0; i < 20; i++) {
    assert.equal((await request('password', wrong, cookie)).status, 403)
  }
  assert.equal((await request('password', { ...wrong, currentPassword: initial }, cookie)).status, 429)
  assert.equal((await request('login', { password: initial })).status, 429)
  assert.equal((await request('ledger', undefined, cookie)).status, 200)
})

test('a changed password survives restart, invalidates web sessions and preserves the ledger and MCP', async (t) => {
  const { initial, path, request, login, restart } = fixture(t)
  const first = await login()
  const second = await login()
  const { token, deviceId } = issueAssistant('test')
  const saved = await request('ledger', {
    action: 'createEntry',
    input: { type: 'income', amountCents: 500, occurredAt: new Date().toISOString() },
  }, first)
  assert.equal(saved.status, 200)
  const before = await (await request('ledger', undefined, first)).json()
  const newPassword = ' ' + randomUUID() + ' '
  const response = await request('password', { currentPassword: initial, newPassword }, first)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  for (const cookie of [first, second]) {
    assert.equal((await request('ledger', undefined, cookie)).status, 401)
  }
  assert.equal((await request('login', { password: initial })).status, 401)
  await login(newPassword)

  restart()
  const bytes = readFileSync(path)
  assert.ok(!bytes.includes(newPassword.trim()) && !bytes.includes(initial))
  assert.equal((await request('login', { password: initial })).status, 401)
  assert.equal((await request('login', { password: newPassword.trim() })).status, 401)
  const owner = await login(newPassword)
  assert.deepEqual(await (await request('ledger', undefined, owner)).json(), before)
  assert.equal(resolveAgent('Bearer ' + token)?.deviceKey, deviceId)
})

test('two concurrent password changes cannot both commit', async (t) => {
  const { initial, request, login } = fixture(t)
  const sessions = [await login(), await login()]
  const candidates = [randomUUID(), randomUUID()]
  const responses = await Promise.all(candidates.map((newPassword, i) =>
    request('password', { currentPassword: initial, newPassword }, sessions[i]),
  ))
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401])
  const winner = responses.findIndex((r) => r.status === 200)
  assert.equal((await request('login', { password: candidates[1 - winner] })).status, 401)
  await login(candidates[winner])
})
