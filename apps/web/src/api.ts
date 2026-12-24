import { ReturnError, type LedgerSnapshot, type ReturnErrorCode } from '@autobill/shared'
import { useSyncExternalStore } from 'react'
import { getMessages } from './i18n'

export class ApiError extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

export function describeError(error: unknown): string {
  const t = getMessages()
  if (error instanceof ReturnError) return t.returns.errors[error.code]
  const codes: Record<string, keyof typeof t.api> = {
    invalid_password: 'invalidPassword',
    incorrect_current_password: 'incorrectCurrentPassword',
    weak_password: 'weakPassword',
    same_password: 'samePassword',
    unauthorized: 'unauthorized',
    rate_limited: 'rateLimited',
    network: 'network',
    invalid_input: 'invalidInput',
    invalid_operation: 'invalidInput',
    payload_too_large: 'payloadTooLarge',
  }
  return t.api[error instanceof ApiError ? codes[error.code] ?? 'failed' : 'failed']
}

type Session = {
  status: 'loading' | 'login' | 'ready' | 'failed'
  error: string | null
  pending: number
  passwordChanged?: boolean
  ledger?: LedgerSnapshot
}

const signedOut: Session = { status: 'login', error: null, pending: 0 }
let state: Session = { ...signedOut, status: 'loading' }
let generation = 0
let channel: BroadcastChannel | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function publish(next: Session) {
  state = next
  for (const listener of listeners) listener()
}

export function getSession() {
  return state
}

export function useSession() {
  return useSyncExternalStore(subscribe, getSession)
}

function clearSession(passwordChanged = false) {
  generation++
  publish(passwordChanged ? { ...signedOut, passwordChanged: true } : signedOut)
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const started = generation
  let response: Response
  try {
    response = await fetch('/v1/' + path, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new ApiError('network')
  }
  const data = await response.json().catch(() => null)
  if (started !== generation) throw new ApiError('unauthorized')
  if (!response.ok || !data) {
    if (response.status === 401 && path !== 'login') clearSession()
    const code = data?.error ?? 'failed'
    if (Object.hasOwn(getMessages().returns.errors, code)) throw new ReturnError(code as ReturnErrorCode)
    throw new ApiError(code)
  }
  return data as T
}

export function assistantApi<T>(path: string, body?: unknown): Promise<T> {
  return request('assistant/' + path, body)
}

// Only keep the currently displayed snapshot in memory. An earlier response
// must not replace newer edits or restore a ledger after logout.
async function load<T>(body?: unknown): Promise<T> {
  const started = generation
  try {
    const { result, ...ledger } = await request<LedgerSnapshot & { result: T }>('ledger', body)
    const previous = state.ledger?.version ?? -1
    if (started === generation && (ledger.version > previous || (state.error && ledger.version === previous))) {
      publish({ status: 'ready', pending: state.pending, error: null, ledger })
    }
    return result
  } catch (error) {
    if (started === generation && !(error instanceof ReturnError)) {
      publish({ ...state, status: state.ledger ? 'ready' : 'failed', error: describeError(error) })
    }
    throw error
  }
}

export function mutate<T = void>(action: string, input?: unknown, id?: string): Promise<T> {
  return load<T>({ action, input, id })
}

export async function refreshLedger() {
  await load()
}

export async function login(password: string) {
  await request('login', { password })
  generation++
  await openLedger()
}

export async function logout() {
  await request('logout', {})
  clearSession()
  channel?.postMessage('logout')
}

export async function changePassword(currentPassword: string, newPassword: string) {
  await request('password', { currentPassword, newPassword })
  clearSession(true)
  channel?.postMessage('password-changed')
}

let firing = false
export async function fireDueSubscriptions() {
  if (firing || !state.ledger?.subscriptions.some((sub) => sub.enabled)) return
  firing = true
  try {
    await mutate('fireDueSubscriptions')
  } catch {
    // The next check is safe because occurrences have deterministic IDs.
  } finally {
    firing = false
  }
}

let revision = 0
export function refreshPending() {
  if (!state.ledger || document.hidden) return
  const current = ++revision
  void assistantApi<{ count: number; version: number }>('pending')
    .then(async ({ count, version }) => {
      if (current !== revision || !state.ledger) return
      if (state.pending !== count) publish({ ...state, pending: count })
      if (version !== state.ledger.version || state.error) await refreshLedger()
    })
    .catch((error) => {
      if (current === revision && state.ledger) publish({ ...state, error: describeError(error) })
    })
}

async function openLedger() {
  await refreshLedger()
  refreshPending()
  void fireDueSubscriptions()
}

export function startSession() {
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('autobill.session')
    channel.onmessage = ({ data }) => {
      if (data === 'logout') clearSession()
      if (data === 'password-changed') clearSession(true)
    }
  }
  void openLedger().catch(() => {
    // load has already selected the login or error view.
  })
  const check = () => {
    if (document.hidden) return
    refreshPending()
    void fireDueSubscriptions()
  }
  const reviews = window.setInterval(refreshPending, 5000)
  const subscriptions = window.setInterval(() => {
    if (!document.hidden) void fireDueSubscriptions()
  }, 30_000)
  document.addEventListener('visibilitychange', check)
  window.addEventListener('focus', check)
  window.addEventListener('online', check)
  return () => {
    generation++
    channel?.close()
    channel = undefined
    window.clearInterval(reviews)
    window.clearInterval(subscriptions)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('focus', check)
    window.removeEventListener('online', check)
  }
}
