import { RETURN_KINDS, type AssistantRequest, type ReviewDescription, type Tag } from '@autobill/shared'
import { z } from 'zod'
import { timesOf } from './schedule.ts'
import {
  createSubscription,
  deleteEntry,
  deleteSubscription,
  deleteTag,
  getEntry,
  listSubscriptions,
  listTags,
  mergeTag,
  updateEntry,
  updateSubscription,
  updateTag,
  type Agent,
  type EntryView,
  type SubscriptionView,
} from './store.ts'

const id = z.string().min(1).max(256)
const ids = z.array(id).max(64)
const clock = { hour: z.int().min(0).max(23), minute: z.int().min(0).max(59) }
const day = z.int().min(1).max(31)
const times = z
  .array(
    z.discriminatedUnion('cadence', [
      z.strictObject({ cadence: z.literal('weekly'), day: z.int().min(0).max(6), ...clock }),
      z.strictObject({ cadence: z.literal('monthly'), day, fromEnd: z.boolean().optional(), ...clock }),
      z.strictObject({ cadence: z.literal('yearly'), month: z.int().min(1).max(12), day, ...clock }),
    ]),
  )
  .min(1)
  .max(12)

const type = z.enum(['expense', 'income'])
const amountCents = z.int().positive()
const note = z.string().trim().max(1000)
const patch = {
  type: type.optional(),
  amountCents: amountCents.optional(),
  note: note.optional(),
  tagIds: ids.optional().describe('Exact replacement tag IDs. Pass [] to remove all tags.'),
}

// Only concrete IDs and explicit edits. No queries, nested tool calls or
// general-purpose patches can enter the proposal or the execution path.
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('merge_tag'), sourceId: id, targetId: id }),
  z.strictObject({
    action: z.literal('update_tag'),
    id,
    name: z.string().trim().min(1).max(120).optional(),
    archived: z.boolean().optional(),
    linkedTagIds: ids.optional(),
  }),
  z.strictObject({ action: z.literal('delete_tag'), id }),
  z.strictObject({
    action: z.literal('update_entry'),
    id,
    ...patch,
    entryKind: z.enum(['regular', 'reimbursement']).optional(),
    originalEntryId: id.optional().describe('Expense ID when linking or correcting a return.'),
    returnKind: z.enum(RETURN_KINDS).optional(),
    remark: note.optional(),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.strictObject({ action: z.literal('delete_entry'), id }),
  z.strictObject({
    action: z.literal('create_subscription'),
    ...patch,
    amountCents,
    type,
    times,
    enabled: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('update_subscription'),
    id,
    ...patch,
    times: times.optional(),
    enabled: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('delete_subscription'), id }),
])

export const proposal = z.strictObject({
  reason: z.string().trim().min(1).max(500),
  changes: z.array(action).min(1).max(20),
})

type Action = z.infer<typeof action>
type Item = AssistantRequest['items'][number]

// Quote labels and notes separately from the server-generated description.
// Expose directional controls literally so a label cannot reorder the preview.
function quote(value: string): string {
  return JSON.stringify(value).replace(
    /[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

function tagLabels(tags: Tag[]) {
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  const counts = new Map<string, number>()
  for (const tag of tags) {
    const name = tag.name.toLowerCase()
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  function get(id: string) {
    const tag = byId.get(id)
    if (!tag) throw new Error('Unknown tag ID. Refresh list_tags.')
    return tag
  }
  function label(id: string) {
    const tag = get(id)
    const suffix = counts.get(tag.name.toLowerCase())! > 1 ? ' [' + id + ']' : ''
    return quote(tag.name) + suffix
  }
  function group(ids: string[]) {
    return ids.map(label).join(', ') || '—'
  }
  function describe(tag: Tag): ReviewDescription {
    const links = group(tag.linkedTagIds ?? [])
    const text = label(tag.id)
    return {
      zh: text + (tag.archived ? '（已归档）' : '（使用中）') + ' · 关联 ' + links,
      en: text + (tag.archived ? ' (archived)' : ' (active)') + ' · Links ' + links,
    }
  }
  return { get, group, describe }
}

const paymentLabels = {
  refund: { zh: '退款', en: 'Refund' },
  aa: { zh: 'AA 回款', en: 'Split bill' },
  reimbursement: { zh: '报销', en: 'Reimbursement' },
}

function money(currency: string, cents: number) {
  return currency + ' ' + Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0')
}

function details(row: EntryView | SubscriptionView, labels: ReturnType<typeof tagLabels>): ReviewDescription {
  const returned = 'entryKind' in row && row.entryKind === 'reimbursement'
  const payment = returned
    ? row.returnKind
      ? paymentLabels[row.returnKind]
      : { zh: '未关联回款', en: 'Unlinked return' }
    : undefined
  const amount = money(row.currency, row.amountCents)
  const common = ' ' + amount + (row.note ? ' · ' + quote(row.note) : '')
  const tags = labels.group(row.tagIds)
  return {
    zh: (payment?.zh ?? (row.type === 'income' ? '收入' : '支出')) + common + ' · 标签 ' + tags,
    en: (payment?.en ?? (row.type === 'income' ? 'Income' : 'Expense')) + common + ' · Tags ' + tags,
  }
}

function entryText(row: EntryView, labels: ReturnType<typeof tagLabels>): ReviewDescription {
  if (row.type === 'transfer') throw new Error('Transfers cannot be changed by the assistant.')
  const text = details(row, labels)
  const when = ' · ' + row.occurredAt + ' · #' + row.id.slice(-6)
  const purchase = row.originalEntry
  if (purchase) {
    const info = [
      quote(purchase.note),
      money(purchase.currency, purchase.amountCents),
      purchase.occurredAt,
      '#' + purchase.id.slice(-6),
    ].join(' · ')
    text.zh += ' · 原单 ' + info
    text.en += ' · Original expense ' + info
  }
  if (row.returns?.length) {
    const total = money(row.currency, row.returnedCents!)
    const balance = money(row.currency, row.remainingCents!)
    text.zh += ' · 已返还 ' + total + ' · 净支出 ' + balance
    text.en += ' · Returned ' + total + ' · Net spending ' + balance
  }
  return {
    zh: text.zh + (row.remark ? ' · 备注 ' + quote(row.remark) : '') + when,
    en: text.en + (row.remark ? ' · Remark ' + quote(row.remark) : '') + when,
  }
}

function scheduleText(
  row: SubscriptionView,
  labels: ReturnType<typeof tagLabels>,
  mode: 'existing' | 'new' | 'resume' = 'existing',
): ReviewDescription {
  const pad = (n: number) => String(n).padStart(2, '0')
  const text = details(row, labels)
  function format(locale: 'zh' | 'en') {
    const zh = locale === 'zh'
    const slots = timesOf(row).map((slot) => {
      const time = pad(slot.hour) + ':' + pad(slot.minute)
      if (slot.cadence === 'weekly') {
        const weekdays = zh
          ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
          : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
        return weekdays[slot.day] + ' ' + time
      }
      if (slot.cadence === 'yearly')
        return (zh ? '每年 ' : 'Yearly ') + pad(slot.month) + '-' + pad(slot.day) + ' ' + time
      const prefix = zh
        ? slot.fromEnd
          ? '每月倒数第'
          : '每月第'
        : slot.fromEnd
          ? 'Monthly from end '
          : 'Monthly day '
      return prefix + slot.day + (zh ? '天 ' : ' ') + time
    })
    return [
      text[locale],
      slots.join(', '),
      row.enabled ? (zh ? '已启用' : 'Enabled') : zh ? '已暂停' : 'Paused',
      mode === 'existing' ? (zh ? '开始于 ' : 'Starts ') + row.startsAt : zh ? '从批准日起' : 'From approval',
      mode === 'new' ? '' : '#' + row.id.slice(-6),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return { zh: format('zh'), en: format('en') }
}

function applyAction(agent: Agent, change: Action, resumed: Set<string>): Item {
  const { action } = change
  const tags = listTags(agent, '', true)
  const labels = tagLabels(tags)
  const impact = { entries: 0, tags: 0, subscriptions: 0 }

  switch (change.action) {
    case 'delete_entry':
    case 'update_entry': {
      const current = getEntry(agent, change.id)
      impact.entries = 1 + (current.returns?.length ?? 0) + Number(Boolean(current.originalEntry))
      const before = entryText(current, labels)
      if (change.action === 'delete_entry') {
        deleteEntry(agent, change.id)
        return { action, before, after: null, impact }
      }
      const saved = updateEntry(agent, change.id, { ...change, applyLinkedTags: false })
      if (saved.originalEntryId && saved.originalEntryId !== current.originalEntryId) impact.entries++
      return { action, before, after: entryText(saved, labels), impact }
    }
    case 'create_subscription': {
      impact.subscriptions = 1
      const saved = createSubscription(agent, { ...change, applyLinkedTags: false })
      return { action, before: null, after: scheduleText(saved, labels, 'new'), impact }
    }
    case 'delete_subscription':
    case 'update_subscription': {
      impact.subscriptions = 1
      const current = listSubscriptions(agent).find((sub) => sub.id === change.id)
      if (!current) throw new Error('Unknown subscription ID. Refresh list_subscriptions.')
      const before = scheduleText(current, labels, resumed.has(change.id) ? 'resume' : 'existing')
      if (change.action === 'delete_subscription') {
        deleteSubscription(agent, change.id)
        return { action, before, after: null, impact }
      }
      const saved = updateSubscription(agent, change.id, { ...change, applyLinkedTags: false })
      if (!current.enabled && saved.enabled) resumed.add(change.id)
      const after = scheduleText(saved, labels, resumed.has(change.id) ? 'resume' : 'existing')
      return { action, before, after, impact }
    }
    case 'update_tag':
    case 'delete_tag':
    case 'merge_tag': {
      const sourceId = change.action === 'merge_tag' ? change.sourceId : change.id
      const source = tags.find((tag) => tag.id === sourceId)
      if (!source) throw new Error('Unknown tag ID. Refresh list_tags.')
      const before = labels.describe(source)
      impact.entries = source.entryCount
      impact.subscriptions = listSubscriptions(agent).filter((sub) => sub.tagIds.includes(sourceId)).length
      impact.tags = 1
      if (change.action === 'update_tag') {
        const saved = updateTag(agent, sourceId, change)
        const next = tagLabels(listTags(agent, '', true))
        return { action, before, after: next.describe(saved), impact }
      }
      const affected = new Set([sourceId])
      for (const tag of tags) {
        if (tag.linkedTagIds?.includes(sourceId)) affected.add(tag.id)
      }
      if (change.action === 'delete_tag') {
        impact.tags = affected.size
        deleteTag(agent, sourceId)
        return { action, before, after: null, impact }
      }
      affected.add(change.targetId)
      impact.tags = affected.size
      const target = labels.describe(labels.get(change.targetId))
      mergeTag(agent, sourceId, change.targetId)
      const next = tagLabels(listTags(agent, '', true))
      return {
        action,
        before: { zh: before.zh + ' → ' + target.zh, en: before.en + ' → ' + target.en },
        after: next.describe(next.get(change.targetId)),
        impact,
      }
    }
  }
}

/** Called only inside a rollback-only preview or a Web approval transaction. */
export function applyActions(agent: Agent, changes: Action[]): Item[] {
  // A later edit of the same schedule must describe the approval date
  // symbolically rather than comparing two different wall-clock timestamps.
  const resumed = new Set<string>()
  return changes.map((change) => {
    const item = applyAction(agent, change, resumed)
    if (item.before?.zh === item.after?.zh && item.before?.en === item.after?.en)
      throw new Error('The proposed edit makes no change.')
    return item
  })
}
