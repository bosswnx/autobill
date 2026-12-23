import { hashSecret } from '../crypto.ts'
import { getDb } from '../db.ts'
import type { Agent } from './store.ts'

export function resolveAgent(header: string | undefined): Agent | undefined {
  if (!header?.startsWith('Bearer ')) return undefined
  const token = header.slice('Bearer '.length).trim()
  if (!token) return undefined
  const hash = hashSecret(token)
  const id = getDb().prepare('SELECT id FROM assistant_tokens WHERE token_hash = ?').pluck().get(hash)
  if (typeof id !== 'string') return undefined
  return { deviceKey: id, credentialKey: hashSecret('autobill-correction:' + hash) }
}
