/** Presentation editing. Every mutation is an undoable step (see history.ts). */
import type { NodeKind, Presentation, PresentationFrame, PresentationLink } from '../types/project'
import { recordHistory } from './history'
import { createId, nowIso } from './ids'
import { cleanupDanglingFrameLinks } from './integrity'
import { scheduleSave } from './persistence'
import { stopPresentation } from './player'
import { computePresentationOrder } from './presentationOrder'
import { createProject } from './projects'
import { activePresentationId, activePresentations, activeProject, activeViews } from './state'

function findPresentation(presentationId: string): Presentation | null {
  return activePresentations.value.find((p) => p.id === presentationId) ?? null
}

function touch(pres: Presentation): void {
  pres.updatedAt = nowIso()
  scheduleSave()
}

// --- Queries ---

export function resolveFrameInfo(frame: PresentationFrame): {
  viewName: string
  nodeText: string
  nodeKind: NodeKind
  missing: boolean
} {
  const view = activeViews.value.find((v) => v.id === frame.viewId)
  const node = view?.nodes.find((n) => n.id === frame.nodeId)
  if (!view || !node) {
    return {
      viewName: view?.name ?? 'Removed view',
      nodeText: 'Removed node',
      nodeKind: 'idea',
      missing: true,
    }
  }
  return {
    viewName: view.name,
    nodeText: node.text || 'Untitled',
    nodeKind: node.kind,
    missing: false,
  }
}

export function resolvePresentationLink(link: PresentationLink | null | undefined): {
  presentation: Presentation
  frameId: string
  frameIndex: number
  frameLabel: string
} | null {
  if (!link) return null
  const pres = findPresentation(link.presentationId)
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

// --- Mutations ---

export function createPresentation(rawName: string): Presentation {
  const project = activeProject.value ?? createProject('My Project')
  const name = rawName.trim() || `Presentation ${project.presentations.length + 1}`
  const now = nowIso()
  const pres: Presentation = {
    id: createId('pres'),
    name,
    createdAt: now,
    updatedAt: now,
    frames: [],
  }
  recordHistory()
  project.presentations.push(pres)
  project.updatedAt = now
  scheduleSave()
  return pres
}

export function renamePresentation(presentationId: string, name: string): void {
  const pres = findPresentation(presentationId)
  const trimmed = name.trim()
  if (!pres || !trimmed || trimmed === pres.name) return
  recordHistory()
  pres.name = trimmed
  touch(pres)
}

export function removePresentation(presentationId: string): void {
  const project = activeProject.value
  if (!project || !findPresentation(presentationId)) return
  recordHistory()
  project.presentations = project.presentations.filter((p) => p.id !== presentationId)
  cleanupDanglingFrameLinks(project)
  if (activePresentationId.value === presentationId) stopPresentation()
  project.updatedAt = nowIso()
  scheduleSave()
}

export function addFrameToPresentation(
  presentationId: string,
  viewId: string,
  nodeId: string
): PresentationFrame | null {
  const pres = findPresentation(presentationId)
  if (!pres) return null
  recordHistory()
  const frame: PresentationFrame = { id: createId('frame'), viewId, nodeId, linkTo: null }
  pres.frames.push(frame)
  touch(pres)
  return frame
}

/** Appends every node of a view in suggested reading order. Returns how many were added. */
export function addAllViewNodesToPresentation(presentationId: string, viewId: string): number {
  const pres = findPresentation(presentationId)
  const view = activeViews.value.find((v) => v.id === viewId)
  if (!pres || !view || view.nodes.length === 0) return 0

  recordHistory()
  const ordered = computePresentationOrder(view.nodes, view.edges)
  for (const node of ordered) {
    pres.frames.push({ id: createId('frame'), viewId: view.id, nodeId: node.id, linkTo: null })
  }
  touch(pres)
  return ordered.length
}

export function removeFrameFromPresentation(presentationId: string, frameId: string): void {
  const project = activeProject.value
  const pres = findPresentation(presentationId)
  if (!project || !pres || !pres.frames.some((f) => f.id === frameId)) return
  recordHistory()
  pres.frames = pres.frames.filter((f) => f.id !== frameId)
  cleanupDanglingFrameLinks(project)
  touch(pres)
}

export function movePresentationFrame(
  presentationId: string,
  fromIndex: number,
  toIndex: number
): void {
  const pres = findPresentation(presentationId)
  if (!pres) return
  if (fromIndex < 0 || fromIndex >= pres.frames.length) return
  if (toIndex < 0 || toIndex >= pres.frames.length || fromIndex === toIndex) return
  recordHistory()
  const [moved] = pres.frames.splice(fromIndex, 1)
  pres.frames.splice(toIndex, 0, moved!)
  touch(pres)
}

export function setFramePresentationLink(
  presentationId: string,
  frameId: string,
  linkTo: PresentationLink | null
): void {
  const pres = findPresentation(presentationId)
  const frame = pres?.frames.find((f) => f.id === frameId)
  if (!pres || !frame) return
  const same =
    (frame.linkTo ?? null) === null
      ? linkTo === null
      : linkTo !== null &&
        frame.linkTo!.presentationId === linkTo.presentationId &&
        frame.linkTo!.frameId === linkTo.frameId
  if (same) return
  recordHistory()
  frame.linkTo = linkTo
  touch(pres)
}
