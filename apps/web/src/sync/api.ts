import type { ConnectRequest, ConnectResponse, SyncRequest, SyncResponse } from '@autobill/shared'
import { getMessages } from '../i18n'

export class SyncApiError extends Error {
  code: string
  entryId?: string

  constructor(code: string, message: string, entryId?: string) {
    super(message)
    this.code = code
    this.entryId = entryId
  }
}

const ERROR_CODES: Record<string, keyof ReturnType<typeof getMessages>['sync']['errors']> = {
  invalid_target_key: 'invalidTargetKey',
  invalid_user_token: 'invalidUserToken',
  unauthorized: 'unauthorized',
  rate_limited: 'rateLimited',
  payload_too_large: 'payloadTooLarge',
  invalid_change: 'invalidChange',
  return_conflict: 'returnConflict',
  network: 'network',
  failed: 'failed',
}

export function describeSyncError(error: unknown): string {
  const t = getMessages()
  const code =
    error instanceof SyncApiError ? error.code : typeof error === 'string' ? error : null
  if (code && code in ERROR_CODES) return t.sync.errors[ERROR_CODES[code]]
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string') return error
  return t.sync.errors.failed
}

export function detectHostedOrigin(): Promise<string | null> {
  if (typeof window === 'undefined') return Promise.resolve(null)
  return fetch(`${window.location.origin}/healthz`, { signal: AbortSignal.timeout(2500) })
    .then(async (response) => {
      if (!response.ok) return null
      const type = response.headers.get('content-type') ?? ''
      if (!type.includes('application/json')) return null
      const body = (await response.json()) as { ok?: boolean }
      return body.ok ? window.location.origin : null
    })
    .catch(() => null)
}

export function stripServerScheme(input: string): string {
  return input.replace(/^https?:\/\//i, '')
}

export function normalizeServerUrl(input: string): string {
  const url = stripServerScheme(input.trim()).replace(/\/+$/, '')
  if (!url) return ''
  return `https://${url}`
}

async function readError(response: Response): Promise<SyncApiError> {
  let code = `http_${response.status}`
  let entryId: string | undefined
  try {
    const body = (await response.json()) as { error?: string; entryId?: string }
    if (typeof body.error === 'string' && body.error) code = body.error
    if (code === 'return_conflict' && typeof body.entryId === 'string') entryId = body.entryId
  } catch {
    /* ignore */
  }
  return new SyncApiError(code, describeSyncError(code), entryId)
}

async function post<T>(
  serverUrl: string,
  path: string,
  body: unknown,
  token?: string,
  timeoutMs = 20_000,
): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${serverUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new SyncApiError('network', 'network')
  }
  if (!response.ok) throw await readError(response)
  return (await response.json()) as T
}

export function connect(serverUrl: string, request: ConnectRequest): Promise<ConnectResponse> {
  return post<ConnectResponse>(serverUrl, '/v1/connect', request)
}

export function replaceRemote(serverUrl: string, token: string): Promise<{ cursor: string }> {
  return post(serverUrl, '/v1/replace', {}, token)
}

export function syncPullPush(
  serverUrl: string,
  token: string,
  request: SyncRequest,
): Promise<SyncResponse> {
  return post<SyncResponse>(serverUrl, '/v1/sync', request, token, 60_000)
}
