import type { Tag, TagFilter } from '@autobill/shared'
import { Bookmark, BookmarkPlus, MinusCircle, Search, SlidersHorizontal, X } from 'lucide-react'
import { useState } from 'react'
import { useI18n } from '../i18n'
import {
  hasFilters,
  loadSmartViews,
  redirectFilter,
  saveSmartViews,
  sortByUsage,
  toggleFilterTag,
  type SmartView,
} from '../lib/tags'
import { Overlay } from './Overlay'
import { TagChip } from './TagChip'

export type FilterProps = {
  tags: Tag[]
  redirects: Record<string, string>
  usage: Record<string, number>
  filter: TagFilter
  onFilterChange: (filter: TagFilter) => void
  query: string
  onQueryChange: (query: string) => void
}

const labels = {
  zh: {
    search: '搜索详情或备注',
    searchHint: '返还也会匹配原单的详细信息和备注。',
    filter: '筛选',
    all: '同时包含',
    any: '包含任一',
    plus: '且包含',
    exclude: '排除',
    untagged: '未打标签',
    archived: '已归档',
    deleted: '标签已删除',
    save: '保存为智能视图',
    views: '智能视图',
    name: '视图名称',
    duplicate: '该名称已使用',
    hint: '筛选条件保存在本机，可在不同月份和年份使用。',
    error: '无法写入本机存储，请重试。',
    remove: (name: string) => `删除智能视图「${name}」？`,
  },
  en: {
    search: 'Search entries',
    searchHint: 'Returns also match the details and notes on the original purchase.',
    filter: 'Filters',
    all: 'Match all',
    any: 'Match any',
    plus: 'Also require',
    exclude: 'Exclude',
    untagged: 'Untagged',
    archived: 'Archived',
    deleted: 'Tag deleted',
    save: 'Save smart view',
    views: 'Smart views',
    name: 'View name',
    duplicate: 'This name is taken',
    hint: 'Filters are saved on this device and can be reused across months and years.',
    error: 'Unable to save on this device. Please try again.',
    remove: (name: string) => `Delete smart view “${name}”?`,
  },
}

function matchesView(view: SmartView, filter: TagFilter, query: string) {
  const sameIds = (a: string[] = [], b: string[] = []) =>
    a.length === b.length && a.every((id) => b.includes(id))
  return (
    view.query === query.trim() &&
    Boolean(filter.untagged) === Boolean(view.filter.untagged) &&
    (filter.match ?? 'all') === (view.filter.match ?? 'all') &&
    sameIds(view.filter.tagIds, filter.tagIds) &&
    sameIds(view.filter.requireTagIds, filter.requireTagIds) &&
    sameIds(view.filter.excludeTagIds, filter.excludeTagIds)
  )
}

export function EntryFilters({
  bookId,
  tags,
  usage,
  redirects,
  filter,
  onFilterChange,
  query,
  onQueryChange,
}: FilterProps & { bookId: string }) {
  const { t, locale } = useI18n()
  const text = labels[locale]
  const [expanded, setExpanded] = useState(false)
  const [excluding, setExcluding] = useState(false)
  const [storedViews, setViews] = useState(() => loadSmartViews(bookId))
  const views = storedViews.map((view) => ({ ...view, filter: redirectFilter(view.filter, redirects) }))
  const [dialog, setDialog] = useState<'save' | SmartView | null>(null)
  const [name, setName] = useState('')
  const [failed, setFailed] = useState(false)
  const { tagIds = [], requireTagIds = [], excludeTagIds = [], match = 'all' } = filter
  const included = [...tagIds, ...requireTagIds]
  const applied = hasFilters(filter, query)
  const sorted = sortByUsage(tags, usage)
  const available = sorted.filter((tag) => !tag.archived)
  const archived = sorted.filter((tag) => tag.archived)
  const known = new Set(tags.map((tag) => tag.id))
  const isStale = (candidate: TagFilter) =>
    [candidate.tagIds, candidate.requireTagIds, candidate.excludeTagIds].some((ids) =>
      ids?.some((id) => !known.has(id)),
    )
  const activeView = views.find((view) => matchesView(view, filter, query))
  const duplicate = views.some((view) => view.name === name.trim())

  function apply(next: TagFilter, value: string) {
    onFilterChange(next)
    onQueryChange(value)
    setExcluding(false)
    setExpanded(false)
  }

  function selectMode(mode: 'all' | 'any' | 'exclude') {
    setExcluding(mode === 'exclude')
    if (mode === 'exclude') return
    onFilterChange(
      mode === 'all'
        ? { ...filter, tagIds: included, requireTagIds: [], match: mode }
        : { ...filter, match: mode },
    )
  }

  function picker(tag: Tag) {
    const negative = excludeTagIds.includes(tag.id)
    const chosen = negative || included.includes(tag.id)
    return (
      <button
        type="button"
        key={tag.id}
        aria-pressed={excluding ? negative : included.includes(tag.id)}
        className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-md [overflow-wrap:anywhere]"
        onClick={() => onFilterChange(toggleFilterTag(filter, tag.id, excluding))}
      >
        {negative && <MinusCircle className="shrink-0 text-expense" size={15} />}
        <TagChip tag={tag} active={chosen} />
      </button>
    )
  }

  function selected(ids: string[], label: string, negative = false) {
    if (!ids.length) return null
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs text-muted">{label}</span>
        {ids.map((id) => {
          const tag = tags.find((item) => item.id === id)
          return (
            <button
              type="button"
              key={id}
              onClick={() => onFilterChange(toggleFilterTag(filter, id, negative))}
              className="inline-flex min-h-8 max-w-full items-center gap-1 rounded text-muted hover:text-ink [overflow-wrap:anywhere]"
            >
              {tag ? <TagChip tag={tag} active /> : text.deleted}
              <X size={14} />
            </button>
          )
        })}
      </div>
    )
  }

  const untagged = (
    <button
      type="button"
      aria-pressed={Boolean(filter.untagged)}
      className={`min-h-8 rounded-md px-2 text-xs ${filter.untagged ? 'bg-active font-medium text-ink' : 'text-muted hover:bg-hover'}`}
      onClick={() => {
        setExcluding(false)
        onFilterChange(filter.untagged ? {} : { untagged: true })
      }}
    >
      {text.untagged}
    </button>
  )

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-stretch gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-page px-3 focus-within:border-accent">
          <Search size={16} className="shrink-0 text-muted" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            aria-label={t.ledger.searchPlaceholder}
            placeholder={text.search}
            className="w-full min-w-0 bg-transparent py-2 text-sm placeholder:text-faint"
          />
        </label>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded)
            setExcluding(false)
          }}
          className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 text-sm hover:bg-field-hover ${expanded ? 'bg-active font-medium' : 'bg-field'}`}
        >
          <SlidersHorizontal size={16} />
          {text.filter}
        </button>
      </div>

      {query.trim() && <p className="text-xs text-muted">{text.searchHint}</p>}
      {views.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted">{text.views}</span>
          {views.map((view) => (
            <div
              key={view.name}
              className={`flex max-w-full items-center rounded-md text-xs ${activeView === view ? 'bg-ink text-page' : 'bg-field text-muted'}`}
            >
              <button
                type="button"
                aria-pressed={activeView === view}
                disabled={isStale(view.filter)}
                onClick={() => (activeView === view ? apply({}, '') : apply(view.filter, view.query))}
                className="flex min-h-8 min-w-0 items-center gap-1.5 pl-2.5 pr-1"
              >
                <Bookmark size={13} className="shrink-0" />
                <span className="truncate">
                  {view.name}
                  {isStale(view.filter) && ` · ${text.deleted}`}
                </span>
              </button>
              <button
                type="button"
                className="grid size-8 shrink-0 place-items-center rounded-md hover:bg-hover"
                aria-label={text.remove(view.name)}
                onClick={() => setDialog(view)}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      {expanded ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex rounded-md bg-field p-0.5">
              {(['all', 'any', 'exclude'] as const).map((mode) => {
                const active = (excluding ? 'exclude' : match) === mode
                return (
                  <button
                    type="button"
                    key={mode}
                    aria-pressed={active}
                    className={`min-h-8 rounded px-2 text-xs ${active ? 'bg-page font-medium text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
                    onClick={() => selectMode(mode)}
                  >
                    {text[mode]}
                  </button>
                )
              })}
            </div>
            {untagged}
          </div>
          <div className="flex max-h-60 flex-wrap items-center gap-x-2 gap-y-1 overflow-y-auto">
            {available.map(picker)}
            {archived.length > 0 && (
              <>
                <span className="mt-1 w-full text-xs text-muted">{text.archived}</span>
                {archived.map(picker)}
              </>
            )}
          </div>
        </div>
      ) : !hasFilters(filter, '') ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {available.slice(0, 5).map(picker)}
          {untagged}
        </div>
      ) : filter.untagged ? (
        <div>{untagged}</div>
      ) : null}

      {applied && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {selected(tagIds, text[match])}
          {selected(requireTagIds, text.plus)}
          {selected(excludeTagIds, text.exclude, true)}
          <div className="ml-auto flex items-center gap-3 text-xs text-muted">
            <button type="button" onClick={() => apply({}, '')} className="min-h-8 hover:text-ink">
              {t.ledger.clearFilters}
            </button>
            {!activeView && !isStale(filter) && (
              <button
                type="button"
                className="flex min-h-8 items-center gap-1 hover:text-ink"
                onClick={() => setDialog('save')}
              >
                <BookmarkPlus size={15} />
                {text.save}
              </button>
            )}
          </div>
        </div>
      )}

      {dialog && (
        <Overlay
          onClose={() => {
            setDialog(null)
            setName('')
            setFailed(false)
          }}
          className="overlay-pad items-center"
        >
          {(close) => (
            <form
              className="anim-panel w-full max-w-sm rounded-xl border border-line bg-page p-5"
              onSubmit={(event) => {
                event.preventDefault()
                if (dialog === 'save' && (!name.trim() || duplicate)) return
                const next =
                  dialog === 'save'
                    ? [...views, { name: name.trim(), filter, query: query.trim() }]
                    : views.filter((view) => view.name !== dialog.name)
                if (!saveSmartViews(bookId, next)) return setFailed(true)
                setViews(next)
                close()
              }}
            >
              <h2 id="view-dialog" className="text-lg font-semibold [overflow-wrap:anywhere]">
                {dialog === 'save' ? text.save : text.remove(dialog.name)}
              </h2>
              {dialog === 'save' && (
                <>
                  <p className="mt-1.5 text-sm text-muted">{text.hint}</p>
                  <input
                    autoFocus
                    maxLength={40}
                    aria-label={text.name}
                    placeholder={text.name}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className="mt-4 w-full rounded-md border border-line bg-page px-3 py-2 text-sm focus:border-accent"
                  />
                  {duplicate && (
                    <p role="alert" className="mt-2 text-xs text-expense">
                      {text.duplicate}
                    </p>
                  )}
                </>
              )}
              {failed && (
                <p role="alert" className="mt-2 text-xs text-expense">
                  {text.error}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2 text-sm">
                <button
                  type="button"
                  className="rounded-md bg-field px-4 py-2 hover:bg-field-hover"
                  onClick={close}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={dialog === 'save' && (!name.trim() || duplicate)}
                  className={`rounded-md px-4 py-2 text-accent-ink disabled:opacity-50 ${dialog === 'save' ? 'bg-accent' : 'bg-danger'}`}
                >
                  {dialog === 'save' ? t.common.save : t.common.delete}
                </button>
              </div>
            </form>
          )}
        </Overlay>
      )}
    </div>
  )
}
