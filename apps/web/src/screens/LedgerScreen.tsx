import { isReimbursement, type Entry, type Tag } from '@autobill/shared'
import { EntryFilters, type FilterProps } from '../components/EntryFilters'
import { MonthPager } from '../components/MonthPager'
import { TagChip } from '../components/TagChip'
import { useI18n } from '../i18n'
import { entryTitle } from '../lib/entryTitle'
import { formatYuan } from '../lib/money'
import { summarizeEntries } from '../lib/stats'
import { filterEntries, hasFilters, sortByUsage } from '../lib/tags'
import { displayTags } from '../lib/tagSuggestions'
import { dayKey, formatClock, formatDayHeading } from '../lib/time'

type Props = FilterProps & {
  bookId: string
  currency?: string
  month: string
  onMonthChange: (month: string) => void
  entries: Entry[]
  savings: number
  onOpenEntry: (id: string) => void
}

export function LedgerScreen({
  bookId,
  currency = 'CNY',
  month,
  onMonthChange,
  entries,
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
  const visible = filterEntries(entries, tags, filter, query)
  const groups = groupByDay(visible).map((group) => ({
    ...group,
    totals: summarizeEntries(group.entries, currency),
  }))
  const stats = summarizeEntries(visible, currency)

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
            label={t.ledger.expense}
            value={formatYuan(stats.expense, { sign: 'never' })}
            tone="expense"
          />
          <Stat label={t.ledger.income} value={formatYuan(stats.income, { sign: 'never' })} tone="income" />
          {stats.reimbursement > 0 && (
            <>
              <Stat
                label={t.stats.netExpense}
                value={formatYuan(stats.netExpense)}
                tone={stats.netExpense < 0 ? 'income' : 'expense'}
              />
              <Stat
                label={t.stats.reimbursement}
                value={formatYuan(stats.reimbursement)}
                tone="reimbursement"
              />
            </>
          )}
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
                        onClick={() => onOpenEntry(entry.id)}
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
  onClick,
}: {
  entry: Entry
  tags: Tag[]
  activeTagIds: string[]
  onClick: () => void
}) {
  const { t } = useI18n()
  const reimbursement = isReimbursement(entry)
  const fallback = tags[0]?.name ?? (reimbursement ? t.entry.reimbursement : null)
  const title = entryTitle(entry.note, entry.type, fallback)
  const showMarker = reimbursement && title !== t.entry.reimbursement
  const amount = entry.type === 'expense' ? -entry.amountCents : entry.amountCents
  const amountClass = reimbursement
    ? 'text-reimbursement'
    : { expense: 'text-expense', income: 'text-income', transfer: 'text-ink' }[entry.type]

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-start justify-between gap-3 rounded-lg border border-line-strong bg-page px-3.5 py-3 text-left transition-colors duration-150 hover:bg-hover"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate text-base md:text-sm">{title}</span>
            {entry.remark ? (
              <span className="max-w-[50%] shrink-0 truncate text-xs text-muted opacity-80">
                {entry.remark}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-xs text-faint">{formatClock(entry.occurredAt)}</span>
        </div>
        {(showMarker || tags.length > 0) && (
          <div className="mt-1.5 flex flex-wrap gap-1 [overflow-wrap:anywhere]">
            {showMarker && (
              <span className="rounded bg-reimbursement/10 px-1.5 py-px text-xs font-medium text-reimbursement">
                {t.entry.reimbursement}
              </span>
            )}
            {tags.map((tag) => (
              <TagChip key={tag.id} tag={tag} active={activeTagIds.includes(tag.id)} size="sm" />
            ))}
          </div>
        )}
      </div>
      <div className={`shrink-0 text-sm font-medium tabular-nums ${amountClass}`}>
        {formatYuan(amount, {
          currency: entry.currency,
          sign: entry.type === 'transfer' ? 'never' : entry.type === 'income' ? 'always' : 'auto',
        })}
      </div>
    </button>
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
