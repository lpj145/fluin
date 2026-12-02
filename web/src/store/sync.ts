/**
 * Optional sync with the Fluin backend (`/api`).
 *
 * The browser copy (localStorage) stays the working copy: the app works fully offline and the
 * server is a mirror that lets other browsers/devices see the same projects. Each run compares
 * three things per project:
 *
 *   local content  ↔  the content last synced (hash, persisted)  ↔  server revision
 *
 * and then pushes local edits, pulls remote edits, or — when both sides changed — keeps the
 * server version and saves the local one as a "(conflict copy)". Nothing is ever dropped.
 *
 * Runs on startup, shortly after each local save, when the tab regains focus, when the browser
 * comes back online, and on a retry timer while the server is unreachable.
 */
import { ref } from 'vue'
import type { Project } from '../types/project'
import { startEventStream, type ProjectEvent } from './events'
import { applyFollow } from './follow'
import { forgetProjectHistory } from './history'
import { createId } from './ids'
import {
  contentFingerprint,
  createEmptyProject,
  hashString,
  isUntouchedDemo,
  normalizeProject,
  onLocalSave,
  scheduleSave,
} from './persistence'
import { activeProjectId, projects } from './state'

const API_BASE: string = import.meta.env.VITE_API_BASE ?? '/api'
/** Optional bearer token for a server started with FLUIN_API_TOKEN. */
export const API_TOKEN_KEY = 'fluin:api-token'
const META_KEY = 'fluin:sync:v1'
const PUSH_DELAY_MS = 800
const RETRY_DELAY_MS = 15_000

export type SyncStatus = 'idle' | 'local-only' | 'syncing' | 'synced' | 'error'

/** `local-only`: no server reachable (the app keeps working from browser storage). */
export const syncStatus = ref<SyncStatus>('idle')
/** Something the user should read (auth problem, a conflict copy was created, ...). */
export const syncMessage = ref<string | null>(null)

interface SyncMeta {
  /** Server revision each project was last synced at. */
  revisions: Record<string, number>
  /** Hash of each project's content as of that sync. */
  hashes: Record<string, string>
  /** Projects deleted locally whose server copy still has to be deleted. */
  pendingDeletes: Record<string, number>
}

interface RemoteSummary {
  id: string
  name: string
  revision: number
  updatedAt: string
}

interface RemoteRecord {
  revision: number
  updatedAt: string
  project: unknown
}

class ServerError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, body: unknown) {
    super(`Server responded ${status}`)
    this.status = status
    this.body = body
  }
}

class OfflineError extends Error {}

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

function loadMeta(): SyncMeta {
  try {
    const raw = JSON.parse(localStorage.getItem(META_KEY) ?? 'null') as Partial<SyncMeta> | null
    return {
      revisions: raw?.revisions ?? {},
      hashes: raw?.hashes ?? {},
      pendingDeletes: raw?.pendingDeletes ?? {},
    }
  } catch {
    return { revisions: {}, hashes: {}, pendingDeletes: {} }
  }
}

let meta = loadMeta()

function saveMeta(): void {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta))
  } catch {
    // Storage full: worst case the next run re-checks projects against the server.
  }
}

/**
 * Content hash used to detect local edits. Left out: the open view (per-browser state) and node
 * sizes, which are derived from kind + text and change live while the inline editor previews a
 * draft (so an agent write arriving mid-typing is not mistaken for a conflict).
 */
function projectHash(project: Project): string {
  return hashString(
    JSON.stringify(project, (key, value: unknown) =>
      key === 'activeViewId' || key === 'width' || key === 'height' ? undefined : value
    )
  )
}

function isChangedLocally(project: Project): boolean {
  return meta.hashes[project.id] !== projectHash(project)
}

function markSynced(project: Project, revision: number, hash = projectHash(project)): void {
  meta.revisions[project.id] = revision
  meta.hashes[project.id] = hash
}

function forgetSync(id: string): void {
  delete meta.revisions[id]
  delete meta.hashes[id]
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function authHeaders(): Record<string, string> {
  let token: string | null = null
  try {
    token = localStorage.getItem(API_TOKEN_KEY)
  } catch {
    // ignore
  }
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders() }
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new OfflineError('Server unreachable')
  }

  const text = await res.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      // A static host answering with HTML means there is no backend behind /api.
      throw new OfflineError('No Fluin API at this address')
    }
  }
  // Proxy errors (dev server without backend) and gateway errors mean "not reachable".
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new OfflineError(`Server unavailable (${res.status})`)
  }
  if (!res.ok) throw new ServerError(res.status, data)
  return data as T
}

const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`

async function fetchRemote(id: string): Promise<RemoteRecord | null> {
  try {
    return await request<RemoteRecord>('GET', projectPath(id))
  } catch (err) {
    if (err instanceof ServerError && err.status === 404) return null
    throw err
  }
}

// ---------------------------------------------------------------------------
// Local mutations
// ---------------------------------------------------------------------------

/** Puts the server copy in place of (or next to) the local projects. */
function adoptRemote(record: RemoteRecord): Project | null {
  const incoming = normalizeProject(record.project)
  if (!incoming) return null
  const idx = projects.value.findIndex((p) => p.id === incoming.id)
  if (idx >= 0) {
    // Keep the view this browser has open when it still exists.
    const localView = projects.value[idx]!.activeViewId
    if (localView && incoming.views.some((v) => v.id === localView)) {
      incoming.activeViewId = localView
    }
    projects.value.splice(idx, 1, incoming)
    forgetProjectHistory(incoming.id) // undo steps refer to content that no longer exists
  } else {
    projects.value.push(incoming)
  }
  markSynced(
    projects.value.find((p) => p.id === incoming.id)!,
    record.revision
  )
  return incoming
}

function removeLocal(id: string): void {
  const idx = projects.value.findIndex((p) => p.id === id)
  if (idx >= 0) projects.value.splice(idx, 1)
  forgetProjectHistory(id)
  forgetSync(id)
}

/** Keeps the app's invariants after projects were added/removed by a sync pass. */
function ensureValidSelection(): void {
  if (projects.value.length === 0) projects.value.push(createEmptyProject('My Project'))
  if (!projects.value.some((p) => p.id === activeProjectId.value)) {
    activeProjectId.value = projects.value[0]?.id ?? null
  }
}

/** Both sides changed: the server copy wins the id, the local copy is kept under a new one. */
function resolveConflict(local: Project, current: RemoteRecord): void {
  const copy = JSON.parse(JSON.stringify(local)) as Project
  copy.id = createId('proj')
  copy.name = `${local.name} (conflict copy)`
  const idx = projects.value.findIndex((p) => p.id === local.id)
  projects.value.splice(idx + 1, 0, copy)
  adoptRemote(current)
  syncMessage.value =
    `"${local.name}" was changed somewhere else at the same time. The server version is shown; ` +
    `your version was kept as "${copy.name}".`
}

/**
 * Projects a brand-new browser creates on its own (the blank starter project and the untouched
 * demo). When such a browser joins a server that already has projects, these are discarded
 * instead of uploaded, so every new device doesn't add another "My Project" or bring back a demo
 * the user deleted.
 */
function isDisposableStarter(project: Project): boolean {
  if (meta.revisions[project.id] !== undefined) return false
  const empty =
    project.presentations.length === 0 && project.views.every((v) => v.nodes.length === 0)
  return empty || isUntouchedDemo(project)
}

// ---------------------------------------------------------------------------
// One sync run
// ---------------------------------------------------------------------------

/** Uploads one project. Returns true when local state changed (a conflict was resolved). */
async function pushProject(project: Project, allowRecreate = true): Promise<boolean> {
  const base = meta.revisions[project.id] ?? null
  const hash = projectHash(project)
  const snapshot = JSON.parse(JSON.stringify(project)) as Project
  try {
    const result = await request<{ revision: number }>('PUT', projectPath(project.id), {
      baseRevision: base,
      project: snapshot,
    })
    // Record the hash of what was sent: edits made meanwhile are pushed on the next run.
    markSynced(project, result.revision, hash)
    return false
  } catch (err) {
    if (!(err instanceof ServerError) || err.status !== 409) throw err
    const current = (err.body as { current?: RemoteRecord | null } | null)?.current ?? null
    if (current) {
      resolveConflict(project, current)
      return true
    }
    if (!allowRecreate) return false
    // Deleted on the server while we still had edits: recreate it.
    forgetSync(project.id)
    return pushProject(project, false)
  }
}

async function reconcile(): Promise<boolean> {
  let changedLocalState = false
  const firstSync =
    Object.keys(meta.revisions).length === 0 && Object.keys(meta.pendingDeletes).length === 0
  const remote = await request<RemoteSummary[]>('GET', '/projects')
  const remoteById = new Map(remote.map((r) => [r.id, r]))
  const localIds = new Set(projects.value.map((p) => p.id))

  // 1. Projects deleted locally since the last sync.
  for (const id of Object.keys(meta.revisions)) {
    if (!localIds.has(id)) {
      meta.pendingDeletes[id] = meta.revisions[id]!
      forgetSync(id)
    }
  }
  for (const [id, revision] of Object.entries(meta.pendingDeletes)) {
    if (remoteById.has(id)) {
      try {
        await request('DELETE', `${projectPath(id)}?baseRevision=${revision}`)
        remoteById.delete(id)
      } catch (err) {
        // Changed elsewhere after we deleted it: keep theirs (it is pulled below).
        if (!(err instanceof ServerError) || err.status !== 409) throw err
      }
    }
    delete meta.pendingDeletes[id]
  }

  // 2. Projects we have locally.
  for (const local of [...projects.value]) {
    const known = meta.revisions[local.id]
    const summary = remoteById.get(local.id)
    remoteById.delete(local.id)

    if (!summary) {
      if (known !== undefined && !isChangedLocally(local)) {
        removeLocal(local.id) // deleted on another device
        changedLocalState = true
      } else if (firstSync && remote.length > 0 && isDisposableStarter(local)) {
        removeLocal(local.id) // the server's projects replace this browser's starter content
        changedLocalState = true
      } else {
        forgetSync(local.id)
        if (await pushProject(local)) changedLocalState = true
      }
      continue
    }

    if (known === undefined) {
      // Same id on both sides without shared history (e.g. the demo project in two browsers).
      const record = await fetchRemote(local.id)
      if (!record) {
        if (await pushProject(local)) changedLocalState = true
        continue
      }
      const remoteProject = normalizeProject(record.project)
      if (remoteProject && contentFingerprint(remoteProject) === contentFingerprint(local)) {
        adoptRemote(record)
      } else {
        resolveConflict(local, record)
      }
      changedLocalState = true
      continue
    }

    if (summary.revision === known) {
      if (isChangedLocally(local) && (await pushProject(local))) changedLocalState = true
      continue
    }

    // The server has a newer revision.
    const record = await fetchRemote(local.id)
    if (!record) continue
    const latestLocal = projects.value.find((p) => p.id === local.id)
    if (!latestLocal) continue
    // Re-check after the request: the user may have edited while we were waiting.
    if (isChangedLocally(latestLocal)) resolveConflict(latestLocal, record)
    else adoptRemote(record)
    changedLocalState = true
  }

  // 3. Projects that only exist on the server.
  for (const summary of remoteById.values()) {
    const record = await fetchRemote(summary.id)
    if (record && adoptRemote(record)) changedLocalState = true
  }

  if (changedLocalState) ensureValidSelection()

  return changedLocalState
}

let running = false
let rerunRequested = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null

function scheduleRetry(): void {
  if (retryTimer !== null) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    void syncNow()
  }, RETRY_DELAY_MS)
}

/** Runs one sync pass now (or right after the current one finishes). */
export async function syncNow(): Promise<void> {
  if (running) {
    rerunRequested = true
    return
  }
  running = true
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  syncStatus.value = 'syncing'
  try {
    const health = await request<{ status?: string }>('GET', '/health')
    if (health?.status !== 'ok') throw new OfflineError('No Fluin API at this address')

    const localChanged = await reconcile()
    saveMeta()
    // Persist pulled projects / conflict copies; the save triggers one more pass, which uploads
    // any conflict copy that was just created.
    if (localChanged) scheduleSave()
    syncStatus.value = 'synced'
    flushFollow()
    if (liveUpdatesWanted) startLiveUpdates()
  } catch (err) {
    saveMeta()
    if (err instanceof OfflineError) {
      syncStatus.value = 'local-only'
      scheduleRetry()
    } else if (err instanceof ServerError && err.status === 401) {
      syncStatus.value = 'error'
      syncMessage.value =
        'The server requires an API token. Run ' +
        `localStorage.setItem('${API_TOKEN_KEY}', '<token>') in the browser console and reload.`
    } else {
      syncStatus.value = 'error'
      syncMessage.value = `Sync failed: ${err instanceof Error ? err.message : String(err)}`
      scheduleRetry()
    }
  } finally {
    running = false
    if (rerunRequested) {
      rerunRequested = false
      void syncNow()
    }
  }
}

function schedulePush(): void {
  if (pushTimer !== null) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    void syncNow()
  }, PUSH_DELAY_MS)
}

// ---------------------------------------------------------------------------
// Live updates (server-sent events)
// ---------------------------------------------------------------------------

let liveUpdatesWanted = false
let stopStream: (() => void) | null = null
/** The latest agent change to follow once its revision has been pulled. */
let pendingFollow: ProjectEvent | null = null

function handleEvent(event: ProjectEvent): void {
  if (event.source === 'mcp') pendingFollow = event
  const known = meta.revisions[event.projectId]
  if (event.revision !== null && known === event.revision) {
    flushFollow() // already have it (e.g. our own write echoed back)
    return
  }
  void syncNow()
}

function flushFollow(): void {
  const event = pendingFollow
  if (!event) return
  if (event.revision === null) {
    pendingFollow = null
    return
  }
  if ((meta.revisions[event.projectId] ?? -1) >= event.revision) {
    pendingFollow = null
    applyFollow(event)
  }
}

/** Opens the event stream (once). Started automatically after the first successful sync. */
export function startLiveUpdates(): void {
  if (stopStream) return
  stopStream = startEventStream(`${API_BASE}/events`, authHeaders, {
    onEvent: handleEvent,
    onResync: () => void syncNow(),
    onDisconnect: () => void syncNow(),
    onReconnect: () => void syncNow(),
  })
}

export function stopLiveUpdates(): void {
  stopStream?.()
  stopStream = null
}

let started = false

/** Starts background sync. Safe to call more than once. */
export function startSync(): void {
  if (started) return
  started = true
  meta = loadMeta()
  onLocalSave(schedulePush)
  liveUpdatesWanted = true
  window.addEventListener('online', () => void syncNow())
  window.addEventListener('focus', () => void syncNow())
  void syncNow()
}

export function dismissSyncMessage(): void {
  syncMessage.value = null
}
