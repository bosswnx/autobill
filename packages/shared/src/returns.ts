import type { Entry } from './index.ts'

export const RETURN_KINDS = ['refund', 'aa', 'reimbursement'] as const
export type ReturnKind = (typeof RETURN_KINDS)[number]
export type StatsBasis = 'purchase' | 'cash'
export type LinkedReturn = Entry & {
  type: 'income'
  entryKind: 'reimbursement'
  originalEntryId: string
  returnKind: ReturnKind
}

export function isLinkedReturn(entry: Entry): entry is LinkedReturn {
  return (
    entry.type === 'income' &&
    entry.entryKind === 'reimbursement' &&
    typeof entry.originalEntryId === 'string' &&
    !!entry.originalEntryId.trim() &&
    entry.returnKind !== undefined &&
    RETURN_KINDS.includes(entry.returnKind)
  )
}

export function indexReturns(entries: Entry[]) {
  const result = new Map<string, LinkedReturn[]>()
  for (const row of entries) {
    if (row.deletedAt || !isLinkedReturn(row)) continue
    const group = result.get(row.originalEntryId) ?? []
    group.push(row)
    result.set(row.originalEntryId, group)
  }
  return result
}

export function returnTotals(original: Entry, returns: LinkedReturn[]) {
  const returnedCents = returns.reduce((sum, row) => sum + row.amountCents, 0)
  return { returnedCents, remainingCents: original.amountCents - returnedCents }
}

const messages = {
  invalid_link: 'A linked return requires the original expense and a valid return kind.',
  missing_original: 'Original expense not found in this ledger.',
  invalid_amount: 'Return amounts must be positive whole cents.',
  exceeds_original: 'Total returns may not exceed the original expense.',
  before_original: 'A return cannot precede the original expense.',
  currency_mismatch: 'The original expense and return must have the same currency.',
  has_returns: 'Remove linked returns before deleting or changing the type of this expense.',
  invalid_time: 'Use the time money was actually received. Future or invalid dates are not allowed.',
}
export type ReturnErrorCode = keyof typeof messages
export class ReturnError extends Error {
  readonly code: ReturnErrorCode
  readonly entryId?: string
  constructor(code: ReturnErrorCode, entryId?: string) {
    super(messages[code])
    this.name = 'ReturnError'
    this.code = code
    this.entryId = entryId
  }
}

function currency(entry: Entry) {
  return (entry.currency || 'CNY').toUpperCase()
}

function validateGroup(original: Entry | undefined, rows: LinkedReturn[], now: number) {
  if (!rows.length) return
  if (!original || original.deletedAt || original.type !== 'expense') {
    throw new ReturnError('missing_original', rows[0].id)
  }
  let total = 0
  const purchased = Date.parse(original.occurredAt)
  for (const row of rows) {
    if (row.bookId !== original.bookId) throw new ReturnError('missing_original', row.id)
    if (currency(original) !== currency(row)) throw new ReturnError('currency_mismatch', row.id)
    if (
      !Number.isSafeInteger(row.amountCents) ||
      row.amountCents <= 0 ||
      !Number.isSafeInteger(original.amountCents)
    )
      throw new ReturnError('invalid_amount', row.id)
    const received = Date.parse(row.occurredAt)
    if (!Number.isFinite(received) || !Number.isFinite(purchased) || received > now) {
      throw new ReturnError('invalid_time', row.id)
    }
    if (received < purchased) throw new ReturnError('before_original', row.id)
    total += row.amountCents
    if (total > original.amountCents) throw new ReturnError('exceeds_original', row.id)
  }
}

// Replace, rather than append, the existing version when validating an edit.
export function validateEntryChange(entries: Entry[], next: Entry) {
  const children = entries.filter(
    (row): row is LinkedReturn =>
      row.id !== next.id && !row.deletedAt && isLinkedReturn(row) && row.originalEntryId === next.id,
  )
  if (children.length && (next.deletedAt || next.type !== 'expense')) {
    throw new ReturnError('has_returns', next.id)
  }
  if (next.deletedAt) return
  validateGroup(next, children, Date.now())
  if (next.originalEntryId === undefined && next.returnKind === undefined) return
  if (!isLinkedReturn(next) || next.originalEntryId === next.id)
    throw new ReturnError('invalid_link', next.id)
  const original = entries.find((row) => row.id === next.originalEntryId)
  const others = entries.filter(
    (row): row is LinkedReturn =>
      row.id !== next.id &&
      !row.deletedAt &&
      isLinkedReturn(row) &&
      row.originalEntryId === next.originalEntryId,
  )
  validateGroup(original, [...others, next], Date.now())
}

// Sync may deliver several dependent changes in any order. Check the resulting
// snapshot in the server's transaction, never an intermediate version.
export function validateReturnSnapshot(entries: Entry[]) {
  const byId = new Map(entries.map((row) => [row.id, row]))
  for (const row of entries) {
    if (
      !row.deletedAt &&
      (row.originalEntryId !== undefined || row.returnKind !== undefined) &&
      !isLinkedReturn(row)
    ) {
      throw new ReturnError('invalid_link', row.id)
    }
  }
  const now = Date.now()
  for (const [id, rows] of indexReturns(entries)) validateGroup(byId.get(id), rows, now)
}

export function linkedOriginal(row: LinkedReturn, byId: Map<string, Entry>) {
  const original = byId.get(row.originalEntryId)
  return original &&
    !original.deletedAt &&
    original.type === 'expense' &&
    row.bookId === original.bookId &&
    currency(row) === currency(original)
    ? original
    : undefined
}

// A projection follows edits to the original tags, even after a later sync.
// The persisted receipt keeps its own date, note, amount and identity.
export function inheritReturnTags(entries: Entry[]) {
  const byId = new Map(entries.map((row) => [row.id, row]))
  return entries.map((row) => {
    if (!isLinkedReturn(row)) return row
    const original = linkedOriginal(row, byId)
    return original ? { ...row, tagIds: [...original.tagIds] } : row
  })
}

export function entriesForStats(entries: Entry[], basis: StatsBasis): Entry[] {
  if (basis === 'cash') return entries
  const byId = new Map(entries.map((row) => [row.id, row]))
  return entries.map((row) => {
    if (!isLinkedReturn(row)) return row
    const original = linkedOriginal(row, byId)
    return original ? { ...row, occurredAt: original.occurredAt } : row
  })
}
