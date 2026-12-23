import type { Book, Entry, StatsBasis, TagFilter } from '@autobill/shared'
import { ChevronRight } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { BarChart, LineChart, TagAmountList } from '../components/Charts'
import { EntryFilters, type FilterProps } from '../components/EntryFilters'
import { MonthPager } from '../components/MonthPager'
import { YearPager } from '../components/YearPager'
import { ReturnBreakdown } from '../components/ReturnBreakdown'
import { useI18n } from '../i18n'
import { formatYuan } from '../lib/money'
import { buildPeriodStats, type StatsMode } from '../lib/stats'
import { displayTags } from '../lib/tagSuggestions'
import { drillIntoTag, hasFilters } from '../lib/tags'

type Props = FilterProps & {
  book: Book
  allEntries: Entry[]
  month: string
  onMonthChange: (month: string) => void
  savings: number
  onOpenLedger: () => void
}

const labels = {
  zh: {
    matches: '匹配流水笔数',
    open: '查看当月流水',
    basis: '统计口径',
    purchase: '消费归属',
    cash: '资金流动',
    purchaseHint: '返还冲减原消费日的支出，资产按实际到账日计算。',
    cashHint: '付款和返还按实际收付日统计。返还计入结余，不计入收入。',
    legacyHint: '未关联回款按到账日扣减。',
    negativeHint: '当前范围内的返还超过支出，扣减后的金额为负。',
    original: '原支出',
    actual: '实际支出',
    currentSavings: '当前存款',
    avgActualDay: '日均实际支出',
    avgActualMonth: '月均实际支出',
    monthlyActual: '每月实际支出',
    deducted: '已扣减返还',
    received: '返还到账',
    monthlyReceived: '每月返还到账',
    purchaseNet: '收入减实际支出',
    cashNet: '资金净变化',
    cashReceived: (amount: string) => `本期实际到账的返还为 ${amount}，可在「资金流动」中核对。`,
    coverage: '标签覆盖金额',
    hint: '总额里每笔只算一次。同一笔可计入多个标签，各项金额和比例不能相加。',
    bookAssets: '全账本资产',
    untagged: '未打标签',
  },
  en: {
    matches: 'Matching entries',
    open: 'Month’s ledger',
    basis: 'Reporting basis',
    purchase: 'Purchase date',
    cash: 'Cash flow',
    purchaseHint:
      'Linked returns reduce spending on the purchase date. Savings and assets follow cash dates.',
    cashHint:
      'Payments and returns use their cash dates. Returns affect the balance and are excluded from income.',
    legacyHint: 'Unlinked repayments reduce spending on receipt.',
    negativeHint: 'Returns exceed spending in this selection, giving a negative amount.',
    original: 'Original spending',
    actual: 'Actual spending',
    currentSavings: 'Current savings',
    avgActualDay: 'Actual per day',
    avgActualMonth: 'Actual per month',
    monthlyActual: 'Monthly actual spending',
    deducted: 'Returns deducted',
    received: 'Returns received',
    monthlyReceived: 'Monthly returns received',
    purchaseNet: 'Income less spending',
    cashNet: 'Net cash flow',
    cashReceived: (amount: string) =>
      `Returns received this period total ${amount}. See Cash flow for details.`,
    coverage: 'Tag coverage',
    hint: 'Totals count each entry once. Tags can overlap, so their amounts and percentages may not add up.',
    bookAssets: 'Assets for the entire book',
    untagged: 'Untagged',
  },
}

export function StatsScreen(props: Props) {
  const { book, month, onMonthChange, savings, onOpenLedger, allEntries, ...filters } = props
  const { t, locale } = useI18n()
  const text = labels[locale]
  const { filter, query, onFilterChange, tags: rawTags } = props
  const tags = useMemo(() => displayTags(rawTags), [rawTags])
  const [mode, setMode] = useState<StatsMode>('month')
  const [basis, setBasis] = useState<StatsBasis>('purchase')
  const purchase = basis === 'purchase'
  const monthly = mode === 'month'
  const period = monthly ? month : month.slice(0, 4)
  const filtered = hasFilters(filter, query)
  const stats = useMemo(
    () =>
      buildPeriodStats(mode, period, allEntries, tags, book.openingBalanceCents ?? 0, {
        filter,
        query,
        basis,
        currency: book.currency,
      }),
    [mode, period, allEntries, tags, book.openingBalanceCents, book.currency, filter, query, basis],
  )
  const slices = [
    {
      label: purchase ? text.actual : t.stats.expense,
      slice: purchase ? stats.netExpenseTagSlice : stats.expenseTagSlice,
    },
    { label: t.stats.income, slice: stats.incomeTagSlice },
  ]
  if (!purchase) slices.push({ label: text.received, slice: stats.reimbursementTagSlice })
  const visibleSlices = slices.filter(({ slice }) => slice.items.length || slice.remainderCount)
  const expensePoints = purchase ? stats.netExpenseSeries : stats.expenseSeries
  const expenseLabel = purchase ? text.actual : t.stats.expense
  const avgExpenseLabel = purchase
    ? monthly
      ? text.avgActualDay
      : text.avgActualMonth
    : monthly
      ? t.stats.avgExpenseDay
      : t.stats.avgExpenseMonth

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
        <div>
          <div role="group" aria-label={text.basis} className="grid grid-cols-2 rounded-lg bg-field p-1">
            {(['purchase', 'cash'] as const).map((item) => (
              <button
                type="button"
                key={item}
                aria-pressed={basis === item}
                onClick={() => setBasis(item)}
                className={`min-h-9 rounded-md px-2 text-sm transition-colors ${basis === item ? 'bg-page font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
              >
                {text[item]}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {purchase ? text.purchaseHint : text.cashHint}
            {purchase && stats.returnBreakdown.unlinked > 0 && ' ' + text.legacyHint}
          </p>
        </div>
        <EntryFilters key={book.id} bookId={book.id} {...filters} tags={tags} />
        <div
          aria-live="polite"
          className="stats-metrics grid w-full grid-cols-2 gap-x-5 gap-y-4 min-[520px]:grid-cols-4"
        >
          <Stat
            label={purchase ? text.actual : t.stats.totalExpense}
            value={formatYuan(purchase ? stats.netExpense : stats.expense)}
            tone={purchase && stats.netExpense < 0 ? 'reimbursement' : 'expense'}
            primary
          />
          <Stat label={t.stats.totalIncome} value={formatYuan(stats.income)} tone="income" />
          <Stat
            label={purchase ? text.purchaseNet : text.cashNet}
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
            <Stat label={text.currentSavings} value={formatYuan(savings)} tone="ink" />
          )}
          {stats.reimbursement > 0 && (
            <>
              <Stat
                label={purchase ? text.original : t.stats.netExpense}
                value={formatYuan(purchase ? stats.expense : stats.netExpense)}
                tone="ink"
              />
              <Stat
                label={purchase ? text.deducted : text.received}
                value={formatYuan(stats.reimbursement)}
                tone="reimbursement"
              />
            </>
          )}
          <Stat
            label={avgExpenseLabel}
            value={formatYuan(purchase ? stats.avgNetExpense : stats.avgExpense)}
            tone={purchase && stats.avgNetExpense < 0 ? 'reimbursement' : 'expense'}
          />
          <Stat
            label={monthly ? t.stats.avgIncomeDay : t.stats.avgIncomeMonth}
            value={formatYuan(stats.avgIncome)}
            tone="income"
          />
        </div>
        {stats.reimbursement > 0 && <ReturnBreakdown amounts={stats.returnBreakdown} />}
        {stats.netExpense < 0 && (
          <p className="text-xs leading-relaxed text-muted">{text.negativeHint}</p>
        )}
        {purchase && stats.receivedInPeriod !== stats.reimbursement && (
          <p className="text-xs leading-relaxed text-muted">
            {text.cashReceived(formatYuan(stats.receivedInPeriod))}
          </p>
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
        {visibleSlices.length === 0 && (
          <p className="py-5 text-center text-sm text-muted">{t.stats.noData}</p>
        )}
        {visibleSlices.map(({ label, slice }) => {
          return (
            <div key={label}>
              <h3 className="mb-1 flex items-center justify-between text-sm font-medium">
                {label}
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
      {expensePoints.some((point) => point.cents !== 0) && (
        <ChartBlock title={monthly ? expenseLabel : purchase ? text.monthlyActual : t.stats.monthlyExpense}>
          {expensePoints.some((point) => point.cents < 0) ? (
            <LineChart key={period + basis} points={expensePoints} color="var(--color-chart-expense)" />
          ) : (
            <BarChart key={period + basis} points={expensePoints} color="var(--color-chart-expense)" />
          )}
        </ChartBlock>
      )}
      {stats.income > 0 && (
        <ChartBlock title={monthly ? t.stats.income : t.stats.monthlyIncome}>
          <BarChart key={period} points={stats.incomeSeries} color="var(--color-chart-income)" />
        </ChartBlock>
      )}
      {!purchase && stats.reimbursement > 0 && (
        <ChartBlock title={monthly ? text.received : text.monthlyReceived}>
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
  primary = false,
}: {
  label: string
  value: string
  tone: 'expense' | 'income' | 'reimbursement' | 'ink'
  primary?: boolean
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
        className={`mt-1 tabular-nums tracking-tight [overflow-wrap:anywhere] ${primary ? 'text-xl font-semibold leading-tight' : 'text-[15px] font-medium'} ${valueClass}`}
      >
        {value}
      </div>
    </div>
  )
}
