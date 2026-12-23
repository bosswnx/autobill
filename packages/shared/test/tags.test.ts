import assert from 'node:assert/strict'
import test from 'node:test'
import {
  expandLinkedTags,
  legacyCategoryTagId,
  matchesTagFilter,
  projectLedger,
  type LegacyCategory,
  type LegacyEntry,
  type Tag,
} from '../src/index.ts'

const base = { bookId: 'a', rev: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01', deletedAt: null }
function tag(id: string, fields: Partial<Tag> = {}): Tag {
  return { ...base, id, name: id, color: '#c05a3e', ...fields }
}

test('legacy child and parent tags coexist with same-name tags without changing the log', () => {
  const oldTags = [{ ...tag('refund', { name: '出行' }), kind: 'income' }]
  const categories: LegacyCategory[] = [
    { ...tag('travel', { name: '出行' }), kind: 'expense', parentId: null },
    { ...tag('taxi'), kind: 'expense', parentId: 'travel' },
  ]
  const row: LegacyEntry = {
    ...base,
    id: 'row',
    type: 'expense',
    amountCents: 1933,
    occurredAt: base.createdAt,
    note: '',
    currency: 'CNY',
    accountId: '',
    toAccountId: null,
    tagIds: ['refund', 'refund'],
    categoryId: 'taxi',
  }
  const before = structuredClone([oldTags, categories, row])
  const { entries, tags } = projectLedger(oldTags, categories, [row])
  assert.deepEqual(entries[0].tagIds, ['refund', legacyCategoryTagId('travel'), legacyCategoryTagId('taxi')])
  assert.equal(tags.filter((item) => item.name === '出行').length, 2)
  assert.equal('kind' in tags[0], false)
  assert.equal('categoryId' in entries[0], false)
  assert.deepEqual([oldTags, categories, row], before)
  assert.deepEqual(projectLedger(tags, categories, entries).entries, entries)
})

test('archived tags are still searchable but excluded from automatic additions and cycles terminate', () => {
  const tags = [
    tag('a', { linkedTagIds: ['b', 'x'] }),
    tag('b', { linkedTagIds: ['a', 'c'] }),
    tag('c'),
    tag('x', { archived: true }),
  ]
  assert.deepEqual(expandLinkedTags(['a'], tags), ['a', 'b', 'c'])
  assert.equal(matchesTagFilter({ tagIds: ['x'] }, { tagIds: ['x'] }), true)
})

test('late changes follow a merge chain, dropping missing, circular and cross-book references', () => {
  function merged(id: string, target: string) {
    return tag(id, { mergedIntoId: target, deletedAt: base.createdAt })
  }
  const { resolveTagIds } = projectLedger(
    [merged('a', 'b'), merged('b', 'c'), tag('c'), merged('loop', 'loop'), tag('other', { bookId: 'b' })],
    [],
    [],
  )
  assert.deepEqual(resolveTagIds(['a', 'loop', 'missing', 'other', 'c'], 'a'), ['c'])
})
