import assert from 'node:assert/strict'
import test from 'node:test'
import { ReturnError } from '@autobill/shared'
import { ApiError, changePassword, getSession, logout, refreshLedger } from '../src/api'
import { createTag, deleteEntry } from '../src/mutations'

function snapshot(version: number) {
  return {
    version, book: { id: 'only' }, entries: [], tags: [], subscriptions: [], redirects: {},
  }
}

test('the browser sends a single operation and shows only confirmed server records', async (t) => {
  const tag = { id: 'meal', bookId: 'only', name: 'Lunch' }
  const requests: [string, RequestInit][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push([url, init])
    if (requests.length === 1) return Response.json(snapshot(1))
    if (requests.length === 2) return Response.json({ ...snapshot(2), tags: [tag], result: tag })
    if (requests.length === 3) return Response.json({ error: 'has_returns' }, { status: 400 })
    throw new Error('offline')
  })
  await refreshLedger()
  assert.equal(getSession().status, 'ready')
  const created = await createTag('Lunch')
  assert.deepEqual(created, tag)
  assert.deepEqual(getSession().ledger?.tags, [tag])
  const [path, init] = requests[1]
  assert.equal(path, '/v1/ledger')
  assert.equal(init.method, 'POST')
  assert.equal(init.credentials, 'same-origin')
  assert.deepEqual(JSON.parse(String(init.body)), {
    action: 'createTag', input: { name: 'Lunch', icon: null, linkedTagIds: [] },
  })
  await assert.rejects(deleteEntry('old'), (error) => error instanceof ReturnError && error.code === 'has_returns')
  await assert.rejects(createTag('Tea'), (error) => error instanceof ApiError && error.code === 'network')
  assert.deepEqual(getSession().ledger?.tags, [tag])
  assert.ok(getSession().error)
})

test('out-of-order responses cannot undo a save or restore a signed-out session', async (t) => {
  const delayed = Promise.withResolvers<Response>()
  const late = Promise.withResolvers<Response>()
  const responses = [delayed.promise, Response.json(snapshot(5)), late.promise, Response.json({ ok: true })]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  const older = refreshLedger()
  await refreshLedger()
  delayed.resolve(Response.json(snapshot(4)))
  await older
  assert.equal(getSession().ledger?.version, 5)
  const request = refreshLedger()
  await logout()
  late.resolve(Response.json(snapshot(6)))
  await assert.rejects(request, ApiError)
  assert.equal(getSession().status, 'login')
  assert.equal(getSession().ledger, undefined)
})

test('an expired session clears the in-memory ledger', async (t) => {
  const responses = [Response.json(snapshot(1)), Response.json({ error: 'unauthorized' }, { status: 401 })]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  await refreshLedger()
  assert.equal(getSession().status, 'ready')
  await assert.rejects(refreshLedger(), ApiError)
  assert.equal(getSession().status, 'login')
  assert.equal(getSession().ledger, undefined)
})

test('password errors keep the ledger open, success clears it and asks for a new login', async (t) => {
  const responses = [
    Response.json(snapshot(1)),
    Response.json({ error: 'incorrect_current_password' }, { status: 403 }),
    Response.json({ ok: true }),
  ]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      assert.equal(url, '/v1/password')
      assert.equal(init.credentials, 'same-origin')
      assert.deepEqual(Object.keys(JSON.parse(String(init.body))).sort(), ['currentPassword', 'newPassword'])
    }
    return responses.shift()
  })
  await refreshLedger()
  await assert.rejects(
    changePassword('wrong', 'new password'),
    (err) => err instanceof ApiError && err.code === 'incorrect_current_password',
  )
  assert.equal(getSession().status, 'ready')
  assert.ok(getSession().ledger)
  await changePassword('old password', 'new password')
  assert.equal(getSession().status, 'login')
  assert.equal(getSession().passwordChanged, true)
  assert.equal(getSession().ledger, undefined)
})
