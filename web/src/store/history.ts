/**
 * Undo/redo.
 *
 * There is one linear timeline per project. Each step stores the nodes/edges of the view that was
 * touched plus the project's presentations (which are project-wide). Because the timeline is
 * linear, restoring a step's presentations can never discard a later change that hasn't itself
 * been undone — which a per-view timeline could not guarantee.
 */
import type { FlowEdge, FlowNode, Presentation, Project, ProjectView } from '../types/project'
import { fitView } from './camera'
import { nowIso } from './ids'
import { pruneDanglingFrames } from './integrity'
import { scheduleSave } from './persistence'
import { animateViewEntrance } from './runtime'
import { activeProject, activeView, clearSelection } from './state'

const MAX_HISTORY = 100

interface Snapshot {
  /** View whose nodes/edges are captured; null for a project with no views. */
  viewId: string | null
  nodes: FlowNode[]
  edges: FlowEdge[]
  presentations: Presentation[]
}

interface Timeline {
  past: Snapshot[]
  future: Snapshot[]
}

const historyByProject = new Map<string, Timeline>()

function timelineFor(projectId: string): Timeline {
  let t = historyByProject.get(projectId)
  if (!t) {
    t = { past: [], future: [] }
    historyByProject.set(projectId, t)
  }
  return t
}

function clonePresentations(presentations: Presentation[]): Presentation[] {
  return presentations.map((p) => ({
    ...p,
    frames: p.frames.map((f) => ({ ...f, linkTo: f.linkTo ? { ...f.linkTo } : null })),
  }))
}

function takeSnapshot(project: Project, view: ProjectView | null): Snapshot {
  return {
    viewId: view?.id ?? null,
    nodes: view ? view.nodes.map((n) => ({ ...n })) : [],
    edges: view ? view.edges.map((e) => ({ ...e })) : [],
    presentations: clonePresentations(project.presentations),
  }
}

/**
 * Call immediately BEFORE a mutation. `view` defaults to the active view; pass the view being
 * changed when it differs.
 */
export function recordHistory(view?: ProjectView | null): void {
  const project = activeProject.value
  if (!project) return
  const target = view ?? activeView.value
  const t = timelineFor(project.id)
  t.past.push(takeSnapshot(project, target))
  if (t.past.length > MAX_HISTORY) t.past.shift()
  t.future = []
}

function step(direction: 'undo' | 'redo'): boolean {
  const project = activeProject.value
  if (!project) return false
  const t = timelineFor(project.id)
  const source = direction === 'undo' ? t.past : t.future
  const destination = direction === 'undo' ? t.future : t.past

  while (source.length > 0) {
    const snap = source.pop()!
    const view = snap.viewId ? (project.views.find((v) => v.id === snap.viewId) ?? null) : null
    // The view this step belongs to was deleted; it can no longer be restored.
    if (snap.viewId && !view) continue

    destination.push(takeSnapshot(project, view))

    const now = nowIso()
    if (view) {
      view.nodes = snap.nodes
      view.edges = snap.edges
      view.updatedAt = now
    }
    project.presentations = snap.presentations
    pruneDanglingFrames(project)
    project.updatedAt = now
    clearSelection()

    // Bring the changed view on screen so the user sees what was undone.
    if (view && project.activeViewId !== view.id) {
      project.activeViewId = view.id
      animateViewEntrance(view)
      fitView()
    }

    scheduleSave()
    return true
  }
  return false
}

export function undo(): boolean {
  return step('undo')
}

export function redo(): boolean {
  return step('redo')
}

export function forgetProjectHistory(projectId: string): void {
  historyByProject.delete(projectId)
}

export function forgetViewHistory(projectId: string, viewId: string): void {
  const t = historyByProject.get(projectId)
  if (!t) return
  t.past = t.past.filter((s) => s.viewId !== viewId)
  t.future = t.future.filter((s) => s.viewId !== viewId)
}
