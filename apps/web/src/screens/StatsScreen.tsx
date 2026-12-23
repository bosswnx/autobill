import type { Book, TagFilter } from '@autobill/shared'
import { ChevronRight } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { BarChart, LineChart, TagAmountList } from '../components/Charts'
import { EntryFilters, type FilterProps } from '../components/EntryFilters'
import { MonthPager } from '../components/MonthPager'
import { YearPager } from '../components/YearPager'
import { useBookEntries } from '../hooks/useLedger'
import { useI18n } from '../i18n'
import { formatYuan } from '../lib/money'
import { buildPeriodStats, type StatsMode } from '../lib/stats'
import { displayTags } from '../lib/tagSuggestions'
import { drillIntoTag, hasFilters } from '../lib/tags'

type Props = FilterProps & {
  book: Book
  month: string
  onMonthChange: (month: string) => void
  savings: number
  onOpenLedger: () => void
}

const labels = {
  zh: {
    matches: '符合条件的笔数',
    open: '查看流水',
    coverage: '标签覆盖金额',
    hint: '总额里每笔只算一次。同一笔可计入多个标签，各项金额和比例不能相加。',
    bookAssets: '全账本资产',
    untagged: '未打标签',
  },
  en: {
    matches: 'Matches',
    open: 'View entries',
    coverage: 'Tag coverage',
    hint: 'Totals count each entry once. Tags can overlap, so their amounts and percentages may not add up.',
    bookAssets: 'Assets for the entire book',
    untagged: 'Untagged',
  },
}

export function StatsScreen(props: Props) {
  const { book, month, onMonthChange, savings, onOpenLedger, ...filters } = props
  const { t, locale } = useI18n()
  const text = labels[locale]
  const { filter, query, onFilterChange, tags: rawTags } = props
  const tags = useMemo(() => displayTags(rawTags), [rawTags])
  const [mode, setMode] = useState<StatsMode>('month')
  const entries = useBookEntries(book.id)
  const monthly = mode === 'month'
  const period = monthly ? month : month.slice(0, 4)
  const filtered = hasFilters(filter, query)
  const stats = useMemo(
    () =>
      buildPeriodStats(mode, period, entries, tags, book.openingBalanceCents ?? 0, {
        filter,
        query,
        currency: book.currency,
      }),
    [mode, period, entries, tags, book.openingBalanceCents, book.currency, filter, query],
  )
  const slices = [
    { kind: 'expense', slice: stats.expenseTagSlice },
    { kind: 'income', slice: stats.incomeTagSlice },
    { kind: 'reimbursement', slice: stats.reimbursementTagSlice },
  ] as const

  function drill(next: TagFilter) {
    onFilterChange(next)
    window.scrollTo(0, 0)
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-2">
          <h1 className="shrink-0 whitespace-nowrap text-[30px] leading-none font-bold tracking-[-0.03em] min-[375px]:text-[34px] min-[390px]:text-[36px] min-[400px]:text-[40px]">
            {t.stats.title}
          </h1>
          <div className="ml-auto flex shrink-0 items-center min-[390px]:gap-1.5">
            <ModeSwitch mode={mode} onChange={setMode} />
            {monthly ? (
              <MonthPager month={month} onChange={onMonthChange} />
            ) : (
              <YearPager year={period} onChange={(year) => onMonthChange(year + month.slice(4))} />
            )}
          </div>
        </div>
        <EntryFilters key={book.id} bookId={book.id} {...filters} tags={tags} />
        <div
          aria-live="polite"
          className="stats-metrics grid w-full grid-cols-2 gap-x-5 gap-y-4 min-[520px]:grid-cols-4"
        >
          <Stat label={t.stats.totalExpense} value={formatYuan(stats.expense)} tone="expense" />
          <Stat label={t.stats.totalIncome} value={formatYuan(stats.income)} tone="income" />
          <Stat
            label={t.stats.netExpense}
            value={formatYuan(stats.netExpense)}
            tone={stats.netExpense < 0 ? 'income' : 'expense'}
          />
          <Stat label={t.stats.reimbursement} value={formatYuan(stats.reimbursement)} tone="reimbursement" />
          <Stat
            label={t.stats.net}
            value={formatYuan(stats.net)}
            tone={stats.net < 0 ? 'expense' : 'income'}
          />
          {filtered ? (
            <Stat
              label={stats.excludedCurrencyCount ? t.ledger.includedCount : text.matches}
              value={String(stats.count)}
              tone="ink"
            />
          ) : (
            <Stat label={t.stats.assets} value={formatYuan(savings)} tone="ink" />
          )}
          <Stat
            label={monthly ? t.stats.avgExpenseDay : t.stats.avgExpenseMonth}
            value={formatYuan(stats.avgExpense)}
            tone="expense"
          />
          <Stat
            label={monthly ? t.stats.avgIncomeDay : t.stats.avgIncomeMonth}
            value={formatYuan(stats.avgIncome)}
            tone="income"
          />
        </div>
        {stats.reimbursement > 0 && (
          <p className="text-xs leading-relaxed text-muted">{t.stats.reimbursementHint}</p>
        )}
        {stats.excludedCurrencyCount > 0 && (
          <p className="text-xs leading-relaxed text-muted">
            {t.ledger.excludedCurrency(stats.excludedCurrencyCount, book.currency)}
          </p>
        )}
      </header>
      <section className="flex flex-col gap-4 border-t border-line pt-5">
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-base font-semibold">{text.coverage}</h2>
            {slices.some(({ slice }) => slice.items.length) && (
              <span className="hidden text-xs text-muted min-[520px]:inline">{t.stats.drillHint}</span>
            )}
            {monthly && (
              <button
                type="button"
                className="ml-auto flex min-h-9 items-center gap-1 rounded-md bg-field px-3 text-sm hover:bg-field-hover"
                onClick={onOpenLedger}
              >
                {text.open}
                <ChevronRight size={15} />
              </button>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">{text.hint}</p>
        </div>
        {slices.every(({ slice }) => !slice.total) && (
          <p className="py-5 text-center text-sm text-muted">{t.stats.noData}</p>
        )}
        {slices.map(({ kind, slice }) => {
          if (!slice.total) return null
          return (
            <div key={kind}>
              <h3 className="mb-1 flex items-center justify-between text-sm font-medium">
                {t.stats[kind]}
                <span className="tabular-nums">{formatYuan(slice.total)}</span>
              </h3>
              <TagAmountList
                slice={slice}
                onSelectTag={(id) => drill(drillIntoTag(filter, id))}
                onUntagged={
                  slice.requiredCount || filter.untagged ? undefined : () => drill({ untagged: true })
                }
                remainderLabel={
                  slice.requiredCount === 0
                    ? text.untagged
                    : slice.requiredCount === 1
                      ? t.stats.tagOnly
                      : t.stats.tagOnlyMany
                }
              />
            </div>
          )
        })}
      </section>
      <ChartBlock title={monthly ? t.stats.expense : t.stats.monthlyExpense}>
        <BarChart key={period} points={stats.expenseSeries} color="var(--color-chart-expense)" />
      </ChartBlock>
      <ChartBlock title={monthly ? t.stats.income : t.stats.monthlyIncome}>
        <BarChart key={period} points={stats.incomeSeries} color="var(--color-chart-income)" />
      </ChartBlock>
      {stats.reimbursement > 0 && (
        <ChartBlock title={monthly ? t.stats.reimbursement : t.stats.monthlyReimbursement}>
          <BarChart key={period} points={stats.reimbursementSeries} color="var(--color-reimbursement)" />
        </ChartBlock>
      )}
      <ChartBlock title={filtered ? text.bookAssets : t.stats.assetChart}>
        <LineChart key={period} points={stats.assetSeries} color="var(--color-chart-asset)" />
      </ChartBlock>
    </div>
  )
}

function ModeSwitch({ mode, onChange }: { mode: StatsMode; onChange: (mode: StatsMode) => void }) {
  const { t } = useI18n()
  return (
    <div className="w-16 min-[390px]:w-[4.25rem] shrink-0 overflow-hidden rounded-md bg-hover p-[3px]">
      <div className="relative grid grid-cols-2">
        <span
          className="pointer-events-none absolute inset-y-0 left-0 w-1/2 rounded bg-page transition-[left] duration-200 ease-out"
          style={{ left: mode === 'year' ? '50%' : '0%' }}
        />
        {(['month', 'year'] as const).map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={mode === item}
            onClick={() => onChange(item)}
            className={`relative z-10 w-full py-1 text-center text-sm transition-colors duration-200 ${
              mode === item ? 'text-ink' : 'text-muted hover:text-ink'
            }`}
          >
            {item === 'month' ? t.stats.modeMonth : t.stats.modeYear}
          </button>
        ))}
      </div>
    </div>
  )
}

function ChartBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-sm font-medium">{title}</h2>
      {children}
    </section>
  )
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone: 'expense' | 'income' | 'reimbursement' | 'ink'
}) {
  const valueClass = {
    expense: 'text-expense',
    income: 'text-income',
    reimbursement: 'text-reimbursement',
    ink: 'text-ink',
  }[tone]
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div
        className={`mt-1 text-[15px] font-medium tabular-nums tracking-tight [overflow-wrap:anywhere] ${valueClass}`}
      >
        {value}
      </div>
    </div>
  )
}
