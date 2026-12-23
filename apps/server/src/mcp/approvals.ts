import { randomUUID } from 'node:crypto'
import type { AssistantRequest } from '@autobill/shared'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Hono } from 'hono'
import { z } from 'zod'
import { cloudBookId, getDb, maxSeq, withTxn, type DeviceRow } from '../db.ts'
import { applyActions, proposal } from './approval-actions.ts'
import type { Agent } from './store.ts'

const LIFETIME_MS = 24 * 60 * 60 * 1000
const MAX_PENDING = 12
const MAX_BYTES = 64 * 1024
const decision = z.strictObject({ decision: z.enum(['approve', 'reject']) })
type Proposal = z.infer<typeof proposal>
type Decision = z.infer<typeof decision>['decision']
type Row = {
  id: string
  device_id: string
  device_name: string
  book_id: string
  reason: string
  status: AssistantRequest['status']
  actions: string
  preview: string
  created_at: string
  expires_at: string
  decided_at: string | null
}

function view(row: Row): AssistantRequest {
  return {
    id: row.id,
    deviceName: row.device_name,
    bookId: row.book_id,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    decidedAt: row.decided_at,
    items: JSON.parse(row.preview),
  }
}

// A later sync can alter the effects of a batch even without changing the
// primary edit target (e.g. another entry can start using a tag to be merged).
// Check the entire space cursor inside the same transaction as each decision.
function refresh(spaceId: string) {
  const now = new Date().toISOString()
  const bookId = cloudBookId(spaceId) ?? ''
  const seq = maxSeq(spaceId)
  getDb()
    .prepare(
      `
    UPDATE assistant_requests SET status = CASE WHEN expires_at <= ? THEN 'expired' ELSE 'stale' END
    WHERE space_id = ? AND status = 'pending'
      AND (expires_at <= ? OR book_id <> ? OR base_seq <> ?)
  `,
    )
    .run(now, spaceId, now, bookId, seq)
  return { now, bookId, seq }
}

function assistant(agent: Agent) {
  const row = getDb()
    .prepare(
      `
    SELECT name FROM devices WHERE space_id = ? AND device_id = ? AND scope = 'assistant'
  `,
    )
    .get(agent.spaceId, agent.deviceKey) as { name: string } | undefined
  if (!row) throw new Error('Assistant access has been revoked.')
  return row
}

// Use the actual store mutations, in order, so the second step sees the
// first step's effects. This nested SQLite savepoint always rolls back,
// including generated change rows, revisions and sequence allocations.
function preview(agent: Agent, input: Proposal) {
  const rollback = new Error('rollback preview')
  let result = ''
  try {
    withTxn(() => {
      result = JSON.stringify(applyActions(agent, input.changes))
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  }
  return result
}

function propose(agent: Agent, input: Proposal): AssistantRequest {
  const actions = JSON.stringify(input.changes)
  if (Buffer.byteLength(actions) > MAX_BYTES) throw new Error('Split this request into smaller batches.')
  return withTxn(() => {
    const device = assistant(agent)
    const { now, bookId, seq } = refresh(agent.spaceId)
    if (!bookId) throw new Error('Connect and sync a book first.')
    const db = getDb()
    const pending = db
      .prepare(
        `
      SELECT * FROM assistant_requests WHERE space_id = ? AND status = 'pending'
    `,
      )
      .all(agent.spaceId) as Row[]
    // Retries of an identical pending batch return the same review item.
    const duplicate = pending.find((row) => row.device_id === agent.deviceKey && row.actions === actions)
    if (duplicate) return view(duplicate)
    if (pending.length >= MAX_PENDING) throw new Error('Too many pending requests. Wait for Web review.')

    const items = preview(agent, input)
    if (Buffer.byteLength(items) > MAX_BYTES) throw new Error('The preview is too long. Submit fewer edits.')
    const id = randomUUID()
    const expiresAt = new Date(Date.parse(now) + LIFETIME_MS).toISOString()
    db.prepare(
      `
      INSERT INTO assistant_requests (
        id, space_id, book_id, device_id, device_name, base_seq,
        reason, actions, preview, status, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `,
    ).run(
      id,
      agent.spaceId,
      bookId,
      agent.deviceKey,
      device.name,
      seq,
      input.reason,
      actions,
      items,
      now,
      expiresAt,
    )
    return {
      id,
      bookId,
      deviceName: device.name,
      reason: input.reason,
      status: 'pending',
      createdAt: now,
      expiresAt,
      decidedAt: null,
      items: JSON.parse(items),
    }
  })
}

function getRequest(agent: Agent, id: string) {
  return withTxn(() => {
    assistant(agent)
    const { bookId } = refresh(agent.spaceId)
    const row = getDb()
      .prepare(
        `
      SELECT * FROM assistant_requests
      WHERE id = ? AND space_id = ? AND book_id = ? AND device_id = ?
    `,
      )
      .get(id, agent.spaceId, bookId, agent.deviceKey) as Row | undefined
    if (!row) throw new Error('Change request not found.')
    return view(row)
  })
}

function result(request: AssistantRequest) {
  const value = { request }
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    structuredContent: value,
  }
}

export function registerApprovalTools(server: McpServer, agent: Agent) {
  server.registerTool(
    'propose_changes',
    {
      title: 'Request approval for ledger changes',
      description:
        'Submit one ordered batch of 1–20 explicit changes for human review in the Web app. ' +
        'Use IDs from the current ledger, integer cents and exact tag lists. ' +
        'Linked returns require type income, entryKind reimbursement, originalEntryId and returnKind. ' +
        'They inherit original expense tags. Delete or reassign returns before deleting a linked expense. ' +
        'Subscription days start at 1, or 0 for Sunday in weekly schedules. ' +
        'Nothing is applied until the user approves the entire batch. Expiry is 24 hours. ' +
        'If the ledger changes, refresh the data and submit a new proposal.',
      inputSchema: proposal,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => result(propose(agent, input)),
  )

  server.registerTool(
    'get_change_request',
    {
      title: 'Read the status of a change request',
      description:
        'Read a request made by this assistant. Only approved means that the changes were applied.',
      inputSchema: z.strictObject({ id: z.uuid() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => result(getRequest(agent, id)),
  )
}

function inbox(spaceId: string) {
  return withTxn(() => {
    const { bookId } = refresh(spaceId)
    const rows = getDb()
      .prepare(
        `
      SELECT * FROM assistant_requests WHERE space_id = ? AND book_id = ?
      ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 50
    `,
      )
      .all(spaceId, bookId) as Row[]
    return rows.map(view)
  })
}

function decide(owner: DeviceRow, id: string, choice: Decision) {
  return withTxn(() => {
    const db = getDb()
    const { bookId, now } = refresh(owner.space_id)
    const row = db
      .prepare(
        `
      SELECT * FROM assistant_requests WHERE id = ? AND space_id = ? AND book_id = ?
    `,
      )
      .get(id, owner.space_id, bookId) as Row | undefined
    if (!row) return undefined
    if (row.status !== 'pending') return { request: view(row), conflict: true }

    if (choice === 'approve') {
      const agent = { spaceId: owner.space_id, deviceKey: row.device_id }
      assistant(agent)
      // The Web client can only choose a decision. Apply exactly the persisted
      // proposal, with a final comparison against the preview the user saw.
      const changed = new Error('preview changed')
      try {
        withTxn(() => {
          const { changes } = proposal.parse({ reason: row.reason, changes: JSON.parse(row.actions) })
          if (JSON.stringify(applyActions(agent, changes)) !== row.preview) throw changed
        })
      } catch (error) {
        if (error !== changed) throw error
        db.prepare("UPDATE assistant_requests SET status = 'stale' WHERE id = ? AND space_id = ?").run(
          id,
          owner.space_id,
        )
        return { request: view({ ...row, status: 'stale' }), conflict: true }
      }
    }

    const status = choice === 'approve' ? 'approved' : 'rejected'
    const update = db
      .prepare(
        `
      UPDATE assistant_requests SET status = ?, decided_at = ?, reviewer_id = ?
      WHERE id = ? AND space_id = ? AND book_id = ? AND status = 'pending'
    `,
      )
      .run(status, now, owner.device_id, id, owner.space_id, bookId)
    if (update.changes !== 1) throw new Error('The request was already processed.')
    return { request: view({ ...row, status, decided_at: now }), conflict: false }
  })
}

export function mountApprovals(app: Hono, authDevice: (header: string | undefined) => DeviceRow | undefined) {
  app.get('/v1/assistant/pending', (c) => {
    const owner = authDevice(c.req.header('Authorization'))
    if (owner?.scope !== 'web') return c.json({ error: 'unauthorized' }, 401)
    return c.json(
      withTxn(() => {
        const { bookId, seq } = refresh(owner.space_id)
        const count = getDb()
          .prepare(
            "SELECT COUNT(*) FROM assistant_requests WHERE space_id = ? AND book_id = ? AND status = 'pending'",
          )
          .pluck()
          .get(owner.space_id, bookId) as number
        return { count, cursor: String(seq) }
      }),
    )
  })

  app.get('/v1/assistant/requests', (c) => {
    const owner = authDevice(c.req.header('Authorization'))
    if (owner?.scope !== 'web') return c.json({ error: 'unauthorized' }, 401)
    return c.json({ requests: inbox(owner.space_id) })
  })

  app.post('/v1/assistant/requests/:id/decision', async (c) => {
    const input = decision.safeParse(await c.req.json().catch(() => null))
    const owner = authDevice(c.req.header('Authorization'))
    if (owner?.scope !== 'web') return c.json({ error: 'unauthorized' }, 401)
    if (!input.success) return c.json({ error: 'invalid_decision' }, 400)

    const outcome = decide(owner, c.req.param('id'), input.data.decision)
    if (!outcome) return c.json({ error: 'not_found' }, 404)
    const { request } = outcome
    if (outcome.conflict) return c.json({ error: request.status, request }, 409)
    return c.json({ request })
  })
}
