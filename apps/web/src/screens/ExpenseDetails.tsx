import {
  indexReturns,
  returnTotals,
  RETURN_KINDS,
  type Book,
  type Entry,
  type ReturnKind,
  type Tag,
} from '@autobill/shared'
import { BriefcaseBusiness, ChevronRight, Pencil, RotateCcw, Users, X } from 'lucide-react'
import { useState } from 'react'
import { Overlay } from '../components/Overlay'
import { TagChip } from '../components/TagChip'
import { useI18n } from '../i18n'
import { entryTitle } from '../lib/entryTitle'
import { formatYuan } from '../lib/money'
import { displayTags } from '../lib/tagSuggestions'
import { sortByUsage } from '../lib/tags'
import { toDateInput, toTimeInput } from '../lib/time'
import { EntrySheet } from './EntrySheet'
import { ReturnSheet } from './ReturnSheet'

type Props = {
  entry: Entry
  entries: Entry[]
  book: Book
  tags: Tag[]
  usage: Record<string, number>
  onClose: () => void
}
const icons = { refund: RotateCcw, aa: Users, reimbursement: BriefcaseBusiness }

export function ExpenseDetails({ entry, entries, book, tags, usage, onClose }: Props) {
  const { t, locale } = useI18n()
  const labels = t.returns
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<{ kind: ReturnKind; id?: string }>()
  const receipts = (indexReturns(entries).get(entry.id) ?? []).sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
  )
  const { returnedCents, remainingCents } = returnTotals(entry, receipts)
  const selected = sortByUsage(
    displayTags(tags).filter((tag) => entry.tagIds.includes(tag.id)),
    usage,
  )
  const money = (value: number) => formatYuan(value, { currency: entry.currency })
  const receipt = receipts.find((row) => row.id === form?.id)
  const title = entryTitle(entry.note, entry.type, selected[0]?.name)
  return (
    <>
      <Overlay onClose={onClose} className="items-end sm:items-center sm:overlay-pad">
        {(close) => (
          <div
            data-overlay-scroll
            className="anim-sheet flex max-h-[95%] w-full max-w-md flex-col gap-5 overflow-y-auto rounded-t-[20px] bg-page p-5 pb-[max(1.25rem,var(--sab))] sm:rounded-xl sm:border sm:border-line"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{labels.detail}</h2>
              <button
                type="button"
                aria-label={t.common.close}
                onClick={close}
                className="grid size-9 place-items-center rounded-full text-muted hover:bg-hover"
              >
                <X size={20} />
              </button>
            </div>
            <div>
              <div className="flex items-center justify-between gap-3">
                <h3 className="min-w-0 text-lg font-medium [overflow-wrap:anywhere]">{title}</h3>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-md bg-field px-2.5 text-sm hover:bg-field-hover"
                >
                  <Pencil size={14} />
                  {labels.edit}
                </button>
              </div>
              {entry.remark && (
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted [overflow-wrap:anywhere]">
                  {entry.remark}
                </p>
              )}
              {selected.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {selected.map((tag) => (
                    <TagChip size="sm" key={tag.id} tag={tag} />
                  ))}
                </div>
              )}
            </div>
            <div className="rounded-xl bg-field p-4 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-sm font-medium">{labels.cost}</span>
                {remainingCents === 0 && returnedCents > 0 && (
                  <span className="text-xs text-income">{labels.full}</span>
                )}
              </div>
              <p className="mt-1 text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">
                {money(remainingCents)}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3 text-xs text-muted">
                <div>
                  {labels.paid}
                  <div className="mt-1 text-base font-medium text-ink">{money(entry.amountCents)}</div>
                </div>
                <div>
                  {labels.received}
                  <div className="mt-1 text-base font-medium text-reimbursement">{money(returnedCents)}</div>
                </div>
              </div>
            </div>
            {remainingCents < 0 && (
              <p role="alert" className="text-sm text-expense">
                {labels.errors.exceeds_original}
              </p>
            )}
            {remainingCents > 0 && (
              <div
                className={
                  locale === 'zh'
                    ? 'grid grid-cols-3 gap-2'
                    : 'grid grid-cols-[1fr_1fr_auto] gap-2 min-[460px]:grid-cols-3'
                }
              >
                {RETURN_KINDS.map((kind) => {
                  const Icon = icons[kind]
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setForm({ kind })}
                      className="flex min-h-16 flex-col items-center justify-center gap-1.5 rounded-xl border border-line-strong px-1.5 py-2 text-xs min-[390px]:text-sm font-medium hover:bg-hover [overflow-wrap:anywhere]"
                    >
                      <Icon size={18} strokeWidth={1.8} className="text-reimbursement" />
                      {labels.kinds[kind]}
                    </button>
                  )
                })}
              </div>
            )}
            <section>
              <h3 className="text-sm font-semibold">{labels.history}</h3>
              <div className="mt-1 divide-y divide-line">
                <div className="flex items-center justify-between gap-3 py-3">
                  <div>
                    {labels.paid}
                    <div className="mt-0.5 text-xs tabular-nums text-muted">
                      {toDateInput(entry.occurredAt)} {toTimeInput(entry.occurredAt)}
                    </div>
                  </div>
                  <span className="pr-5 tabular-nums text-expense">{money(-entry.amountCents)}</span>
                </div>
                {receipts.map((row) => {
                  const label = labels.kinds[row.returnKind]
                  return (
                    <button
                      type="button"
                      key={row.id}
                      aria-label={[
                        label,
                        row.note,
                        row.remark,
                        toDateInput(row.occurredAt),
                        money(row.amountCents),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      onClick={() => setForm({ kind: row.returnKind, id: row.id })}
                      className="flex w-full items-center justify-between gap-2 rounded-md py-3 text-left hover:bg-hover"
                    >
                      <div className="min-w-0">
                        <p className="[overflow-wrap:anywhere]">
                          {label}
                          {row.note && row.note !== label ? ' · ' + row.note : ''}
                        </p>
                        {row.remark && (
                          <p className="text-xs text-muted [overflow-wrap:anywhere]">{row.remark}</p>
                        )}
                        <p className="mt-0.5 text-xs tabular-nums text-muted">
                          {toDateInput(row.occurredAt)} {toTimeInput(row.occurredAt)}
                        </p>
                      </div>
                      <span className="flex shrink-0 items-center gap-1 tabular-nums text-reimbursement">
                        +{money(row.amountCents)}
                        <ChevronRight size={16} className="text-muted" />
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>
        )}
      </Overlay>
      {editing && (
        <EntrySheet
          book={book}
          tags={tags}
          usage={usage}
          entry={entry}
          entries={entries}
          hasReturns={receipts.length > 0}
          onClose={() => setEditing(false)}
        />
      )}
      {form && (!form.id || receipt) && (
        <ReturnSheet
          original={entry}
          receipt={receipt}
          kind={form.kind}
          entries={entries}
          tags={tags}
          onClose={() => setForm(undefined)}
        />
      )}
    </>
  )
}
