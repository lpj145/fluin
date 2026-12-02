/**
 * Public entry point of the app state. The implementation lives in `src/store/*`:
 *
 * - state.ts         reactive refs and derived values (single source of truth)
 * - persistence.ts   localStorage, migrations, demo seeding, file export/import
 * - history.ts       undo/redo (one linear timeline per project)
 * - projects.ts      projects and views
 * - graph.ts         nodes, edges and keyboard navigation
 * - presentations.ts presentation editing
 * - player.ts        presentation playback
 * - camera.ts        camera targets
 * - sync.ts          optional sync with the backend (/api); localStorage stays the working copy
 * - events.ts        live change stream from the backend (/api/events)
 * - follow.ts        "Follow": go to what an agent is editing
 * - runtime.ts       non-reactive per-frame animation state
 */
import * as camera from '../store/camera'
import { followAgent } from '../store/follow'
import * as graph from '../store/graph'
import * as history from '../store/history'
import { flushSave, loadState, seedDemoProjectIfNeeded, storageError } from '../store/persistence'
import * as player from '../store/player'
import * as presentations from '../store/presentations'
import * as projects from '../store/projects'
import * as state from '../store/state'
import * as sync from '../store/sync'

export { computeNodeDimensions } from '../engine/nodeLayout'
export { computePresentationOrder } from '../store/presentationOrder'
export {
  runtimeEdgeProgress,
  runtimeNodeScales,
  runtimePortal,
  type RuntimePortalAnimation,
} from '../store/runtime'
export type { PlacementTool, PresentationReturnEntry } from '../store/state'

loadState()
seedDemoProjectIfNeeded()

if (typeof window !== 'undefined') {
  // Don't lose the last <250ms of edits when the tab is closed or hidden.
  window.addEventListener('pagehide', flushSave)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave()
  })
  // Unit tests drive sync explicitly with a fake server.
  if (import.meta.env.MODE !== 'test') sync.startSync()
}

const storeApi = {
  // State
  projects: state.projects,
  activeProjectId: state.activeProjectId,
  activeProject: state.activeProject,
  activeViews: state.activeViews,
  activePresentations: state.activePresentations,
  activeView: state.activeView,
  activeViewId: state.activeViewId,
  activeNodes: state.activeNodes,
  activeEdges: state.activeEdges,
  activeTool: state.activeTool,
  selectedNodeId: state.selectedNodeId,
  selectedEdgeId: state.selectedEdgeId,
  selectedNode: state.selectedNode,
  selectedEdge: state.selectedEdge,
  editingNodeId: state.editingNodeId,
  isHelpOpen: state.isHelpOpen,
  isPresentationManagerOpen: state.isPresentationManagerOpen,
  openTopMenu: state.openTopMenu,
  isPresenting: state.isPresenting,
  activePresentationId: state.activePresentationId,
  activePresentation: state.activePresentation,
  currentFrameIndex: state.currentFrameIndex,
  currentPresentationFrame: state.currentPresentationFrame,
  currentPresentationNode: state.currentPresentationNode,
  isAutoPlaying: state.isAutoPlaying,
  autoplaySeconds: state.autoplaySeconds,
  isPortalAnimating: state.isPortalAnimating,
  presentationNodeId: state.presentationNodeId,
  presentationReturnStack: state.presentationReturnStack,
  camera: state.camera,
  storageError,
  syncStatus: sync.syncStatus,
  syncMessage: sync.syncMessage,
  syncNow: sync.syncNow,
  dismissSyncMessage: sync.dismissSyncMessage,
  followAgent,

  // Editor tools
  setActiveTool(tool: state.PlacementTool): void {
    state.activeTool.value = state.activeTool.value === tool ? 'select' : tool
  },

  // History
  recordHistory: history.recordHistory,
  undo: history.undo,
  redo: history.redo,

  // Projects & views
  createProject: projects.createProject,
  selectProject: projects.selectProject,
  renameProject: projects.renameProject,
  removeProject: projects.removeProject,
  exportActiveProject: projects.exportActiveProject,
  importProjects: projects.importProjects,
  createView: projects.createView,
  selectView: projects.selectView,
  renameView: projects.renameView,
  duplicateView: projects.duplicateView,
  removeView: projects.removeView,

  // Presentations
  resolveFrameInfo: presentations.resolveFrameInfo,
  resolvePresentationLink: presentations.resolvePresentationLink,
  createPresentation: presentations.createPresentation,
  renamePresentation: presentations.renamePresentation,
  removePresentation: presentations.removePresentation,
  addFrameToPresentation: presentations.addFrameToPresentation,
  addAllViewNodesToPresentation: presentations.addAllViewNodesToPresentation,
  removeFrameFromPresentation: presentations.removeFrameFromPresentation,
  movePresentationFrame: presentations.movePresentationFrame,
  setFramePresentationLink: presentations.setFramePresentationLink,

  // Graph
  addNode: graph.addNode,
  toggleNodeKind: graph.toggleNodeKind,
  addEdge: graph.addEdge,
  branchNodeInDirection: graph.branchNodeInDirection,
  navigateInDirection: graph.navigateInDirection,
  toggleEdgeBranch: graph.toggleEdgeBranch,
  toggleEdgeBidirectional: graph.toggleEdgeBidirectional,
  updateNodeText: graph.updateNodeText,
  previewNodeDimensions: graph.previewNodeDimensions,
  restoreNodeDimensions: graph.restoreNodeDimensions,
  updateNodeNotes: graph.updateNodeNotes,
  setNodeStatus: graph.setNodeStatus,
  moveNode: graph.moveNode,
  markNodeMoved: graph.markNodeMoved,
  deleteNode: graph.deleteNode,
  deleteEdge: graph.deleteEdge,

  // Playback
  startPresentation: player.startPresentation,
  stopPresentation: player.stopPresentation,
  toggleAutoPlay: player.toggleAutoPlay,
  setAutoplaySeconds: player.setAutoplaySeconds,
  presentNext: player.presentNext,
  presentPrev: player.presentPrev,
  presentGoToNode: player.presentGoToNode,
  jumpToPresentationLink: player.jumpToPresentationLink,
  returnFromPresentationJump: player.returnFromPresentationJump,
  finishPortalAnimation: player.finishPortalAnimation,

  // Camera
  resetCamera: camera.resetCamera,
  fitView: camera.fitView,
}

export function useProjectsStore() {
  return storeApi
}
