import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { mountLedger } from './ledger.ts'
import { mountApprovals } from './mcp/approvals.ts'
import { mountAssistants } from './mcp/devices.ts'
import { mountMcp } from './mcp/http.ts'
import { mountWeb } from './web.ts'
import { mountWebAuth } from './webAuth.ts'

export function createApp(password: string, webRoot: string | null = null) {
  const app = new Hono()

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

  mountWebAuth(app, password)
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
