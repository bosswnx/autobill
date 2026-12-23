import { createHash } from 'node:crypto'
import { expandLinkedTags, RETURN_KINDS, type Tag } from '@autobill/shared'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { getDb, withTxn } from '../db.ts'
import { dateBounds } from './dates.ts'
import {
  amountCentsFrom,
  createEntry,
  createTag,
  getBook,
  getEntry,
  isoFrom,
  listEntries,
  listTags,
  updateEntry,
  type Agent,
  type EntryView,
} from './store.ts'

const direction = z.enum(['expense', 'income'])
const tagFields = {
  note: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe('A short description of ONE transaction, e.g. 瑞幸生椰拿铁.'),
  entryKind: z
    .enum(['regular', 'reimbursement'])
    .optional()
    .describe('Use regular for new captures. For refunds, AA and reimbursements use record_return.'),
  tagIds: z.array(z.string().trim().min(1)).max(20).optional().describe('Active tag ids from list_tags.'),
  tagNames: z
    .array(z.string().trim().min(1).max(80))
    .max(12)
    .optional()
    .describe('Concise, reusable tags grounded in the message. New names are created with the entry.'),
  autoTag: z.boolean().optional().describe('Suggest tags from history and common purchases. Default true.'),
  allowNewTags: z.boolean().optional().describe('False restricts selection to existing tags. Default true.'),
  applyLinkedTags: z.boolean().optional().describe('Follow linked tags. Default true.'),
}
const suggestionSchema = z.strictObject({ ...tagFields, type: direction.optional() })
const amountFields = {
  amountCents: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Positive integer cents. Supply this or amountYuan.'),
  amountYuan: z
    .number()
    .positive()
    .optional()
    .describe('Positive yuan with at most two decimals, e.g. 16.90.'),
}
const requestId = z.string().trim().min(1).max(160)
const remark = z.string().trim().max(2000).optional()
const transactionSchema = z.strictObject({
  ...tagFields,
  type: direction,
  requestId: requestId.describe(
    'Stable source message id + item index. Reuse for retries. Different purchases need different ids.',
  ),
  ...amountFields,
  currency: z.string().trim().length(3).optional().describe('Must equal the ledger currency. No conversion.'),
  occurredAt: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('ISO 8601 with offset, or YYYY-MM-DD HH:mm in ledger_info timeZone. Omit for now.'),
  remark,
})
const returnSchema = z.strictObject({
  requestId: transactionSchema.shape.requestId,
  originalEntryId: z.string().trim().min(1).max(256).describe('ID of the confirmed original expense.'),
  returnKind: z.enum(RETURN_KINDS).describe('Merchant refund, AA cost sharing, or expense reimbursement.'),
  ...amountFields,
  currency: transactionSchema.shape.currency,
  occurredAt: transactionSchema.shape.occurredAt.describe(
    'When the money actually arrived. Defaults to now. A date alone uses local midnight or the purchase time on the same day.',
  ),
  note: tagFields.note.optional(),
  remark,
})
const correctionSchema = z.strictObject({
  requestId: requestId.describe('The original requestId from record_transaction or record_return.'),
  ...amountFields,
  note: tagFields.note.optional(),
  remark,
})
type TagInput = z.infer<typeof suggestionSchema>
type TransactionInput = z.infer<typeof transactionSchema>
type CorrectionInput = z.infer<typeof correctionSchema>
type Suggestion = { name: string; source: 'history' | 'rule' }

// First name is the default on a new ledger. Reuse existing names when unambiguous.
// Only the first matching activity is considered. A destination is not another fare.
const dining = ['餐饮', '吃饭', '餐费', '饮食', '美食']
const travel = ['交通', '出行', '交通出行', '交通费']
const purchases: [RegExp, string[][]][] = [
  [
    /打车|出租车|网约车|滴滴|打的(?:去|到|回|上班|下班)|打了个车|打了辆车|乘坐出租|叫车|\buber\b/i,
    [['打车', '出租车', '网约车', '滴滴'], travel],
  ],
  [/地铁|公交车|坐公交|公共交通/, [['公共交通', '公交地铁', '公交'], travel]],
  [/高铁票|火车票|动车票|乘高铁|坐高铁|坐动车|乘动车/, [['高铁', '火车', '铁路'], travel]],
  [/机票|飞机票/, [['机票', '航空'], travel]],
  [/咖啡机|咖啡壶|咖啡杯|咖啡豆|外卖柜|外卖箱/, []],
  [/瑞幸|星巴克|库迪|咖啡(?!店)|拿铁|卡布奇诺|luckin|starbucks/i, [['咖啡', 'coffee'], dining]],
  [/奶茶|喜茶|霸王茶姬|蜜雪冰城|茶百道/, [['奶茶', '茶饮'], dining]],
  [/海底捞|火锅|呷哺呷哺/, [['火锅'], dining]],
  [/外卖|饿了么/, [['外卖'], dining]],
  [/早餐|早饭|午餐|午饭|晚餐|晚饭|早午餐|夜宵|吃饭|聚餐|餐费|餐厅/, [dining]],
  [/房租|租房|房屋租金/, [['房租', '租房', '房屋租金']]],
  [/电费|水费|燃气费/, [['水电费', '水电燃气', '水电']]],
  [/挂号费|门诊费|医药费|买药|药房/, [['医疗', '医疗健康', '医药']]],
  [/电影票|看电影/, [['电影', '影院']]],
]

function activityTags(input: TagInput): string[][] {
  if (input.entryKind === 'reimbursement') return []
  if (input.type === 'income') {
    if (/工资|薪水|薪资|月薪/.test(input.note)) return [['工资', '薪资', '薪水']]
    if (/年终奖|奖金/.test(input.note)) return [['奖金', '年终奖']]
    return []
  }
  const groups = purchases.find(([pattern]) => pattern.test(input.note))?.[1] ?? []
  return /垫付|先垫|代垫/.test(input.note) ? [...groups, ['垫付', '代垫']] : groups
}

function historyTags(agent: Agent, input: TagInput): string[] {
  const text = input.note.trim().toLowerCase()
  if (text.length < 2) return []
  const history = listEntries(agent, { type: input.type ?? 'expense', query: text, limit: 100 })
    .filter(
      (row) =>
        row.note.trim().toLowerCase() === text &&
        (row.entryKind ?? 'regular') === (input.entryKind ?? 'regular'),
    )
    .slice(0, 10)
  // A one-off dinner on a holiday should not attach that holiday to future dinners.
  if (history.length < 2) return []
  const counts = new Map<string, number>()
  for (const entry of history) {
    for (const id of entry.tagIds) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts]
    .filter(([, n]) => n > history.length / 2)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
}

function suggestTags(agent: Agent, input: TagInput) {
  if (input.entryKind === 'reimbursement' && input.type !== 'income') {
    throw new Error('reimbursement requires type income')
  }
  // list_tags may initialize a first book. A preview must not create one.
  const book = getBook(agent)
  const tags: Tag[] = book ? listTags(agent, '', true) : []
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  const byName = new Map<string, Tag[]>()
  for (const tag of tags) {
    const key = tag.name.toLowerCase()
    const matches = byName.get(key) ?? []
    matches.push(tag)
    byName.set(key, matches)
  }
  const ids = new Set<string>()
  const newNames = new Map<string, string>()
  const suggestions: Suggestion[] = []
  const groups = input.autoTag === false ? [] : activityTags(input)
  for (const id of input.tagIds ?? []) {
    const tag = byId.get(id)
    if (!tag || tag.archived) throw new Error('unknown or archived tag id. Check list_tags.')
    ids.add(id)
  }
  for (const name of input.tagNames ?? []) {
    const key = name.toLowerCase()
    let matches = byName.get(key) ?? []
    if (!matches.length) {
      // If the model proposed 出租车 but this book already calls it 打车,
      // prefer that single, unambiguous active tag. Exact mode skips aliases.
      const aliases = groups.find((group) => group.includes(key))
      if (aliases?.some((alias) => newNames.has(alias))) continue
      matches = aliases?.flatMap((alias) => byName.get(alias) ?? []) ?? []
    }
    if (matches.length > 1) throw new Error('ambiguous tag name. Specify the intended id from list_tags.')
    if (matches[0]?.archived)
      throw new Error('archived tag. Select another tag or ask the user to restore it.')
    if (matches[0]) ids.add(matches[0].id)
    else if (input.allowNewTags === false) throw new Error('unknown tag name and allowNewTags is false')
    else if (!newNames.has(key)) newNames.set(key, name)
  }

  if (input.autoTag !== false) {
    const selected = (names: string[]) =>
      names.some(
        (name) =>
          newNames.has(name.toLowerCase()) || byName.get(name.toLowerCase())?.some((tag) => ids.has(tag.id)),
      )
    for (const id of book ? historyTags(agent, input) : []) {
      if (suggestions.length >= 2) break
      const tag = byId.get(id)
      if (!tag || tag.archived || ids.has(id)) continue
      const key = tag.name.toLowerCase()
      if (byName.get(key)?.length !== 1) continue
      if (groups.some((group) => group.includes(key) && selected(group))) continue
      ids.add(id)
      suggestions.push({ name: tag.name, source: 'history' })
    }
    // Skip ambiguous or archived suggestions instead of reviving them or
    // silently choosing one of several historical ids.
    for (const group of groups) {
      if (suggestions.length >= 3 || selected(group)) continue
      const matches = group.flatMap((name) => byName.get(name.toLowerCase()) ?? [])
      if (matches.length) {
        const active = matches.filter((tag) => !tag.archived)
        if (active.length !== 1 || byName.get(active[0].name.toLowerCase())?.length !== 1) continue
        ids.add(active[0].id)
        suggestions.push({ name: active[0].name, source: 'rule' })
      } else if (input.allowNewTags !== false) {
        newNames.set(group[0].toLowerCase(), group[0])
        suggestions.push({ name: group[0], source: 'rule' })
      }
    }
  }
  const tagIds = input.applyLinkedTags === false ? [...ids] : expandLinkedTags([...ids], tags)
  const newTagNames = [...newNames.values()]
  const tagNames = [...tagIds.map((id) => byId.get(id)!.name), ...newTagNames]
  return { tagIds, tagNames, newTagNames, suggestions }
}

function distinctSorted(items: string[] = []) {
  return [...new Set(items)].sort()
}

function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

type Receipt = {
  original: string
  issuer?: string
  updatedAt: string
  correction?: string
}
type ReceiptRow = { request_id: string; payload: string; entry_id: string }

// Both tools share a receipt namespace and correction window. A retry must be
// resolved before rechecking the balance, even after a purchase was fully refunded.
function recordTransaction(agent: Agent, input: TransactionInput | z.infer<typeof returnSchema>) {
  const { requestId, remark = '' } = input
  const amountCents = amountCentsFrom(input, 'amount')
  // Omitted time stays absent in the fingerprint. A retry need not happen
  // within the same second as the original message.
  const occurredAt = input.occurredAt ? isoFrom(input.occurredAt) : undefined
  return withTxn(() => {
    const currency = getBook(agent)?.currency ?? 'CNY'
    if (input.currency && input.currency.toUpperCase() !== currency.toUpperCase()) {
      throw new Error('currency does not match the book. Ask for the amount in ' + currency)
    }
    const returned = 'originalEntryId' in input
    const dateOnly =
      returned && input.occurredAt && /^\d{4}-\d{2}-\d{2}$/.test(input.occurredAt)
        ? input.occurredAt
        : undefined
    const original = fingerprint(
      returned
        ? {
            originalEntryId: input.originalEntryId,
            returnKind: input.returnKind,
            amountCents,
            currency,
            note: input.note,
            remark,
            occurredAt: dateOnly ?? occurredAt,
          }
        : {
            // Preserve the serialized shape of receipts from earlier releases.
            type: input.type,
            entryKind: input.entryKind ?? 'regular',
            amountCents,
            currency,
            note: input.note,
            remark,
            occurredAt,
            tagNames: distinctSorted(input.tagNames?.map((name) => name.toLowerCase())),
            tagIds: distinctSorted(input.tagIds),
            autoTag: input.autoTag ?? true,
            allowNewTags: input.allowNewTags ?? true,
            applyLinkedTags: input.applyLinkedTags ?? true,
          },
    )
    const key = [agent.spaceId, agent.deviceKey, requestId]
    const receipt = getDb()
      .prepare(
        'SELECT request_id, payload, entry_id FROM mcp_receipts WHERE space_id = ? AND device_id = ? AND request_id = ?',
      )
      .get(...key) as ReceiptRow | undefined
    if (receipt) {
      const saved = JSON.parse(receipt.payload) as Receipt
      if (original !== saved.original)
        throw new Error('requestId conflict. Check the existing transaction before retrying.')
      // Return the current entry, including user edits. A deleted entry must
      // never be recreated by a transport retry.
      const entry = entryForReceipt(agent, receipt.entry_id)
      return { entry, requestId, replayed: true, createdTagNames: [], dateOnly }
    }
    let entry: EntryView
    let createdTagNames: string[] = []
    const common = { amountCents, currency, remark, occurredAt }
    if (returned) {
      if (dateOnly) {
        const { start, until } = dateBounds(dateOnly, dateOnly)
        const expense = getEntry(agent, input.originalEntryId)
        const at = Date.parse(expense.occurredAt)
        if (at >= start && at < until) common.occurredAt = expense.occurredAt
      }
      if (common.occurredAt && Date.parse(common.occurredAt) > Date.now()) {
        throw new Error('Only record money already received. Check occurredAt.')
      }
      entry = createEntry(agent, {
        ...common,
        type: 'income',
        entryKind: 'reimbursement',
        originalEntryId: input.originalEntryId,
        returnKind: input.returnKind,
        // The Web UI supplies a localized fallback from returnKind. Avoid
        // persisting a stale label if the user later corrects that kind.
        note: input.note,
      })
    } else {
      if (input.entryKind === 'reimbursement') {
        throw new Error('Find the original expense with find_return_candidates, then use record_return.')
      }
      const { tagIds, newTagNames } = suggestTags(agent, input)
      createdTagNames = newTagNames
      for (const name of newTagNames) tagIds.push(createTag(agent, { name }).id)
      entry = createEntry(agent, {
        ...common,
        type: input.type,
        note: input.note,
        tagIds,
        applyLinkedTags: false,
      })
    }
    const payload: Receipt = { original, issuer: agent.credentialKey, updatedAt: entry.updatedAt }
    getDb()
      .prepare(
        'INSERT INTO mcp_receipts (space_id, device_id, request_id, payload, entry_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run(...key, JSON.stringify(payload), entry.id)
    return { entry, requestId, replayed: false, createdTagNames, dateOnly }
  })
}

const correctionWindowMs = 10 * 60 * 1000
const requireApproval = 'This correction requires approval. Use propose_changes.'

function correctRecentEntry(agent: Agent, input: CorrectionInput) {
  const { requestId, note, remark } = input
  const amountCents =
    input.amountCents === undefined && input.amountYuan === undefined
      ? undefined
      : amountCentsFrom(input, 'amount')
  if (amountCents === undefined && note === undefined && remark === undefined) {
    throw new Error('provide a corrected amount, note or remark')
  }
  const patch = { amountCents, note, remark }
  const correction = fingerprint(patch)
  return withTxn(() => {
    // Receipt insertion order is the order of captures, even for backdated
    // entries. Do not skip a deleted or edited latest receipt to reach an older one.
    const key = [agent.spaceId, agent.deviceKey]
    const row = getDb()
      .prepare(
        'SELECT request_id, payload, entry_id FROM mcp_receipts WHERE space_id = ? AND device_id = ? ORDER BY rowid DESC LIMIT 1',
      )
      .get(...key) as ReceiptRow | undefined
    if (!row || row.request_id !== requestId) throw new Error(requireApproval)
    const saved = JSON.parse(row.payload) as Receipt
    if (!agent.credentialKey || saved.issuer !== agent.credentialKey) throw new Error(requireApproval)

    const current = entryForReceipt(agent, row.entry_id)
    const age = Date.now() - Date.parse(current.createdAt)
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > correctionWindowMs ||
      current.updatedAt !== saved.updatedAt
    ) {
      throw new Error(requireApproval)
    }
    if (saved.correction) {
      if (current.rev !== 2 || saved.correction !== correction) throw new Error(requireApproval)
      return { entry: current, requestId, replayed: true }
    }
    if (current.rev !== 1) throw new Error(requireApproval)
    const entry = updateEntry(agent, current.id, patch)
    const payload: Receipt = { ...saved, correction, updatedAt: entry.updatedAt }
    getDb()
      .prepare('UPDATE mcp_receipts SET payload = ? WHERE space_id = ? AND device_id = ? AND request_id = ?')
      .run(JSON.stringify(payload), ...key, requestId)
    return { entry, requestId, replayed: false }
  })
}

function entryForReceipt(agent: Agent, id: string) {
  try {
    return getEntry(agent, id)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('entry not found')) {
      throw new Error(
        'The original entry was deleted or is no longer available. Do not retry with another requestId.',
      )
    }
    throw error
  }
}

function result(value: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    structuredContent: value,
  }
}

export function registerCaptureTools(server: McpServer, agent: Agent): void {
  server.registerTool(
    'suggest_tags',
    {
      title: 'Preview transaction tags',
      description:
        'Read-only preview of record_transaction tags. Defaults to expense. newTagNames lists tags that would be created. No writes.',
      inputSchema: suggestionSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => result(suggestTags(agent, input)),
  )

  server.registerTool(
    'record_transaction',
    {
      title: 'Record a transaction with tags',
      description:
        'Record a real expense or ordinary income. For money returned on an expense use record_return. Ask about ambiguous amounts, currency or direction. Reuse existing tags and create suitable new ones atomically. For exact tags set autoTag and applyLinkedTags to false. A replay is not another purchase.',
      inputSchema: transactionSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => result(recordTransaction(agent, input)),
  )

  server.registerTool(
    'record_return',
    {
      title: 'Record money received against an expense',
      description:
        'Only after the refund, AA payment or reimbursement arrived. Use an explicit original expense ID ' +
        'confirmed by the user or recommended by find_return_candidates. If in doubt ask before saving. ' +
        'Inherits purchase tags. Use one unique requestId per payment and reuse it for retries.',
      inputSchema: returnSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => result(recordTransaction(agent, input)),
  )

  server.registerTool(
    'correct_recent_entry',
    {
      title: 'Correct the most recent capture',
      description:
        'Only when the user explicitly corrects the latest record_transaction or record_return by this credential. One correction within 10 minutes, before any other edits. Change only amount, note or remark. For older entries, further edits or other fields, use propose_changes.',
      inputSchema: correctionSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) => result(correctRecentEntry(agent, input)),
  )
}
