import {
  indexReturns,
  isLinkedReturn,
  isReimbursement,
  returnTotals,
  type Entry,
  type Tag,
} from '@autobill/shared'
import { ChevronRight } from 'lucide-react'
import { useMemo } from 'react'
import { ReturnBreakdown } from '../components/ReturnBreakdown'
import { EntryFilters, type FilterProps } from '../components/EntryFilters'
import { MonthPager } from '../components/MonthPager'
import { TagChip } from '../components/TagChip'
import { useI18n } from '../i18n'
import { entryTitle } from '../lib/entryTitle'
import { formatYuan } from '../lib/money'
import { summarizeEntries } from '../lib/stats'
import { filterEntries, hasFilters, indexExpenses, originalForReturn, sortByUsage } from '../lib/tags'
import { displayTags } from '../lib/tagSuggestions'
import { dayKey, formatClock, formatDayHeading } from '../lib/time'

type Props = FilterProps & {
  bookId: string
  currency?: string
  month: string
  onMonthChange: (month: string) => void
  entries: Entry[]
  allEntries: Entry[]
  savings: number
  onOpenEntry: (id: string) => void
}

const labels = {
  zh: {
    cashIn: '返还到账',
    cashHint: '结余按实际收付计算。原单的实际支出已扣除关联返还。',
    legacyHint: '未关联回款按到账日计入结余和存款。',
    missing: '原单暂不可用',
    unlinked: '未关联回款',
  },
  en: {
    cashIn: 'Returns received',
    cashHint: 'Balance follows cash dates. Each purchase shows its cost after returns.',
    legacyHint: 'Unlinked repayments increase your balance and savings on receipt.',
    missing: 'Original purchase unavailable',
    unlinked: 'Unlinked repayment',
  },
}

export function LedgerScreen({
  bookId,
  currency = 'CNY',
  month,
  onMonthChange,
  entries,
  allEntries,
  savings,
  onOpenEntry,
  ...filters
}: Props) {
  const { usage, filter, query } = filters
  const tags = displayTags(filters.tags)
  const { t, locale } = useI18n()
  const tagMap = new Map(tags.map((tag) => [tag.id, tag]))
  const activeTagIds = [...(filter.tagIds ?? []), ...(filter.requireTagIds ?? [])]
  const filtered = hasFilters(filter, query)
  const text = labels[locale]
  const expenses = useMemo(() => indexExpenses(allEntries), [allEntries])
  const returns = useMemo(() => indexReturns(allEntries), [allEntries])
  const visible = filterEntries(entries, tags, filter, query, expenses)
  const groups = groupByDay(visible).map((group) => ({
    ...group,
    totals: summarizeEntries(group.entries, currency),
  }))
  const stats = summarizeEntries(visible, currency)
  const onlyUnlinked = stats.reimbursement === stats.returnBreakdown.unlinked
  const hasAdjustedPurchases = visible.some((entry) => returns.has(entry.id))

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-2">
          <h1 className="shrink-0 whitespace-nowrap text-[28px] leading-none font-bold tracking-[-0.03em] min-[360px]:text-[36px] min-[400px]:text-[40px]">
            {t.ledger.title}
          </h1>
          <MonthPager month={month} onChange={onMonthChange} />
        </div>
        <div aria-live="polite" className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <Stat
            label={hasAdjustedPurchases ? t.returns.paid : t.ledger.expense}
            value={formatYuan(stats.expense, { sign: 'never' })}
            tone="expense"
          />
          <Stat label={t.ledger.income} value={formatYuan(stats.income, { sign: 'never' })} tone="income" />
          <Stat
            label={t.ledger.net}
            value={formatYuan(stats.net, { sign: stats.net < 0 ? 'auto' : 'never' })}
            tone={stats.net < 0 ? 'expense' : 'income'}
          />
          {filtered ? (
            <Stat
              label={
                stats.excludedCurrencyCount
                  ? t.ledger.includedCount
                  : locale === 'zh'
                    ? '符合条件的笔数'
                    : 'Matches'
              }
              value={String(stats.count)}
            />
          ) : (
            <Stat label={t.ledger.savings} value={formatYuan(savings)} />
          )}
        </div>
        {(stats.reimbursement > 0 || hasAdjustedPurchases) && (
          <div className="flex flex-col gap-1.5 border-t border-line pt-3">
            {stats.reimbursement > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <Stat
                  label={onlyUnlinked ? text.unlinked : text.cashIn}
                  value={formatYuan(stats.reimbursement)}
                  tone="reimbursement"
                />
                {Object.values(stats.returnBreakdown).filter((amount) => amount > 0).length > 1 && (
                  <ReturnBreakdown amounts={stats.returnBreakdown} />
                )}
              </div>
            )}
            <p className="text-xs leading-relaxed text-muted">
              {onlyUnlinked && !hasAdjustedPurchases ? text.legacyHint : text.cashHint}
            </p>
          </div>
        )}
        {stats.excludedCurrencyCount > 0 && (
          <p className="text-xs leading-relaxed text-muted">
            {t.ledger.excludedCurrency(stats.excludedCurrencyCount, currency)}
          </p>
        )}
      </header>

      <EntryFilters key={bookId} bookId={bookId} {...filters} tags={tags} />

      <div key={month} className="anim-page">
        {groups.length === 0 ? (
          <EmptyState filtered={filtered} />
        ) : (
          <div className="flex flex-col gap-7">
            {groups.map((group) => (
              <section key={group.key} className="flex flex-col">
                <div className="mb-2 flex items-baseline justify-between px-1">
                  <h2 className="text-xs font-medium text-faint">
                    {formatDayHeading(group.entries[0].occurredAt)}
                  </h2>
                  <span className="text-xs text-faint">
                    {group.totals.count ? formatYuan(group.totals.net) : '—'}
                  </span>
                </div>
                <div className="flex flex-col gap-2">
                  {group.entries.map((entry) => {
                    const entryTags = sortByUsage(
                      entry.tagIds.map((id) => tagMap.get(id)).filter((tag): tag is Tag => Boolean(tag)),
                      usage,
                    )
                    return (
                      <EntryRow
                        key={entry.id}
                        entry={entry}
                        tags={entryTags}
                        activeTagIds={activeTagIds}
                        original={originalForReturn(entry, expenses)}
                        repayment={returnTotals(
                          entry,
                          returns.get(entry.id)?.filter((row) => originalForReturn(row, expenses)) ?? [],
                        )}
                        onOpenEntry={onOpenEntry}
                      />
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'expense' | 'income' | 'reimbursement'
}) {
  const colors = { expense: 'text-expense', income: 'text-income', reimbursement: 'text-reimbursement' }
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 max-[375px]:flex-col">
      <span className="text-faint max-[400px]:text-xs">{label}</span>
      <span className={`font-medium tabular-nums [overflow-wrap:anywhere] ${tone ? colors[tone] : ''}`}>
        {value}
      </span>
    </div>
  )
}

function EntryRow({
  entry,
  tags,
  activeTagIds,
  original,
  repayment,
  onOpenEntry,
}: {
  entry: Entry
  tags: Tag[]
  activeTagIds: string[]
  original?: Entry
  repayment: ReturnType<typeof returnTotals>
  onOpenEntry: (id: string) => void
}) {
  const { t, locale } = useI18n()
  const text = labels[locale]
  const linked = isLinkedReturn(entry)
  const reimbursement = isReimbursement(entry)
  const kind = linked ? t.returns.kinds[entry.returnKind] : text.unlinked
  const title = entryTitle(entry.note, entry.type, reimbursement ? kind : tags[0]?.name)
  const showMarker = reimbursement && title !== kind
  const amount = entry.type === 'expense' ? -entry.amountCents : entry.amountCents
  const amountClass = reimbursement
    ? 'text-reimbursement'
    : { expense: 'text-expense', income: 'text-income', transfer: 'text-ink' }[entry.type]
  const currency = entry.currency
  const { returnedCents, remainingCents } = repayment

  return (
    <div className="rounded-lg border border-line-strong bg-page">
      <button
        type="button"
        onClick={() => onOpenEntry(entry.id)}
        className="flex w-full flex-col gap-1.5 rounded-lg px-3.5 py-3 text-left transition-colors duration-150 hover:bg-hover"
      >
        <span className="flex w-full items-start justify-between gap-3">
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="min-w-0 truncate text-base md:text-sm">{title}</span>
              {entry.remark && (
                <span className="hidden max-w-[50%] shrink-0 truncate text-xs text-muted min-[460px]:inline">
                  {entry.remark}
                </span>
              )}
            </span>
            <span className="shrink-0 text-xs text-faint">{formatClock(entry.occurredAt)}</span>
          </span>
          <span
            className={`max-w-[55%] shrink-0 text-right text-sm font-medium tabular-nums [overflow-wrap:anywhere] ${amountClass}`}
          >
            {returnedCents > 0 && (
              <span className="mr-1 text-xs font-normal text-muted">{t.returns.cost}</span>
            )}
            {formatYuan(returnedCents > 0 ? remainingCents : amount, {
              currency,
              sign: entry.type === 'transfer' ? 'never' : entry.type === 'income' ? 'always' : 'auto',
            })}
          </span>
        </span>
        {entry.remark && (
          <span className="line-clamp-2 text-xs text-muted min-[460px]:hidden [overflow-wrap:anywhere]">
            {entry.remark}
          </span>
        )}
        {(showMarker || tags.length > 0) && (
          <span className="flex flex-wrap gap-1 [overflow-wrap:anywhere]">
            {showMarker && (
              <span className="rounded bg-reimbursement/10 px-1.5 py-px text-xs font-medium text-reimbursement">
                {kind}
              </span>
            )}
            {tags.map((tag) => (
              <TagChip key={tag.id} tag={tag} active={activeTagIds.includes(tag.id)} size="sm" />
            ))}
          </span>
        )}
        {returnedCents > 0 && (
          <span className="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs tabular-nums">
            <span className="text-reimbursement">
              {remainingCents === 0 ? t.returns.full : t.returns.received}{' '}
              {formatYuan(returnedCents, { currency })}
            </span>
            <span className="text-muted">
              {t.returns.paid}{' '}
              <span className="font-medium text-ink">{formatYuan(entry.amountCents, { currency })}</span>
            </span>
          </span>
        )}
      </button>
      {original ? (
        <button
          type="button"
          className="flex min-h-9 w-full items-center gap-2 rounded-b-lg border-t border-line px-3.5 py-2 text-left text-xs text-muted hover:bg-hover hover:text-ink"
          onClick={() => onOpenEntry(original.id)}
        >
          <span className="shrink-0">{t.returns.original}</span>
          <span className="min-w-0 flex-1 truncate">
            {dayKey(original.occurredAt)} · {entryTitle(original.note, original.type, tags[0]?.name)}
            {original.remark && ` · ${original.remark}`}
          </span>
          <span className="shrink-0 tabular-nums">
            {formatYuan(original.amountCents, { currency: original.currency })}
          </span>
          <ChevronRight size={14} className="shrink-0" />
        </button>
      ) : linked ? (
        <p className="px-3.5 pb-2 text-xs text-muted">{text.missing}</p>
      ) : null}
    </div>
  )
}

function EmptyState({ filtered }: { filtered: boolean }) {
  const { t } = useI18n()
  return (
    <div className="px-2 py-16 text-center">
      <p className="text-base font-medium">{filtered ? t.ledger.emptyFilteredTitle : t.ledger.emptyTitle}</p>
      <p className="mt-1 text-sm text-muted">{filtered ? t.ledger.emptyFilteredHint : t.ledger.emptyHint}</p>
    </div>
  )
}

function groupByDay(entries: Entry[]): { key: string; entries: Entry[] }[] {
  const map = new Map<string, Entry[]>()
  for (const entry of entries) {
    const key = dayKey(entry.occurredAt)
    const list = map.get(key) ?? []
    list.push(entry)
    map.set(key, list)
  }
  return [...map.entries()].map(([key, group]) => ({ key, entries: group }))
}
