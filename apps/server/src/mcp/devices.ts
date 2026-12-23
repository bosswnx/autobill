import type { Hono } from 'hono'
import type { AssistantDevice } from '@autobill/shared'
import { newDeviceToken, newId, hashSecret } from '../crypto.ts'
import { getDb } from '../db.ts'

export function issueAssistant(name: string) {
  const token = newDeviceToken()
  const deviceId = 'mcp-' + newId()
  getDb()
    .prepare('INSERT INTO assistant_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(deviceId, name, hashSecret(token), new Date().toISOString())
  return { token, deviceId, deviceName: name }
}

// These routes sit behind the owner session middleware.
export function mountAssistants(app: Hono) {
  app.get('/v1/assistant/devices', (c) => {
    const devices = getDb()
      .prepare('SELECT id, name, created_at AS createdAt FROM assistant_tokens ORDER BY created_at DESC')
      .all() as AssistantDevice[]
    return c.json({ devices })
  })
  app.post('/v1/assistant/devices', async (c) => {
    const body = await c.req.json<{ name?: string }>().catch(() => null)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 80) return c.json({ error: 'invalid_name' }, 400)
    return c.json(issueAssistant(name), 201)
  })
  app.post('/v1/assistant/devices/:id/revoke', (c) => {
    const { changes } = getDb().prepare('DELETE FROM assistant_tokens WHERE id = ?').run(c.req.param('id'))
    return changes ? c.json({ revoked: true }) : c.json({ error: 'not_found' }, 404)
  })
}
