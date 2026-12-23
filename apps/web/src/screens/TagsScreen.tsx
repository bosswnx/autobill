import { TAG_COLOR_PALETTE, type Tag } from '@autobill/shared'
import { Archive, ArrowDown, ArrowUp, Combine, List, Plus, Trash2, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { ColorPicker } from '../components/ColorPicker'
import { IconPicker } from '../components/IconPicker'
import { Overlay } from '../components/Overlay'
import { TagChip } from '../components/TagChip'
import { resolveTagIcon } from '../lib/tagIcon'
import { TagIcon } from '../components/TagIcon'
import { createTag, deleteTag, mergeTags, updateTag } from '../db/mutations'
import { useI18n } from '../i18n'
import { displayTags } from '../lib/tagSuggestions'

type Props = {
  bookId: string
  tags: Tag[]
  usage: Record<string, number>
  onFilterTag: (id: string) => void
}

const field =
  'min-w-0 rounded-md border border-line-strong bg-page px-3 py-2 text-sm hover:bg-hover focus:border-accent'
const button =
  'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm transition-colors disabled:opacity-40'
const action = button + ' bg-field hover:bg-field-hover'
const primary = button + ' bg-accent text-accent-ink hover:brightness-95'

export function TagsScreen(props: Props) {
  const { tags, usage } = props
  const { t, locale } = useI18n()
  const [query, setQuery] = useState('')
  const [byCount, setByCount] = useState(true)
  const [descending, setDescending] = useState(true)
  const [editing, setEditing] = useState<{ id?: string } | null>(null)
  const visible = displayTags(tags)
    .filter((tag) => tag.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => {
      const order = descending ? -1 : 1
      const byName = a.name.localeCompare(b.name, locale)
      return byCount ? ((usage[a.id] ?? 0) - (usage[b.id] ?? 0)) * order || byName : byName * order
    })

  function section(archived: boolean) {
    const items = visible.filter((tag) => Boolean(tag.archived) === archived)
    if (!items.length) return null
    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">
          {archived ? t.tags.archived : t.tags.active}
          <span className="ml-2 text-muted">{items.length}</span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {items.map((tag) => (
            <TagChip
              key={tag.id}
              tag={tag}
              count={usage[tag.id] ?? 0}
              onClick={() => setEditing({ id: tag.id })}
            />
          ))}
        </div>
      </section>
    )
  }

  const current = tags.find((tag) => tag.id === editing?.id)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t.tags.searchPlaceholder}
          placeholder={t.tags.searchPlaceholder}
          className={field + ' w-full sm:w-auto sm:flex-1'}
        />
        <div className="flex items-center gap-1">
          <select
            aria-label={t.tags.sortByAria}
            value={byCount ? 'count' : 'name'}
            className={field}
            onChange={(event) => {
              const count = event.target.value === 'count'
              setByCount(count)
              setDescending(count)
            }}
          >
            <option value="count">{t.tags.sortCount}</option>
            <option value="name">{t.tags.sortName}</option>
          </select>
          <button
            type="button"
            className={action}
            aria-label={descending ? t.tags.sortAsc : t.tags.sortDesc}
            title={descending ? t.tags.sortAsc : t.tags.sortDesc}
            onClick={() => setDescending(!descending)}
          >
            {descending ? <ArrowDown size={18} /> : <ArrowUp size={18} />}
          </button>
        </div>
        <button type="button" className={primary + ' ml-auto'} onClick={() => setEditing({})}>
          <Plus size={16} />
          {t.tags.create}
        </button>
      </div>
      {!visible.length && (
        <p className="text-sm text-muted">{tags.length ? t.tags.emptyFiltered : t.tags.empty}</p>
      )}
      {section(false)}
      {section(true)}
      {editing && (current || !editing.id) && (
        <TagEditor {...props} tag={current} onClose={() => setEditing(null)} />
      )}
    </div>
  )
}

function TagEditor({
  bookId,
  tags,
  usage,
  tag,
  onFilterTag,
  onClose,
}: Props & {
  tag?: Tag
  onClose: () => void
}) {
  const { t } = useI18n()
  const [name, setName] = useState(tag?.name ?? '')
  const [color, setColor] = useState(
    tag?.color ??
      TAG_COLOR_PALETTE.find((c) => !tags.some((item) => item.color === c)) ??
      TAG_COLOR_PALETTE[0],
  )
  const [icon, setIcon] = useState<string | null>(resolveTagIcon(tag?.icon))
  const [linked, setLinked] = useState(tag?.linkedTagIds ?? [])
  const [picking, setPicking] = useState<'icon' | 'color' | null>(null)
  const [mode, setMode] = useState<'edit' | 'merge' | 'delete'>('edit')
  const [targetId, setTargetId] = useState('')
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const options = displayTags(tags).filter((item) => item.id !== tag?.id)
  const targets = options.filter((item) => !item.archived)
  const target = targets.find((item) => item.id === targetId)
  const duplicate =
    name.trim() !== tag?.name &&
    tags.some((item) => item.id !== tag?.id && item.name.toLowerCase() === name.trim().toLowerCase())
  const dirty =
    tag &&
    (name.trim() !== tag.name ||
      color !== tag.color ||
      icon !== resolveTagIcon(tag.icon) ||
      linked.length !== (tag.linkedTagIds?.length ?? 0) ||
      linked.some((id) => !tag.linkedTagIds?.includes(id)))
  const title =
    mode === 'delete'
      ? t.tags.deleteTitle
      : mode === 'merge'
        ? t.tags.merge
        : tag
          ? t.tags.edit
          : t.tags.create

  async function run(close: () => void, task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      await task()
      close()
    } catch {
      setError(true)
      setBusy(false)
    }
  }

  function save(close: () => void) {
    if (mode === 'delete' && tag) return run(close, () => deleteTag(tag.id))
    if (mode === 'merge' && tag && target) return run(close, () => mergeTags(tag.id, target.id))
    if (mode !== 'edit' || !name.trim() || duplicate) return
    return run(close, () =>
      tag
        ? updateTag(tag.id, { name: name.trim(), color, icon, linkedTagIds: linked })
        : createTag(bookId, name.trim(), color, icon, linked),
    )
  }

  return (
    <>
      <Overlay onClose={onClose} className="overlay-pad items-center">
        {(close) => (
          <form
            data-overlay-scroll
            className="anim-panel flex max-h-full w-full max-w-md flex-col gap-4 overflow-y-auto rounded-xl border border-line bg-page p-5"
            onSubmit={(event) => {
              event.preventDefault()
              void save(close)
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{title}</h2>
              {tag && <span className="text-xs text-muted">{t.tags.entryCount(usage[tag.id] ?? 0)}</span>}
            </div>
            {mode === 'edit' && (
              <>
                <label className="flex flex-col gap-1 text-xs text-muted">
                  {t.tags.name}
                  <input
                    value={name}
                    required
                    autoFocus={!tag}
                    className={field + ' text-ink'}
                    placeholder={t.tags.namePlaceholder}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                {duplicate && (
                  <p role="alert" className="text-sm text-expense">
                    {t.tags.duplicate}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setPicking('icon')}
                    className={action}
                    aria-label={icon ? t.tags.pickIcon : t.tags.pickIcon + ' ' + t.common.none}
                  >
                    {t.tags.icon} {icon ? <TagIcon name={icon} size={18} /> : t.common.none}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPicking('color')}
                    className={action}
                    aria-label={t.tags.pickColor}
                  >
                    {t.tags.color}{' '}
                    <span className="size-5 rounded-full border border-line" style={{ background: color }} />
                  </button>
                </div>
                {(targets.length > 0 || linked.length > 0) && (
                  <details open={tag?.linkedTagIds?.length ? true : undefined} className="text-sm">
                    <summary className="cursor-pointer">
                      {t.tags.linked} ({linked.length})
                    </summary>
                    <p className="my-2 text-xs leading-relaxed text-muted">{t.tags.linkedHint}</p>
                    <div className="flex flex-wrap gap-2">
                      {options
                        .filter((item) => !item.archived || linked.includes(item.id))
                        .map((item) => (
                          <TagChip
                            key={item.id}
                            tag={item}
                            active={linked.includes(item.id)}
                            onClick={() => {
                              setLinked((ids) =>
                                ids.includes(item.id)
                                  ? ids.filter((id) => id !== item.id)
                                  : [...ids, item.id],
                              )
                            }}
                          />
                        ))}
                    </div>
                  </details>
                )}
                {tag && !dirty && (
                  <div className="flex flex-wrap gap-1 border-t border-line pt-3">
                    <button
                      type="button"
                      disabled={busy}
                      className={button + ' hover:bg-hover'}
                      onClick={() => onFilterTag(tag.id)}
                    >
                      <List size={15} />
                      {t.tags.viewLedger}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={button + ' hover:bg-hover'}
                      onClick={() => void run(close, () => updateTag(tag.id, { archived: !tag.archived }))}
                    >
                      {tag.archived ? <Undo2 size={15} /> : <Archive size={15} />}
                      {tag.archived ? t.tags.restore : t.tags.archive}
                    </button>
                    {targets.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        className={button + ' hover:bg-hover'}
                        onClick={() => setMode('merge')}
                      >
                        <Combine size={15} />
                        {t.tags.merge}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      className={button + ' text-expense hover:bg-hover'}
                      onClick={() => setMode('delete')}
                    >
                      <Trash2 size={15} />
                      {t.common.delete}
                    </button>
                  </div>
                )}
              </>
            )}
            {tag && mode !== 'edit' && (
              <div className="flex flex-col gap-3">
                <div>
                  <TagChip tag={tag} />
                </div>
                {mode === 'merge' && (
                  <select
                    className={field}
                    aria-label={t.tags.mergeInto}
                    value={targetId}
                    required
                    onChange={(event) => setTargetId(event.target.value)}
                  >
                    <option value="" disabled>
                      {t.tags.mergeInto}
                    </option>
                    {targets.map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.name} · {t.tags.entryCount(usage[item.id] ?? 0)}
                      </option>
                    ))}
                  </select>
                )}
                <p className="text-sm leading-relaxed text-muted">
                  {mode === 'merge' ? t.tags.mergeHint : t.tags.deleteHint}
                </p>
              </div>
            )}
            {error && (
              <p role="alert" className="text-sm text-expense">
                {t.common.failed}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                className={action}
                onClick={() => {
                  if (mode === 'edit') close()
                  else {
                    setMode('edit')
                    setError(false)
                  }
                }}
              >
                {t.common.cancel}
              </button>
              <button
                type="submit"
                className={mode === 'delete' ? button + ' bg-danger text-accent-ink' : primary}
                disabled={
                  busy || (mode === 'edit' && (!name.trim() || duplicate)) || (mode === 'merge' && !target)
                }
              >
                {busy
                  ? t.common.saving
                  : mode === 'merge'
                    ? t.tags.confirmMerge
                    : mode === 'delete'
                      ? t.common.delete
                      : t.common.save}
              </button>
            </div>
          </form>
        )}
      </Overlay>
      {picking === 'icon' && <IconPicker value={icon} onClose={() => setPicking(null)} onPick={setIcon} />}
      {picking === 'color' && (
        <ColorPicker value={color} onClose={() => setPicking(null)} onPick={setColor} />
      )}
    </>
  )
}
