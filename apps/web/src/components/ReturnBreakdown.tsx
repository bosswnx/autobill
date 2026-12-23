import { useI18n } from '../i18n'
import { formatYuan } from '../lib/money'
import type { summarizeEntries } from '../lib/stats'

export function ReturnBreakdown({
  amounts,
}: {
  amounts: ReturnType<typeof summarizeEntries>['returnBreakdown']
}) {
  const { t, locale } = useI18n()
  const unlinked = locale === 'zh' ? '未关联回款' : 'Unlinked repayments'
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-muted">
      {(['refund', 'aa', 'reimbursement', 'unlinked'] as const).map((kind) =>
        amounts[kind] > 0 ? (
          <span key={kind} className="flex flex-wrap items-baseline gap-x-1.5">
            {kind === 'unlinked' ? unlinked : t.returns.kinds[kind]}
            <span className="tabular-nums text-ink">{formatYuan(amounts[kind])}</span>
          </span>
        ) : null,
      )}
    </div>
  )
}
