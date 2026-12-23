import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { cors } from 'hono/cors'
import { hashSecret, newDeviceToken, safeEqual } from './crypto.ts'
import { mountLedger } from './ledger.ts'
import { mountApprovals } from './mcp/approvals.ts'
import { mountAssistants } from './mcp/devices.ts'
import { mountMcp } from './mcp/http.ts'
import { mountWeb } from './web.ts'

const cookie = 'autobill_session'
const lifetime = 12 * 60 * 60 * 1000

export function createApp(password: string, webRoot: string | null = null) {
  if (!password.trim()) throw new Error('Missing AUTOBILL_PASSWORD')
  const app = new Hono()
  const expected = hashSecret(password)
  const sessions = new Map<string, number>()
  let failures: number[] = []

  app.get('/healthz', (c) => c.json({ ok: true, web: Boolean(webRoot) }))

  // Browser writes are same-origin JSON only. MCP never authenticates by cookie.
  app.use('/v1/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const site = c.req.header('Sec-Fetch-Site')
    if (site && site !== 'same-origin' && site !== 'none') return c.json({ error: 'forbidden' }, 403)
    if (c.req.method === 'POST' && !/^application\/json(?:\s*;|$)/i.test(c.req.header('Content-Type') ?? '')) {
      return c.json({ error: 'invalid_input' }, 415)
    }
    await next()
  })
  app.use('/v1/*', bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  }))

  app.post('/v1/login', async (c) => {
    const body = await c.req.json<{ password?: unknown }>().catch(() => null)
    const now = Date.now()
    failures = failures.filter((at) => now - at < 15 * 60 * 1000)
    if (failures.length >= 20) return c.json({ error: 'rate_limited' }, 429)
    if (typeof body?.password !== 'string' || !safeEqual(hashSecret(body.password), expected)) {
      failures.push(now)
      return c.json({ error: 'invalid_password' }, 401)
    }
    failures = []
    for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id)
    sessions.delete(hashSecret(getCookie(c, cookie) ?? ''))
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value!)
    const token = newDeviceToken()
    sessions.set(hashSecret(token), now + lifetime)
    setCookie(c, cookie, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'Strict',
      secure: c.req.url.startsWith('https:') || c.req.header('X-Forwarded-Proto') === 'https',
    })
    return c.json({ ok: true })
  })

  app.post('/v1/logout', (c) => {
    sessions.delete(hashSecret(getCookie(c, cookie) ?? ''))
    deleteCookie(c, cookie, { path: '/' })
    return c.json({ ok: true })
  })

  const requireLogin: MiddlewareHandler = async (c, next) => {
    const id = hashSecret(getCookie(c, cookie) ?? '')
    if ((sessions.get(id) ?? 0) <= Date.now()) {
      sessions.delete(id)
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  }
  app.use('/v1/ledger', requireLogin)
  app.use('/v1/assistant/*', requireLogin)
  mountLedger(app)
  mountAssistants(app)
  mountApprovals(app)

  app.use('/mcp', cors({
    origin: '*',
    allowHeaders: ['Authorization', 'Content-Type', 'Accept', 'MCP-Protocol-Version', 'Mcp-Session-Id', 'Last-Event-ID'],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
  }))
  mountMcp(app)
  if (webRoot) mountWeb(app, webRoot)
  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  return app
}
