import { createBook, createEntry, createTag } from './mutations'
import { db } from './database'
import { getMessages } from '../i18n'
import { hasLocalData, isConnected } from '../sync/session'

let seeding: Promise<void> | null = null

export async function seedIfNeeded(): Promise<void> {
  if (!seeding) seeding = seedOnce()
  return seeding
}

export async function ensureBookIfEmpty(): Promise<void> {
  if (await hasLocalData()) return
  await createBook(getMessages().seed.bookName, 'CNY')
}

async function seedOnce(): Promise<void> {
  if (await isConnected()) return
  const count = await db.books.count()
  if (count > 0) return

  const seed = getMessages().seed
  const book = await createBook(seed.bookName, 'CNY')

  const foodTag = await createTag(book.id, seed.tags.food, '#c45c26')
  const coffeeTag = await createTag(book.id, seed.tags.coffee, '#8b5a2b', null, [foodTag.id])
  const transitTag = await createTag(book.id, seed.tags.transit, '#3d5a80')
  const salaryTag = await createTag(book.id, seed.tags.salary, '#2f6f4e')
  await createTag(book.id, seed.tags.daily, '#6b705c')
  await createTag(book.id, seed.tags.shopping, '#9b4d6c')

  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  yesterday.setHours(9, 20, 0, 0)

  await createEntry({
    bookId: book.id,
    type: 'expense',
    amountCents: 3650,
    currency: 'CNY',
    accountId: '',
    toAccountId: null,
    tagIds: [coffeeTag.id, foodTag.id],
    note: seed.notes.luckin,
    remark: '',
    occurredAt: yesterday.toISOString(),
  })

  await createEntry({
    bookId: book.id,
    type: 'expense',
    amountCents: 600,
    currency: 'CNY',
    accountId: '',
    toAccountId: null,
    tagIds: [transitTag.id],
    note: seed.notes.metro,
    remark: '',
    occurredAt: now.toISOString(),
  })

  const payday = new Date(now.getFullYear(), now.getMonth(), 5, 10, 0, 0)
  if (payday.getTime() > now.getTime()) {
    payday.setMonth(payday.getMonth() - 1)
  }
  await createEntry({
    bookId: book.id,
    type: 'income',
    amountCents: 1500000,
    currency: 'CNY',
    accountId: '',
    toAccountId: null,
    tagIds: [salaryTag.id],
    note: seed.notes.salary,
    remark: '',
    occurredAt: payday.toISOString(),
  })
}
