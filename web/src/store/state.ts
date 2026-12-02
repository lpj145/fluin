/**
 * Reactive singleton state shared by every store module and component.
 * Only plain refs/computeds live here; behaviour lives in the sibling modules.
 */
import { computed, reactive, ref } from 'vue'
import type {
  CameraState,
  FlowEdge,
  FlowNode,
  Presentation,
  PresentationFrame,
  Project,
  ProjectView,
} from '../types/project'

export type PlacementTool = 'select' | 'idea' | 'decision'

export interface PresentationReturnEntry {
  presentationId: string
  presentationName: string
  callerFrameId: string
  callerFrameNumber: number
  resumeFrameId: string | null
}

// --- Documents ---
export const projects = ref<Project[]>([])
export const activeProjectId = ref<string | null>(null)

// --- Editor UI ---
export const activeTool = ref<PlacementTool>('select')
export const selectedNodeId = ref<string | null>(null)
export const selectedEdgeId = ref<string | null>(null)
export const editingNodeId = ref<string | null>(null)
export const isHelpOpen = ref<boolean>(false)
export const isPresentationManagerOpen = ref<boolean>(false)
export const openTopMenu = ref<'project' | 'view' | null>(null)

// --- Presentation playback ---
export const isPresenting = ref<boolean>(false)
export const activePresentationId = ref<string | null>(null)
export const currentFrameIndex = ref<number>(0)
export const presentationNodeId = ref<string | null>(null)
export const presentationReturnStack = ref<PresentationReturnEntry[]>([])
export const isAutoPlaying = ref<boolean>(false)
export const autoplaySeconds = ref<number>(4)
export const isPortalAnimating = ref<boolean>(false)

// --- Camera ---
export const camera = reactive<CameraState>({
  x: 0,
  y: 0,
  zoom: 1,
  targetX: 0,
  targetY: 0,
  targetZoom: 1,
})

// --- Derived ---
export const activeProject = computed(
  () => projects.value.find((p) => p.id === activeProjectId.value) ?? null
)

export const activeViews = computed<ProjectView[]>(() => activeProject.value?.views ?? [])
export const activePresentations = computed<Presentation[]>(
  () => activeProject.value?.presentations ?? []
)

export const activeView = computed<ProjectView | null>(() => {
  const project = activeProject.value
  if (!project) return null
  return project.views.find((v) => v.id === project.activeViewId) ?? project.views[0] ?? null
})

export const activeViewId = computed<string | null>(() => activeView.value?.id ?? null)
export const activeNodes = computed<FlowNode[]>(() => activeView.value?.nodes ?? [])
export const activeEdges = computed<FlowEdge[]>(() => activeView.value?.edges ?? [])

export const selectedNode = computed<FlowNode | null>(() => {
  if (!selectedNodeId.value) return null
  return activeNodes.value.find((n) => n.id === selectedNodeId.value) ?? null
})

export const selectedEdge = computed<FlowEdge | null>(() => {
  if (!selectedEdgeId.value) return null
  return activeEdges.value.find((e) => e.id === selectedEdgeId.value) ?? null
})

export const activePresentation = computed<Presentation | null>(() => {
  if (!activePresentationId.value) return null
  return activePresentations.value.find((p) => p.id === activePresentationId.value) ?? null
})

export const currentPresentationFrame = computed<PresentationFrame | null>(() => {
  const pres = activePresentation.value
  if (!pres) return null
  return pres.frames[currentFrameIndex.value] ?? null
})

export const currentPresentationNode = computed<FlowNode | null>(() => {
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

export function clearSelection(): void {
  selectedNodeId.value = null
  selectedEdgeId.value = null
  editingNodeId.value = null
}
