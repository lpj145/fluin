import { ref } from 'vue'
import { AARON_PROJECT_ID, createAaronMembershipProject } from '../data/aaronMembershipProject'
import { computeNodeDimensions } from '../engine/nodeLayout'
import type {
  FlowEdge,
  FlowNode,
  NodeKind,
  PortSide,
  Presentation,
  PresentationLink,
  Project,
  ProjectView,
} from '../types/project'
import { createId, nowIso } from './ids'
import { activeProjectId, projects } from './state'

const STORAGE_KEY = 'fluin:projects:v3'
const LEGACY_V2_KEY = 'fluin:projects:v2'

/**
 * Bump DEMO_SEED_VERSION whenever the bundled demo project changes and browsers that already
 * have it should receive the new content. An untouched copy is replaced silently; a copy the user
 * edited is kept next to the new one, so edits are never lost.
 */
const DEMO_SEED_VERSION = 3
const DEMO_SEED_VERSION_KEY = 'fluin:seed:aaron-membership:version'
const DEMO_SEED_FINGERPRINT_KEY = 'fluin:seed:aaron-membership:fingerprint'
const LEGACY_DEMO_SEED_FLAG_V3 = 'fluin:seed:aaron-membership:v3'

export const EXPORT_FORMAT = 'fluin-project'
const EXPORT_VERSION = 3

interface StoredState {
  projects: Project[]
  activeProjectId: string | null
}

/** Human-readable message when the last save failed; null when storage is healthy. */
export const storageError = ref<string | null>(null)

// ---------------------------------------------------------------------------
// Normalization (shared by localStorage loading and file import)
// ---------------------------------------------------------------------------

type Loose<T> = { [K in keyof T]?: unknown }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

const PORT_SIDES: readonly PortSide[] = ['top', 'right', 'bottom', 'left']

function port(value: unknown): PortSide | undefined {
  return PORT_SIDES.includes(value as PortSide) ? (value as PortSide) : undefined
}

function normalizeNode(raw: unknown): FlowNode | null {
  if (!isRecord(raw)) return null
  const n = raw as Loose<FlowNode>
  if (typeof n.id !== 'string') return null
  const kind: NodeKind = n.kind === 'decision' ? 'decision' : 'idea'
  const text = str(n.text, '')
  const dims = computeNodeDimensions(kind, text)
  const node: FlowNode = {
    id: n.id,
    kind,
    text,
    notes: str(n.notes, ''),
    x: num(n.x, 0),
    y: num(n.y, 0),
    width: num(n.width, dims.width),
    height: num(n.height, dims.height),
  }
  if (n.status === 'open' || n.status === 'implemented') node.status = n.status
  return node
}

function normalizeEdge(raw: unknown): FlowEdge | null {
  if (!isRecord(raw)) return null
  const e = raw as Loose<FlowEdge>
  if (typeof e.id !== 'string' || typeof e.source !== 'string' || typeof e.target !== 'string') {
    return null
  }
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    sourcePort: port(e.sourcePort),
    targetPort: port(e.targetPort),
    bidirectional: Boolean(e.bidirectional),
    branch: e.branch === 'yes' || e.branch === 'no' ? e.branch : undefined,
  }
}

function normalizeList<T>(raw: unknown, normalize: (item: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return []
  return raw.map(normalize).filter((item): item is T => item !== null)
}

export function makeView(
  name: string,
  nodes: FlowNode[] = [],
  edges: FlowEdge[] = []
): ProjectView {
  const now = nowIso()
  return {
    id: createId('view'),
    name,
    createdAt: now,
    updatedAt: now,
    nodes: nodes.map((n) => ({ ...n })),
    edges: edges.map((e) => ({ ...e })),
  }
}

function normalizeView(raw: unknown): ProjectView | null {
  if (!isRecord(raw)) return null
  const v = raw as Loose<ProjectView>
  const now = nowIso()
  return {
    id: str(v.id, createId('view')),
    name: str(v.name, 'View'),
    createdAt: str(v.createdAt, now),
    updatedAt: str(v.updatedAt, now),
    nodes: normalizeList(v.nodes, normalizeNode),
    edges: normalizeList(v.edges, normalizeEdge),
  }
}

type LegacyLink = { presentationId?: unknown; frameId?: unknown; frameIndex?: unknown }

export function migratePresentations(rawPresentations: unknown): Presentation[] {
  if (!Array.isArray(rawPresentations)) return []
  const legacyLinks = new Map<string, LegacyLink | null>()

  const normalized: Presentation[] = rawPresentations.filter(isRecord).map((p) => {
    const now = nowIso()
    const frames = Array.isArray(p.frames) ? p.frames.filter(isRecord) : []
    return {
      id: str(p.id, createId('pres')),
      name: str(p.name, 'Presentation'),
      createdAt: str(p.createdAt, now),
      updatedAt: str(p.updatedAt, now),
      frames: frames.map((f) => {
        const id = str(f.id, createId('frame'))
        legacyLinks.set(id, isRecord(f.linkTo) ? (f.linkTo as LegacyLink) : null)
        return { id, viewId: str(f.viewId, ''), nodeId: str(f.nodeId, ''), linkTo: null }
      }),
    }
  })

  // Second pass: resolve links, migrating legacy `frameIndex` links to `frameId`.
  for (const pres of normalized) {
    for (const frame of pres.frames) {
      const legacy = legacyLinks.get(frame.id)
      if (!legacy || typeof legacy.presentationId !== 'string') continue
      if (typeof legacy.frameId === 'string') {
        frame.linkTo = { presentationId: legacy.presentationId, frameId: legacy.frameId }
      } else if (typeof legacy.frameIndex === 'number') {
        const targetPres = normalized.find((p) => p.id === legacy.presentationId)
        const targetFrame = targetPres?.frames[legacy.frameIndex]
        frame.linkTo =
          targetPres && targetFrame
            ? ({ presentationId: targetPres.id, frameId: targetFrame.id } as PresentationLink)
            : null
      }
    }
  }

  return normalized
}

/** Accepts the current project shape as well as the v2 shape (nodes/edges on the project). */
export function normalizeProject(raw: unknown): Project | null {
  if (!isRecord(raw)) return null
  const now = nowIso()

  let views: ProjectView[]
  if (Array.isArray(raw.views)) {
    views = normalizeList(raw.views, normalizeView)
  } else if (Array.isArray(raw.nodes) || Array.isArray(raw.edges)) {
    views = [
      makeView(
        'Overview',
        normalizeList(raw.nodes, normalizeNode),
        normalizeList(raw.edges, normalizeEdge)
      ),
    ]
  } else {
    return null
  }

  const activeViewId = views.some((v) => v.id === raw.activeViewId)
    ? (raw.activeViewId as string)
    : (views[0]?.id ?? null)

  return {
    id: str(raw.id, createId('proj')),
    name: str(raw.name, 'Untitled project'),
    createdAt: str(raw.createdAt, now),
    updatedAt: str(raw.updatedAt, now),
    activeViewId,
    views,
    presentations: migratePresentations(raw.presentations),
  }
}

// ---------------------------------------------------------------------------
// localStorage
// ---------------------------------------------------------------------------

export function createEmptyProject(name: string): Project {
  const now = nowIso()
  const initialView = makeView('Overview')
  return {
    id: createId('proj'),
    name,
    createdAt: now,
    updatedAt: now,
    activeViewId: initialView.id,
    views: [initialView],
    presentations: [],
  }
}

function readStoredState(key: string): StoredState | null {
  const raw = localStorage.getItem(key)
  if (!raw) return null
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || !Array.isArray(parsed.projects)) return null
  const loaded = normalizeList(parsed.projects, normalizeProject)
  if (loaded.length === 0) return null
  return {
    projects: loaded,
    activeProjectId: typeof parsed.activeProjectId === 'string' ? parsed.activeProjectId : null,
  }
}

export function loadState(): void {
  let state: StoredState | null = null
  try {
    state = readStoredState(STORAGE_KEY) ?? readStoredState(LEGACY_V2_KEY)
  } catch {
    // Corrupted storage: fall through to a fresh project.
  }

  if (state) {
    projects.value = state.projects
    activeProjectId.value = state.projects.some((p) => p.id === state.activeProjectId)
      ? state.activeProjectId
      : (state.projects[0]?.id ?? null)
    return
  }

  const initialProject = createEmptyProject('My Project')
  projects.value = [initialProject]
  activeProjectId.value = initialProject.id
}

const saveListeners: Array<() => void> = []

/**
 * Registers a callback that runs after every save attempt (used by server sync). It also runs when
 * browser storage fails, since the server may then be the only place the change can go.
 */
export function onLocalSave(listener: () => void): void {
  saveListeners.push(listener)
}

function writeNow(): void {
  try {
    const payload: StoredState = {
      projects: projects.value,
      activeProjectId: activeProjectId.value,
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    storageError.value = null
  } catch {
    storageError.value =
      'Your latest changes could not be saved to browser storage (it may be full or blocked). ' +
      'Export the project to keep a copy.'
  }
  for (const listener of saveListeners) listener()
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

export function scheduleSave(): void {
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    writeNow()
  }, 250)
}

/** Writes any pending change immediately (e.g. when the page is being hidden or closed). */
export function flushSave(): void {
  if (saveTimer === null) return
  clearTimeout(saveTimer)
  saveTimer = null
  writeNow()
}

// ---------------------------------------------------------------------------
// Demo project seeding
// ---------------------------------------------------------------------------

/** Short, fast string hash (djb2 + length). Used only for change detection, never security. */
export function hashString(content: string): string {
  let hash = 5381
  for (let i = 0; i < content.length; i++) hash = ((hash << 5) + hash + content.charCodeAt(i)) | 0
  return `${content.length}:${(hash >>> 0).toString(36)}`
}

/**
 * Fingerprint of what a project *contains* — ignores timestamps and which view is open — so two
 * copies with the same content match even if they were created at different times.
 */
export function contentFingerprint(project: Project): string {
  return hashString(
    JSON.stringify({
      name: project.name,
      views: project.views.map((v) => ({
        id: v.id,
        name: v.name,
        // Status is appended only when set, so fingerprints stored before statuses existed
        // (untouched demo detection) stay valid.
        nodes: v.nodes.map((n) => {
          const base = [n.id, n.kind, n.text, n.notes ?? '', n.x, n.y]
          return n.status ? [...base, n.status] : base
        }),
        edges: v.edges.map((e) => [
          e.id,
          e.source,
          e.target,
          e.sourcePort,
          e.targetPort,
          Boolean(e.bidirectional),
          e.branch,
        ]),
      })),
      presentations: project.presentations.map((p) => ({
        id: p.id,
        name: p.name,
        frames: p.frames.map((f) => [f.id, f.viewId, f.nodeId, f.linkTo?.frameId ?? null]),
      })),
    })
  )
}

/** True when `project` is the bundled demo exactly as it was seeded (never edited). */
export function isUntouchedDemo(project: Project): boolean {
  if (project.id !== AARON_PROJECT_ID) return false
  try {
    const known = localStorage.getItem(DEMO_SEED_FINGERPRINT_KEY)
    return known !== null && known === contentFingerprint(project)
  } catch {
    return false
  }
}

export function seedDemoProjectIfNeeded(): void {
  try {
    const seededVersion =
      localStorage.getItem(DEMO_SEED_VERSION_KEY) ??
      (localStorage.getItem(LEGACY_DEMO_SEED_FLAG_V3) ? '3' : null)
    if (seededVersion === String(DEMO_SEED_VERSION)) return

    const fresh = createAaronMembershipProject()
    const existingIdx = projects.value.findIndex((p) => p.id === AARON_PROJECT_ID)

    if (existingIdx >= 0) {
      const existing = projects.value[existingIdx]!
      const knownFingerprint = localStorage.getItem(DEMO_SEED_FINGERPRINT_KEY)
      if (knownFingerprint && knownFingerprint === contentFingerprint(existing)) {
        projects.value.splice(existingIdx, 1, fresh)
      } else {
        // The user changed (or we cannot prove they didn't change) their copy: keep it.
        existing.id = createId('proj')
        existing.name = `${existing.name} (your edits)`
        projects.value.splice(existingIdx, 0, fresh)
      }
    } else {
      projects.value.unshift(fresh)
    }

    activeProjectId.value = fresh.id
    localStorage.setItem(DEMO_SEED_VERSION_KEY, String(DEMO_SEED_VERSION))
    localStorage.setItem(DEMO_SEED_FINGERPRINT_KEY, contentFingerprint(fresh))
    scheduleSave()
  } catch {
    // Storage unavailable: run without the demo project.
  }
}

// ---------------------------------------------------------------------------
// File export / import
// ---------------------------------------------------------------------------

export function serializeProject(project: Project): string {
  return JSON.stringify(
    { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: nowIso(), project },
    null,
    2
  )
}

/**
 * Parses an exported file. Accepts a single-project export, a full storage dump
 * (`{ projects: [...] }`), a bare project object, or an array of projects.
 * Throws when nothing usable is found.
 */
export function parseProjectsFile(json: string): Project[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('This file is not valid JSON.')
  }

  let candidates: unknown[] = []
  if (Array.isArray(parsed)) candidates = parsed
  else if (isRecord(parsed) && parsed.format === EXPORT_FORMAT) candidates = [parsed.project]
  else if (isRecord(parsed) && Array.isArray(parsed.projects)) candidates = parsed.projects
  else candidates = [parsed]

  const result = normalizeList(candidates, normalizeProject)
  if (result.length === 0) throw new Error('No Fluin projects were found in this file.')
  return result
}
