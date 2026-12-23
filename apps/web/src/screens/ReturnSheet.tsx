import {
  indexReturns,
  isLinkedReturn,
  RETURN_KINDS,
  returnTotals,
  type Entry,
  type ReturnKind,
  type Tag,
} from '@autobill/shared'
import { ChevronRight, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { AmountKeypad } from '../components/AmountKeypad'
import { CompactPicker } from '../components/DateTimePickers'
import { EditorActions } from '../components/EditorActions'
import { Overlay } from '../components/Overlay'
import { TagChip } from '../components/TagChip'
import { createLinkedReturn, deleteEntry, linkExistingReturn, updateLinkedReturn } from '../db/mutations'
import { useI18n } from '../i18n'
import { amountFromYuan, amountYuan, EMPTY_AMOUNT } from '../lib/amountKeypad'
import { entryTitle } from '../lib/entryTitle'
import { centsToYuanInput, formatYuan, sameCurrency, yuanToCents } from '../lib/money'
import { displayTags } from '../lib/tagSuggestions'
import { fromDateTimeInput, nowIso, toDateInput, toTimeInput } from '../lib/time'

type Base = { entries: Entry[]; tags: Tag[]; onClose: () => void }

export type InitialReturn = {
  occurredAt: string
  amountCents?: number
  note: string
  remark: string
}

type Props = Base & {
  original?: Entry
  receipt?: Entry
  kind: ReturnKind
  initial?: InitialReturn
  onViewOriginal?: () => void
  onSaved?: () => void
}

function nameOf(row: Entry, tags: Tag[]) {
  return entryTitle(row.note, row.type, tags.find((tag) => row.tagIds.includes(tag.id))?.name)
}

function returnTime(day: string, time: string, initial: string, original: Entry) {
  // Preserve the seconds on edits. If the user selects the purchase minute,
  // keep the actual order even when the original has seconds or milliseconds.
  const selected = fromDateTimeInput(day, time)
  const sameMinute = (value: string) => toDateInput(value) === day && toTimeInput(value) === time
  if (sameMinute(initial) && Date.parse(initial) >= Date.parse(original.occurredAt)) return initial
  if (sameMinute(original.occurredAt)) return original.occurredAt
  return selected
}

export function ReturnSheet({
  entries,
  tags,
  original,
  receipt,
  kind,
  initial,
  onClose,
  onViewOriginal,
  onSaved,
}: Props) {
  const { t, locale } = useI18n()
  const labels = t.returns
  const [start] = useState(() => initial?.occurredAt ?? receipt?.occurredAt ?? nowIso())
  const [day, setDay] = useState(toDateInput(start))
  const [time, setTime] = useState(toTimeInput(start))
  const [choice, setChoice] = useState(kind)
  const [amount, setAmount] = useState(() => {
    const cents = initial?.amountCents ?? receipt?.amountCents
    return cents === undefined ? EMPTY_AMOUNT : amountFromYuan(centsToYuanInput(cents))
  })
  const [note, setNote] = useState(initial?.note ?? receipt?.note ?? '')
  const [remark, setRemark] = useState(initial?.remark ?? receipt?.remark ?? '')
  const [error, setError] = useState('')
  const others = useMemo(
    () =>
      original ? (indexReturns(entries).get(original.id) ?? []).filter((row) => row.id !== receipt?.id) : [],
    [entries, original, receipt],
  )
  const maximum = original ? returnTotals(original, others).remainingCents : 0
  const currency = original?.currency || receipt?.currency || 'CNY'
  const selected = original ? displayTags(tags).filter((tag) => original.tagIds.includes(tag.id)) : []
  const result = amountYuan(amount)
  const cents = result === null ? null : yuanToCents(result)
  const tooMuch = cents !== null && cents > maximum
  const linked = receipt && isLinkedReturn(receipt)
  const money = (value: number) => formatYuan(value, { currency })

  async function save() {
    if (!original) return
    if (!cents || cents < 0 || !Number.isSafeInteger(cents)) {
      setError(labels.errors.invalid_amount)
      return
    }
    if (tooMuch) return
    const draft = {
      returnKind: choice,
      amountCents: cents,
      note,
      remark,
      occurredAt: returnTime(day, time, start, original),
    }
    if (linked) await updateLinkedReturn(receipt.id, draft)
    else if (receipt) await linkExistingReturn(receipt.id, original.id, draft)
    else await createLinkedReturn(original.id, draft)
    onSaved?.()
    return true
  }

  return (
    <Overlay onClose={onClose} className="items-end sm:items-center sm:overlay-pad">
      {(close) => (
        <div className="anim-sheet flex max-h-[97%] w-full max-w-lg flex-col overflow-hidden rounded-t-[20px] bg-page sm:max-h-full sm:rounded-xl sm:border sm:border-line">
          <h2 className="px-5 pt-4 text-lg font-semibold">
            {linked ? labels.editReturn : receipt ? labels.attach : labels.record}
          </h2>
          <div data-overlay-scroll className="flex flex-col gap-3 overflow-y-auto px-5 py-3">
            {original ? (
              <>
                <div className="rounded-lg bg-field px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span>
                      {labels.original} · {toDateInput(original.occurredAt)}
                    </span>
                    {onViewOriginal && (
                      <button
                        type="button"
                        className="ml-auto inline-flex min-h-7 items-center text-reimbursement hover:underline"
                        onClick={onViewOriginal}
                      >
                        {labels.view}
                        <ChevronRight size={14} />
                      </button>
                    )}
                  </div>
                  <div className="flex items-baseline justify-between gap-3 py-1 font-medium">
                    <span className="min-w-0 truncate">{nameOf(original, tags)}</span>
                    <span className="shrink-0 tabular-nums">{money(original.amountCents)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-xs text-muted">
                    {selected.length ? (
                      <>
                        {labels.linked}
                        {selected.map((tag) => (
                          <TagChip key={tag.id} tag={tag} size="sm" />
                        ))}
                      </>
                    ) : (
                      labels.noTags
                    )}
                  </div>
                </div>
                <div
                  className={`grid gap-1 rounded-lg bg-field p-1 ${locale === 'zh' ? 'grid-cols-3' : 'grid-cols-[1fr_1fr_auto] min-[420px]:grid-cols-3'}`}
                >
                  {RETURN_KINDS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={choice === id}
                      className="min-h-9 min-w-[4.25rem] rounded-md px-1 text-xs sm:text-sm text-muted hover:text-ink aria-pressed:bg-page aria-pressed:font-medium aria-pressed:text-ink aria-pressed:shadow-sm [overflow-wrap:anywhere]"
                      onClick={() => setChoice(id)}
                    >
                      {labels.kinds[id]}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted">{labels.paidAt}</span>
                  <CompactPicker
                    type="date"
                    ariaLabel={labels.paidAt}
                    value={day}
                    display={day}
                    className="min-h-9"
                    onChange={(value) => {
                      setDay(value)
                      setError('')
                    }}
                  />
                  <CompactPicker
                    type="time"
                    ariaLabel={labels.paidTime}
                    value={time}
                    display={time}
                    className="min-h-9"
                    onChange={(value) => {
                      setTime(value)
                      setError('')
                    }}
                  />
                </div>
                <input
                  type="text"
                  aria-label={labels.note}
                  value={note}
                  maxLength={500}
                  placeholder={choice === 'aa' ? labels.who : labels.note}
                  onChange={(event) => setNote(event.target.value)}
                  className="w-full rounded-md border border-line px-3 py-2 hover:bg-hover focus:border-accent"
                />
                <details open={!!initial?.remark || !!receipt?.remark || undefined}>
                  <summary className="cursor-pointer text-xs text-muted">{t.entry.remark}</summary>
                  <input
                    aria-label={t.entry.remark}
                    value={remark}
                    placeholder={t.entry.remarkPlaceholder}
                    className="mt-2 w-full rounded-md border border-line px-3 py-2"
                    onChange={(event) => setRemark(event.target.value)}
                  />
                </details>
                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-xs text-muted">
                    <span>
                      {labels.remaining} {money(Math.max(0, maximum))}
                    </span>
                    <button
                      type="button"
                      className="min-h-8 rounded-md bg-field px-2 font-medium text-reimbursement hover:bg-field-hover"
                      disabled={maximum <= 0}
                      onClick={() => {
                        setAmount(amountFromYuan(centsToYuanInput(maximum)))
                        setError('')
                      }}
                    >
                      {labels.fill}
                    </button>
                  </div>
                  <AmountKeypad
                    expr={amount}
                    onChange={(next) => {
                      setAmount(next)
                      setError('')
                    }}
                    currency={currency}
                  />
                </div>
              </>
            ) : (
              <p role="alert" className="text-expense">
                {labels.unlinkable}
              </p>
            )}
          </div>
          <EditorActions
            busy={false}
            error={tooMuch && original ? labels.errors.exceeds_original : error}
            onSave={save}
            onClose={close}
            disableSave={!original || tooMuch || maximum <= 0}
            onDelete={linked ? () => deleteEntry(receipt.id) : undefined}
            deleteTitle={labels.deleteTitle}
            deleteHint={labels.deleteHint}
          />
        </div>
      )}
    </Overlay>
  )
}

export function OriginalPicker({
  entries,
  tags,
  onClose,
  legacy,
  initial,
  onSaved,
}: Base & {
  legacy?: Entry
  initial: InitialReturn
  onSaved: () => void
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [id, setId] = useState<string>()
  const [limit, setLimit] = useState(30)
  const items = useMemo(() => {
    const byId = new Map(tags.map((tag) => [tag.id, tag.name]))
    const byExpense = indexReturns(entries)
    const search = query.trim().toLowerCase()
    const result = []
    for (const row of entries) {
      if (row.type !== 'expense' || (legacy && !sameCurrency(row.currency, legacy.currency))) continue
      const { remainingCents } = returnTotals(row, byExpense.get(row.id) ?? [])
      if (remainingCents <= 0) continue
      if (
        search &&
        ![
          row.note,
          row.remark,
          toDateInput(row.occurredAt),
          centsToYuanInput(row.amountCents),
          ...row.tagIds.map((tagId) => byId.get(tagId)),
        ].some((value) => value?.toLowerCase().includes(search))
      )
        continue
      result.push({ row, remainingCents })
    }
    return result.sort((a, b) => Date.parse(b.row.occurredAt) - Date.parse(a.row.occurredAt))
  }, [entries, tags, query, legacy])
  return (
    <>
      <Overlay onClose={onClose} className="overlay-pad items-center">
        {(close) => (
          <div className="anim-panel flex max-h-full w-full max-w-md flex-col gap-3 rounded-xl border border-line bg-page p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{t.returns.pick}</h2>
              <button
                type="button"
                className="rounded-md px-2 py-2 text-sm text-muted hover:bg-hover"
                onClick={close}
              >
                {t.common.cancel}
              </button>
            </div>
            <label className="flex items-center gap-2 rounded-lg border border-line px-3">
              <Search size={16} className="text-muted" />
              <input
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setLimit(30)
                }}
                className="min-w-0 flex-1 py-2"
                aria-label={t.returns.find}
                placeholder={t.returns.find}
              />
            </label>
            <div data-overlay-scroll className="max-h-[55dvh] divide-y divide-line overflow-y-auto">
              {!items.length && <p className="py-4 text-sm text-muted">{t.returns.noExpenses}</p>}
              {items.slice(0, limit).map(({ row, remainingCents }) => (
                <button
                  key={row.id}
                  type="button"
                  className="flex w-full items-center justify-between gap-3 rounded-md px-1 py-3 text-left hover:bg-hover"
                  onClick={() => setId(row.id)}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{nameOf(row, tags)}</span>
                    <span className="block text-xs text-muted">
                      {toDateInput(row.occurredAt)} · {toTimeInput(row.occurredAt)}
                    </span>
                    {row.remark && <span className="block truncate text-xs text-muted">{row.remark}</span>}
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    {formatYuan(row.amountCents, { currency: row.currency })}
                    {remainingCents !== row.amountCents && (
                      <span className="block text-xs text-muted">
                        {t.returns.remaining} {formatYuan(remainingCents, { currency: row.currency })}
                      </span>
                    )}
                  </span>
                </button>
              ))}
              {items.length > limit && (
                <button
                  type="button"
                  className="w-full py-3 text-sm text-muted"
                  onClick={() => setLimit(items.length)}
                >
                  {t.common.more}
                </button>
              )}
            </div>
          </div>
        )}
      </Overlay>
      {id && (
        <ReturnSheet
          original={entries.find((item) => item.id === id)}
          receipt={legacy}
          kind={legacy ? 'reimbursement' : 'refund'}
          initial={initial}
          tags={tags}
          entries={entries}
          onClose={() => setId(undefined)}
          onSaved={onSaved}
        />
      )}
    </>
  )
}
