import { isLinkedReturn, type Entry } from '@autobill/shared'
import { useState, useSyncExternalStore } from 'react'
import { restoreDeletedExpense } from '../db/mutations'
import { usePendingDeletedExpense } from '../hooks/useLedger'
import { useI18n } from '../i18n'
import { formatYuan } from '../lib/money'
import { toDateInput } from '../lib/time'
import { getSyncUi, runSync, subscribeSync } from '../sync/engine'

export function ReturnConflict({ entries, onOpen }: { entries: Entry[]; onOpen: (id: string) => void }) {
  const { t } = useI18n()
  const { conflictEntryId, syncing } = useSyncExternalStore(subscribeSync, getSyncUi)
  const deleted = usePendingDeletedExpense(conflictEntryId)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!conflictEntryId) return null
  const row = deleted ?? entries.find((item) => item.id === conflictEntryId)
  async function resolve() {
    setBusy(true)
    setFailed(false)
    try {
      if (deleted) await restoreDeletedExpense(deleted.id)
      await runSync()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      id="return-conflict"
      tabIndex={-1}
      role="alert"
      className="mb-5 rounded-lg border border-expense/30 bg-expense/5 p-4 text-sm"
    >
      <h2 className="font-semibold text-expense">{t.returns.review}</h2>
      <p className="mt-1 text-muted">{t.sync.errors.returnConflict}</p>
      {row && (
        <p className="mt-2 [overflow-wrap:anywhere]">
          {toDateInput(row.occurredAt)} ·{' '}
          {isLinkedReturn(row)
            ? [t.returns.kinds[row.returnKind], row.note].filter(Boolean).join(' · ')
            : row.note || t.entryType[row.type]}{' '}
          · {formatYuan(row.amountCents, { currency: row.currency })}
        </p>
      )}
      {failed && <p className="text-expense">{t.common.failed}</p>}
      <button
        type="button"
        disabled={busy || syncing}
        className="mt-2 rounded-md bg-ink px-3 py-2 text-page disabled:opacity-50"
        onClick={() => (row && !deleted ? onOpen(row.id) : void resolve())}
      >
        {deleted ? t.returns.restore : row ? t.returns.resolve : t.sync.syncNow}
      </button>
    </section>
  )
}
