import type { Hono } from 'hono'
import type { AssistantDevice } from '@autobill/shared'
import { newDeviceToken, newId, hashSecret } from '../crypto.ts'
import { getDb, upsertDevice, type DeviceRow } from '../db.ts'

export function issueAssistant(spaceId: string, name: string, deviceId = 'mcp-' + newId()) {
  const token = newDeviceToken()
  const now = new Date().toISOString()
  upsertDevice({
    id: newId(),
    space_id: spaceId,
    device_id: deviceId,
    name,
    token_hash: hashSecret(token),
    scope: 'assistant',
    created_at: now,
    last_seen: now,
  })
  return { token, deviceId, deviceName: name }
}

export function mountAssistants(app: Hono, authDevice: (header?: string) => DeviceRow | undefined) {
  app.get('/v1/assistant/devices', (c) => {
    const device = authDevice(c.req.header('Authorization'))
    if (!device) return c.json({ error: 'unauthorized' }, 401)
    const devices = getDb()
      .prepare(
        `
      SELECT device_id AS id, name, created_at AS createdAt
      FROM devices WHERE space_id = ? AND scope = 'assistant' ORDER BY created_at DESC
    `,
      )
      .all(device.space_id) as AssistantDevice[]
    return c.json({ devices })
  })
  app.post('/v1/assistant/devices', async (c) => {
    const body = await c.req.json<{ name?: string }>().catch(() => null)
    const owner = authDevice(c.req.header('Authorization'))
    if (!owner) return c.json({ error: 'unauthorized' }, 401)
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 80) return c.json({ error: 'invalid_name' }, 400)
    return c.json(issueAssistant(owner.space_id, name), 201)
  })
  app.post('/v1/assistant/devices/:id/revoke', (c) => {
    const owner = authDevice(c.req.header('Authorization'))
    if (!owner) return c.json({ error: 'unauthorized' }, 401)
    const id = c.req.param('id')
    const { changes } = getDb()
      .prepare("DELETE FROM devices WHERE space_id = ? AND device_id = ? AND scope = 'assistant'")
      .run(owner.space_id, id)
    return changes ? c.json({ revoked: true }) : c.json({ error: 'not_found' }, 404)
  })
}
