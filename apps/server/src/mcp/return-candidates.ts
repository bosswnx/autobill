import { indexReturns, returnTotals } from '@autobill/shared'
import { z } from 'zod'
import { dateBounds, isoFrom } from './dates.ts'
import { amountCentsFrom, getBook, ledger, validateFilter, type Agent } from './store.ts'

const calendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const text = z.string().trim().min(1).max(250)
export const candidateSchema = z.strictObject({
  amountCents: z.int().positive().optional().describe('Amount received in cents, possibly a partial return.'),
  amountYuan: z.number().positive().optional().describe('Amount received in yuan instead of amountCents.'),
  originalAmountCents: z.int().positive().optional().describe('Exact purchase amount in cents if known.'),
  originalAmountYuan: z.number().positive().optional().describe('Exact purchase amount in yuan if known.'),
  date: calendarDay.optional().describe('Exact purchase date in the ledger time zone.'),
  from: calendarDay.optional().describe('First possible purchase date, inclusive.'),
  to: calendarDay.optional().describe('Last possible purchase date, inclusive.'),
  occurredAt: z.string().trim().min(1).optional().describe('When the return arrived. Defaults to now.'),
  query: text.optional().describe('Keywords in the original note, remark or tag names.'),
  merchant: text.optional().describe('Merchant name as recorded in the original note, remark or tags.'),
  tagIds: z.array(z.string().min(1)).max(20).optional().describe('Require all specified tags.'),
  limit: z.int().min(1).max(30).optional().describe('Maximum displayed candidates. Default 5.'),
})

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

export function findReturnCandidates(agent: Agent, input: z.infer<typeof candidateSchema>) {
  if (input.date && (input.from || input.to)) throw new Error('Use date or from/to for the purchase.')
  const { start, until } = dateBounds(input.date ?? input.from, input.date ?? input.to)
  const arrival = input.occurredAt
  const instant = Date.parse(isoFrom(arrival))
  if (instant > Date.now()) throw new Error('Only search against a payment already received.')
  const received =
    arrival && /^\d{4}-\d{2}-\d{2}$/.test(arrival)
      ? Math.min(dateBounds(arrival, arrival).until - 1, Date.now())
      : instant
  const amount =
    input.amountCents !== undefined || input.amountYuan !== undefined
      ? amountCentsFrom(input, 'amount')
      : undefined
  const purchase =
    input.originalAmountCents !== undefined || input.originalAmountYuan !== undefined
      ? amountCentsFrom(
          { amountCents: input.originalAmountCents, amountYuan: input.originalAmountYuan },
          'amount',
        )
      : undefined

  const book = getBook(agent)
  const { tags, entries } = ledger(agent)
  validateFilter(input, tags)
  const names = new Map(tags.map((tag) => [tag.id, tag.name]))
  const returns = indexReturns(entries)
  const merchant = normalize(input.merchant ?? '')
  const words = (input.query?.split(/\s+/) ?? []).map(normalize)
  const exactDate = Boolean(input.date || (input.from && input.from === input.to))

  const matches = []
  for (const entry of entries) {
    if (!book || entry.type !== 'expense') continue
    if (entry.currency && entry.currency.toUpperCase() !== book.currency.toUpperCase()) continue
    const at = Date.parse(entry.occurredAt)
    if (!Number.isFinite(at) || at > received || at < start || at >= until) continue
    if (purchase !== undefined && entry.amountCents !== purchase) continue
    if (input.tagIds?.some((id) => !entry.tagIds.includes(id))) continue
    const { returnedCents, remainingCents } = returnTotals(entry, returns.get(entry.id) ?? [])
    if (remainingCents <= 0 || (amount !== undefined && amount > remainingCents)) continue

    const tagNames = entry.tagIds.map((id) => names.get(id) ?? id)
    const fields = [entry.note, entry.remark ?? '', ...tagNames].map(normalize)
    const contains = (word: string) => fields.some((field) => field.includes(word))
    if ((merchant && !contains(merchant)) || !words.every(contains)) continue
    const matchedBy: string[] = []
    if (exactDate) matchedBy.push('purchaseDate')
    if (purchase !== undefined) matchedBy.push('purchaseAmount')
    if (amount === remainingCents) matchedBy.push('exactRemaining')
    if (merchant) matchedBy.push('merchant')
    if (words.length) matchedBy.push('keywords')
    if (input.tagIds?.length) matchedBy.push('tags')
    matches.push({
      id: entry.id,
      note: entry.note,
      remark: entry.remark ?? '',
      occurredAt: entry.occurredAt,
      amountCents: entry.amountCents,
      currency: entry.currency || book.currency,
      tagIds: entry.tagIds,
      tagNames,
      returnedCents,
      remainingCents,
      matchedBy,
    })
  }
  matches.sort(
    (a, b) => b.matchedBy.length - a.matchedBy.length || Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
  )

  // Require a unique match BEFORE limiting the results. An amount alone or
  // a single recent transaction is insufficient to infer the user's intent.
  const sole = matches.length === 1 ? matches[0] : undefined
  const strongText = merchant.length >= 2 || words.some((word) => word.length >= 2)
  const amountMatch = purchase !== undefined || amount === sole?.remainingCents
  const confident = sole && ((amountMatch && (strongText || exactDate)) || (strongText && exactDate))
  return {
    total: matches.length,
    candidates: matches.slice(0, input.limit ?? 5),
    recommendedOriginalEntryId: confident ? sole.id : null,
    needsConfirmation: !confident,
  }
}
