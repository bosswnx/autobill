import type { ConnectResponse, MergeChoice, SyncResponse } from '@autobill/shared'
import { db, type SyncMeta } from '../db/database'
import { fireDueSubscriptions } from '../db/fireSubscriptions'
import { deviceId } from '../lib/id'
import { nowIso } from '../lib/time'
import { connect as apiConnect, replaceRemote, SyncApiError, syncPullPush } from './api'
import {
  applyChange,
  clearLedger,
  clearSeqs,
  rebindLocalToBook,
  stripSeq,
  syncBatch,
  unsyncedChanges,
} from './apply'
import { clearSession, getSession, saveSession } from './session'

type Listener = () => void

const listeners = new Set<Listener>()

export type SyncUi = {
  syncing: boolean
  lastError: string | null
  conflictEntryId: string | null
}

let ui: SyncUi = { syncing: false, lastError: null, conflictEntryId: null }
let started = false
let running = false
let queued = false
let timer: ReturnType<typeof setTimeout> | undefined

export function getSyncUi(): SyncUi {
  return ui
}

export function subscribeSync(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function setUi(patch: Partial<SyncUi>): void {
  ui = { ...ui, ...patch }
  for (const listener of listeners) listener()
}

export async function connectToServer(input: {
  serverUrl: string
  targetKey: string
  userToken: string
}): Promise<ConnectResponse> {
  return apiConnect(input.serverUrl, {
    targetKey: input.targetKey,
    userToken: input.userToken,
    deviceId: deviceId(),
    deviceName: '浏览器',
  })
}

export async function finishConnect(
  serverUrl: string,
  connected: ConnectResponse,
  choice: MergeChoice | null,
): Promise<void> {
  const session: SyncMeta = {
    key: 'sync',
    serverUrl,
    spaceId: connected.spaceId,
    deviceToken: connected.deviceToken,
    cursor: null,
    lastSyncedAt: null,
    lastError: null,
    conflictEntryId: null,
  }

  // A pending sync timer must not upload the local book while the user
  // waits for an explicitly chosen cloud copy or an initial download.
  if (choice === 'cloud' || (choice === null && connected.hasCloudData)) {
    await installFromCloud(session, choice === 'cloud')
    return
  }

  if (choice === 'local') {
    await replaceRemote(serverUrl, connected.deviceToken)
    await clearSeqs()
  }

  if (choice === 'both' && connected.cloudBookId) {
    await rebindLocalToBook(connected.cloudBookId)
  }

  await saveSession(session)
  await runSync()
}

export async function disconnect(): Promise<void> {
  await clearSession()
  setUi({ lastError: null, conflictEntryId: null })
}

export function requestSync(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    void runSync()
  }, 800)
}

export async function runSync(): Promise<void> {
  const session = await getSession()
  if (!session?.deviceToken) return
  if (running) {
    queued = true
    return
  }
  running = true
  setUi({ syncing: true, lastError: session.lastError, conflictEntryId: session.conflictEntryId ?? null })
  let conflict: SyncApiError | undefined
  try {
    const allOutgoing = await unsyncedChanges()
    const outgoing = syncBatch(allOutgoing)
    const request = {
      cursor: session.cursor,
      deviceId: deviceId(),
      changes: outgoing.map(stripSeq),
    }
    let response: SyncResponse
    try {
      response = await syncPullPush(session.serverUrl, session.deviceToken, request)
    } catch (error) {
      if (!(error instanceof SyncApiError) || error.code !== 'return_conflict' || !outgoing.length) {
        throw error
      }
      // The rejected upload was atomic. Pull the other device's edits so the
      // user can resolve the conflict without acknowledging any rejected row.
      conflict = error
      response = await syncPullPush(session.serverUrl, session.deviceToken, { ...request, changes: [] })
    }
    const status = {
      lastError: conflict?.code ?? null,
      conflictEntryId: conflict?.entryId ?? null,
    }

    const installed = await db.transaction('rw', db.tables, async () => {
      // Discard a late response after a local wipe, logout or account switch.
      if ((await getSession())?.deviceToken !== session.deviceToken) return false
      for (const change of response.changes) {
        await applyChange(change)
      }
      if (!conflict) {
        for (const item of response.acked ?? []) {
          const current = await db.changes.get(item.id)
          if (current) await db.changes.put({ ...current, seq: item.seq })
        }
      }
      await saveSession({
        cursor: response.cursor,
        ...(conflict ? {} : { lastSyncedAt: nowIso() }),
        ...status,
      })
      return true
    })
    if (!installed) return
    setUi(status)
    if (conflict) return
    if (allOutgoing.length > outgoing.length) queued = true
    void fireDueSubscriptions()
  } catch (error) {
    const code = error instanceof SyncApiError ? error.code : 'failed'
    const status = {
      lastError: code,
      conflictEntryId: code === 'unauthorized' ? null : (conflict?.entryId ?? session.conflictEntryId ?? null),
    }
    const active = await db
      .transaction('rw', db.meta, async () => {
        if ((await getSession())?.deviceToken !== session.deviceToken) return false
        if (code === 'unauthorized') await clearSession()
        else await saveSession(status)
        return true
      })
      .catch(() => true)
    if (active) setUi(status)
  } finally {
    running = false
    setUi({ syncing: false })
    if (queued) {
      queued = false
      void runSync()
    }
  }
}

async function installFromCloud(session: SyncMeta, replaceLocal: boolean): Promise<void> {
  const response = await syncPullPush(session.serverUrl, session.deviceToken, {
    cursor: null,
    deviceId: deviceId(),
    changes: [],
  })
  await db.transaction('rw', db.tables, async () => {
    if (replaceLocal) await clearLedger()
    for (const change of response.changes) {
      await applyChange(change)
    }
    await saveSession({ ...session, cursor: response.cursor, lastSyncedAt: nowIso() })
  })
  setUi({ lastError: null, conflictEntryId: null })
}

export function initSync(): void {
  if (started) return
  started = true
  window.addEventListener('online', () => void runSync())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void runSync()
  })
  void runSync()
}
