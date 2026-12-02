import type { Project } from '../types/project'

/** Clears `linkTo` jumps whose target frame no longer exists. */
export function cleanupDanglingFrameLinks(project: Project): void {
  const validFrameIds = new Set<string>()
  for (const p of project.presentations) {
    for (const f of p.frames) validFrameIds.add(f.id)
  }
  for (const p of project.presentations) {
    for (const f of p.frames) {
      if (f.linkTo && !validFrameIds.has(f.linkTo.frameId)) {
        f.linkTo = null
      }
    }
  }
}

/**
 * Removes presentation frames that point at a view or node that no longer exists, then clears
 * links to the removed frames. Used after restoring history snapshots, which may predate a
 * structural change (such as deleting a view) that is not itself part of the undo timeline.
 */
export function pruneDanglingFrames(project: Project): void {
  const nodeIdsByView = new Map<string, Set<string>>()
  for (const v of project.views) nodeIdsByView.set(v.id, new Set(v.nodes.map((n) => n.id)))

  for (const pres of project.presentations) {
    const kept = pres.frames.filter((f) => nodeIdsByView.get(f.viewId)?.has(f.nodeId) ?? false)
    if (kept.length !== pres.frames.length) pres.frames = kept
  }
  cleanupDanglingFrameLinks(project)
}
