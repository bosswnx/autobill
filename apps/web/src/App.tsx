import { isLinkedReturn, type Entry, type TagFilter } from '@autobill/shared'
import { ChartColumn, Layers, List, Plus, Settings } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { seedIfNeeded } from './db/seed'
import { fireDueSubscriptions } from './db/fireSubscriptions'
import { detectHostedOrigin } from './sync/api'
import { initSync, subscribeSync } from './sync/engine'
import { usePendingReviews } from './sync/assistant'
import { isConnected } from './sync/session'
import {
  useBook,
  useBookSnapshot,
  useSavings,
  useTagRedirects,
  useTagUsage,
  useTags,
} from './hooks/useLedger'
import { ReturnConflict } from './components/ReturnConflict'
import { BrandMark } from './components/BrandMark'
import { redirectFilter } from './lib/tags'
import { inMonth, monthKey } from './lib/time'
import { useI18n } from './i18n'
import { ExpenseDetails } from './screens/ExpenseDetails'
import { ReturnSheet } from './screens/ReturnSheet'
import { EntrySheet } from './screens/EntrySheet'
import { LedgerScreen } from './screens/LedgerScreen'
import { LoginScreen } from './screens/LoginScreen'
import { ManageScreen } from './screens/ManageScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { StatsScreen } from './screens/StatsScreen'

const EMPTY_ENTRIES: Entry[] = []

type Screen = 'ledger' | 'tags' | 'stats' | 'settings'
type Boot = 'loading' | 'login' | 'app' | 'failed'

export default function App() {
  const [boot, setBoot] = useState<Boot>('loading')
  const [hostedOrigin, setHostedOrigin] = useState<string | null>(null)
  const [screen, setScreen] = useState<Screen>('ledger')
  const [month, setMonth] = useState(monthKey())
  const [filter, setFilter] = useState<TagFilter>({})
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<null | { entryId?: string }>(null)
  const { t } = useI18n()

  useEffect(() => {
    void (async () => {
      const origin = await detectHostedOrigin()
      setHostedOrigin(origin)
      if (origin && !(await isConnected())) {
        setBoot('login')
        return
      }
      await seedIfNeeded()
      initSync()
      setBoot('app')
    })().catch(() => setBoot('failed'))
  }, [])

  useEffect(() => {
    if (boot !== 'app' || !hostedOrigin) return
    return subscribeSync(() => {
      void isConnected().then((ok) => {
        if (!ok) setBoot('login')
      })
    })
  }, [boot, hostedOrigin])

  useEffect(() => {
    if (boot !== 'app') return
    void fireDueSubscriptions()
    const onVis = () => {
      if (document.visibilityState === 'visible') void fireDueSubscriptions()
    }
    document.addEventListener('visibilitychange', onVis)
    const timer = window.setInterval(() => void fireDueSubscriptions(), 30_000)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.clearInterval(timer)
    }
  }, [boot])

  const pending = usePendingReviews(boot === 'app')
  const book = useBook()
  const tags = useTags(book?.id)
  const snapshot = useBookSnapshot(book?.id)
  const allEntries = snapshot?.report ?? EMPTY_ENTRIES
  const localEntries = snapshot?.entries ?? allEntries
  const entries = useMemo(
    () =>
      allEntries
        .filter((row) => inMonth(row.occurredAt, month))
        .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)),
    [allEntries, month],
  )
  function openEntry(id: string) {
    if (localEntries !== allEntries && !localEntries.some((row) => row.id === id)) {
      // A disputed offline deletion may still be visible in the confirmed report.
      document.getElementById('return-conflict')?.focus()
      return
    }
    setEditor({ entryId: id })
  }
  const usage = useTagUsage(allEntries)
  const savings = useSavings(book, allEntries)

  const redirects = useTagRedirects(book?.id)
  const overview = {
    allEntries,
    month,
    onMonthChange: setMonth,
    tags,
    usage,
    savings,
    redirects,
    filter: useMemo(() => redirectFilter(filter, redirects), [filter, redirects]),
    onFilterChange: setFilter,
    query,
    onQueryChange: setQuery,
  }

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [screen])

  if (boot === 'failed') {
    return (
      <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-5">
        <p role="alert">{t.boot.failed}</p>
        <button
          type="button"
          className="rounded-md bg-accent px-4 py-2 text-accent-ink"
          onClick={() => window.location.reload()}
        >
          {t.boot.retry}
        </button>
      </main>
    )
  }
  if (boot === 'loading') {
    return (
      <div className="flex min-h-svh items-center justify-center text-sm text-muted">{t.boot.opening}</div>
    )
  }

  if (boot === 'login') {
    if (!hostedOrigin) {
      return (
        <div className="flex min-h-svh items-center justify-center text-sm text-muted">{t.boot.opening}</div>
      )
    }
    return (
      <LoginScreen
        serverUrl={hostedOrigin}
        onLoggedIn={() => {
          initSync()
          setFilter({})
          setQuery('')
          setEditor(null)
          setScreen('ledger')
          setBoot('app')
        }}
      />
    )
  }

  return (
    <div className="min-h-svh pl-[var(--sal)] pr-[var(--sar)]">
      <aside className="hidden bg-sidebar px-2 pb-3 pt-[calc(0.75rem+var(--sat))] desktop:fixed desktop:inset-y-0 desktop:left-[var(--sal)] desktop:flex desktop:w-[var(--sidebar-width)] desktop:flex-col desktop:overflow-y-auto">
        <div className="mb-2 flex items-center gap-2 px-2 py-1.5">
          <BrandMark className="size-5 shrink-0" />
          <div className="truncate text-sm font-medium">{t.appName}</div>
        </div>
        <nav className="mt-2 flex flex-col gap-0.5">
          <NavButton
            current={screen}
            id="ledger"
            label={t.nav.ledger}
            onClick={setScreen}
            icon={<List size={16} strokeWidth={1.75} />}
          />
          <NavButton
            current={screen}
            id="stats"
            label={t.nav.stats}
            onClick={setScreen}
            icon={<ChartColumn size={16} strokeWidth={1.75} />}
          />
          <NavButton
            current={screen}
            id="tags"
            label={t.nav.tags}
            onClick={setScreen}
            icon={<Layers size={16} strokeWidth={1.75} />}
          />
          <NavButton
            current={screen}
            id="settings"
            label={t.nav.settings}
            count={pending}
            onClick={setScreen}
            icon={<Settings size={16} strokeWidth={1.75} />}
          />
        </nav>
        <button
          type="button"
          disabled={!book}
          onClick={() => setEditor({})}
          className="mt-4 flex items-center justify-center gap-2 rounded-md bg-ink px-3 py-2 text-left text-sm font-medium text-page hover:opacity-90 disabled:opacity-40"
        >
          <Plus size={16} strokeWidth={1.75} />
          {t.nav.addEntry}
        </button>
      </aside>

      <div className="flex min-h-svh flex-col desktop:ml-[var(--sidebar-width)]">
        <main className="mx-auto w-full max-w-[var(--content-max)] flex-1 px-5 pb-[calc(6rem+var(--sab))] pt-[calc(2.5rem+var(--sat))] desktop:px-16 desktop:pb-16 desktop:pt-[calc(3rem+var(--sat))]">
          <ReturnConflict entries={localEntries} onOpen={(id) => setEditor({ entryId: id })} />
          <div key={screen} className="anim-page">
            {screen === 'ledger' && book && (
              <LedgerScreen
                {...overview}
                bookId={book.id}
                currency={book.currency}
                entries={entries}
                onOpenEntry={openEntry}
              />
            )}
            {screen === 'ledger' && !book && <MissingBook onSettings={() => setScreen('settings')} />}
            {screen === 'stats' && book && (
              <StatsScreen {...overview} book={book} onOpenLedger={() => setScreen('ledger')} />
            )}
            {screen === 'stats' && !book && <MissingBook onSettings={() => setScreen('settings')} />}
            {screen === 'tags' && book && (
              <ManageScreen
                book={book}
                tags={tags}
                usage={usage}
                onFilterTag={(id) => {
                  setQuery('')
                  setFilter({ tagIds: [id] })
                  setScreen('ledger')
                }}
              />
            )}
            {screen === 'tags' && !book && <MissingBook onSettings={() => setScreen('settings')} />}
            {screen === 'settings' && <SettingsScreen hosted={Boolean(hostedOrigin)} pending={pending} />}
          </div>
        </main>

        {createPortal(
          <nav className="app-tabbar fixed inset-x-0 bottom-0 z-40 border-t border-line px-2 pb-[max(0.375rem,var(--sab))] pt-1 desktop:hidden">
            <div className="grid grid-cols-5 items-center">
              <NavButton
                current={screen}
                id="ledger"
                label={t.nav.ledger}
                onClick={setScreen}
                icon={<List size={22} strokeWidth={1.75} />}
                stacked
              />
              <NavButton
                current={screen}
                id="stats"
                label={t.nav.stats}
                onClick={setScreen}
                icon={<ChartColumn size={22} strokeWidth={1.75} />}
                stacked
              />
              <button
                type="button"
                disabled={!book}
                onClick={() => setEditor({})}
                aria-label={t.nav.addEntry}
                className="mx-auto grid size-11 place-items-center rounded-full bg-ink text-page transition-transform active:scale-95 disabled:opacity-40"
              >
                <Plus size={24} strokeWidth={1.75} />
              </button>
              <NavButton
                current={screen}
                id="tags"
                label={t.nav.tags}
                onClick={setScreen}
                icon={<Layers size={22} strokeWidth={1.75} />}
                stacked
              />
              <NavButton
                current={screen}
                id="settings"
                label={t.nav.settings}
                count={pending}
                onClick={setScreen}
                icon={<Settings size={22} strokeWidth={1.75} />}
                stacked
              />
            </div>
          </nav>,
          document.body,
        )}
      </div>

      {editor && book && (
        <EntryEditor
          key={editor.entryId ?? 'new'}
          entries={localEntries}
          onOpen={(id) => setEditor({ entryId: id })}
          book={book}
          tags={tags}
          usage={usage}
          entryId={editor.entryId}
          onClose={() => setEditor(null)}
        />
      )}
    </div>
  )
}

function MissingBook({ onSettings }: { onSettings: () => void }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-3 pt-8">
      <p className="text-sm text-muted">{t.missingBook.body}</p>
      <button
        type="button"
        onClick={onSettings}
        className="self-start rounded-md bg-accent px-3 py-1.5 text-sm text-accent-ink"
      >
        {t.missingBook.goSettings}
      </button>
    </div>
  )
}

function NavButton({
  current,
  id,
  label,
  onClick,
  icon,
  stacked = false,
  count = 0,
}: {
  current: Screen
  id: Screen
  label: string
  onClick: (screen: Screen) => void
  icon?: ReactNode
  stacked?: boolean
  count?: number
}) {
  const active = current === id
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={() => onClick(id)}
      className={`relative flex w-full items-center rounded-md transition-colors duration-150 ${
        stacked
          ? 'h-full flex-col justify-center gap-1.5 px-1 py-1 text-center text-[10px] leading-none'
          : 'gap-2 px-2 py-1.5 text-sm desktop:justify-start'
      } ${active ? 'text-ink' : 'text-muted hover:text-ink'} ${!active ? 'hover:bg-hover' : ''}`}
    >
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-0 rounded-md ${active ? 'bg-active' : ''}`}
      />
      {icon ? (
        <span
          className={`relative z-10 flex shrink-0 items-center justify-center ${stacked ? 'size-[22px]' : 'size-4'}`}
        >
          {icon}
          {count > 0 && (
            <span className="absolute -right-3 -top-1 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 text-accent-ink">
              {count}
            </span>
          )}
        </span>
      ) : null}
      <span className="relative z-10">{label}</span>
    </button>
  )
}

function EntryEditor({
  entries,
  onOpen,
  book,
  tags,
  usage,
  entryId,
  onClose,
}: {
  entries: Entry[]
  onOpen: (id: string) => void
  book: NonNullable<ReturnType<typeof useBook>>
  tags: ReturnType<typeof useTags>
  usage: Record<string, number>
  entryId?: string
  onClose: () => void
}) {
  const entry = entries.find((row) => row.id === entryId)
  useEffect(() => {
    if (entryId && !entry) onClose()
  }, [entryId, entry, onClose])
  if (entryId && !entry) return null
  const data = { book, tags, usage, entries, onClose }
  if (entry && isLinkedReturn(entry)) {
    const original = entries.find((row) => row.id === entry.originalEntryId && row.type === 'expense')
    return (
      <ReturnSheet
        tags={tags}
        entries={entries}
        original={original}
        receipt={entry}
        kind={entry.returnKind}
        onViewOriginal={original ? () => onOpen(original.id) : undefined}
        onClose={onClose}
      />
    )
  }
  if (entry?.type === 'expense') return <ExpenseDetails {...data} entry={entry} />
  return <EntrySheet {...data} entry={entry} />
}
