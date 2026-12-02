/**
 * Presentation playback: stepping through frames, diving into linked sub-presentations and
 * emerging back out of them (with the "portal" camera animation when the view changes).
 */
import type { Presentation, PresentationLink } from '../types/project'
import { fitView, focusCameraOnNode, presentationCameraFor } from './camera'
import { animateViewEntrance, runtimePortal } from './runtime'
import {
  activePresentation,
  activePresentationId,
  activePresentations,
  activeProject,
  activeTool,
  activeViewId,
  activeNodes,
  camera,
  currentFrameIndex,
  currentPresentationNode,
  editingNodeId,
  isAutoPlaying,
  isHelpOpen,
  isPortalAnimating,
  isPresentationManagerOpen,
  isPresenting,
  openTopMenu,
  presentationNodeId,
  presentationReturnStack,
  autoplaySeconds,
} from './state'

/** Sub-presentation nesting limit, to keep accidental link cycles from running away. */
const MAX_DIVE_DEPTH = 8

/**
 * After returning onto a frame that links to a sub-presentation, the next "next" should continue
 * in the parent instead of diving into the same sub-presentation again.
 */
let skipAutoDiveForFrameId: string | null = null

function cancelPortalAnimation(): void {
  runtimePortal.current = null
  isPortalAnimating.value = false
}

function findPresentation(id: string): Presentation | null {
  return activePresentations.value.find((p) => p.id === id) ?? null
}

function focusPresentationFrame(
  pres: Presentation,
  index: number,
  options?: {
    animatePortal?: boolean
    direction?: 'in' | 'out'
    emergeFromNodeId?: string | null
  }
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

  // Interrupting a portal mid-flight: drop it and go straight to the new target.
  cancelPortalAnimation()

  if (!shouldPortal || !targetNode) {
    activePresentationId.value = pres.id
    currentFrameIndex.value = clamped
    if (isCrossView) {
      project.activeViewId = targetView.id
      animateViewEntrance(targetView)
    }
    if (targetNode) {
      presentationNodeId.value = targetNode.id
      focusCameraOnNode(targetNode)
    }
    return
  }

  const fromNode = currentPresentationNode.value
  const divePoint = fromNode ? { x: fromNode.x, y: fromNode.y } : { x: camera.x, y: camera.y }

  // When returning ('out'), emerge out of the caller node in the destination view if known
  const emergeOriginNode = options?.emergeFromNodeId
    ? (targetView.nodes.find((n) => n.id === options.emergeFromNodeId) ?? targetNode)
    : targetNode

  const endCam = presentationCameraFor(targetNode)

  isPortalAnimating.value = true
  runtimePortal.current = {
    direction,
    targetViewName: targetView.name,
    startTime: performance.now(),
    diveMs: direction === 'in' ? 1100 : 900,
    holdMs: direction === 'in' ? 550 : 500,
    emergeMs: direction === 'in' ? 900 : 950,
    swapped: false,
    startCam: { x: camera.x, y: camera.y, zoom: camera.zoom },
    divePoint,
    diveNodeId: direction === 'in' && fromNode ? fromNode.id : null,
    diveProgress: 0,
    sceneAlpha: 1,
    titleAlpha: 0,
    titleScale: 0.96,
    emergeOrigin: { x: emergeOriginNode.x, y: emergeOriginNode.y },
    endCam,
    performSwap: () => {
      activePresentationId.value = pres.id
      currentFrameIndex.value = clamped
      project.activeViewId = targetView.id
      presentationNodeId.value = targetNode.id
      if (direction === 'in') animateViewEntrance(targetView)
      camera.targetX = endCam.x
      camera.targetY = endCam.y
      camera.targetZoom = endCam.zoom
    },
  }
}

/** Called by the canvas loop when the portal animation finishes. */
export function finishPortalAnimation(): void {
  cancelPortalAnimation()
}

export function startPresentation(presentationId?: string, startFrameIndex = 0): void {
  const targetPres = presentationId
    ? findPresentation(presentationId)
    : (activePresentations.value.find((p) => p.frames.length > 0) ?? null)

  if (!targetPres || targetPres.frames.length === 0) {
    isPresentationManagerOpen.value = true
    return
  }

  cancelPortalAnimation()
  skipAutoDiveForFrameId = null
  isPresentationManagerOpen.value = false
  isHelpOpen.value = false
  openTopMenu.value = null
  activeTool.value = 'select'
  editingNodeId.value = null
  presentationReturnStack.value = []

  activePresentationId.value = targetPres.id
  isPresenting.value = true
  isAutoPlaying.value = true

  // Initial start focuses the first frame directly without pretending to dive from a prior block
  focusPresentationFrame(targetPres, startFrameIndex, { animatePortal: false })
}

export function stopPresentation(): void {
  cancelPortalAnimation()
  skipAutoDiveForFrameId = null
  isPresenting.value = false
  isAutoPlaying.value = false
  activePresentationId.value = null
  presentationNodeId.value = null
  presentationReturnStack.value = []
  fitView()
}

export function toggleAutoPlay(): void {
  if (!isPresenting.value) return
  isAutoPlaying.value = !isAutoPlaying.value
}

export function setAutoplaySeconds(seconds: number): void {
  autoplaySeconds.value = seconds
}

export function presentNext(): boolean {
  const pres = activePresentation.value
  if (!pres || pres.frames.length === 0) return false

  const currentFrame = pres.frames[currentFrameIndex.value]

  // 1. Current frame links to a sub-presentation (and we didn't just return onto it): dive in.
  if (currentFrame?.linkTo) {
    if (skipAutoDiveForFrameId === currentFrame.id) {
      skipAutoDiveForFrameId = null
    } else {
      const alreadyInStack = presentationReturnStack.value.some(
        (entry) => entry.presentationId === currentFrame.linkTo!.presentationId
      )
      if (!alreadyInStack && presentationReturnStack.value.length < MAX_DIVE_DEPTH) {
        if (jumpToPresentationLink(currentFrame.linkTo)) return true
      }
    }
  }

  // 2. Advance within the current presentation.
  if (currentFrameIndex.value < pres.frames.length - 1) {
    skipAutoDiveForFrameId = null
    focusPresentationFrame(pres, currentFrameIndex.value + 1, {
      animatePortal: true,
      direction: 'in',
    })
    return true
  }

  // 3. End of a sub-presentation: emerge back out to the parent's next frame.
  while (presentationReturnStack.value.length > 0) {
    const entry = presentationReturnStack.value.pop()!
    if (!entry.resumeFrameId) continue
    const parentPres = findPresentation(entry.presentationId)
    if (!parentPres || parentPres.frames.length === 0) continue
    const resumeIdx = parentPres.frames.findIndex((f) => f.id === entry.resumeFrameId)
    if (resumeIdx >= 0) {
      const callerFrame = parentPres.frames.find((f) => f.id === entry.callerFrameId)
      skipAutoDiveForFrameId = null
      focusPresentationFrame(parentPres, resumeIdx, {
        animatePortal: true,
        direction: 'out',
        emergeFromNodeId: callerFrame?.nodeId ?? null,
      })
      return true
    }
  }

  return false
}

export function presentPrev(): void {
  const pres = activePresentation.value
  if (!pres || pres.frames.length === 0) return

  skipAutoDiveForFrameId = null
  if (currentFrameIndex.value === 0 && presentationReturnStack.value.length > 0) {
    returnFromPresentationJump()
    return
  }

  focusPresentationFrame(pres, Math.max(0, currentFrameIndex.value - 1), {
    animatePortal: true,
    direction: 'out',
  })
}

export function presentGoToNode(nodeId: string): void {
  const pres = activePresentation.value
  if (!pres) return
  skipAutoDiveForFrameId = null
  const idx = pres.frames.findIndex((f) => f.nodeId === nodeId && f.viewId === activeViewId.value)
  if (idx >= 0) {
    focusPresentationFrame(pres, idx)
    return
  }
  const node = activeNodes.value.find((n) => n.id === nodeId)
  if (node) {
    presentationNodeId.value = node.id
    focusCameraOnNode(node)
  }
}

export function jumpToPresentationLink(link: PresentationLink): boolean {
  const fromPres = activePresentation.value
  const targetPres = findPresentation(link.presentationId)
  if (!targetPres || targetPres.frames.length === 0) return false

  const targetIdx = targetPres.frames.findIndex((f) => f.id === link.frameId)
  if (targetIdx === -1) return false

  skipAutoDiveForFrameId = null
  if (fromPres) {
    const fromFrame = fromPres.frames[currentFrameIndex.value]
    const nextFrame = fromPres.frames[currentFrameIndex.value + 1] ?? null
    if (fromFrame) {
      presentationReturnStack.value.push({
        presentationId: fromPres.id,
        presentationName: fromPres.name,
        callerFrameId: fromFrame.id,
        callerFrameNumber: currentFrameIndex.value + 1,
        resumeFrameId: nextFrame?.id ?? null,
      })
    }
  }

  focusPresentationFrame(targetPres, targetIdx, { animatePortal: true, direction: 'in' })
  return true
}

export function returnFromPresentationJump(): void {
  const entry = presentationReturnStack.value.pop()
  if (!entry) return
  const targetPres = findPresentation(entry.presentationId)
  if (!targetPres || targetPres.frames.length === 0) return
  const idx = targetPres.frames.findIndex((f) => f.id === entry.callerFrameId)
  const callerFrame = idx >= 0 ? targetPres.frames[idx] : null
  skipAutoDiveForFrameId = entry.callerFrameId
  focusPresentationFrame(targetPres, idx >= 0 ? idx : 0, {
    animatePortal: true,
    direction: 'out',
    emergeFromNodeId: callerFrame?.nodeId ?? null,
  })
}
