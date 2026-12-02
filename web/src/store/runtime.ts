/**
 * Non-reactive runtime animation state.
 *
 * These live outside Vue reactivity on purpose: they are read and written every frame by the
 * canvas loop, and proxying them would cost far more than the animations themselves.
 */
import type { ProjectView } from '../types/project'

export interface RuntimePortalAnimation {
  direction: 'in' | 'out'
  targetViewName: string
  startTime: number
  diveMs: number
  holdMs: number
  emergeMs: number
  swapped: boolean
  startCam: { x: number; y: number; zoom: number }
  divePoint: { x: number; y: number }
  diveNodeId: string | null
  diveProgress: number
  sceneAlpha: number
  titleAlpha: number
  titleScale: number
  emergeOrigin: { x: number; y: number }
  endCam: { x: number; y: number; zoom: number }
  performSwap: () => void
}

export const runtimeNodeScales = new Map<string, number>()
export const runtimeEdgeProgress = new Map<string, number>()
export const runtimePortal: { current: RuntimePortalAnimation | null } = { current: null }

export function animateViewEntrance(view: ProjectView | null): void {
  if (!view) return
  for (const n of view.nodes) runtimeNodeScales.set(n.id, 0.74)
  for (const e of view.edges) runtimeEdgeProgress.set(e.id, 0.25)
}
