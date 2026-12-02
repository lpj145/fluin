/** "Follow": while an agent edits the spec, the browser goes to what it is changing. */
import { ref, watch } from 'vue'
import { fitView, frameNodes } from './camera'
import type { ProjectEvent } from './events'
import { selectProject, selectView } from './projects'
import { activeProject, activeProjectId, editingNodeId, isPresenting, projects } from './state'

const FOLLOW_KEY = 'fluin:follow-agent'

function loadFollow(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) !== 'false'
  } catch {
    return true
  }
}

/** Per browser; on by default. */
export const followAgent = ref(loadFollow())

watch(followAgent, (on) => {
  try {
    localStorage.setItem(FOLLOW_KEY, String(on))
  } catch {
    // Not persisted; still works for this session.
  }
})

/** True while the user is typing somewhere (node notes, a rename field, ...). */
function isTypingInField(): boolean {
  if (typeof document === 'undefined') return false
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true
  return el instanceof HTMLInputElement && !['button', 'checkbox', 'radio'].includes(el.type)
}

/** Moves to the project/view/nodes an agent just changed, unless the user is busy. */
export function applyFollow(event: ProjectEvent): void {
  if (!followAgent.value || event.source !== 'mcp' || event.revision === null) return
  if (isPresenting.value || editingNodeId.value !== null || isTypingInField()) return
  if (!projects.value.some((p) => p.id === event.projectId)) return

  if (activeProjectId.value !== event.projectId) selectProject(event.projectId)
  const viewId = event.viewIds[0]
  if (viewId && activeProject.value?.activeViewId !== viewId) selectView(viewId)
  if (event.nodeIds.length > 0) frameNodes(event.nodeIds)
  else fitView()
}
