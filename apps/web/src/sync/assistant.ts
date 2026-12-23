import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import type { SyncMeta } from '../db/database'
import { getSyncUi, runSync } from './engine'
import { getSession } from './session'
import { SyncApiError } from './api'

export async function assistantApi<T>(
  session: Pick<SyncMeta, 'serverUrl' | 'deviceToken'>,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(session.serverUrl + '/v1/assistant/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + session.deviceToken,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  })
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { error?: string }
    const code = error.error ?? String(response.status)
    throw new SyncApiError(code, code)
  }
  return response.json()
}

const changed = 'autobill:requests'
export function refreshPending() {
  window.dispatchEvent(new Event(changed))
}

export function usePendingReviews(enabled: boolean) {
  const session = useLiveQuery(getSession, [])
  const localCursor = session?.cursor
  const serverUrl = session?.serverUrl
  const deviceToken = session?.deviceToken
  const [badge, setBadge] = useState({ token: '', count: 0 })
  useEffect(() => {
    if (!enabled || !serverUrl || !deviceToken) return
    let active = true
    let revision = 0
    function refresh() {
      if (!serverUrl || !deviceToken || document.hidden) return
      const current = ++revision
      void assistantApi<{ count: number; cursor: string }>({ serverUrl, deviceToken }, 'pending')
        .then(({ count, cursor }) => {
          if (!active || current !== revision) return
          setBadge({ token: deviceToken, count })
          if (!getSyncUi().syncing && Number(cursor) > Number(localCursor)) void runSync()
        })
        .catch(() => {
          /* The local ledger remains available when offline. */
        })
    }
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener(changed, refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener(changed, refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, serverUrl, deviceToken, localCursor])
  return enabled && badge.token === deviceToken ? badge.count : 0
}
