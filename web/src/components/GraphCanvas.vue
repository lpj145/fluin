<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  runtimeEdgeProgress,
  runtimeNodeScales,
  runtimePortal,
  useProjectsStore,
} from '../composables/useProjectsStore'
import {
  getBestPorts,
  getEdgeCurvePoints,
  getNodePortPosition,
  hitTestNode,
  hitTestNodePort,
  pointOnCubicBezier,
  renderCanvas,
} from '../engine/canvasRenderer'
import type { FlowEdge, FlowNode, PortSide } from '../types/project'

const store = useProjectsStore()
const canvasRef = ref<HTMLCanvasElement | null>(null)
const editorRef = ref<HTMLTextAreaElement | null>(null)

const hoveredNodeId = ref<string | null>(null)
const hoveredEdgeId = ref<string | null>(null)
const hoveredPort = ref<{ nodeId: string; side: PortSide } | null>(null)
const draggedNodeId = ref<string | null>(null)
const isPanning = ref(false)
const pointerInside = ref(false)
const pointerWorld = ref({ x: 0, y: 0 })

const connectDraft = ref<{
  sourceId: string
  sourcePort: PortSide
  worldX: number
  worldY: number
  snapNodeId: string | null
  snapPort: PortSide | null
} | null>(null)

const editingText = ref('')
let editingOriginalDims: { id: string; width: number; height: number } | null = null

let cachedCtx: CanvasRenderingContext2D | null = null
let dragOffset = { x: 0, y: 0 }
let dragHistoryRecorded = false
let panStart = { x: 0, y: 0, camX: 0, camY: 0 }
let rafId = 0
let width = window.innerWidth
let height = window.innerHeight
let dpr = Math.min(window.devicePixelRatio || 1, 2)

const zoomPercent = computed(() => Math.round(store.camera.zoom * 100))

// --- Render on demand ---
// The loop only repaints when something visible changed (state, camera, or a running animation),
// so an idle editor costs almost nothing.
let needsRender = true
function invalidate(): void {
  needsRender = true
}

// Cached reactive map of blocks in the active view that act as dive portals in presentations
const portalLabels = computed<Record<string, string>>(() => {
  const viewId = store.activeViewId.value
  if (!viewId) return {}
  const result: Record<string, string> = {}

  const presentations =
    store.isPresenting.value && store.activePresentation.value
      ? [store.activePresentation.value]
      : store.activePresentations.value

  for (const pres of presentations) {
    for (const frame of pres.frames) {
      if (frame.viewId !== viewId || !frame.linkTo || result[frame.nodeId]) continue
      const targetPres = store.activePresentations.value.find(
        (p) => p.id === frame.linkTo!.presentationId
      )
      if (!targetPres) continue
      const targetFrame = targetPres.frames.find((f) => f.id === frame.linkTo!.frameId)
      const targetView = targetFrame
        ? store.activeViews.value.find((v) => v.id === targetFrame.viewId)
        : null
      result[frame.nodeId] = targetView ? targetView.name : targetPres.name
    }
  }

  return result
})

const editingNode = computed<FlowNode | null>(() => {
  if (!store.editingNodeId.value) return null
  return store.activeNodes.value.find((n) => n.id === store.editingNodeId.value) ?? null
})

const isTitleLong = computed(() => {
  const txt = editingText.value.trim()
  return txt.length > 68 || txt.split('\n').length > 3
})

const editorStyle = computed(() => {
  const node = editingNode.value
  if (!node) return {}
  const cam = store.camera
  const screenX = (node.x - cam.x) * cam.zoom + width / 2
  const screenY = (node.y - cam.y) * cam.zoom + height / 2
  const boxW = Math.max(
    96,
    (node.kind === 'decision' ? node.width * 0.62 : node.width - 20) * cam.zoom
  )
  const boxH = Math.max(
    40,
    (node.kind === 'decision' ? node.height * 0.54 : node.height - 16) * cam.zoom
  )

  return {
    left: `${screenX}px`,
    top: `${screenY}px`,
    width: `${boxW}px`,
    height: `${boxH}px`,
    fontSize: `${Math.max(10, Math.round(11.5 * cam.zoom * 10) / 10)}px`,
  }
})

const editorHintStyle = computed(() => {
  const node = editingNode.value
  if (!node) return {}
  const cam = store.camera
  const screenX = (node.x - cam.x) * cam.zoom + width / 2
  const screenY = (node.y + node.height / 2 - cam.y) * cam.zoom + height / 2 + 16
  return {
    left: `${screenX}px`,
    top: `${screenY}px`,
  }
})

watch(
  () => store.editingNodeId.value,
  async (id) => {
    if (!id) {
      editingOriginalDims = null
      return
    }
    const node = store.activeNodes.value.find((n) => n.id === id)
    if (!node) return
    editingOriginalDims = { id: node.id, width: node.width, height: node.height }
    editingText.value = node.text
    await nextTick()
    editorRef.value?.focus()
    editorRef.value?.select()
  }
)

function restoreOriginalDimsIfNeeded(): void {
  if (!editingOriginalDims) return
  const { id, width, height } = editingOriginalDims
  store.restoreNodeDimensions(id, width, height)
}

function onEditorInput(): void {
  const node = editingNode.value
  if (!node) return
  store.previewNodeDimensions(node.id, editingText.value)
}

function cancelEditing(): void {
  restoreOriginalDimsIfNeeded()
  editingOriginalDims = null
  store.editingNodeId.value = null
}

function commitEditing(): void {
  const id = store.editingNodeId.value
  if (!id) return
  // Restore original dims BEFORE updateNodeText so recordHistory captures pre-edit dimensions!
  restoreOriginalDimsIfNeeded()
  editingOriginalDims = null
  store.updateNodeText(id, editingText.value)
  store.editingNodeId.value = null
}

function arrowKeyToDirection(key: string): PortSide | null {
  if (key === 'ArrowRight') return 'right'
  if (key === 'ArrowLeft') return 'left'
  if (key === 'ArrowUp') return 'top'
  if (key === 'ArrowDown') return 'bottom'
  return null
}

function onEditorKeyDown(e: KeyboardEvent): void {
  const dir = arrowKeyToDirection(e.key)
  if (dir && (e.ctrlKey || e.metaKey) && store.editingNodeId.value) {
    e.preventDefault()
    const currentId = store.editingNodeId.value
    commitEditing()
    const kind = e.shiftKey || store.activeTool.value === 'decision' ? 'decision' : 'idea'
    store.branchNodeInDirection(currentId, dir, kind)
    return
  }

  if (dir && e.altKey && store.editingNodeId.value) {
    e.preventDefault()
    commitEditing()
    store.navigateInDirection(dir)
    return
  }

  if (e.key === 'Escape') {
    e.preventDefault()
    cancelEditing()
  } else if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    commitEditing()
  }
}

const canvasCursor = computed(() => {
  if (store.activeTool.value !== 'select') return 'crosshair'
  if (connectDraft.value) return 'crosshair'
  if (isPanning.value || draggedNodeId.value) return 'grabbing'
  if (hoveredPort.value) return 'crosshair'
  if (hoveredNodeId.value || hoveredEdgeId.value) return 'pointer'
  return 'grab'
})

function screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
  const cam = store.camera
  return {
    x: (clientX - width / 2) / cam.zoom + cam.x,
    y: (clientY - height / 2) / cam.zoom + cam.y,
  }
}

function findNodeAt(worldX: number, worldY: number): FlowNode | null {
  const nodes = store.activeNodes.value
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]!
    if (hitTestNode(n, worldX, worldY)) return n
  }
  return null
}

function findPortAt(worldX: number, worldY: number): { node: FlowNode; side: PortSide } | null {
  const nodes = store.activeNodes.value
  const radius = 12 / store.camera.zoom
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]!
    const side = hitTestNodePort(n, worldX, worldY, radius)
    if (side) return { node: n, side }
  }
  return null
}

function findClosestPort(node: FlowNode, worldX: number, worldY: number): PortSide {
  const sides: PortSide[] = ['top', 'right', 'bottom', 'left']
  let best: PortSide = 'left'
  let bestDist = Infinity
  for (const side of sides) {
    const pt = getNodePortPosition(node, side)
    const d = Math.hypot(worldX - pt.x, worldY - pt.y)
    if (d < bestDist) {
      bestDist = d
      best = side
    }
  }
  return best
}

function findEdgeAt(worldX: number, worldY: number): FlowEdge | null {
  const nodes = store.activeNodes.value
  const nodeMap = new Map<string, FlowNode>()
  for (const n of nodes) nodeMap.set(n.id, n)

  let best: FlowEdge | null = null
  let bestDist = 14 / store.camera.zoom

  for (const edge of store.activeEdges.value) {
    const s = nodeMap.get(edge.source)
    const t = nodeMap.get(edge.target)
    if (!s || !t) continue
    const { sx, sy, c1x, c1y, c2x, c2y, tx, ty } = getEdgeCurvePoints(
      s,
      t,
      edge.sourcePort,
      edge.targetPort
    )

    // Fast AABB rejection before sampling cubic Bezier
    const minX = Math.min(sx, c1x, c2x, tx) - bestDist
    const maxX = Math.max(sx, c1x, c2x, tx) + bestDist
    if (worldX < minX || worldX > maxX) continue
    const minY = Math.min(sy, c1y, c2y, ty) - bestDist
    const maxY = Math.max(sy, c1y, c2y, ty) + bestDist
    if (worldY < minY || worldY > maxY) continue

    for (let step = 1; step <= 18; step++) {
      const pt = pointOnCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, step / 19)
      const d = Math.hypot(worldX - pt.x, worldY - pt.y)
      if (d < bestDist) {
        bestDist = d
        best = edge
      }
    }
  }
  return best
}

function capturePointer(e: PointerEvent): void {
  // Keep receiving move/up events even if the pointer is released over the toolbar or a modal;
  // otherwise a drag or pan would stay "stuck" to the cursor.
  try {
    canvasRef.value?.setPointerCapture(e.pointerId)
  } catch {
    // Pointer already gone (e.g. synthetic events); nothing to capture.
  }
}

function onPointerDown(e: PointerEvent): void {
  if (e.button === 0 || e.button === 1) capturePointer(e)

  if (store.isPresenting.value) {
    if (e.button === 0) {
      const world = screenToWorld(e.clientX, e.clientY)
      const hitNode = findNodeAt(world.x, world.y)
      if (hitNode) {
        store.presentGoToNode(hitNode.id)
        return
      }
      isPanning.value = true
      panStart = {
        x: e.clientX,
        y: e.clientY,
        camX: store.camera.targetX,
        camY: store.camera.targetY,
      }
    }
    return
  }

  if (store.editingNodeId.value) {
    commitEditing()
  }

  if (e.button === 1) {
    isPanning.value = true
    panStart = {
      x: e.clientX,
      y: e.clientY,
      camX: store.camera.targetX,
      camY: store.camera.targetY,
    }
    return
  }
  if (e.button !== 0) return

  const world = screenToWorld(e.clientX, e.clientY)
  pointerWorld.value = world

  if (store.activeTool.value === 'idea' || store.activeTool.value === 'decision') {
    // The inline editor is focused right after this handler; without preventDefault the
    // browser's mousedown default would move focus to <body>, blurring (and closing) it.
    e.preventDefault()
    const kind = store.activeTool.value
    const node = store.addNode(kind, world.x, world.y)
    store.activeTool.value = 'select'
    store.editingNodeId.value = node.id
    return
  }

  // 1. Check connection ports first
  const portHit = findPortAt(world.x, world.y)
  if (portHit) {
    connectDraft.value = {
      sourceId: portHit.node.id,
      sourcePort: portHit.side,
      worldX: world.x,
      worldY: world.y,
      snapNodeId: null,
      snapPort: null,
    }
    store.selectedNodeId.value = portHit.node.id
    store.selectedEdgeId.value = null
    return
  }

  // 2. Check node body
  const hitNode = findNodeAt(world.x, world.y)
  if (hitNode) {
    if (e.shiftKey) {
      const side = findClosestPort(hitNode, world.x, world.y)
      connectDraft.value = {
        sourceId: hitNode.id,
        sourcePort: side,
        worldX: world.x,
        worldY: world.y,
        snapNodeId: null,
        snapPort: null,
      }
      store.selectedNodeId.value = hitNode.id
      store.selectedEdgeId.value = null
      return
    }

    draggedNodeId.value = hitNode.id
    dragHistoryRecorded = false
    dragOffset = { x: world.x - hitNode.x, y: world.y - hitNode.y }
    store.selectedNodeId.value = hitNode.id
    store.selectedEdgeId.value = null
    return
  }

  // 3. Check edge
  const hitEdge = findEdgeAt(world.x, world.y)
  if (hitEdge) {
    store.selectedEdgeId.value = hitEdge.id
    store.selectedNodeId.value = null
    return
  }

  // 4. Empty space -> pan canvas
  store.selectedNodeId.value = null
  store.selectedEdgeId.value = null
  isPanning.value = true
  panStart = {
    x: e.clientX,
    y: e.clientY,
    camX: store.camera.targetX,
    camY: store.camera.targetY,
  }
}

function onPointerMove(e: PointerEvent): void {
  pointerInside.value = true
  const world = screenToWorld(e.clientX, e.clientY)
  pointerWorld.value = world

  if (connectDraft.value) {
    const targetPortHit = findPortAt(world.x, world.y)
    const targetNodeHit =
      targetPortHit && targetPortHit.node.id !== connectDraft.value.sourceId
        ? targetPortHit.node
        : findNodeAt(world.x, world.y)

    if (targetNodeHit && targetNodeHit.id !== connectDraft.value.sourceId) {
      const snapSide =
        targetPortHit && targetPortHit.node.id === targetNodeHit.id
          ? targetPortHit.side
          : findClosestPort(targetNodeHit, world.x, world.y)
      const pt = getNodePortPosition(targetNodeHit, snapSide)
      connectDraft.value.worldX = pt.x
      connectDraft.value.worldY = pt.y
      connectDraft.value.snapNodeId = targetNodeHit.id
      connectDraft.value.snapPort = snapSide
    } else {
      connectDraft.value.worldX = world.x
      connectDraft.value.worldY = world.y
      connectDraft.value.snapNodeId = null
      connectDraft.value.snapPort = null
    }
    return
  }

  if (isPanning.value) {
    const dx = (e.clientX - panStart.x) / store.camera.zoom
    const dy = (e.clientY - panStart.y) / store.camera.zoom
    store.camera.targetX = panStart.camX - dx
    store.camera.targetY = panStart.camY - dy
    return
  }

  if (draggedNodeId.value) {
    const node = store.activeNodes.value.find((n) => n.id === draggedNodeId.value)
    if (node) {
      if (!dragHistoryRecorded) {
        store.recordHistory()
        dragHistoryRecorded = true
      }
      store.moveNode(node.id, world.x - dragOffset.x, world.y - dragOffset.y)
    }
    return
  }

  if (store.isPresenting.value) {
    const hitNode = findNodeAt(world.x, world.y)
    hoveredNodeId.value = hitNode?.id ?? null
    hoveredEdgeId.value = null
    hoveredPort.value = null
    return
  }

  const portHit = findPortAt(world.x, world.y)
  if (portHit) {
    hoveredPort.value = { nodeId: portHit.node.id, side: portHit.side }
    hoveredNodeId.value = portHit.node.id
    hoveredEdgeId.value = null
    return
  }

  hoveredPort.value = null
  const hitNode = findNodeAt(world.x, world.y)
  hoveredNodeId.value = hitNode?.id ?? null
  hoveredEdgeId.value = hitNode ? null : (findEdgeAt(world.x, world.y)?.id ?? null)
}

function onPointerUp(): void {
  if (connectDraft.value) {
    if (connectDraft.value.snapNodeId) {
      const source = store.activeNodes.value.find((n) => n.id === connectDraft.value!.sourceId)
      const target = store.activeNodes.value.find((n) => n.id === connectDraft.value!.snapNodeId)
      if (source && target) {
        const fallback = getBestPorts(source, target)
        store.addEdge(
          source.id,
          target.id,
          connectDraft.value.sourcePort ?? fallback.sourcePort,
          connectDraft.value.snapPort ?? fallback.targetPort
        )
      }
    }
    connectDraft.value = null
  }

  if (draggedNodeId.value && dragHistoryRecorded) {
    store.markNodeMoved()
  }

  draggedNodeId.value = null
  dragHistoryRecorded = false
  isPanning.value = false
}

function onPointerLeave(): void {
  pointerInside.value = false
}

function onDoubleClick(e: MouseEvent): void {
  if (store.isPresenting.value) return
  const world = screenToWorld(e.clientX, e.clientY)
  const hitNode = findNodeAt(world.x, world.y)
  if (hitNode) {
    store.selectedNodeId.value = hitNode.id
    store.selectedEdgeId.value = null
    store.editingNodeId.value = hitNode.id
    return
  }

  const hitEdge = findEdgeAt(world.x, world.y)
  if (hitEdge) {
    if (hitEdge.branch) {
      store.toggleEdgeBranch(hitEdge.id)
    } else {
      store.toggleEdgeBidirectional(hitEdge.id)
    }
  }
}

function onWheel(e: WheelEvent): void {
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
  const cam = store.camera
  const nextZoom = Math.max(0.25, Math.min(2.5, cam.targetZoom * factor))

  const before = screenToWorld(e.clientX, e.clientY)
  cam.targetZoom = nextZoom
  const afterX = (e.clientX - width / 2) / nextZoom + cam.targetX
  const afterY = (e.clientY - height / 2) / nextZoom + cam.targetY
  cam.targetX += before.x - afterX
  cam.targetY += before.y - afterY
}

function onKeyDown(e: KeyboardEvent): void {
  const tag = (e.target as HTMLElement | null)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return

  const key = e.key.toLowerCase()
  const mod = e.ctrlKey || e.metaKey

  // Presentation mode keyboard controls
  if (store.isPresenting.value) {
    if (e.key === 'Escape') {
      e.preventDefault()
      store.stopPresentation()
    } else if (key === 'a') {
      e.preventDefault()
      store.toggleAutoPlay()
    } else if (e.key === 'ArrowRight' || e.key === ' ') {
      e.preventDefault()
      store.presentNext()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      store.presentPrev()
    } else if (e.key === 'Enter') {
      const link = store.currentPresentationFrame.value?.linkTo
      if (link) {
        e.preventDefault()
        store.jumpToPresentationLink(link)
      }
    } else if (e.key === 'Backspace') {
      if (store.presentationReturnStack.value.length > 0) {
        e.preventDefault()
        store.returnFromPresentationJump()
      }
    }
    return
  }

  // Undo / Redo
  if (mod && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) store.redo()
    else store.undo()
    return
  }
  if (mod && key === 'y') {
    e.preventDefault()
    store.redo()
    return
  }

  if (e.key === '?' || key === 'h') {
    e.preventDefault()
    store.isHelpOpen.value = !store.isHelpOpen.value
    return
  }

  if (e.key === 'Escape') {
    // Respect open top dropdowns first so Esc doesn't also clear canvas selection
    if (store.openTopMenu.value) {
      store.openTopMenu.value = null
      return
    }
    if (store.isPresentationManagerOpen.value) {
      store.isPresentationManagerOpen.value = false
    } else if (store.isHelpOpen.value) {
      store.isHelpOpen.value = false
    } else if (store.activeTool.value !== 'select') {
      store.activeTool.value = 'select'
    } else {
      store.selectedNodeId.value = null
      store.selectedEdgeId.value = null
      connectDraft.value = null
    }
    return
  }

  if (store.isHelpOpen.value || store.isPresentationManagerOpen.value) return

  const dir = arrowKeyToDirection(e.key)

  // Alt + Arrows -> navigate between nodes
  if (e.altKey && dir) {
    e.preventDefault()
    store.navigateInDirection(dir)
    return
  }

  // Ctrl + Arrows -> create connected Idea (or Decision if Shift or Decision tool active)
  if (mod && dir && store.selectedNodeId.value) {
    e.preventDefault()
    const kind = e.shiftKey || store.activeTool.value === 'decision' ? 'decision' : 'idea'
    store.branchNodeInDirection(store.selectedNodeId.value, dir, kind)
    return
  }

  if (key === 'r' && !mod) {
    e.preventDefault()
    store.setActiveTool('idea')
  } else if (key === 'd' && !mod) {
    e.preventDefault()
    store.setActiveTool('decision')
  } else if (key === 'p' && !mod) {
    e.preventDefault()
    store.isPresentationManagerOpen.value = true
  } else if (key === 't' && !mod && store.selectedNodeId.value) {
    e.preventDefault()
    store.toggleNodeKind(store.selectedNodeId.value)
  } else if (key === 'b' && !mod && store.selectedEdgeId.value) {
    e.preventDefault()
    store.toggleEdgeBidirectional(store.selectedEdgeId.value)
  } else if (e.key === 'Enter' && store.selectedNodeId.value) {
    e.preventDefault()
    store.editingNodeId.value = store.selectedNodeId.value
  } else if (key === '0') {
    e.preventDefault()
    store.fitView(width, height)
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault()
    if (store.selectedNodeId.value) {
      store.deleteNode(store.selectedNodeId.value)
    } else if (store.selectedEdgeId.value) {
      store.deleteEdge(store.selectedEdgeId.value)
    }
  }
}

function resizeCanvas(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  invalidate()
  width = window.innerWidth
  height = window.innerHeight
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.floor(width * dpr)
  canvas.height = Math.floor(height * dpr)
  canvas.style.width = `${width}px`
  canvas.style.height = `${height}px`
  cachedCtx = canvas.getContext('2d')
}

function tick(now: number): void {
  if (document.hidden) {
    rafId = 0
    return
  }

  if (cachedCtx) {
    // 1. Camera update: either pure object-zoom portal animation or standard smooth lerp
    const cam = store.camera
    const prevCam = { x: cam.x, y: cam.y, zoom: cam.zoom }
    const portal = runtimePortal.current
    if (portal) {
      const elapsed = Math.max(0, now - portal.startTime)
      const swapAt = portal.diveMs + portal.holdMs
      const totalMs = swapAt + portal.emergeMs

      // Smooth cognitive context title envelope: fades in near end of dive, holds through pause, dissolves as view emerges
      const titleInStart = portal.diveMs * 0.68
      const titleFullAt = portal.diveMs * 0.95
      const titleFadeStart = swapAt + 60
      const titleOutAt = swapAt + portal.emergeMs * 0.42
      if (elapsed <= titleInStart || elapsed >= titleOutAt) {
        portal.titleAlpha = 0
      } else if (elapsed < titleFullAt) {
        portal.titleAlpha = (elapsed - titleInStart) / (titleFullAt - titleInStart)
      } else if (elapsed <= titleFadeStart) {
        portal.titleAlpha = 1
      } else {
        portal.titleAlpha = 1 - (elapsed - titleFadeStart) / (titleOutAt - titleFadeStart)
      }
      const titleSpan = Math.max(1, titleOutAt - titleInStart)
      const titleT = Math.max(0, Math.min(1, (elapsed - titleInStart) / titleSpan))
      portal.titleScale = portal.direction === 'in' ? 0.95 + titleT * 0.09 : 1.04 - titleT * 0.08

      if (elapsed < portal.diveMs) {
        // Beat 1: Deliberate zoom into the object (or panoramic pull-back when leaving)
        const u = Math.min(1, elapsed / portal.diveMs)
        portal.diveProgress = u

        if (portal.direction === 'in') {
          const ePos = 1 - Math.pow(1 - u, 2.6)
          const eZoom = u * u * (3 - 2 * u)
          cam.x = portal.startCam.x + (portal.divePoint.x - portal.startCam.x) * ePos
          cam.y = portal.startCam.y + (portal.divePoint.y - portal.startCam.y) * ePos
          cam.zoom = portal.startCam.zoom * Math.pow(9.5 / portal.startCam.zoom, eZoom)
          portal.sceneAlpha = u < 0.64 ? 1 : Math.max(0, 1 - (u - 0.64) / 0.36)
        } else {
          const eIn = u * u * (3 - 2 * u)
          cam.zoom = portal.startCam.zoom * Math.pow(0.46 / portal.startCam.zoom, eIn)
          portal.sceneAlpha = Math.max(0, 1 - Math.pow(u, 1.3))
        }
      } else if (elapsed < swapAt) {
        // Beat 2: Contemplative pause inside the dark space while reading the new context name
        portal.diveProgress = 1
        portal.sceneAlpha = 0
      } else {
        // Beat 3: Swap view and gently emerge onto the target block
        if (!portal.swapped) {
          portal.swapped = true
          portal.performSwap()
        }
        const emergeElapsed = Math.max(0, elapsed - swapAt)
        const v = Math.min(1, emergeElapsed / portal.emergeMs)
        const eOut = 1 - Math.pow(1 - v, 3)

        if (portal.direction === 'in') {
          cam.x = portal.endCam.x
          cam.y = portal.endCam.y
          cam.zoom = 0.66 * Math.pow(portal.endCam.zoom / 0.66, eOut)
          portal.sceneAlpha = Math.min(1, Math.max(0, (v - 0.12) / 0.68))
        } else {
          cam.x = portal.emergeOrigin.x + (portal.endCam.x - portal.emergeOrigin.x) * eOut
          cam.y = portal.emergeOrigin.y + (portal.endCam.y - portal.emergeOrigin.y) * eOut
          cam.zoom = 8.4 * Math.pow(portal.endCam.zoom / 8.4, eOut)
          portal.sceneAlpha = Math.min(1, Math.max(0, (v - 0.1) / 0.65))
        }

        if (elapsed >= totalMs) {
          cam.x = portal.endCam.x
          cam.y = portal.endCam.y
          cam.zoom = portal.endCam.zoom
          cam.targetX = portal.endCam.x
          cam.targetY = portal.endCam.y
          cam.targetZoom = portal.endCam.zoom
          store.finishPortalAnimation()
        }
      }
    } else {
      // Calmer, guided camera glide between blocks during presentation; snappy in edit/pan mode
      const lerp = store.isPresenting.value && !isPanning.value ? 0.075 : 0.16
      if (Math.abs(cam.targetX - cam.x) > 0.05) {
        cam.x += (cam.targetX - cam.x) * lerp
      } else if (cam.x !== cam.targetX) {
        cam.x = cam.targetX
      }

      if (Math.abs(cam.targetY - cam.y) > 0.05) {
        cam.y += (cam.targetY - cam.y) * lerp
      } else if (cam.y !== cam.targetY) {
        cam.y = cam.targetY
      }

      if (Math.abs(cam.targetZoom - cam.zoom) > 0.0005) {
        cam.zoom += (cam.targetZoom - cam.zoom) * lerp
      } else if (cam.zoom !== cam.targetZoom) {
        cam.zoom = cam.targetZoom
      }
    }

    // 2. Non-reactive runtime spring animations
    const hadSpringAnimations = runtimeNodeScales.size > 0 || runtimeEdgeProgress.size > 0
    for (const [id, s] of runtimeNodeScales) {
      if (Math.abs(1 - s) > 0.004) {
        runtimeNodeScales.set(id, s + (1 - s) * 0.2)
      } else {
        runtimeNodeScales.delete(id)
      }
    }

    for (const [id, p] of runtimeEdgeProgress) {
      if (p < 0.995) {
        runtimeEdgeProgress.set(id, Math.min(1, p + 0.09))
      } else {
        runtimeEdgeProgress.delete(id)
      }
    }

    const cameraMoved = cam.x !== prevCam.x || cam.y !== prevCam.y || cam.zoom !== prevCam.zoom
    const shouldRender =
      needsRender ||
      cameraMoved ||
      hadSpringAnimations ||
      portal !== null ||
      connectDraft.value !== null // the draft edge has an animated dash

    if (!shouldRender) {
      rafId = requestAnimationFrame(tick)
      return
    }
    needsRender = false

    const placementPreview =
      !store.isPresenting.value &&
      pointerInside.value &&
      (store.activeTool.value === 'idea' || store.activeTool.value === 'decision')
        ? {
            kind: store.activeTool.value,
            worldX: pointerWorld.value.x,
            worldY: pointerWorld.value.y,
          }
        : null

    cachedCtx.save()
    cachedCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
    renderCanvas(cachedCtx, {
      nodes: store.activeNodes.value,
      edges: store.activeEdges.value,
      camera: store.camera,
      width,
      height,
      time: now / 1000,
      selectedNodeId: store.selectedNodeId.value,
      selectedEdgeId: store.selectedEdgeId.value,
      hoveredNodeId: hoveredNodeId.value,
      hoveredEdgeId: hoveredEdgeId.value,
      hoveredPort: hoveredPort.value,
      editingNodeId: store.editingNodeId.value,
      isPresenting: store.isPresenting.value,
      presentationNodeId: store.presentationNodeId.value,
      portalLabels: portalLabels.value,
      placementPreview,
      connectPreview: connectDraft.value,
    })
    cachedCtx.restore()
  }

  rafId = requestAnimationFrame(tick)
}

function onVisibilityChange(): void {
  if (!document.hidden && !rafId) {
    invalidate()
    rafId = requestAnimationFrame(tick)
  }
}

watch(
  () => [
    store.activeNodes.value,
    store.activeEdges.value,
    store.selectedNodeId.value,
    store.selectedEdgeId.value,
    store.editingNodeId.value,
    store.isPresenting.value,
    store.presentationNodeId.value,
    store.activeTool.value,
    portalLabels.value,
    hoveredNodeId.value,
    hoveredEdgeId.value,
    hoveredPort.value,
    pointerInside.value,
    // The placement ghost follows the pointer only while a placement tool is active.
    store.activeTool.value === 'select' ? null : pointerWorld.value,
  ],
  invalidate,
  { deep: true }
)

onMounted(() => {
  resizeCanvas()
  // Text metrics change once web fonts finish loading.
  document.fonts?.ready.then(invalidate).catch(() => {})
  store.fitView(width, height)
  window.addEventListener('resize', resizeCanvas)
  window.addEventListener('keydown', onKeyDown)
  document.addEventListener('visibilitychange', onVisibilityChange)
  rafId = requestAnimationFrame(tick)
})

onUnmounted(() => {
  cancelAnimationFrame(rafId)
  window.removeEventListener('resize', resizeCanvas)
  window.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="canvas-stage">
    <canvas
      ref="canvasRef"
      class="graph-canvas"
      :style="{ cursor: canvasCursor }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @lostpointercapture="onPointerUp"
      @pointerleave="onPointerLeave"
      @dblclick="onDoubleClick"
      @wheel.prevent="onWheel"
    />

    <!-- Subtle empty state when view has no blocks yet -->
    <Transition name="fade">
      <div
        v-if="
          store.activeNodes.value.length === 0 &&
          !store.isPresenting.value &&
          store.activeTool.value === 'select'
        "
        class="empty-canvas-hint"
      >
        Click <strong>Idea</strong> (<kbd>R</kbd>) or <strong>Decision</strong> (<kbd>D</kbd>)
        above, then click on the canvas to start
      </div>
    </Transition>

    <!-- Subtle bottom-right zoom / fit button -->
    <button
      v-if="!store.isPresenting.value && store.activeNodes.value.length > 0"
      type="button"
      class="zoom-pill"
      title="Center and fit view (0)"
      @click="store.fitView()"
    >
      {{ zoomPercent }}%
    </button>

    <textarea
      v-if="editingNode && !store.isPresenting.value"
      ref="editorRef"
      v-model="editingText"
      class="inline-editor"
      :style="editorStyle"
      @input="onEditorInput"
      @blur="commitEditing"
      @keydown="onEditorKeyDown"
    />

    <div
      v-if="editingNode && !store.isPresenting.value && isTitleLong"
      class="long-text-hint"
      :style="editorHintStyle"
    >
      Tip: use <strong>Notes</strong> below for longer explanations
    </div>
  </div>
</template>

<style scoped>
.canvas-stage {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}

.graph-canvas {
  display: block;
  width: 100vw;
  height: 100vh;
  touch-action: none;
  user-select: none;
}

.empty-canvas-hint {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  pointer-events: none;
  user-select: none;
  font-size: 13.5px;
  color: rgba(148, 163, 184, 0.55);
  text-align: center;
  max-width: 420px;
  line-height: 1.6;
}

.empty-canvas-hint strong {
  color: rgba(226, 232, 240, 0.78);
  font-weight: 600;
}

.empty-canvas-hint kbd {
  font-family: inherit;
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(30, 41, 59, 0.6);
  border: 1px solid rgba(148, 163, 184, 0.2);
  color: rgba(203, 213, 225, 0.8);
}

.zoom-pill {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 20;
  height: 30px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(15, 23, 42, 0.72);
  backdrop-filter: blur(12px);
  color: #94a3b8;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.14s ease;
}

.zoom-pill:hover {
  color: #f8fafc;
  border-color: rgba(56, 189, 248, 0.45);
}

.inline-editor {
  position: fixed;
  transform: translate(-50%, -50%);
  z-index: 20;
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  color: #f8fafc;
  font-family: inherit;
  font-weight: 500;
  text-align: center;
  line-height: 1.35;
  overflow-y: auto;
  scrollbar-width: none;
  padding: 4px;
}

.inline-editor::-webkit-scrollbar {
  display: none;
}

.long-text-hint {
  position: fixed;
  transform: translateX(-50%);
  z-index: 22;
  padding: 4px 9px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.88);
  border: 1px solid rgba(167, 139, 250, 0.35);
  color: #c4b5fd;
  font-size: 11px;
  pointer-events: none;
  white-space: nowrap;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
