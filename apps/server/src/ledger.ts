import type { Hono } from 'hono'
import { z } from 'zod'
import {
  isLinkedReturn,
  isReimbursement,
  RETURN_KINDS,
  ReturnError,
  type LedgerSnapshot,
} from '@autobill/shared'
import { ledgerVersion, withTxn } from './db.ts'
import { fireDueSubscriptions } from './fireSubscriptions.ts'
import * as store from './mcp/store.ts'

const owner: store.Agent = { deviceKey: 'web' }
const id = z.string().min(1).max(512)
const ids = z.array(id)
const tag = z.strictObject({
  name: z.string().trim().min(1).max(256),
  color: z.string().regex(/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i).optional(),
  icon: z.string().max(256).nullable().optional(),
  linkedTagIds: ids.optional(),
})
const common = {
  type: z.enum(['expense', 'income']),
  amountCents: z.int().nonnegative(),
  currency: z.string().regex(/^[a-z]{3}$/i).optional(),
  note: z.string().max(10000).optional(),
  tagIds: ids.optional(),
}
const dated = {
  remark: z.string().max(10000).optional(),
  occurredAt: z.iso.datetime({ offset: true }),
}
const entry = z.strictObject({
  ...common,
  ...dated,
  entryKind: z.enum(['regular', 'reimbursement']).optional(),
  accountId: z.string().max(512).optional(),
  toAccountId: z.null().optional(),
})
const payment = z.strictObject({
  ...dated,
  amountCents: z.int().positive(),
  returnKind: z.enum(RETURN_KINDS),
  note: common.note,
})
const slot = z.strictObject({
  id: id.optional(),
  cadence: z.enum(['monthly', 'yearly', 'weekly']).optional(),
  month: z.int().min(1).max(12),
  day: z.int().min(0).max(31),
  fromEnd: z.boolean().optional(),
  hour: z.int().min(0).max(23),
  minute: z.int().min(0).max(59),
}).refine((s) => s.cadence === 'weekly' ? s.day <= 6 : s.day >= 1)
const subscription = z.strictObject({
  ...common,
  times: z.array(slot).min(1).max(128),
  enabled: z.boolean().optional(),
})

// The browser sends only the fields its editors own. The server supplies IDs,
// the book, timestamps, revisions, and the relationship between return rows.
const operation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('createTag'), input: tag }),
  z.strictObject({
    action: z.literal('updateTag'),
    id,
    input: tag.extend({ archived: z.boolean() }).partial(),
  }),
  z.strictObject({ action: z.literal('deleteTag'), id }),
  z.strictObject({ action: z.literal('mergeTags'), id, input: z.strictObject({ targetId: id }) }),
  z.strictObject({ action: z.literal('createEntry'), input: entry }),
  z.strictObject({ action: z.literal('updateEntry'), id, input: entry.partial() }),
  z.strictObject({ action: z.literal('deleteEntry'), id }),
  z.strictObject({ action: z.literal('createLinkedReturn'), id, input: payment }),
  z.strictObject({ action: z.literal('updateLinkedReturn'), id, input: payment }),
  z.strictObject({
    action: z.literal('linkExistingReturn'),
    id,
    input: payment.extend({ originalEntryId: id }),
  }),
  z.strictObject({ action: z.literal('createSubscription'), input: subscription }),
  z.strictObject({ action: z.literal('updateSubscription'), id, input: subscription.partial() }),
  z.strictObject({ action: z.literal('deleteSubscription'), id }),
  z.strictObject({ action: z.literal('setSavings'), input: z.strictObject({ cents: z.int() }) }),
  z.strictObject({ action: z.literal('fireDueSubscriptions') }),
])

function readLedger(): LedgerSnapshot {
  const snapshot = store.ledger(owner)
  return {
    book: store.getBook(owner),
    entries: snapshot.entries,
    tags: snapshot.tags,
    subscriptions: store.subscriptions(owner, snapshot),
    redirects: snapshot.redirects,
    version: ledgerVersion(),
  }
}

function apply(op: z.infer<typeof operation>) {
  // The Web editor has already offered linked tags and the owner may have
  // removed some. Do not let the MCP defaults add those suggestions again.
  switch (op.action) {
    case 'createTag':
      return store.createTag(owner, op.input)
    case 'updateTag':
      return store.updateTag(owner, op.id, op.input)
    case 'deleteTag':
      return store.deleteTag(owner, op.id)
    case 'mergeTags':
      return store.mergeTag(owner, op.id, op.input.targetId)
    case 'createEntry':
      if (op.input.entryKind === 'reimbursement') throw new ReturnError('invalid_link')
      return store.createEntry(owner, { ...op.input, applyLinkedTags: false })
    case 'updateEntry': {
      const current = store.getEntry(owner, op.id)
      if (isLinkedReturn(current) || (op.input.entryKind === 'reimbursement' && !isReimbursement(current))) {
        throw new ReturnError('invalid_link')
      }
      return store.updateEntry(owner, op.id, { ...op.input, applyLinkedTags: false })
    }
    case 'deleteEntry':
      return store.deleteEntry(owner, op.id)
    case 'createLinkedReturn':
      return store.createEntry(owner, {
        ...op.input,
        originalEntryId: op.id,
        type: 'income',
        entryKind: 'reimbursement',
      })
    case 'updateLinkedReturn':
      if (!isLinkedReturn(store.getEntry(owner, op.id))) throw new ReturnError('invalid_link')
      return store.updateEntry(owner, op.id, op.input)
    case 'linkExistingReturn': {
      const current = store.getEntry(owner, op.id)
      if (!isReimbursement(current) || current.originalEntryId !== undefined || current.returnKind !== undefined) {
        throw new ReturnError('invalid_link')
      }
      return store.updateEntry(owner, op.id, op.input)
    }
    case 'createSubscription':
      return store.createSubscription(owner, { ...op.input, applyLinkedTags: false })
    case 'updateSubscription':
      return store.updateSubscription(owner, op.id, { ...op.input, applyLinkedTags: false })
    case 'deleteSubscription':
      return store.deleteSubscription(owner, op.id)
    case 'setSavings': {
      const book = store.setSavings(owner, op.input.cents)
      if (!Number.isSafeInteger(book.openingBalanceCents)) throw new RangeError('Invalid opening balance')
      return book
    }
    case 'fireDueSubscriptions':
      return fireDueSubscriptions(owner)
  }
}

export function mountLedger(app: Hono) {
  app.get('/v1/ledger', (c) => c.json(withTxn(readLedger)))
  app.post('/v1/ledger', async (c) => {
    const op = operation.safeParse(await c.req.json().catch(() => null))
    if (!op.success) return c.json({ error: 'invalid_input' }, 400)
    try {
      const response = withTxn(() => {
        const result = apply(op.data)
        return { ...readLedger(), result }
      })
      return c.json(response)
    } catch (error) {
      if (error instanceof ReturnError) return c.json({ error: error.code }, 400)
      // Storage failures are server errors. Invalid edits never leak a
      // SQLite diagnostic or user-provided notes in the HTTP response.
      if (error instanceof Error && error.name === 'SqliteError') throw error
      return c.json({ error: 'invalid_operation' }, 400)
    }
  })
}
