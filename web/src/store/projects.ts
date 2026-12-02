import type { FlowEdge, FlowNode, Project, ProjectView } from '../types/project'
import { fitView, resetCamera } from './camera'
import { forgetProjectHistory, forgetViewHistory } from './history'
import { createId, nowIso } from './ids'
import { cleanupDanglingFrameLinks } from './integrity'
import {
  createEmptyProject,
  makeView,
  parseProjectsFile,
  scheduleSave,
  serializeProject,
} from './persistence'
import { animateViewEntrance } from './runtime'
import {
  activeProject,
  activeProjectId,
  activeTool,
  activeView,
  clearSelection,
  isPresentationManagerOpen,
  isPresenting,
  projects,
} from './state'

// --- Projects ---

export function createProject(rawName: string): Project {
  const name = rawName.trim() || `Project ${projects.value.length + 1}`
  const project = createEmptyProject(name)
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

export function selectProject(id: string): void {
  if (!projects.value.some((p) => p.id === id)) return
  activeProjectId.value = id
  activeTool.value = 'select'
  isPresenting.value = false
  isPresentationManagerOpen.value = false
  clearSelection()
  animateViewEntrance(activeView.value)
  fitView()
  scheduleSave()
}

export function renameProject(id: string, rawName: string): void {
  const project = projects.value.find((p) => p.id === id)
  if (!project) return
  const trimmed = rawName.trim()
  if (!trimmed) return
  project.name = trimmed
  project.updatedAt = nowIso()
  scheduleSave()
}

export function removeProject(id: string): void {
  const idx = projects.value.findIndex((p) => p.id === id)
  if (idx === -1) return
  forgetProjectHistory(id)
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

/** Returns the active view, creating a project and/or view when none exists yet. */
export function ensureActiveView(): ProjectView {
  const project = activeProject.value ?? createProject('My Project')
  let view = project.views.find((v) => v.id === project.activeViewId) ?? project.views[0]
  if (!view) {
    view = makeView('Overview')
    project.views.push(view)
    project.activeViewId = view.id
  }
  return view
}

// --- Export / import ---

export function exportActiveProject(): string | null {
  const project = activeProject.value
  return project ? serializeProject(project) : null
}

/**
 * Adds the projects found in an exported file and selects the first one. Projects whose id
 * already exists get a fresh id, so importing never overwrites existing work.
 * Throws with a readable message when the file is not usable.
 */
export function importProjects(json: string): Project[] {
  const imported = parseProjectsFile(json)
  const existingIds = new Set(projects.value.map((p) => p.id))
  for (const project of imported) {
    if (existingIds.has(project.id)) project.id = createId('proj')
    existingIds.add(project.id)
  }
  projects.value.unshift(...imported)
  selectProject(imported[0]!.id)
  return imported
}

// --- Views ---

export function createView(rawName: string): ProjectView {
  const project = activeProject.value ?? createProject('My Project')
  const name = rawName.trim() || `View ${project.views.length + 1}`
  const view = makeView(name)
  project.views.push(view)
  project.activeViewId = view.id
  project.updatedAt = nowIso()
  activeTool.value = 'select'
  clearSelection()
  resetCamera()
  scheduleSave()
  return view
}

export function selectView(viewId: string): void {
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

export function renameView(viewId: string, rawName: string): void {
  const project = activeProject.value
  if (!project) return
  const view = project.views.find((v) => v.id === viewId)
  if (!view) return
  const trimmed = rawName.trim()
  if (!trimmed) return
  view.name = trimmed
  view.updatedAt = nowIso()
  project.updatedAt = view.updatedAt
  scheduleSave()
}

export function duplicateView(viewId: string): ProjectView | null {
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
    clonedEdges.push({ ...e, id: createId('edge'), source: nextSource, target: nextTarget })
  }

  const copy = makeView(`${source.name} (copy)`, clonedNodes, clonedEdges)
  animateViewEntrance(copy)

  const sourceIdx = project.views.findIndex((v) => v.id === viewId)
  project.views.splice(sourceIdx + 1, 0, copy)
  project.activeViewId = copy.id
  project.updatedAt = nowIso()
  activeTool.value = 'select'
  clearSelection()
  fitView()
  scheduleSave()
  return copy
}

export function removeView(viewId: string): void {
  const project = activeProject.value
  if (!project) return
  const idx = project.views.findIndex((v) => v.id === viewId)
  if (idx === -1) return
  forgetViewHistory(project.id, viewId)
  project.views.splice(idx, 1)

  for (const pres of project.presentations) {
    pres.frames = pres.frames.filter((f) => f.viewId !== viewId)
  }
  cleanupDanglingFrameLinks(project)

  if (project.activeViewId === viewId) {
    project.activeViewId = project.views[Math.max(0, idx - 1)]?.id ?? project.views[0]?.id ?? null
    activeTool.value = 'select'
    clearSelection()
    animateViewEntrance(activeView.value)
    fitView()
  }
  project.updatedAt = nowIso()
  scheduleSave()
}
