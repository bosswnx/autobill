import { isReimbursement, type Book, type Entry, type EntryType, type Tag } from '@autobill/shared'
import { useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { OriginalPicker, type InitialReturn } from './ReturnSheet'
import { AmountKeypad } from '../components/AmountKeypad'
import { CompactPicker } from '../components/DateTimePickers'
import { Overlay } from '../components/Overlay'
import { EntryTags } from '../components/EntryTags'
import { EditorActions } from '../components/EditorActions'
import { createEntry, deleteEntry, updateEntry } from '../db/mutations'
import { useI18n } from '../i18n'
import { amountFromYuan, amountYuan, EMPTY_AMOUNT, type AmountExpr } from '../lib/amountKeypad'
import { entryTitle } from '../lib/entryTitle'
import { centsToYuanInput, yuanToCents } from '../lib/money'
import { useSwipeToClose } from '../lib/swipeToClose'
import { firstSortedTagName } from '../lib/tags'
import { formatCompactDate, fromDateTimeInput, nowIso, toDateInput, toTimeInput } from '../lib/time'

type Props = {
  book: Book
  tags: Tag[]
  usage: Record<string, number>
  entry?: Entry
  entries: Entry[]
  hasReturns?: boolean
  onClose: () => void
}

const fieldClass =
  'w-full rounded-md border border-line bg-page px-3 py-2 text-sm hover:bg-hover focus:border-accent'

export function EntrySheet({ book, tags, usage, entry, entries, hasReturns, onClose }: Props) {
  const { t } = useI18n()
  const [initial] = useState(() => entry?.occurredAt ?? nowIso())
  const [picking, setPicking] = useState<InitialReturn>()
  const [type, setType] = useState<EntryType>(entry?.type === 'income' ? 'income' : 'expense')
  const [reimbursed, setReimbursed] = useState(entry ? isReimbursement(entry) : false)
  const [currency, setCurrency] = useState(entry?.currency || book.currency)
  const entryKind: Entry['entryKind'] =
    type === 'income' ? (reimbursed ? 'reimbursement' : 'regular') : undefined
  const [amount, setAmount] = useState<AmountExpr>(
    entry ? amountFromYuan(centsToYuanInput(entry.amountCents)) : EMPTY_AMOUNT,
  )
  const [tagIds, setTagIds] = useState<string[]>(entry?.tagIds ?? [])
  const [note, setNote] = useState(entry?.note ?? '')
  const [remark, setRemark] = useState(entry?.remark ?? '')
  const [date, setDate] = useState(toDateInput(initial))
  const [time, setTime] = useState(toTimeInput(initial))
  const [error, setError] = useState('')
  const [tagBusy, setTagBusy] = useState(false)
  const closeRef = useRef<() => void>(() => {})
  const swipe = useSwipeToClose(() => closeRef.current())

  const detailPlaceholder = entryTitle(
    '',
    type,
    firstSortedTagName(tagIds, tags, usage) ?? (entryKind === 'reimbursement' ? t.entry.reimbursement : null),
  )
  const yuan = amountYuan(amount)
  const amountCents = yuan === null ? null : yuanToCents(yuan)
  const amountNegative = amountCents !== null && amountCents < 0

  const timestamp =
    date === toDateInput(initial) && time === toTimeInput(initial) ? initial : fromDateTimeInput(date, time)
  async function save() {
    if (amountNegative) {
      setError(t.entry.amountNegative)
      return
    }
    if (amountCents === null || !Number.isSafeInteger(amountCents)) {
      setError(t.entry.amountRequired)
      return
    }

    setError('')
    const draft = {
      type,
      entryKind,
      amountCents,
      currency,
      accountId: entry?.accountId ?? '',
      toAccountId: null,
      tagIds,
      note: note.trim(),
      remark: remark.trim(),
      occurredAt: timestamp,
    }
    if (entry) await updateEntry(entry.id, draft)
    else await createEntry({ bookId: book.id, ...draft })
    return true
  }

  return (
    <>
      <Overlay onClose={onClose} exitMs={320} className="items-end sm:items-center sm:overlay-pad">
        {(close) => {
          closeRef.current = close
          return (
            <div
              ref={swipe.sheetRef}
              {...swipe.pointerProps}
              className="anim-sheet flex max-h-[97%] w-full max-w-lg touch-pan-y flex-col overflow-hidden rounded-t-[20px] bg-page sm:max-h-full sm:rounded-xl sm:border sm:border-line"
            >
              <div className="flex justify-center pt-2 pb-1 sm:hidden" aria-hidden>
                <span className="h-1 w-9 rounded-full bg-handle" />
              </div>
              <div className="flex items-center justify-between gap-3 px-5 pt-2 sm:pt-4">
                <h2 className="shrink-0 text-lg font-semibold">{entry ? t.entry.edit : t.entry.create}</h2>
              </div>

              <div className="flex flex-wrap items-stretch justify-between gap-2 px-5 pt-3">
                <div className="flex min-w-0 items-stretch justify-start gap-1.5">
                  <CompactPicker
                    type="date"
                    value={date}
                    display={formatCompactDate(date)}
                    ariaLabel={t.entry.date}
                    onChange={setDate}
                    className="min-h-9"
                  />
                  <CompactPicker
                    type="time"
                    value={time}
                    display={time}
                    ariaLabel={t.entry.time}
                    onChange={setTime}
                    className="min-h-9"
                  />
                </div>
                <div className="ml-auto shrink-0 overflow-hidden rounded-md bg-hover p-[3px]">
                  <div className="relative grid grid-cols-2">
                    <span
                      className="pointer-events-none absolute inset-y-0 w-1/2 rounded bg-page transition-transform duration-200 ease-out"
                      style={{
                        transform: type === 'income' ? 'translateX(100%)' : 'translateX(0)',
                      }}
                    />
                    {(['expense', 'income'] as const).map((item) => (
                      <button
                        key={item}
                        type="button"
                        disabled={hasReturns && item === 'income'}
                        aria-pressed={type === item}
                        onClick={() => setType(item)}
                        className={`relative z-10 whitespace-nowrap px-3 py-1.5 disabled:opacity-40 text-sm transition-colors duration-200 ${
                          type === item ? 'text-ink' : 'text-muted hover:text-ink'
                        }`}
                      >
                        {t.entryType[item]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div data-overlay-scroll className="flex-1 overflow-y-auto px-5 py-3">
                {hasReturns && (
                  <p className="mb-3 text-xs leading-relaxed text-muted">{t.returns.noDelete}</p>
                )}
                {type === 'income' && (!entry || isReimbursement(entry)) && (
                  <button
                    type="button"
                    className="mb-3 flex w-full items-center justify-between gap-2 rounded-lg bg-field px-3 py-2.5 text-left text-sm text-reimbursement hover:bg-field-hover"
                    onClick={() =>
                      setPicking({
                        occurredAt: timestamp,
                        amountCents: amountCents ?? undefined,
                        note,
                        remark,
                      })
                    }
                  >
                    {entry ? t.returns.attach : t.returns.chooseOriginal}
                    <ChevronRight size={16} className="shrink-0" />
                  </button>
                )}
                {type === 'income' && entry && isReimbursement(entry) && (
                  <label className="mb-3 flex cursor-pointer items-start gap-2.5 rounded-md bg-field px-3 py-2">
                    <input
                      type="checkbox"
                      checked={reimbursed}
                      onChange={(event) => setReimbursed(event.target.checked)}
                      aria-label={t.entry.reimbursement}
                      aria-describedby="reimbursement-hint"
                      className="mt-0.5 size-4 shrink-0 cursor-pointer accent-accent"
                    />
                    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-sm font-medium">{t.entry.reimbursement}</span>
                      <span id="reimbursement-hint" className="text-xs text-muted">
                        {t.entry.reimbursementHint}
                      </span>
                    </span>
                  </label>
                )}
                <Field label={t.entry.note}>
                  <input
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder={detailPlaceholder}
                    className={fieldClass}
                  />
                </Field>
                <EntryTags
                  bookId={book.id}
                  tags={tags}
                  usage={usage}
                  note={note}
                  value={tagIds}
                  onChange={setTagIds}
                  onBusy={setTagBusy}
                />

                <details open={entry?.remark ? true : undefined} className="mt-2">
                  <summary className="cursor-pointer py-1 text-xs text-muted">{t.entry.remark}</summary>
                  <input
                    aria-label={t.entry.remark}
                    value={remark}
                    onChange={(event) => setRemark(event.target.value)}
                    placeholder={t.entry.remarkPlaceholder}
                    className={fieldClass}
                  />
                </details>

                <div className="mt-1">
                  <div className="text-xs text-faint">{t.entry.amount}</div>
                  <div className="mt-1">
                    <AmountKeypad
                      expr={amount}
                      currency={currency}
                      originalCurrency={hasReturns ? undefined : entry?.currency}
                      bookCurrency={book.currency}
                      onCurrencyChange={setCurrency}
                      onChange={(next) => {
                        setAmount(next)
                        setError('')
                      }}
                    />
                  </div>
                </div>
              </div>
              <EditorActions
                busy={tagBusy}
                error={amountNegative ? t.entry.amountNegative : error}
                onSave={save}
                onClose={close}
                onDelete={entry && !hasReturns ? () => deleteEntry(entry.id) : undefined}
                deleteTitle={t.entry.deleteTitle}
                deleteHint={t.entry.deleteHint}
              />
            </div>
          )
        }}
      </Overlay>
      {picking && (
        <OriginalPicker
          entries={entries}
          tags={tags}
          legacy={entry}
          initial={picking}
          onClose={() => setPicking(undefined)}
          onSaved={onClose}
        />
      )}
    </>
  )
}

function Field({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={`block min-w-0 ${className ?? ''}`}>
      <span className="block text-xs text-faint">{label}</span>
      <div className="mt-1 min-w-0 overflow-hidden">{children}</div>
    </label>
  )
}
