import { expandLinkedTags, type Tag } from '@autobill/shared'
import { Plus, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { createTag } from '../db/mutations'
import { useBookEntries } from '../hooks/useLedger'
import { useI18n } from '../i18n'
import { displayTags, suggestedTagIds } from '../lib/tagSuggestions'
import { sortByUsage } from '../lib/tags'
import { TagChip } from './TagChip'

type Props = {
  bookId: string
  tags: Tag[]
  usage: Record<string, number>
  note: string
  value: string[]
  onChange: (ids: string[]) => void
  onBusy: (busy: boolean) => void
}

export function EntryTags({ bookId, tags, usage, note, value, onChange, onBusy }: Props) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const entries = useBookEntries(bookId)
  const suggested = useMemo(() => suggestedTagIds(note, entries, tags), [note, entries, tags])
  const sorted = useMemo(() => displayTags(sortByUsage(tags, usage)), [tags, usage])
  const name = query.trim()
  const needle = name.toLowerCase()
  const exact = tags.filter((tag) => tag.name.toLowerCase() === needle)
  const selected = sorted.filter((tag) => value.includes(tag.id))
  const remaining = sorted.filter((tag) => !tag.archived && !value.includes(tag.id))
  const recommended = needle ? [] : remaining.filter((tag) => suggested.includes(tag.id))
  const options = remaining.filter((tag) =>
    needle ? tag.name.toLowerCase().includes(needle) : !suggested.includes(tag.id),
  )
  const limit = 10

  function choose(id: string) {
    if (busy) return
    const linked = expandLinkedTags([id], tags)
    onChange([...new Set([...value, ...linked])])
    setQuery('')
    setFailed(false)
  }

  async function add() {
    if (busy || !name) return
    if (exact.length) {
      if (exact.length === 1 && !exact[0].archived) {
        if (value.includes(exact[0].id)) setQuery('')
        else choose(exact[0].id)
      }
      return
    }
    onBusy(true)
    setBusy(true)
    try {
      const tag = await createTag(bookId, name)
      choose(tag.id)
    } catch {
      setFailed(true)
    } finally {
      onBusy(false)
      setBusy(false)
    }
  }

  function option(tag: Tag) {
    return <TagChip key={tag.id} tag={tag} active={false} onClick={() => choose(tag.id)} />
  }

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">{t.entry.tags}</span>
        {selected.map((tag) => (
          <TagChip
            key={tag.id}
            tag={tag}
            active
            onClick={() => {
              if (!busy) onChange(value.filter((id) => id !== tag.id))
            }}
          />
        ))}
      </div>
      <div className="flex items-center gap-2 rounded-md border border-line px-3 focus-within:border-accent">
        <Search size={15} className="shrink-0 text-muted" aria-hidden />
        <input
          value={query}
          disabled={busy}
          onChange={(event) => {
            setQuery(event.target.value)
            setFailed(false)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              void add()
            }
            if (event.key === 'Escape' && query) {
              event.stopPropagation()
              setQuery('')
            }
          }}
          aria-label={t.entry.tagSearchAria}
          placeholder={t.entry.tagSearchPlaceholder}
          className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
        />
        {query && (
          <button
            type="button"
            aria-label={t.common.clear}
            className="p-1 text-muted"
            onClick={() => setQuery('')}
          >
            <X size={16} />
          </button>
        )}
      </div>
      {recommended.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">{t.tags.suggested}</span>
          {recommended.map(option)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {name && exact.length === 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void add()}
            className="flex max-w-full items-center gap-1 rounded-md bg-field px-2 py-1 text-sm hover:bg-field-hover"
          >
            <Plus size={16} />
            <span className="truncate">{t.entry.createNamed(name)}</span>
          </button>
        )}
        {exact.length > 0 && exact.every((tag) => tag.archived) && (
          <span className="text-xs text-muted">{t.tags.archivedHint}</span>
        )}
        {(expanded || needle ? options : options.slice(0, limit)).map(option)}
        {!needle && options.length > limit && (
          <button
            type="button"
            className="rounded px-2 py-1 text-xs text-muted hover:bg-hover"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t.common.less : t.common.more}
          </button>
        )}
      </div>
      {failed && (
        <p role="alert" className="text-sm text-expense">
          {t.common.failed}
        </p>
      )}
    </div>
  )
}
