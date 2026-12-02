import type { FlowNode } from '../types/project'
import { activeNodes, camera } from './state'

/** Zoom level and vertical offset used when a presentation frames a single node. */
export const PRESENTATION_ZOOM = 1.38
export const PRESENTATION_Y_OFFSET = 46

export function resetCamera(): void {
  camera.targetX = 0
  camera.targetY = 0
  camera.targetZoom = 1
}

export function fitView(viewportW = window.innerWidth, viewportH = window.innerHeight): void {
  fitNodes(activeNodes.value, viewportW, viewportH)
}

/** Frames the given nodes of the active view (all of them when none match). */
export function frameNodes(
  nodeIds: string[],
  viewportW = window.innerWidth,
  viewportH = window.innerHeight
): void {
  const wanted = new Set(nodeIds)
  const nodes = activeNodes.value.filter((n) => wanted.has(n.id))
  fitNodes(nodes.length > 0 ? nodes : activeNodes.value, viewportW, viewportH)
}

function fitNodes(nodes: FlowNode[], viewportW: number, viewportH: number): void {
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

export function ensureNodeInViewport(node: FlowNode): void {
  const viewHalfW = window.innerWidth / 2 / camera.targetZoom - 160
  const viewHalfH = window.innerHeight / 2 / camera.targetZoom - 130
  if (Math.abs(node.x - camera.targetX) > Math.max(120, viewHalfW)) camera.targetX = node.x
  if (Math.abs(node.y - camera.targetY) > Math.max(100, viewHalfH)) camera.targetY = node.y
}

export function presentationCameraFor(node: FlowNode): { x: number; y: number; zoom: number } {
  return { x: node.x, y: node.y - PRESENTATION_Y_OFFSET, zoom: PRESENTATION_ZOOM }
}

export function focusCameraOnNode(node: FlowNode): void {
  const target = presentationCameraFor(node)
  camera.targetX = target.x
  camera.targetY = target.y
  camera.targetZoom = target.zoom
}
