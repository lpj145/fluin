import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FlowEdge, FlowNode } from '../types/project'

const STORAGE_KEY = 'fluin:projects:v3'
const SEED_FLAG = 'fluin:seed:aaron-membership:v3'
const AARON_PROJECT_ID = 'proj-aaron-membership'

type Store = ReturnType<(typeof import('./useProjectsStore'))['useProjectsStore']>

/** Loads a brand-new store singleton (module state is reset between calls). */
async function freshStore(options: { seed?: boolean; stored?: unknown } = {}): Promise<Store> {
  vi.resetModules()
  localStorage.clear()
  if (!options.seed) localStorage.setItem(SEED_FLAG, '1')
  if (options.stored !== undefined) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options.stored))
  }
  const mod = await import('./useProjectsStore')
  return mod.useProjectsStore()
}

function node(id: string, x: number, y: number): FlowNode {
  return { id, kind: 'idea', text: id, notes: '', x, y, width: 180, height: 74 }
}

function edge(id: string, source: string, target: string, branch?: 'yes' | 'no'): FlowEdge {
  return { id, source, target, branch }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('computePresentationOrder', () => {
  it('walks breadth-first from roots, yes-branches first, then appends unreachable nodes', async () => {
    vi.resetModules()
    const { computePresentationOrder } = await import('./useProjectsStore')
    const nodes = [
      node('root', 0, 0),
      node('no', 300, 200),
      node('yes', 300, -200),
      node('leaf', 600, 0),
      node('cycle-a', 0, 900),
      node('cycle-b', 300, 900),
    ]
    const edges = [
      edge('e1', 'root', 'no', 'no'),
      edge('e2', 'root', 'yes', 'yes'),
      edge('e3', 'yes', 'leaf'),
      edge('e4', 'cycle-a', 'cycle-b'),
      edge('e5', 'cycle-b', 'cycle-a'),
    ]
    const order = computePresentationOrder(nodes, edges).map((n) => n.id)
    expect(order).toEqual(['root', 'yes', 'no', 'leaf', 'cycle-a', 'cycle-b'])
  })
})

describe('undo / redo', () => {
  it('undoes and redoes node creation', async () => {
    const store = await freshStore()
    const n = store.addNode('idea', 10, 20)
    expect(store.activeNodes.value).toHaveLength(1)

    expect(store.undo()).toBe(true)
    expect(store.activeNodes.value).toHaveLength(0)

    expect(store.redo()).toBe(true)
    expect(store.activeNodes.value.map((x) => x.id)).toEqual([n.id])
  })

  it('treats presentation edits as undoable steps instead of silently discarding them', async () => {
    const store = await freshStore()
    const n = store.addNode('idea', 0, 0)
    const pres = store.createPresentation('Talk')
    store.addFrameToPresentation(pres.id, store.activeViewId.value!, n.id)

    // Most recent action (adding the frame) is undone first; the node survives.
    store.undo()
    expect(store.activePresentations.value[0]?.frames).toHaveLength(0)
    expect(store.activeNodes.value).toHaveLength(1)

    // Then the presentation creation, then the node.
    store.undo()
    expect(store.activePresentations.value).toHaveLength(0)
    store.undo()
    expect(store.activeNodes.value).toHaveLength(0)

    store.redo()
    store.redo()
    store.redo()
    expect(store.activeNodes.value).toHaveLength(1)
    expect(store.activePresentations.value[0]?.frames).toHaveLength(1)
  })

  it('records history for every presentation mutation', async () => {
    const store = await freshStore()
    const a = store.addNode('idea', 0, 0)
    const b = store.addNode('idea', 300, 0)
    const viewId = store.activeViewId.value!
    const pres = store.createPresentation('P')
    const other = store.createPresentation('Q')
    const f1 = store.addFrameToPresentation(pres.id, viewId, a.id)!
    store.addFrameToPresentation(pres.id, viewId, b.id)
    const target = store.addFrameToPresentation(other.id, viewId, b.id)!

    const framesOf = (id: string) =>
      store.activePresentations.value.find((p) => p.id === id)!.frames

    store.movePresentationFrame(pres.id, 0, 1)
    expect(framesOf(pres.id).map((f) => f.nodeId)).toEqual([b.id, a.id])
    store.undo()
    expect(framesOf(pres.id).map((f) => f.nodeId)).toEqual([a.id, b.id])

    store.setFramePresentationLink(pres.id, f1.id, {
      presentationId: other.id,
      frameId: target.id,
    })
    store.undo()
    expect(framesOf(pres.id)[0]?.linkTo).toBeNull()

    store.renamePresentation(pres.id, 'Renamed')
    store.undo()
    expect(store.activePresentations.value.find((p) => p.id === pres.id)?.name).toBe('P')

    store.removeFrameFromPresentation(pres.id, f1.id)
    store.undo()
    expect(framesOf(pres.id)).toHaveLength(2)

    store.removePresentation(other.id)
    store.undo()
    expect(store.activePresentations.value.map((p) => p.id)).toContain(other.id)

    const added = store.addAllViewNodesToPresentation(other.id, viewId)
    expect(added).toBe(2)
    store.undo()
    expect(framesOf(other.id)).toHaveLength(1)
  })

  it('keeps a single project-wide timeline so undo never clobbers work from another view', async () => {
    const store = await freshStore()
    const viewA = store.activeViewId.value!
    const a1 = store.addNode('idea', 0, 0)

    const viewB = store.createView('B').id
    const b1 = store.addNode('idea', 0, 0)
    const pres = store.createPresentation('Deck')
    store.addFrameToPresentation(pres.id, viewB, b1.id)

    store.selectView(viewA)

    // Undo from view A reverses the latest action (the frame added while in B)
    // and keeps everything else intact.
    store.undo()
    expect(store.activePresentations.value[0]?.frames).toHaveLength(0)
    expect(store.activeViews.value.find((v) => v.id === viewB)?.nodes).toHaveLength(1)
    expect(store.activeViews.value.find((v) => v.id === viewA)?.nodes.map((n) => n.id)).toEqual([
      a1.id,
    ])
    // The view that changed is brought on screen.
    expect(store.activeViewId.value).toBe(viewB)
  })

  it('restores frames removed together with a deleted node', async () => {
    const store = await freshStore()
    const n = store.addNode('idea', 0, 0)
    const pres = store.createPresentation('P')
    store.addFrameToPresentation(pres.id, store.activeViewId.value!, n.id)

    store.deleteNode(n.id)
    expect(store.activePresentations.value[0]?.frames).toHaveLength(0)

    store.undo()
    expect(store.activeNodes.value).toHaveLength(1)
    expect(store.activePresentations.value[0]?.frames).toHaveLength(1)
  })

  it('never resurrects frames that point at a removed view', async () => {
    const store = await freshStore()
    const viewA = store.activeViewId.value!
    const a1 = store.addNode('idea', 0, 0)
    const pres = store.createPresentation('P')
    store.addFrameToPresentation(pres.id, viewA, a1.id)

    const viewB = store.createView('B').id
    const b1 = store.addNode('idea', 0, 0)
    store.addFrameToPresentation(pres.id, viewB, b1.id)
    store.removeView(viewB)
    expect(store.activePresentations.value[0]?.frames).toHaveLength(1)

    // Undoing older steps must not bring back the frame of the deleted view.
    store.undo()
    for (const frame of store.activePresentations.value.flatMap((p) => p.frames)) {
      expect(frame.viewId).toBe(viewA)
    }
  })
})

describe('persistence', () => {
  it('saves to localStorage after a short debounce and loads it back', async () => {
    const store = await freshStore()
    store.renameProject(store.activeProjectId.value!, 'Saved project')
    store.addNode('idea', 1, 2)
    vi.advanceTimersByTime(300)

    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(raw.projects[0].name).toBe('Saved project')

    vi.resetModules()
    const reloaded = (await import('./useProjectsStore')).useProjectsStore()
    expect(reloaded.activeProject.value?.name).toBe('Saved project')
    expect(reloaded.activeNodes.value).toHaveLength(1)
  })

  it('reports a storage error instead of failing silently', async () => {
    const store = await freshStore()
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    store.addNode('idea', 0, 0)
    vi.advanceTimersByTime(300)
    expect(store.storageError.value).toMatch(/could not be saved/i)

    spy.mockRestore()
    store.addNode('idea', 50, 0)
    vi.advanceTimersByTime(300)
    expect(store.storageError.value).toBeNull()
  })

  it('does not overwrite an existing demo project the user already edited', async () => {
    const edited = {
      id: AARON_PROJECT_ID,
      name: 'My edited copy',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      activeViewId: 'v1',
      views: [{ id: 'v1', name: 'V', createdAt: '', updatedAt: '', nodes: [], edges: [] }],
      presentations: [],
    }
    const store = await freshStore({
      seed: true,
      stored: { projects: [edited], activeProjectId: AARON_PROJECT_ID },
    })
    // The fresh demo is added and the user's copy is kept alongside it.
    expect(store.projects.value).toHaveLength(2)
    expect(store.activeProject.value?.id).toBe(AARON_PROJECT_ID)
    const kept = store.projects.value.find((p) => p.id !== AARON_PROJECT_ID)
    expect(kept?.name).toBe('My edited copy (your edits)')
    expect(kept?.views[0]?.id).toBe('v1')
  })

  it('silently refreshes a demo copy the user never touched', async () => {
    vi.resetModules()
    const { createAaronMembershipProject } = await import('../data/aaronMembershipProject')
    const { contentFingerprint } = await import('../store/persistence')
    const untouched = createAaronMembershipProject()
    untouched.name = 'Old demo version'

    localStorage.clear()
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ projects: [untouched] }))
    localStorage.setItem('fluin:seed:aaron-membership:fingerprint', contentFingerprint(untouched))
    vi.resetModules()
    const store = (await import('./useProjectsStore')).useProjectsStore()

    expect(store.projects.value).toHaveLength(1)
    expect(store.projects.value[0]?.name).not.toBe('Old demo version')
  })

  it('seeds the demo project on first run', async () => {
    const store = await freshStore({ seed: true })
    expect(store.projects.value.some((p) => p.id === AARON_PROJECT_ID)).toBe(true)
  })
})

describe('export / import', () => {
  it('round-trips the active project and avoids id collisions on import', async () => {
    const store = await freshStore()
    store.renameProject(store.activeProjectId.value!, 'Original')
    const n = store.addNode('idea', 0, 0)
    const pres = store.createPresentation('P')
    store.addFrameToPresentation(pres.id, store.activeViewId.value!, n.id)

    const json = store.exportActiveProject()!
    const parsed = JSON.parse(json)
    expect(parsed.format).toBe('fluin-project')
    expect(parsed.project.name).toBe('Original')

    const imported = store.importProjects(json)
    expect(imported).toHaveLength(1)
    expect(store.projects.value).toHaveLength(2)
    const copy = store.activeProject.value!
    expect(copy.id).not.toBe(parsed.project.id)
    expect(copy.name).toBe('Original')
    expect(copy.views[0]?.nodes).toHaveLength(1)
    expect(copy.presentations[0]?.frames).toHaveLength(1)
  })

  it('rejects files that are not Fluin projects', async () => {
    const store = await freshStore()
    expect(() => store.importProjects('not json')).toThrow()
    expect(() => store.importProjects(JSON.stringify({ hello: 'world' }))).toThrow(
      /no fluin projects/i
    )
    expect(store.projects.value).toHaveLength(1)
  })
})

describe('presentation playback', () => {
  async function storeWithNestedDecks() {
    const store = await freshStore()
    const viewId = store.activeViewId.value!
    const [a, b, c, x, y] = [0, 1, 2, 3, 4].map((i) => store.addNode('idea', i * 300, 0))
    const main = store.createPresentation('Main')
    const sub = store.createPresentation('Sub')
    const fa = store.addFrameToPresentation(main.id, viewId, a!.id)!
    store.addFrameToPresentation(main.id, viewId, b!.id)
    store.addFrameToPresentation(main.id, viewId, c!.id)
    const fx = store.addFrameToPresentation(sub.id, viewId, x!.id)!
    store.addFrameToPresentation(sub.id, viewId, y!.id)
    store.setFramePresentationLink(main.id, fa.id, { presentationId: sub.id, frameId: fx.id })
    return { store, main, sub, nodes: { a: a!, b: b!, c: c!, x: x!, y: y! } }
  }

  it('dives into a linked deck and resumes the parent after it ends', async () => {
    const { store, main, sub, nodes } = await storeWithNestedDecks()
    store.startPresentation(main.id)
    expect(store.currentPresentationNode.value?.id).toBe(nodes.a.id)

    store.presentNext() // dive
    expect(store.activePresentationId.value).toBe(sub.id)
    expect(store.presentationReturnStack.value).toHaveLength(1)

    store.presentNext() // y
    expect(store.currentPresentationNode.value?.id).toBe(nodes.y.id)

    store.presentNext() // end of sub → back to main, frame after the caller
    expect(store.activePresentationId.value).toBe(main.id)
    expect(store.currentPresentationNode.value?.id).toBe(nodes.b.id)
    expect(store.presentationReturnStack.value).toHaveLength(0)
  })

  it('going back out of a sub-deck does not immediately dive again', async () => {
    const { store, main, nodes } = await storeWithNestedDecks()
    store.startPresentation(main.id)
    store.presentNext() // dive into sub (frame 0)
    store.presentPrev() // back to caller frame in main
    expect(store.activePresentationId.value).toBe(main.id)
    expect(store.currentPresentationNode.value?.id).toBe(nodes.a.id)

    store.presentNext() // continue in main rather than re-diving
    expect(store.currentPresentationNode.value?.id).toBe(nodes.b.id)
  })

  it('stopPresentation clears playback state', async () => {
    const { store, main } = await storeWithNestedDecks()
    store.startPresentation(main.id)
    store.stopPresentation()
    expect(store.isPresenting.value).toBe(false)
    expect(store.activePresentationId.value).toBeNull()
    expect(store.presentationReturnStack.value).toHaveLength(0)
  })
})

describe('node status', () => {
  function storedWithStatuses() {
    const n = (id: string, status: unknown) => ({ ...node(id, 0, 0), status })
    return {
      projects: [
        {
          id: 'p1',
          name: 'Spec',
          createdAt: '',
          updatedAt: '',
          activeViewId: 'v1',
          views: [
            {
              id: 'v1',
              name: 'Main',
              createdAt: '',
              updatedAt: '',
              nodes: [n('a', 'open'), n('b', 'implemented'), n('c', 'weird')],
              edges: [],
            },
          ],
          presentations: [],
        },
      ],
      activeProjectId: 'p1',
    }
  }

  it('keeps a valid node status and drops unknown ones when loading', async () => {
    const store = await freshStore({ stored: storedWithStatuses() })
    const byId = Object.fromEntries(store.activeNodes.value.map((n) => [n.id, n]))
    expect(byId.a?.status).toBe('open')
    expect(byId.b?.status).toBe('implemented')
    expect(byId.c?.status).toBeUndefined()
    expect(byId.c && 'status' in byId.c).toBe(false)
  })

  it('setNodeStatus is undoable', async () => {
    const store = await freshStore()
    const n = store.addNode('idea', 0, 0)
    store.setNodeStatus(n.id, 'open')
    expect(store.activeNodes.value[0]?.status).toBe('open')
    store.undo()
    expect(store.activeNodes.value[0]?.status).toBeUndefined()

    store.setNodeStatus(n.id, 'implemented')
    store.setNodeStatus(n.id, null)
    expect('status' in store.activeNodes.value[0]!).toBe(false)
  })

  it('editing text or notes of an implemented node clears its status', async () => {
    const store = await freshStore({ stored: storedWithStatuses() })
    store.updateNodeText('b', 'changed')
    expect(store.activeNodes.value.find((n) => n.id === 'b')?.status).toBeUndefined()

    store.setNodeStatus('b', 'implemented')
    store.updateNodeNotes('b', 'new notes')
    expect(store.activeNodes.value.find((n) => n.id === 'b')?.status).toBeUndefined()

    store.setNodeStatus('b', 'implemented')
    store.moveNode('b', 50, 50)
    expect(store.activeNodes.value.find((n) => n.id === 'b')?.status).toBe('implemented')
  })

  it('an open node stays open when its text changes', async () => {
    const store = await freshStore({ stored: storedWithStatuses() })
    store.updateNodeText('a', 'still open')
    expect(store.activeNodes.value.find((n) => n.id === 'a')?.status).toBe('open')
  })
})
