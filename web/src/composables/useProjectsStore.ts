import { computed, reactive, ref } from 'vue'
import { AARON_PROJECT_ID, createAaronMembershipProject } from '../data/aaronMembershipProject'
import { computeNodeDimensions } from '../engine/nodeLayout'
import type {
  CameraState,
  FlowEdge,
  FlowNode,
  NodeKind,
  PortSide,
  Presentation,
  PresentationFrame,
  PresentationLink,
  Project,
  ProjectView,
} from '../types/project'

export { computeNodeDimensions }

export type PlacementTool = 'select' | 'idea' | 'decision'

const STORAGE_KEY = 'fluin:projects:v3'
const LEGACY_V2_KEY = 'fluin:projects:v2'
const AARON_SEED_FLAG = 'fluin:seed:aaron-membership:v1'
const MAX_HISTORY = 60

interface StoredState {
  projects: Project[]
  activeProjectId: string | null
}

interface ViewSnapshot {
  nodes: FlowNode[]
  edges: FlowEdge[]
  presentations: Presentation[]
}

interface ViewHistory {
  past: ViewSnapshot[]
  future: ViewSnapshot[]
}

export interface PresentationReturnEntry {
  presentationId: string
  presentationName: string
  frameId: string
  frameNumber: number
}

export interface ViewTransitionState {
  phase: 'diving' | 'emerging'
  direction: 'in' | 'out'
  targetViewName: string
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function clonePresentations(presentations: Presentation[]): Presentation[] {
  return presentations.map((p) => ({
    ...p,
    frames: p.frames.map((f) => ({
      ...f,
      linkTo: f.linkTo ? { ...f.linkTo } : null,
    })),
  }))
}

function cloneSnapshot(
  nodes: FlowNode[],
  edges: FlowEdge[],
  presentations: Presentation[]
): ViewSnapshot {
  return {
    nodes: nodes.map((n) => ({ ...n })),
    edges: edges.map((e) => ({ ...e })),
    presentations: clonePresentations(presentations),
  }
}

function makeView(name: string, nodes: FlowNode[] = [], edges: FlowEdge[] = []): ProjectView {
  const now = new Date().toISOString()
  return {
    id: createId('view'),
    name,
    createdAt: now,
    updatedAt: now,
    nodes: nodes.map((n) => ({ ...n })),
    edges: edges.map((e) => ({ ...e })),
  }
}

export function computePresentationOrder(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  if (nodes.length === 0) return []
  const incomingCount = new Map<string, number>()
  const outgoing = new Map<string, FlowEdge[]>()
  const nodeMap = new Map<string, FlowNode>()

  for (const n of nodes) {
    incomingCount.set(n.id, 0)
    outgoing.set(n.id, [])
    nodeMap.set(n.id, n)
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) continue
    incomingCount.set(e.target, (incomingCount.get(e.target) ?? 0) + 1)
    outgoing.get(e.source)!.push(e)
  }

  const sortByPosition = (a: FlowNode, b: FlowNode) => {
    if (Math.abs(a.x - b.x) > 45) return a.x - b.x
    return a.y - b.y
  }

  const roots = nodes.filter((n) => (incomingCount.get(n.id) ?? 0) === 0).sort(sortByPosition)
  const visited = new Set<string>()
  const ordered: FlowNode[] = []

  const enqueueFrom = (startNodes: FlowNode[]) => {
    const queue = [...startNodes]
    while (queue.length > 0) {
      const current = queue.shift()!
      if (visited.has(current.id)) continue
      visited.add(current.id)
      ordered.push(current)

      const outs = [...(outgoing.get(current.id) ?? [])]
      outs.sort((ea, eb) => {
        if (ea.branch === 'yes' && eb.branch !== 'yes') return -1
        if (eb.branch === 'yes' && ea.branch !== 'yes') return 1
        return sortByPosition(nodeMap.get(ea.target)!, nodeMap.get(eb.target)!)
      })

      for (const edge of outs) {
        const next = nodeMap.get(edge.target)
        if (next && !visited.has(next.id)) queue.push(next)
      }
    }
  }

  enqueueFrom(roots)
  enqueueFrom(nodes.filter((n) => !visited.has(n.id)).sort(sortByPosition))
  return ordered
}

// --- Non-reactive runtime animation maps (keeps 60fps animations out of Vue reactivity) ---
export const runtimeNodeScales = new Map<string, number>()
export const runtimeEdgeProgress = new Map<string, number>()

// --- Reactive singleton state ---
const projects = ref<Project[]>([])
const activeProjectId = ref<string | null>(null)
const activeTool = ref<PlacementTool>('select')
const selectedNodeId = ref<string | null>(null)
const selectedEdgeId = ref<string | null>(null)
const editingNodeId = ref<string | null>(null)
const isHelpOpen = ref<boolean>(false)
const isPresentationManagerOpen = ref<boolean>(false)
const openTopMenu = ref<'project' | 'view' | null>(null)

// Presentation playback state
const isPresenting = ref<boolean>(false)
const activePresentationId = ref<string | null>(null)
const currentFrameIndex = ref<number>(0)
const presentationNodeId = ref<string | null>(null)
const presentationReturnStack = ref<PresentationReturnEntry[]>([])
const isAutoPlaying = ref<boolean>(false)
const autoplaySeconds = ref<number>(4)
const viewTransition = ref<ViewTransitionState | null>(null)

let transitionSwapTimer: number | null = null
let transitionEndTimer: number | null = null

function clearViewTransitionTimers(): void {
  if (transitionSwapTimer !== null) {
    window.clearTimeout(transitionSwapTimer)
    transitionSwapTimer = null
  }
  if (transitionEndTimer !== null) {
    window.clearTimeout(transitionEndTimer)
    transitionEndTimer = null
  }
  viewTransition.value = null
}

const historyByView = new Map<string, ViewHistory>()

const camera = reactive<CameraState>({
  x: 0,
  y: 0,
  zoom: 1,
  targetX: 0,
  targetY: 0,
  targetZoom: 1,
})

function getViewHistory(viewId: string): ViewHistory {
  let h = historyByView.get(viewId)
  if (!h) {
    h = { past: [], future: [] }
    historyByView.set(viewId, h)
  }
  return h
}

function migratePresentations(rawPresentations: unknown): Presentation[] {
  if (!Array.isArray(rawPresentations)) return []
  const normalized: Presentation[] = rawPresentations.map((raw) => {
    const p = raw as Partial<Presentation> & {
      frames?: Array<
        Partial<PresentationFrame> & {
          linkTo?: { presentationId?: string; frameId?: string; frameIndex?: number } | null
        }
      >
    }
    return {
      id: p.id ?? createId('pres'),
      name: p.name ?? 'Apresentação',
      createdAt: p.createdAt ?? new Date().toISOString(),
      updatedAt: p.updatedAt ?? new Date().toISOString(),
      frames: Array.isArray(p.frames)
        ? p.frames.map((f) => ({
            id: f.id ?? createId('frame'),
            viewId: f.viewId ?? '',
            nodeId: f.nodeId ?? '',
            linkTo: f.linkTo as PresentationLink | null | undefined,
          }))
        : [],
    }
  })

  // Second pass: migrate legacy frameIndex links to frameId cleanly
  for (const pres of normalized) {
    for (const frame of pres.frames) {
      const legacy = frame.linkTo as
        | { presentationId?: string; frameId?: string; frameIndex?: number }
        | null
        | undefined
      if (!legacy || !legacy.presentationId) {
        frame.linkTo = null
        continue
      }
      if (legacy.frameId) {
        frame.linkTo = { presentationId: legacy.presentationId, frameId: legacy.frameId }
      } else if (typeof legacy.frameIndex === 'number') {
        const targetPres = normalized.find((p) => p.id === legacy.presentationId)
        const targetFrame = targetPres?.frames[legacy.frameIndex]
        frame.linkTo = targetFrame
          ? { presentationId: targetPres!.id, frameId: targetFrame.id }
          : null
      } else {
        frame.linkTo = null
      }
    }
  }

  return normalized
}

function loadState(): void {
  try {
    const rawV3 = localStorage.getItem(STORAGE_KEY)
    if (rawV3) {
      const parsed = JSON.parse(rawV3) as StoredState
      if (Array.isArray(parsed.projects)) {
        projects.value = parsed.projects.map((p) => {
          const views = Array.isArray(p.views)
            ? p.views.map((v) => ({
                ...v,
                nodes: Array.isArray(v.nodes)
                  ? v.nodes.map((n) => ({
                      id: n.id,
                      kind: n.kind,
                      text: n.text,
                      notes: n.notes ?? '',
                      x: n.x,
                      y: n.y,
                      width: n.width,
                      height: n.height,
                    }))
                  : [],
                edges: Array.isArray(v.edges)
                  ? v.edges.map((e) => ({
                      id: e.id,
                      source: e.source,
                      target: e.target,
                      sourcePort: e.sourcePort,
                      targetPort: e.targetPort,
                      branch: e.branch,
                    }))
                  : [],
              }))
            : []
          const presentations = migratePresentations(p.presentations)
          const validViewId = views.some((v) => v.id === p.activeViewId)
            ? p.activeViewId
            : (views[0]?.id ?? null)
          return {
            ...p,
            views,
            presentations,
            activeViewId: validViewId,
          }
        })
        const validProjId = projects.value.some((p) => p.id === parsed.activeProjectId)
          ? parsed.activeProjectId
          : (projects.value[0]?.id ?? null)
        activeProjectId.value = validProjId
        return
      }
    }

    const rawV2 = localStorage.getItem(LEGACY_V2_KEY)
    if (rawV2) {
      const parsedV2 = JSON.parse(rawV2) as {
        projects: Array<{
          id: string
          name: string
          createdAt: string
          updatedAt: string
          nodes?: FlowNode[]
          edges?: FlowEdge[]
        }>
        activeProjectId: string | null
      }
      if (Array.isArray(parsedV2.projects) && parsedV2.projects.length > 0) {
        projects.value = parsedV2.projects.map((p) => {
          const defaultView = makeView('Visão Geral', p.nodes ?? [], p.edges ?? [])
          return {
            id: p.id,
            name: p.name,
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
            activeViewId: defaultView.id,
            views: [defaultView],
            presentations: [],
          }
        })
        activeProjectId.value = projects.value.some((p) => p.id === parsedV2.activeProjectId)
          ? parsedV2.activeProjectId
          : (projects.value[0]?.id ?? null)
        return
      }
    }
  } catch {
    // ignore corrupted storage
  }

  const now = new Date().toISOString()
  const initialView = makeView('Visão Geral')
  const initialProject: Project = {
    id: createId('proj'),
    name: 'Meu Projeto',
    createdAt: now,
    updatedAt: now,
    activeViewId: initialView.id,
    views: [initialView],
    presentations: [],
  }
  projects.value = [initialProject]
  activeProjectId.value = initialProject.id
}

let saveTimer: number | null = null
function scheduleSave(): void {
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    try {
      const payload: StoredState = {
        projects: projects.value,
        activeProjectId: activeProjectId.value,
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
    } catch {
      // ignore quota errors
    }
  }, 250)
}

function seedAaronSpecIfNeeded(): void {
  try {
    if (localStorage.getItem(AARON_SEED_FLAG)) return
    if (!projects.value.some((p) => p.id === AARON_PROJECT_ID)) {
      const aaron = createAaronMembershipProject()
      projects.value.unshift(aaron)
      activeProjectId.value = aaron.id
    }
    localStorage.setItem(AARON_SEED_FLAG, '1')
    scheduleSave()
  } catch {
    // ignore storage errors
  }
}

loadState()
seedAaronSpecIfNeeded()

// --- Singleton computed properties (shared across all components) ---
const activeProject = computed(
  () => projects.value.find((p) => p.id === activeProjectId.value) ?? null
)

const activeViews = computed<ProjectView[]>(() => activeProject.value?.views ?? [])
const activePresentations = computed<Presentation[]>(
  () => activeProject.value?.presentations ?? []
)

const activeView = computed<ProjectView | null>(() => {
  const project = activeProject.value
  if (!project) return null
  return project.views.find((v) => v.id === project.activeViewId) ?? project.views[0] ?? null
})

const activeViewId = computed<string | null>(() => activeView.value?.id ?? null)
const activeNodes = computed<FlowNode[]>(() => activeView.value?.nodes ?? [])
const activeEdges = computed<FlowEdge[]>(() => activeView.value?.edges ?? [])

const selectedNode = computed<FlowNode | null>(() => {
  if (!selectedNodeId.value) return null
  return activeNodes.value.find((n) => n.id === selectedNodeId.value) ?? null
})

const activePresentation = computed<Presentation | null>(() => {
  if (!activePresentationId.value) return null
  return activePresentations.value.find((p) => p.id === activePresentationId.value) ?? null
})

const currentPresentationFrame = computed<PresentationFrame | null>(() => {
  const pres = activePresentation.value
  if (!pres) return null
  return pres.frames[currentFrameIndex.value] ?? null
})

const currentPresentationNode = computed<FlowNode | null>(() => {
  if (presentationNodeId.value) {
    const focused = activeNodes.value.find((n) => n.id === presentationNodeId.value)
    if (focused) return focused
  }
  const frame = currentPresentationFrame.value
  if (frame) {
    const view = activeViews.value.find((v) => v.id === frame.viewId)
    return view?.nodes.find((n) => n.id === frame.nodeId) ?? null
  }
  return null
})

function resolveFrameInfo(frame: PresentationFrame): {
  viewName: string
  nodeText: string
  nodeKind: NodeKind
  missing: boolean
} {
  const view = activeViews.value.find((v) => v.id === frame.viewId)
  const node = view?.nodes.find((n) => n.id === frame.nodeId)
  if (!view || !node) {
    return {
      viewName: view?.name ?? 'View removida',
      nodeText: 'Bloco removido',
      nodeKind: 'idea',
      missing: true,
    }
  }
  return {
    viewName: view.name,
    nodeText: node.text || 'Sem título',
    nodeKind: node.kind,
    missing: false,
  }
}

function resolvePresentationLink(link: PresentationLink | null | undefined): {
  presentation: Presentation
  frameId: string
  frameIndex: number
  frameLabel: string
} | null {
  if (!link) return null
  const pres = activePresentations.value.find((p) => p.id === link.presentationId)
  if (!pres || pres.frames.length === 0) return null
  const idx = pres.frames.findIndex((f) => f.id === link.frameId)
  if (idx === -1) return null
  const frame = pres.frames[idx]!
  const info = resolveFrameInfo(frame)
  return {
    presentation: pres,
    frameId: frame.id,
    frameIndex: idx,
    frameLabel: `${info.nodeText} (${info.viewName})`,
  }
}

function clearSelection(): void {
  selectedNodeId.value = null
  selectedEdgeId.value = null
  editingNodeId.value = null
}

function recordHistory(view?: ProjectView | null): void {
  const project = activeProject.value
  const target = view ?? activeView.value
  if (!project || !target) return
  const h = getViewHistory(target.id)
  h.past.push(cloneSnapshot(target.nodes, target.edges, project.presentations))
  if (h.past.length > MAX_HISTORY) h.past.shift()
  h.future = []
}

function undo(): boolean {
  const project = activeProject.value
  const view = activeView.value
  if (!project || !view) return false
  const h = getViewHistory(view.id)
  const previous = h.past.pop()
  if (!previous) return false

  h.future.push(cloneSnapshot(view.nodes, view.edges, project.presentations))
  view.nodes = previous.nodes
  view.edges = previous.edges
  project.presentations = previous.presentations
  view.updatedAt = new Date().toISOString()
  clearSelection()
  scheduleSave()
  return true
}

function redo(): boolean {
  const project = activeProject.value
  const view = activeView.value
  if (!project || !view) return false
  const h = getViewHistory(view.id)
  const next = h.future.pop()
  if (!next) return false

  h.past.push(cloneSnapshot(view.nodes, view.edges, project.presentations))
  view.nodes = next.nodes
  view.edges = next.edges
  project.presentations = next.presentations
  view.updatedAt = new Date().toISOString()
  clearSelection()
  scheduleSave()
  return true
}

function animateViewEntrance(view: ProjectView | null): void {
  if (!view) return
  for (const n of view.nodes) runtimeNodeScales.set(n.id, 0.74)
  for (const e of view.edges) runtimeEdgeProgress.set(e.id, 0.25)
}

function resetCamera(): void {
  camera.targetX = 0
  camera.targetY = 0
  camera.targetZoom = 1
}

function fitView(viewportW = window.innerWidth, viewportH = window.innerHeight): void {
  const nodes = activeNodes.value
  if (nodes.length === 0) {
    resetCamera()
    return
  }
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  for (const n of nodes) {
    minX = Math.min(minX, n.x - n.width / 2)
    maxX = Math.max(maxX, n.x + n.width / 2)
    minY = Math.min(minY, n.y - n.height / 2)
    maxY = Math.max(maxY, n.y + n.height / 2)
  }

  const graphW = Math.max(260, maxX - minX + 200)
  const graphH = Math.max(220, maxY - minY + 220)
  camera.targetX = (minX + maxX) / 2
  camera.targetY = (minY + maxY) / 2
  camera.targetZoom = Math.max(
    0.35,
    Math.min(1.25, Math.min(viewportW / graphW, viewportH / graphH))
  )
}

function ensureActiveView(): ProjectView {
  let project = activeProject.value
  if (!project) project = createProject('Meu Projeto')
  let view = project.views.find((v) => v.id === project!.activeViewId) ?? project.views[0]
  if (!view) {
    view = makeView('Visão Geral')
    project.views.push(view)
    project.activeViewId = view.id
  }
  return view
}

function setActiveTool(tool: PlacementTool): void {
  activeTool.value = activeTool.value === tool ? 'select' : tool
}

function createProject(rawName: string): Project {
  const trimmed = rawName.trim()
  const name = trimmed || `Projeto ${projects.value.length + 1}`
  const now = new Date().toISOString()
  const initialView = makeView('Visão Geral')
  const project: Project = {
    id: createId('proj'),
    name,
    createdAt: now,
    updatedAt: now,
    activeViewId: initialView.id,
    views: [initialView],
    presentations: [],
  }
  projects.value.unshift(project)
  activeProjectId.value = project.id
  activeTool.value = 'select'
  isPresenting.value = false
  isPresentationManagerOpen.value = false
  clearSelection()
  resetCamera()
  scheduleSave()
  return project
}

function selectProject(id: string): void {
  if (projects.value.some((p) => p.id === id)) {
    activeProjectId.value = id
    activeTool.value = 'select'
    isPresenting.value = false
    isPresentationManagerOpen.value = false
    clearSelection()
    animateViewEntrance(activeView.value)
    fitView()
    scheduleSave()
  }
}

function renameProject(id: string, rawName: string): void {
  const project = projects.value.find((p) => p.id === id)
  if (!project) return
  const trimmed = rawName.trim()
  if (!trimmed) return
  project.name = trimmed
  project.updatedAt = new Date().toISOString()
  scheduleSave()
}

function removeProject(id: string): void {
  const idx = projects.value.findIndex((p) => p.id === id)
  if (idx === -1) return
  const removed = projects.value[idx]
  if (removed) {
    for (const v of removed.views) historyByView.delete(v.id)
  }
  projects.value.splice(idx, 1)
  if (activeProjectId.value === id) {
    activeProjectId.value = projects.value[0]?.id ?? null
    activeTool.value = 'select'
    isPresenting.value = false
    clearSelection()
    animateViewEntrance(activeView.value)
    fitView()
  }
  scheduleSave()
}

function createView(rawName: string): ProjectView {
  const project = activeProject.value ?? createProject('Meu Projeto')
  const trimmed = rawName.trim()
  const name = trimmed || `View ${project.views.length + 1}`
  const view = makeView(name)
  project.views.push(view)
  project.activeViewId = view.id
  project.updatedAt = new Date().toISOString()
  activeTool.value = 'select'
  clearSelection()
  resetCamera()
  scheduleSave()
  return view
}

function selectView(viewId: string): void {
  const project = activeProject.value
  if (!project) return
  const target = project.views.find((v) => v.id === viewId)
  if (!target) return
  project.activeViewId = target.id
  activeTool.value = 'select'
  clearSelection()
  animateViewEntrance(target)
  fitView()
  scheduleSave()
}

function renameView(viewId: string, rawName: string): void {
  const project = activeProject.value
  if (!project) return
  const view = project.views.find((v) => v.id === viewId)
  if (!view) return
  const trimmed = rawName.trim()
  if (!trimmed) return
  view.name = trimmed
  view.updatedAt = new Date().toISOString()
  project.updatedAt = view.updatedAt
  scheduleSave()
}

function duplicateView(viewId: string): ProjectView | null {
  const project = activeProject.value
  if (!project) return null
  const source = project.views.find((v) => v.id === viewId)
  if (!source) return null

  const idMap = new Map<string, string>()
  const clonedNodes: FlowNode[] = source.nodes.map((n) => {
    const nextId = createId('node')
    idMap.set(n.id, nextId)
    return { ...n, id: nextId }
  })

  const clonedEdges: FlowEdge[] = []
  for (const e of source.edges) {
    const nextSource = idMap.get(e.source)
    const nextTarget = idMap.get(e.target)
    if (!nextSource || !nextTarget) continue
    clonedEdges.push({
      ...e,
      id: createId('edge'),
      source: nextSource,
      target: nextTarget,
    })
  }

  const copy = makeView(`${source.name} (cópia)`, clonedNodes, clonedEdges)
  animateViewEntrance(copy)

  const sourceIdx = project.views.findIndex((v) => v.id === viewId)
  project.views.splice(sourceIdx + 1, 0, copy)
  project.activeViewId = copy.id
  project.updatedAt = new Date().toISOString()
  activeTool.value = 'select'
  clearSelection()
  fitView()
  scheduleSave()
  return copy
}

function cleanupDanglingFrameLinks(project: Project): void {
  const validFrameIds = new Set<string>()
  for (const p of project.presentations) {
    for (const f of p.frames) validFrameIds.add(f.id)
  }
  for (const p of project.presentations) {
    for (const f of p.frames) {
      if (f.linkTo && !validFrameIds.has(f.linkTo.frameId)) {
        f.linkTo = null
      }
    }
  }
}

function removeView(viewId: string): void {
  const project = activeProject.value
  if (!project) return
  const idx = project.views.findIndex((v) => v.id === viewId)
  if (idx === -1) return
  historyByView.delete(viewId)
  project.views.splice(idx, 1)

  for (const pres of project.presentations) {
    pres.frames = pres.frames.filter((f) => f.viewId !== viewId)
  }
  cleanupDanglingFrameLinks(project)

  if (project.activeViewId === viewId) {
    project.activeViewId =
      project.views[Math.max(0, idx - 1)]?.id ?? project.views[0]?.id ?? null
    activeTool.value = 'select'
    clearSelection()
    animateViewEntrance(activeView.value)
    fitView()
  }
  project.updatedAt = new Date().toISOString()
  scheduleSave()
}

// --- Presentations CRUD ---
function createPresentation(rawName: string): Presentation {
  const project = activeProject.value ?? createProject('Meu Projeto')
  const trimmed = rawName.trim()
  const name = trimmed || `Apresentação ${project.presentations.length + 1}`
  const now = new Date().toISOString()
  const pres: Presentation = {
    id: createId('pres'),
    name,
    createdAt: now,
    updatedAt: now,
    frames: [],
  }
  project.presentations.push(pres)
  project.updatedAt = now
  scheduleSave()
  return pres
}

function renamePresentation(presentationId: string, name: string): void {
  const pres = activePresentations.value.find((p) => p.id === presentationId)
  if (!pres) return
  const trimmed = name.trim()
  if (!trimmed) return
  pres.name = trimmed
  pres.updatedAt = new Date().toISOString()
  scheduleSave()
}

function removePresentation(presentationId: string): void {
  const project = activeProject.value
  if (!project) return
  project.presentations = project.presentations.filter((p) => p.id !== presentationId)
  cleanupDanglingFrameLinks(project)
  if (activePresentationId.value === presentationId) {
    stopPresentation()
  }
  project.updatedAt = new Date().toISOString()
  scheduleSave()
}

function addFrameToPresentation(
  presentationId: string,
  viewId: string,
  nodeId: string
): PresentationFrame | null {
  const pres = activePresentations.value.find((p) => p.id === presentationId)
  if (!pres) return null
  const frame: PresentationFrame = {
    id: createId('frame'),
    viewId,
    nodeId,
    linkTo: null,
  }
  pres.frames.push(frame)
  pres.updatedAt = new Date().toISOString()
  scheduleSave()
  return frame
}

function addAllViewNodesToPresentation(presentationId: string, viewId: string): number {
  const pres = activePresentations.value.find((p) => p.id === presentationId)
  const view = activeViews.value.find((v) => v.id === viewId)
  if (!pres || !view || view.nodes.length === 0) return 0

  const ordered = computePresentationOrder(view.nodes, view.edges)
  for (const node of ordered) {
    pres.frames.push({
      id: createId('frame'),
      viewId: view.id,
      nodeId: node.id,
      linkTo: null,
    })
  }
  pres.updatedAt = new Date().toISOString()
  scheduleSave()
  return ordered.length
}

function removeFrameFromPresentation(presentationId: string, frameId: string): void {
  const project = activeProject.value
  const pres = activePresentations.value.find((p) => p.id === presentationId)
  if (!project || !pres) return
  pres.frames = pres.frames.filter((f) => f.id !== frameId)
  cleanupDanglingFrameLinks(project)
  pres.updatedAt = new Date().toISOString()
  scheduleSave()
}

function movePresentationFrame(
  presentationId: string,
  fromIndex: number,
  toIndex: number
): void {
  const pres = activePresentations.value.find((p) => p.id === presentationId)
  if (!pres) return
  if (toIndex < 0 || toIndex >= pres.frames.length || fromIndex === toIndex) return
  const [moved] = pres.frames.splice(fromIndex, 1)
  if (!moved) return
  pres.frames.splice(toIndex, 0, moved)
  pres.updatedAt = new Date().toISOString()
  scheduleSave()
}

function setFramePresentationLink(
  presentationId: string,
  frameId: string,
  linkTo: PresentationLink | null
): void {
  const pres = activePresentations.value.find((p) => p.id === presentationId)
  if (!pres) return
  const frame = pres.frames.find((f) => f.id === frameId)
  if (!frame) return
  frame.linkTo = linkTo
  pres.updatedAt = new Date().toISOString()
  scheduleSave()
}

// --- Nodes & Edges ---
function addNode(kind: NodeKind, x: number, y: number, skipHistory = false): FlowNode {
  const view = ensureActiveView()
  if (!skipHistory) recordHistory(view)

  const defaultText = kind === 'idea' ? 'Nova ideia' : 'Decisão?'
  const dims = computeNodeDimensions(kind, defaultText)

  const node: FlowNode = {
    id: createId('node'),
    kind,
    text: defaultText,
    notes: '',
    x,
    y,
    width: dims.width,
    height: dims.height,
  }

  runtimeNodeScales.set(node.id, 0.14)
  view.nodes.push(node)
  view.updatedAt = new Date().toISOString()
  selectedNodeId.value = node.id
  selectedEdgeId.value = null
  if (!skipHistory) scheduleSave()
  return node
}

function toggleNodeKind(nodeId: string): void {
  const view = activeView.value
  if (!view) return
  const node = view.nodes.find((n) => n.id === nodeId)
  if (!node) return

  recordHistory(view)

  const nextKind: NodeKind = node.kind === 'idea' ? 'decision' : 'idea'
  node.kind = nextKind
  if (nextKind === 'idea' && node.text === 'Decisão?') {
    node.text = 'Nova ideia'
  } else if (nextKind === 'decision' && node.text === 'Nova ideia') {
    node.text = 'Decisão?'
  }

  const dims = computeNodeDimensions(nextKind, node.text)
  node.width = dims.width
  node.height = dims.height
  runtimeNodeScales.set(node.id, 0.85)

  let assignedYes = false
  for (const edge of view.edges) {
    if (edge.source !== node.id) continue
    if (nextKind === 'decision') {
      if (edge.sourcePort === 'right') {
        edge.branch = 'yes'
        assignedYes = true
      } else if (edge.sourcePort === 'bottom' || edge.sourcePort === 'left') {
        edge.branch = 'no'
      } else {
        edge.branch = assignedYes ? 'no' : 'yes'
        assignedYes = true
      }
    } else {
      edge.branch = undefined
    }
  }

  view.updatedAt = new Date().toISOString()
  scheduleSave()
}

function addEdge(
  sourceId: string,
  targetId: string,
  sourcePort?: PortSide,
  targetPort?: PortSide,
  skipHistory = false
): FlowEdge | null {
  const view = activeView.value
  if (!view || sourceId === targetId) return null

  const exists = view.edges.find((e) => e.source === sourceId && e.target === targetId)
  if (exists) {
    selectedEdgeId.value = exists.id
    selectedNodeId.value = null
    return exists
  }

  if (!skipHistory) recordHistory(view)

  const sourceNode = view.nodes.find((n) => n.id === sourceId)
  let branch: 'yes' | 'no' | undefined
  if (sourceNode?.kind === 'decision') {
    if (sourcePort === 'right') branch = 'yes'
    else if (sourcePort === 'bottom' || sourcePort === 'left') branch = 'no'
    else {
      const hasYes = view.edges.some((e) => e.source === sourceId && e.branch === 'yes')
      branch = hasYes ? 'no' : 'yes'
    }
  }

  const edge: FlowEdge = {
    id: createId('edge'),
    source: sourceId,
    target: targetId,
    sourcePort,
    targetPort,
    branch,
  }
  runtimeEdgeProgress.set(edge.id, 0.04)
  view.edges.push(edge)
  view.updatedAt = new Date().toISOString()
  selectedEdgeId.value = edge.id
  selectedNodeId.value = null
  if (!skipHistory) scheduleSave()
  return edge
}

function ensureNodeInViewport(node: FlowNode): void {
  const viewHalfW = window.innerWidth / 2 / camera.targetZoom - 160
  const viewHalfH = window.innerHeight / 2 / camera.targetZoom - 130
  if (Math.abs(node.x - camera.targetX) > Math.max(120, viewHalfW)) camera.targetX = node.x
  if (Math.abs(node.y - camera.targetY) > Math.max(100, viewHalfH)) camera.targetY = node.y
}

function branchNodeInDirection(
  sourceId: string,
  direction: PortSide,
  kind: NodeKind = 'idea'
): FlowNode | null {
  const view = activeView.value
  if (!view) return null
  const source = view.nodes.find((n) => n.id === sourceId)
  if (!source) return null

  recordHistory(view)

  const stepX = Math.max(270, source.width + 110)
  const stepY = Math.max(185, source.height + 95)

  const delta: Record<PortSide, { dx: number; dy: number; targetPort: PortSide }> = {
    right: { dx: stepX, dy: 0, targetPort: 'left' },
    left: { dx: -stepX, dy: 0, targetPort: 'right' },
    bottom: { dx: 0, dy: stepY, targetPort: 'top' },
    top: { dx: 0, dy: -stepY, targetPort: 'bottom' },
  }

  const { dx, dy, targetPort } = delta[direction]
  let x = source.x + dx
  let y = source.y + dy

  let guard = 0
  while (
    guard < 8 &&
    view.nodes.some((n) => Math.abs(n.x - x) < 70 && Math.abs(n.y - y) < 55)
  ) {
    if (direction === 'left' || direction === 'right') y += 125
    else x += 220
    guard += 1
  }

  const child = addNode(kind, x, y, true)
  addEdge(source.id, child.id, direction, targetPort, true)

  selectedNodeId.value = child.id
  selectedEdgeId.value = null
  editingNodeId.value = child.id
  ensureNodeInViewport(child)
  scheduleSave()

  return child
}

function navigateInDirection(direction: PortSide): FlowNode | null {
  const view = activeView.value
  if (!view || view.nodes.length === 0) return null

  const current = view.nodes.find((n) => n.id === selectedNodeId.value)
  if (!current) {
    let closest = view.nodes[0]!
    let minDist = Infinity
    for (const n of view.nodes) {
      const d = Math.hypot(n.x - camera.targetX, n.y - camera.targetY)
      if (d < minDist) {
        minDist = d
        closest = n
      }
    }
    selectedNodeId.value = closest.id
    selectedEdgeId.value = null
    ensureNodeInViewport(closest)
    return closest
  }

  const dirVec: Record<PortSide, { ux: number; uy: number }> = {
    right: { ux: 1, uy: 0 },
    left: { ux: -1, uy: 0 },
    bottom: { ux: 0, uy: 1 },
    top: { ux: 0, uy: -1 },
  }
  const { ux, uy } = dirVec[direction]

  const neighborIds = new Set<string>()
  for (const e of view.edges) {
    if (e.source === current.id) neighborIds.add(e.target)
    else if (e.target === current.id) neighborIds.add(e.source)
  }

  let bestNode: FlowNode | null = null
  let bestScore = Infinity

  for (const candidate of view.nodes) {
    if (candidate.id === current.id) continue
    const dx = candidate.x - current.x
    const dy = candidate.y - current.y
    const forward = dx * ux + dy * uy
    if (forward <= 20) continue

    const lateral = Math.abs(dx * -uy + dy * ux)
    const isNeighbor = neighborIds.has(candidate.id)
    const score = (forward + lateral * 1.65) * (isNeighbor ? 0.45 : 1)
    if (score < bestScore) {
      bestScore = score
      bestNode = candidate
    }
  }

  if (bestNode) {
    selectedNodeId.value = bestNode.id
    selectedEdgeId.value = null
    ensureNodeInViewport(bestNode)
  }
  return bestNode
}

function toggleEdgeBranch(edgeId: string): void {
  const view = activeView.value
  if (!view) return
  const edge = view.edges.find((e) => e.id === edgeId)
  if (!edge || !edge.branch) return
  recordHistory(view)
  edge.branch = edge.branch === 'yes' ? 'no' : 'yes'
  view.updatedAt = new Date().toISOString()
  scheduleSave()
}

function updateNodeText(nodeId: string, text: string): void {
  const view = activeView.value
  if (!view) return
  const node = view.nodes.find((n) => n.id === nodeId)
  if (!node) return
  if (node.text === text) {
    const dims = computeNodeDimensions(node.kind, text)
    node.width = dims.width
    node.height = dims.height
    return
  }
  recordHistory(view)
  node.text = text
  const dims = computeNodeDimensions(node.kind, text)
  node.width = dims.width
  node.height = dims.height
  view.updatedAt = new Date().toISOString()
  scheduleSave()
}

function updateNodeNotes(nodeId: string, notes: string, pushHistory = false): void {
  const view = activeView.value
  if (!view) return
  const node = view.nodes.find((n) => n.id === nodeId)
  if (!node || (node.notes ?? '') === notes) return
  if (pushHistory) recordHistory(view)
  node.notes = notes
  view.updatedAt = new Date().toISOString()
  scheduleSave()
}

function markNodeMoved(): void {
  const view = activeView.value
  if (view) view.updatedAt = new Date().toISOString()
  scheduleSave()
}

function deleteNode(nodeId: string): void {
  const view = activeView.value
  const project = activeProject.value
  if (!view) return
  recordHistory(view)
  view.nodes = view.nodes.filter((n) => n.id !== nodeId)
  view.edges = view.edges.filter((e) => e.source !== nodeId && e.target !== nodeId)
  view.updatedAt = new Date().toISOString()
  if (project) {
    for (const pres of project.presentations) {
      pres.frames = pres.frames.filter((f) => f.nodeId !== nodeId)
    }
    cleanupDanglingFrameLinks(project)
  }
  if (selectedNodeId.value === nodeId) selectedNodeId.value = null
  if (editingNodeId.value === nodeId) editingNodeId.value = null
  scheduleSave()
}

function deleteEdge(edgeId: string): void {
  const view = activeView.value
  if (!view) return
  recordHistory(view)
  view.edges = view.edges.filter((e) => e.id !== edgeId)
  view.updatedAt = new Date().toISOString()
  if (selectedEdgeId.value === edgeId) selectedEdgeId.value = null
  scheduleSave()
}

// --- Presentation Playback ---
function focusPresentationFrame(
  pres: Presentation,
  index: number,
  options?: { animatePortal?: boolean; direction?: 'in' | 'out' }
): void {
  const project = activeProject.value
  if (!project || pres.frames.length === 0) return

  const clamped = Math.max(0, Math.min(pres.frames.length - 1, index))
  const frame = pres.frames[clamped]!
  const targetView = project.views.find((v) => v.id === frame.viewId)
  if (!targetView) return

  const targetNode = targetView.nodes.find((n) => n.id === frame.nodeId)
  const isCrossView = project.activeViewId !== targetView.id
  const shouldPortal = Boolean(options?.animatePortal && isCrossView && isPresenting.value)
  const direction = options?.direction ?? 'in'

  clearViewTransitionTimers()

  if (!shouldPortal) {
    activePresentationId.value = pres.id
    currentFrameIndex.value = clamped
    if (isCrossView) {
      project.activeViewId = targetView.id
      animateViewEntrance(targetView)
    }
    if (targetNode) {
      presentationNodeId.value = targetNode.id
      camera.targetX = targetNode.x
      camera.targetY = targetNode.y - 46
      camera.targetZoom = 1.38
    }
    return
  }

  // Phase 1: Dive straight into the current node (or zoom out if returning)
  const fromNode = currentPresentationNode.value
  viewTransition.value = {
    phase: 'diving',
    direction,
    targetViewName: targetView.name,
  }

  if (fromNode) {
    camera.targetX = fromNode.x
    camera.targetY = fromNode.y
  }
  camera.targetZoom = direction === 'in' ? 3.5 : 0.48

  // Phase 2: Swap to target view at the peak of the dive and emerge onto the target node
  transitionSwapTimer = window.setTimeout(() => {
    transitionSwapTimer = null
    if (!isPresenting.value) {
      clearViewTransitionTimers()
      return
    }

    activePresentationId.value = pres.id
    currentFrameIndex.value = clamped
    project.activeViewId = targetView.id
    animateViewEntrance(targetView)

    if (targetNode) {
      presentationNodeId.value = targetNode.id
      camera.x = targetNode.x
      camera.y = targetNode.y - 46
      camera.zoom = direction === 'in' ? 0.62 : 2.5
      camera.targetX = targetNode.x
      camera.targetY = targetNode.y - 46
      camera.targetZoom = 1.38
    }

    viewTransition.value = {
      phase: 'emerging',
      direction,
      targetViewName: targetView.name,
    }

    transitionEndTimer = window.setTimeout(() => {
      transitionEndTimer = null
      viewTransition.value = null
    }, 340)
  }, 300)
}

function startPresentation(presentationId?: string, startFrameIndex = 0): void {
  const targetPres = presentationId
    ? activePresentations.value.find((p) => p.id === presentationId)
    : activePresentations.value.find((p) => p.frames.length > 0)

  if (!targetPres || targetPres.frames.length === 0) {
    isPresentationManagerOpen.value = true
    return
  }

  clearViewTransitionTimers()
  isPresentationManagerOpen.value = false
  isHelpOpen.value = false
  openTopMenu.value = null
  activeTool.value = 'select'
  editingNodeId.value = null
  presentationReturnStack.value = []

  const firstFrame = targetPres.frames[Math.max(0, Math.min(targetPres.frames.length - 1, startFrameIndex))]
  const alreadyInFirstView = firstFrame && activeViewId.value === firstFrame.viewId

  activePresentationId.value = targetPres.id
  isPresenting.value = true
  isAutoPlaying.value = true

  focusPresentationFrame(targetPres, startFrameIndex, {
    animatePortal: !alreadyInFirstView,
    direction: 'in',
  })
}

function stopPresentation(): void {
  clearViewTransitionTimers()
  isPresenting.value = false
  isAutoPlaying.value = false
  activePresentationId.value = null
  presentationNodeId.value = null
  presentationReturnStack.value = []
  fitView()
}

function toggleAutoPlay(): void {
  if (!isPresenting.value) return
  isAutoPlaying.value = !isAutoPlaying.value
}

function setAutoplaySeconds(seconds: number): void {
  autoplaySeconds.value = seconds
}

function presentNext(): boolean {
  const pres = activePresentation.value
  if (!pres || pres.frames.length === 0) return false

  const currentFrame = pres.frames[currentFrameIndex.value]
  if (currentFrameIndex.value >= pres.frames.length - 1) {
    if (currentFrame?.linkTo) {
      return jumpToPresentationLink(currentFrame.linkTo)
    }
    return false
  }

  focusPresentationFrame(pres, currentFrameIndex.value + 1, {
    animatePortal: true,
    direction: 'in',
  })
  return true
}

function presentPrev(): void {
  const pres = activePresentation.value
  if (!pres || pres.frames.length === 0) return

  if (currentFrameIndex.value === 0 && presentationReturnStack.value.length > 0) {
    returnFromPresentationJump()
    return
  }

  focusPresentationFrame(pres, Math.max(0, currentFrameIndex.value - 1), {
    animatePortal: true,
    direction: 'out',
  })
}

function presentGoToNode(nodeId: string): void {
  const pres = activePresentation.value
  if (!pres) return
  const idx = pres.frames.findIndex(
    (f) => f.nodeId === nodeId && f.viewId === activeViewId.value
  )
  if (idx >= 0) {
    focusPresentationFrame(pres, idx)
    return
  }
  const node = activeNodes.value.find((n) => n.id === nodeId)
  if (node) {
    presentationNodeId.value = node.id
    camera.targetX = node.x
    camera.targetY = node.y - 46
    camera.targetZoom = 1.38
  }
}

function jumpToPresentationLink(link: PresentationLink): boolean {
  const fromPres = activePresentation.value
  const targetPres = activePresentations.value.find((p) => p.id === link.presentationId)
  if (!targetPres || targetPres.frames.length === 0) return false

  const targetIdx = targetPres.frames.findIndex((f) => f.id === link.frameId)
  if (targetIdx === -1) return false

  if (fromPres) {
    const fromFrame = fromPres.frames[currentFrameIndex.value]
    if (fromFrame) {
      presentationReturnStack.value.push({
        presentationId: fromPres.id,
        presentationName: fromPres.name,
        frameId: fromFrame.id,
        frameNumber: currentFrameIndex.value + 1,
      })
    }
  }

  focusPresentationFrame(targetPres, targetIdx, {
    animatePortal: true,
    direction: 'in',
  })
  return true
}

function returnFromPresentationJump(): void {
  const entry = presentationReturnStack.value.pop()
  if (!entry) return
  const targetPres = activePresentations.value.find((p) => p.id === entry.presentationId)
  if (!targetPres || targetPres.frames.length === 0) return
  const idx = targetPres.frames.findIndex((f) => f.id === entry.frameId)
  focusPresentationFrame(targetPres, idx >= 0 ? idx : 0, {
    animatePortal: true,
    direction: 'out',
  })
}

const storeApi = {
  projects,
  activeProjectId,
  activeProject,
  activeViews,
  activePresentations,
  activeView,
  activeViewId,
  activeNodes,
  activeEdges,
  activeTool,
  selectedNodeId,
  selectedEdgeId,
  selectedNode,
  editingNodeId,
  isHelpOpen,
  isPresentationManagerOpen,
  openTopMenu,
  isPresenting,
  activePresentationId,
  activePresentation,
  currentFrameIndex,
  currentPresentationFrame,
  currentPresentationNode,
  isAutoPlaying,
  autoplaySeconds,
  viewTransition,
  presentationNodeId,
  presentationReturnStack,
  camera,
  resolveFrameInfo,
  resolvePresentationLink,
  setActiveTool,
  recordHistory,
  undo,
  redo,
  createProject,
  selectProject,
  renameProject,
  removeProject,
  createView,
  selectView,
  renameView,
  duplicateView,
  removeView,
  createPresentation,
  renamePresentation,
  removePresentation,
  addFrameToPresentation,
  addAllViewNodesToPresentation,
  removeFrameFromPresentation,
  movePresentationFrame,
  setFramePresentationLink,
  addNode,
  toggleNodeKind,
  addEdge,
  branchNodeInDirection,
  navigateInDirection,
  toggleEdgeBranch,
  updateNodeText,
  updateNodeNotes,
  markNodeMoved,
  deleteNode,
  deleteEdge,
  startPresentation,
  stopPresentation,
  toggleAutoPlay,
  setAutoplaySeconds,
  presentNext,
  presentPrev,
  presentGoToNode,
  jumpToPresentationLink,
  returnFromPresentationJump,
  resetCamera,
  fitView,
}

export function useProjectsStore() {
  return storeApi
}
