import type { AssistantDevice, AssistantRequest } from '@autobill/shared'
import { Bot, Check, ChevronRight, Copy, Eye, EyeOff, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Overlay } from '../components/Overlay'
import type { SyncMeta } from '../db/database'
import { useI18n } from '../i18n'
import { assistantText } from '../i18n/assistant'
import { assistantApi, refreshPending } from '../sync/assistant'
import { SyncApiError } from '../sync/api'
import { unsyncedChanges } from '../sync/apply'
import { getSyncUi, runSync } from '../sync/engine'

type Dialog =
  | { kind: 'issue' }
  | { kind: 'token'; token: string }
  | { kind: 'revoke'; device: AssistantDevice }
  | { kind: 'review'; request: AssistantRequest }

type Data = { devices: AssistantDevice[]; requests: AssistantRequest[] }
const action =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm disabled:opacity-50 '
const primary = action + 'bg-accent text-accent-ink hover:brightness-95'
const plain = action + 'bg-field hover:bg-field-hover'
const danger = action + 'bg-danger text-accent-ink'
const card = 'rounded-xl border border-line bg-page p-4'

function CopyField({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const { locale } = useI18n()
  const t = assistantText[locale]
  const [shown, setShown] = useState(!secret)
  const [copy, setCopy] = useState<'copy' | 'copied' | 'manual'>('copy')
  async function copyValue() {
    try {
      await navigator.clipboard.writeText(value)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 flex items-center gap-1 rounded-md bg-field pl-2">
        <input
          aria-label={label}
          type={shown ? 'text' : 'password'}
          readOnly
          autoComplete="off"
          value={value}
          className="min-w-0 flex-1 bg-transparent py-2 font-mono text-sm"
          onFocus={(event) => event.currentTarget.select()}
        />
        {secret && (
          <button
            type="button"
            className="grid size-9 place-content-center rounded-md hover:bg-hover"
            aria-label={shown ? t.hide : t.reveal}
            onClick={() => setShown(!shown)}
          >
            {shown ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        )}
        <button
          type="button"
          className={plain}
          aria-label={t.copy + ' ' + label}
          onClick={() => void copyValue()}
        >
          {copy === 'copied' ? <Check size={15} /> : <Copy size={15} />}
          {copy === 'copied' ? t.copied : t.copy}
        </button>
      </div>
      {copy === 'manual' && (
        <p role="status" className="mt-1 text-sm text-muted">
          {t.manual}
        </p>
      )}
    </div>
  )
}

function Review({ request }: { request: AssistantRequest }) {
  const { locale } = useI18n()
  const t = assistantText[locale]
  const labels: Record<string, string> = t.actions
  return (
    <>
      <div className="text-xs text-muted">
        {t.source} <bdi>{request.deviceName}</bdi> · {t.status[request.status]}
      </div>
      <div className="space-y-1">
        <div className="text-xs text-muted">{t.reason}</div>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          <bdi>{request.reason}</bdi>
        </p>
      </div>
      {request.items.map(({ action, before, after, impact }, index) => (
        <article className={card + ' space-y-2 text-sm [overflow-wrap:anywhere]'} key={index}>
          <h3 className="font-semibold">
            {index + 1}. {labels[action] ?? action}
          </h3>
          {before && (
            <div>
              <div className="text-xs text-muted">{t.before}</div>
              <div>{before[locale]}</div>
            </div>
          )}
          <div>
            <div className="text-xs text-muted">{t.after}</div>
            <div className={after ? '' : 'text-expense'}>{after?.[locale] ?? t.removed}</div>
          </div>
          <p className="text-xs text-muted">{t.impact(impact.entries, impact.subscriptions, impact.tags)}</p>
        </article>
      ))}
      {request.status === 'pending' && (
        <p className="text-sm text-muted">
          {t.notice}
          <br />
          {t.expires} {new Date(request.expiresAt).toLocaleString(locale)}
        </p>
      )}
    </>
  )
}

export function AssistantPanel({ session, pending }: { session: SyncMeta; pending: number }) {
  const { t: ui, locale } = useI18n()
  const t = assistantText[locale]
  const [data, setData] = useState<Data>()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [status, setStatus] = useState('')
  const [revision, reload] = useState(0)
  const { serverUrl, deviceToken } = session
  const endpoint = serverUrl.replace(/\/+$/, '') + '/mcp'
  useEffect(() => {
    let cancelled = false
    const auth = { serverUrl, deviceToken }
    void Promise.all([
      assistantApi<{ devices: AssistantDevice[] }>(auth, 'devices'),
      assistantApi<{ requests: AssistantRequest[] }>(auth, 'requests'),
    ])
      .then(([{ devices }, { requests }]) => {
        if (cancelled) return
        setData({ devices, requests })
        setLoadFailed(false)
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [serverUrl, deviceToken, pending, revision])

  function refresh() {
    reload((value) => value + 1)
    refreshPending()
  }
  function show(next: Dialog | null) {
    setError('')
    setStatus('')
    setName('')
    setDialog(next)
  }
  async function submit(decision?: 'approve' | 'reject') {
    if (busy || !dialog) return
    setBusy(true)
    setError('')
    try {
      if (dialog.kind === 'issue') {
        const { token } = await assistantApi<{ token: string }>(session, 'devices', { name: name.trim() })
        show({ kind: 'token', token })
      } else if (dialog.kind === 'revoke') {
        await assistantApi(session, 'devices/' + encodeURIComponent(dialog.device.id) + '/revoke', {})
        show(null)
      } else if (dialog.kind === 'review' && decision) {
        if (decision === 'approve') {
          // Send outstanding local edits first. The server will expire a
          // preview that was prepared against a different ledger revision.
          await runSync()
          if (getSyncUi().syncing || getSyncUi().lastError || (await unsyncedChanges()).length) {
            setError(ui.sync.errors.failed)
            return
          }
        }
        await assistantApi(session, 'requests/' + encodeURIComponent(dialog.request.id) + '/decision', {
          decision,
        })
        show(null)
        setStatus(decision === 'approve' ? t.status.approved : t.status.rejected)
        if (decision === 'approve') await runSync()
      }
    } catch (err) {
      if (
        err instanceof SyncApiError &&
        ['expired', 'stale', 'approved', 'rejected', 'not_found'].includes(err.code)
      ) {
        show(null)
        setStatus(t.changed)
      } else {
        setError(t.failed)
      }
    } finally {
      setBusy(false)
      refresh()
    }
  }

  function row(request: AssistantRequest) {
    return (
      <button
        key={request.id}
        type="button"
        className="flex min-h-12 w-full items-center gap-3 py-2 text-left hover:bg-hover"
        onClick={() => show({ kind: 'review', request })}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">
            <bdi>{request.reason}</bdi>
          </div>
          <div className="truncate text-xs text-muted">
            <bdi>{request.deviceName}</bdi> · {new Date(request.createdAt).toLocaleString(locale)}
          </div>
        </div>
        <span className="text-xs text-muted">{t.status[request.status]}</span>
        <ChevronRight size={16} className="shrink-0 text-muted" />
      </button>
    )
  }
  const waiting = data?.requests.filter((item) => item.status === 'pending') ?? []
  const history = data?.requests.filter((item) => item.status !== 'pending') ?? []
  return (
    <section className={card + ' flex flex-col gap-3'}>
      <div className="flex items-center gap-2">
        <Bot size={19} />
        <h2 className="flex-1 font-semibold">{t.title}</h2>
        <button
          type="button"
          aria-label={t.refresh}
          className="grid size-9 place-items-center rounded-md text-muted hover:bg-hover"
          onClick={refresh}
        >
          <RefreshCw size={15} />
        </button>
        <button
          type="button"
          className={primary}
          disabled={!data || loadFailed}
          onClick={() => show({ kind: 'issue' })}
        >
          <Plus size={15} />
          {t.connect}
        </button>
      </div>
      <p className="text-sm leading-relaxed text-muted">{t.hint}</p>
      {loadFailed && (
        <p role="alert" className="text-sm text-expense">
          {t.failed}
        </p>
      )}
      {status && (
        <p role="status" className="text-sm">
          {status}
        </p>
      )}
      {waiting.length > 0 && (
        <div className="divide-y divide-line border-t border-line pt-2">{waiting.map(row)}</div>
      )}
      {data && data.devices.length > 0 && (
        <>
          <CopyField value={endpoint} label={t.endpoint} />
          <div className="divide-y divide-line">
            {data.devices.map((device) => (
              <div key={device.id} className="flex items-center justify-between gap-3 py-1">
                <div className="min-w-0">
                  <div className="truncate text-sm">
                    <bdi>{device.name}</bdi>
                  </div>
                  <div className="text-xs text-muted">
                    {new Date(device.createdAt).toLocaleDateString(locale)} · {device.id.slice(-6)}
                  </div>
                </div>
                <button
                  type="button"
                  className={action + 'text-expense hover:bg-hover'}
                  onClick={() => show({ kind: 'revoke', device })}
                >
                  {t.revoke}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {history.length > 0 && (
        <details className="border-t border-line pt-2">
          <summary className="cursor-pointer py-1 text-sm text-muted">
            {t.history} ({history.length})
          </summary>
          {history.map(row)}
        </details>
      )}
      {dialog && (
        <Overlay busy={busy} onClose={() => show(null)} className="overlay-pad items-center">
          {(close) => (
            <div
              data-overlay-scroll
              className="anim-panel flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-xl border border-line bg-page p-5"
            >
              <h2 className="text-lg font-semibold">
                {dialog.kind === 'issue'
                  ? t.connect
                  : dialog.kind === 'token'
                    ? t.token
                    : dialog.kind === 'revoke'
                      ? t.revokeTitle
                      : t.review}
              </h2>
              {dialog.kind === 'issue' && (
                <>
                  <label className="text-sm">
                    {t.name}
                    <input
                      autoFocus
                      maxLength={80}
                      className="mt-1 w-full rounded-md border border-line-strong px-3 py-2"
                      placeholder={t.example}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                  <p className="text-sm text-muted">{t.permissions}</p>
                </>
              )}
              {dialog.kind === 'token' && (
                <>
                  <p className="text-sm text-muted">{t.once}</p>
                  <CopyField label={t.endpoint} value={endpoint} />
                  <CopyField label={t.token} value={dialog.token} secret />
                </>
              )}
              {dialog.kind === 'revoke' && (
                <>
                  <p className="[overflow-wrap:anywhere]">
                    <bdi>{dialog.device.name}</bdi> · {dialog.device.id.slice(-6)}
                  </p>
                  <p className="text-sm text-muted">{t.revokeHint}</p>
                </>
              )}
              {dialog.kind === 'review' && <Review request={dialog.request} />}
              {error && (
                <p role="alert" className="text-sm text-expense">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button type="button" className={plain} disabled={busy} onClick={close}>
                  {dialog.kind === 'token' ||
                  (dialog.kind === 'review' && dialog.request.status !== 'pending')
                    ? ui.common.close
                    : ui.common.cancel}
                </button>
                {dialog.kind === 'issue' && (
                  <button
                    type="button"
                    className={primary}
                    disabled={busy || !name.trim()}
                    onClick={() => void submit()}
                  >
                    {t.issue}
                  </button>
                )}
                {dialog.kind === 'revoke' && (
                  <button type="button" className={danger} disabled={busy} onClick={() => void submit()}>
                    {t.revoke}
                  </button>
                )}
                {dialog.kind === 'review' && dialog.request.status === 'pending' && (
                  <>
                    <button
                      type="button"
                      className={plain}
                      disabled={busy}
                      onClick={() => void submit('reject')}
                    >
                      {t.reject}
                    </button>
                    <button
                      type="button"
                      className={primary}
                      disabled={busy}
                      onClick={() => void submit('approve')}
                    >
                      {t.approve}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </Overlay>
      )}
    </section>
  )
}
