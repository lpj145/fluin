/** Node and edge editing for the active view, plus keyboard navigation between nodes. */
import { computeNodeDimensions } from '../engine/nodeLayout'
import type { FlowEdge, FlowNode, NodeKind, NodeStatus, PortSide } from '../types/project'
import { ensureNodeInViewport } from './camera'
import { recordHistory } from './history'
import { createId, nowIso } from './ids'
import { cleanupDanglingFrameLinks } from './integrity'
import { scheduleSave } from './persistence'
import { ensureActiveView } from './projects'
import { runtimeEdgeProgress, runtimeNodeScales } from './runtime'
import {
  activeProject,
  activeView,
  camera,
  editingNodeId,
  selectedEdgeId,
  selectedNodeId,
} from './state'

const DEFAULT_TEXT: Record<NodeKind, string> = { idea: 'New idea', decision: 'Decision?' }
/** Placeholder texts (including older Portuguese ones) that are swapped when the kind changes. */
const PLACEHOLDERS: Record<NodeKind, string[]> = {
  idea: ['New idea', 'Nova ideia'],
  decision: ['Decision?', 'Decisão?'],
}

function findActiveNode(nodeId: string): FlowNode | null {
  return activeView.value?.nodes.find((n) => n.id === nodeId) ?? null
}

function touchActiveView(): void {
  const view = activeView.value
  if (view) view.updatedAt = nowIso()
}

function applyDimensions(node: FlowNode): void {
  const dims = computeNodeDimensions(node.kind, node.text)
  node.width = dims.width
  node.height = dims.height
}

export function addNode(kind: NodeKind, x: number, y: number, skipHistory = false): FlowNode {
  const view = ensureActiveView()
  if (!skipHistory) recordHistory(view)

  const text = DEFAULT_TEXT[kind]
  const dims = computeNodeDimensions(kind, text)
  const node: FlowNode = {
    id: createId('node'),
    kind,
    text,
    notes: '',
    x,
    y,
    width: dims.width,
    height: dims.height,
  }

  runtimeNodeScales.set(node.id, 0.14)
  view.nodes.push(node)
  view.updatedAt = nowIso()
  selectedNodeId.value = node.id
  selectedEdgeId.value = null
  if (!skipHistory) scheduleSave()
  return node
}

export function toggleNodeKind(nodeId: string): void {
  const view = activeView.value
  const node = findActiveNode(nodeId)
  if (!view || !node) return

  recordHistory(view)

  const nextKind: NodeKind = node.kind === 'idea' ? 'decision' : 'idea'
  if (PLACEHOLDERS[node.kind].includes(node.text)) node.text = DEFAULT_TEXT[nextKind]
  node.kind = nextKind
  applyDimensions(node)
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

  touchActiveView()
  scheduleSave()
}

export function addEdge(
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

  // If the opposite edge (target -> source) already exists, upgrade it to bidirectional (↔)
  const reverse = view.edges.find((e) => e.source === targetId && e.target === sourceId)
  if (reverse && !reverse.branch) {
    if (!reverse.bidirectional) {
      if (!skipHistory) recordHistory(view)
      reverse.bidirectional = true
      view.updatedAt = nowIso()
      if (!skipHistory) scheduleSave()
    }
    selectedEdgeId.value = reverse.id
    selectedNodeId.value = null
    return reverse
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
  view.updatedAt = nowIso()
  selectedEdgeId.value = edge.id
  selectedNodeId.value = null
  if (!skipHistory) scheduleSave()
  return edge
}

/** Creates a node next to `sourceId` in `direction`, connects it, and starts editing it. */
export function branchNodeInDirection(
  sourceId: string,
  direction: PortSide,
  kind: NodeKind = 'idea'
): FlowNode | null {
  const view = activeView.value
  const source = findActiveNode(sourceId)
  if (!view || !source) return null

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

  // Nudge sideways to avoid landing on top of an existing node.
  let guard = 0
  while (guard < 8 && view.nodes.some((n) => Math.abs(n.x - x) < 70 && Math.abs(n.y - y) < 55)) {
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

/** Moves the selection to the best node in `direction`, preferring connected neighbours. */
export function navigateInDirection(direction: PortSide): FlowNode | null {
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

export function toggleEdgeBranch(edgeId: string): void {
  const view = activeView.value
  const edge = view?.edges.find((e) => e.id === edgeId)
  if (!view || !edge || !edge.branch) return
  recordHistory(view)
  edge.branch = edge.branch === 'yes' ? 'no' : 'yes'
  view.updatedAt = nowIso()
  scheduleSave()
}

export function toggleEdgeBidirectional(edgeId: string): void {
  const view = activeView.value
  const edge = view?.edges.find((e) => e.id === edgeId)
  if (!view || !edge) return
  recordHistory(view)
  edge.bidirectional = !edge.bidirectional
  view.updatedAt = nowIso()
  scheduleSave()
}

export function updateNodeText(nodeId: string, text: string): void {
  const view = activeView.value
  const node = findActiveNode(nodeId)
  if (!view || !node) return
  if (node.text === text) {
    applyDimensions(node)
    return
  }
  recordHistory(view)
  node.text = text
  clearImplemented(node)
  applyDimensions(node)
  view.updatedAt = nowIso()
  scheduleSave()
}

/** A requirement that changed after being implemented has to be implemented again. */
function clearImplemented(node: FlowNode): void {
  if (node.status === 'implemented') delete node.status
}

/** Sets the spec status of a node; `null` means decided (no status). */
export function setNodeStatus(nodeId: string, status: NodeStatus | null): void {
  const view = activeView.value
  const node = findActiveNode(nodeId)
  if (!view || !node || (node.status ?? null) === status) return
  recordHistory(view)
  if (status) node.status = status
  else delete node.status
  view.updatedAt = nowIso()
  scheduleSave()
}

/**
 * Live preview while the inline editor is open: resizes the node for `draftText` without
 * committing the text or touching history. Call `restoreNodeDimensions` to revert.
 */
export function previewNodeDimensions(nodeId: string, draftText: string): void {
  const node = findActiveNode(nodeId)
  if (!node) return
  const dims = computeNodeDimensions(node.kind, draftText)
  node.width = dims.width
  node.height = dims.height
}

export function restoreNodeDimensions(nodeId: string, width: number, height: number): void {
  const node = findActiveNode(nodeId)
  if (!node) return
  node.width = width
  node.height = height
}

export function updateNodeNotes(nodeId: string, notes: string, pushHistory = false): void {
  const view = activeView.value
  const node = findActiveNode(nodeId)
  if (!view || !node || (node.notes ?? '') === notes) return
  if (pushHistory) recordHistory(view)
  node.notes = notes
  clearImplemented(node)
  view.updatedAt = nowIso()
  scheduleSave()
}

/** Moves a node during a drag. Call `recordHistory()` once before the first move. */
export function moveNode(nodeId: string, x: number, y: number): void {
  const node = findActiveNode(nodeId)
  if (!node) return
  node.x = x
  node.y = y
}

export function markNodeMoved(): void {
  touchActiveView()
  scheduleSave()
}

export function deleteNode(nodeId: string): void {
  const view = activeView.value
  const project = activeProject.value
  if (!view) return
  recordHistory(view)
  view.nodes = view.nodes.filter((n) => n.id !== nodeId)
  view.edges = view.edges.filter((e) => e.source !== nodeId && e.target !== nodeId)
  view.updatedAt = nowIso()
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

export function deleteEdge(edgeId: string): void {
  const view = activeView.value
  if (!view) return
  recordHistory(view)
  view.edges = view.edges.filter((e) => e.id !== edgeId)
  view.updatedAt = nowIso()
  if (selectedEdgeId.value === edgeId) selectedEdgeId.value = null
  scheduleSave()
}
