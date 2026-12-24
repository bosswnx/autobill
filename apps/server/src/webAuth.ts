import { randomBytes, scrypt } from 'node:crypto'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { hashSecret, newDeviceToken, safeEqual } from './crypto.ts'
import { getDb, withTxn } from './db.ts'

const cookie = 'autobill_session'
const lifetime = 12 * 60 * 60 * 1000
const passwordChange = z.strictObject({
  currentPassword: z.string(),
  // Password inputs cannot round-trip line breaks or unpaired surrogates.
  newPassword: z.string().regex(/^[^\r\n\p{Cs}]*$/u),
})

type Credential = { salt: string; digest: string }

// Only a salted verifier for the Web password is stored. Assistant tokens use
// their own authentication and are deliberately independent of this record.
function credential(): Credential | undefined {
  return getDb().prepare('SELECT salt, digest FROM web_password WHERE singleton = 1').get() as Credential | undefined
}

function derive(password: string, salt: string): Promise<string> {
  // Run outside the event loop and any SQLite write transaction.
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error)
      else resolve(key.toString('hex'))
    })
  })
}

function sessionId(c: Context) {
  return hashSecret(getCookie(c, cookie) ?? '')
}

export function mountWebAuth(app: Hono, password: string) {
  if (!password.trim()) throw new Error('Missing AUTOBILL_PASSWORD')
  const initial = hashSecret(password)
  const sessions = new Map<string, { expiry: number; salt?: string }>()
  let failures: number[] = []
  let inFlight = 0

  async function verify(input: unknown, saved: Credential | undefined) {
    const now = Date.now()
    failures = failures.filter((at) => now - at < 15 * 60 * 1000)
    if (failures.length + inFlight >= 20) return 'rate_limited'
    inFlight++
    try {
      const valid =
        typeof input === 'string' &&
        (saved
          ? safeEqual(await derive(input, saved.salt), saved.digest)
          : safeEqual(hashSecret(input), initial))
      if (!valid) {
        failures.push(now)
        return 'incorrect'
      }
      failures = []
      return 'ok'
    } finally {
      inFlight--
    }
  }

  app.post('/v1/login', async (c) => {
    const body = await c.req.json<{ password?: unknown }>().catch(() => null)
    const saved = credential()
    const result = await verify(body?.password, saved)
    if (result === 'rate_limited') return c.json({ error: result }, 429)
    // A login with an old password might finish after a password change.
    if (result !== 'ok' || saved?.salt !== credential()?.salt) {
      return c.json({ error: 'invalid_password' }, 401)
    }
    const now = Date.now()
    for (const [id, session] of sessions) if (session.expiry <= now) sessions.delete(id)
    sessions.delete(sessionId(c))
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value!)
    const token = newDeviceToken()
    sessions.set(hashSecret(token), { expiry: now + lifetime, salt: saved?.salt })
    setCookie(c, cookie, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
      secure: c.req.url.startsWith('https:') || c.req.header('X-Forwarded-Proto') === 'https',
    })
    return c.json({ ok: true })
  })

  app.post('/v1/logout', (c) => {
    sessions.delete(sessionId(c))
    deleteCookie(c, cookie, { path: '/' })
    return c.json({ ok: true })
  })

  function authenticated(c: Context) {
    const id = sessionId(c)
    const session = sessions.get(id)
    if (session && session.expiry > Date.now() && session.salt === credential()?.salt) return true
    sessions.delete(id)
    return false
  }

  const requireLogin: MiddlewareHandler = async (c, next) => {
    // Hono caches the bounded body for json(). A slow upload must not
    // complete a write with a session revoked while the body was arriving.
    if (c.req.method === 'POST') await c.req.text()
    if (!authenticated(c)) return c.json({ error: 'unauthorized' }, 401)
    await next()
  }
  app.use('/v1/ledger', requireLogin)
  app.use('/v1/assistant/*', requireLogin)

  app.post('/v1/password', requireLogin, async (c) => {
    const body = passwordChange.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_input' }, 400)
    const { currentPassword, newPassword } = body.data
    const result = await verify(currentPassword, credential())
    if (result === 'rate_limited') return c.json({ error: result }, 429)
    if (result !== 'ok') return c.json({ error: 'incorrect_current_password' }, 403)
    if (!newPassword.trim() || Array.from(newPassword).length < 8) {
      return c.json({ error: 'weak_password' }, 400)
    }
    if (newPassword === currentPassword) return c.json({ error: 'same_password' }, 400)
    const salt = randomBytes(16).toString('hex')
    const digest = await derive(newPassword, salt)
    const changed = withTxn(() => {
      // Recheck after both asynchronous operations, under the write lock.
      if (!authenticated(c)) return false
      getDb().prepare(`
        INSERT INTO web_password (singleton, salt, digest) VALUES (1, ?, ?)
        ON CONFLICT(singleton) DO UPDATE SET salt = excluded.salt, digest = excluded.digest
      `).run(salt, digest)
      return true
    })
    if (!changed) return c.json({ error: 'unauthorized' }, 401)
    sessions.clear()
    deleteCookie(c, cookie, { path: '/' })
    return c.json({ ok: true })
  })
}
