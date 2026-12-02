import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../types/project'
import { createSseParser } from './events'
import { FakeServer, remoteProject } from './testServer'

const SEED_FLAG = 'fluin:seed:aaron-membership:v3'

function withViews(id: string, name: string): Project {
  const p = remoteProject(id, name)
  p.views.push({ ...structuredClone(p.views[0]!), id: 'v2', name: 'Second' })
  return p
}

async function setup(server: FakeServer) {
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem(SEED_FLAG, '1')
  vi.stubGlobal('fetch', server.fetch)
  const store = (await import('../composables/useProjectsStore')).useProjectsStore()
  const sync = await import('./sync')
  await store.syncNow()
  sync.startLiveUpdates()
  await vi.waitFor(() => expect(server.streamRequests).toBe(1))
  return { store, sync }
}

let stop: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  stop?.()
  stop = null
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('server-sent events parser', () => {
  it('parses project events split across chunks', () => {
    const seen: [string, string][] = []
    const push = createSseParser((event, data) => seen.push([event, data]))
    push(': ping\n\nevent: proj')
    push('ect\ndata: {"projectId":"p1"}\n')
    push('\nevent: resync\r\ndata: {}\r\n\r\n')
    expect(seen).toEqual([
      ['project', '{"projectId":"p1"}'],
      ['resync', '{}'],
    ])
  })
})

describe('live updates', () => {
  it('an agent edit is pulled without a conflict copy', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'Spec'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates

    server.editRemotely('proj-a', (p) => {
      p.name = 'Spec (agent)'
    })
    server.emit({ projectId: 'proj-a', revision: 2, source: 'mcp', viewIds: ['v1'], nodeIds: [] })
    await vi.waitFor(() =>
      expect(store.projects.value.find((p) => p.id === 'proj-a')?.name).toBe('Spec (agent)')
    )
    expect(store.projects.value.some((p) => p.name.includes('conflict copy'))).toBe(false)
  })

  it('a project created by the agent appears', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'Spec'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates

    server.seed(remoteProject('proj-new', 'New spec'))
    server.emit({ projectId: 'proj-new', revision: 1, source: 'mcp', viewIds: ['v1'], nodeIds: [] })
    await vi.waitFor(() => expect(store.activeProjectId.value).toBe('proj-new'))
  })

  it('follow switches to the agent project and view and frames the nodes', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    server.seed(withViews('proj-b', 'B'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates
    store.selectProject('proj-a')

    server.editRemotely('proj-b', (p) => {
      p.views[1]!.nodes[0]!.x = 5000
    })
    server.emit({
      projectId: 'proj-b',
      revision: 2,
      source: 'mcp',
      viewIds: ['v2'],
      nodeIds: ['n1'],
    })
    await vi.waitFor(() => expect(store.activeProjectId.value).toBe('proj-b'))
    expect(store.activeViewId.value).toBe('v2')
    expect(store.camera.targetX).toBe(5000)
  })

  it('follow does nothing while a node is being edited', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    server.seed(remoteProject('proj-b', 'B'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates
    store.selectProject('proj-a')
    store.editingNodeId.value = 'n1'

    server.editRemotely('proj-b', (p) => {
      p.name = 'B changed'
    })
    server.emit({
      projectId: 'proj-b',
      revision: 2,
      source: 'mcp',
      viewIds: ['v1'],
      nodeIds: ['n1'],
    })
    await vi.waitFor(() =>
      expect(store.projects.value.find((p) => p.id === 'proj-b')?.name).toBe('B changed')
    )
    expect(store.activeProjectId.value).toBe('proj-a')
  })

  it('follow does nothing while a text field (e.g. node notes) has focus', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    server.seed(remoteProject('proj-b', 'B'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates
    store.selectProject('proj-a')
    const notes = document.createElement('textarea')
    document.body.appendChild(notes)
    notes.focus()

    server.editRemotely('proj-b', (p) => {
      p.name = 'B changed'
    })
    server.emit({ projectId: 'proj-b', revision: 2, source: 'mcp', viewIds: ['v1'], nodeIds: [] })
    await vi.waitFor(() =>
      expect(store.projects.value.find((p) => p.id === 'proj-b')?.name).toBe('B changed')
    )
    expect(store.activeProjectId.value).toBe('proj-a')
    notes.remove()
  })

  it('follow off only updates the data', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    server.seed(remoteProject('proj-b', 'B'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates
    store.selectProject('proj-a')
    store.followAgent.value = false

    server.editRemotely('proj-b', (p) => {
      p.name = 'B changed'
    })
    server.emit({ projectId: 'proj-b', revision: 2, source: 'mcp', viewIds: ['v1'], nodeIds: [] })
    await vi.waitFor(() =>
      expect(store.projects.value.find((p) => p.id === 'proj-b')?.name).toBe('B changed')
    )
    expect(store.activeProjectId.value).toBe('proj-a')
    expect(localStorage.getItem('fluin:follow-agent')).toBe('false')
  })

  it('events from another browser never move the view', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    server.seed(remoteProject('proj-b', 'B'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates
    store.selectProject('proj-a')

    server.editRemotely('proj-b', (p) => {
      p.name = 'B changed'
    })
    server.emit({ projectId: 'proj-b', revision: 2, source: 'api', viewIds: [], nodeIds: [] })
    await vi.waitFor(() =>
      expect(store.projects.value.find((p) => p.id === 'proj-b')?.name).toBe('B changed')
    )
    expect(store.activeProjectId.value).toBe('proj-a')
  })

  it('reconnects after the stream ends', async () => {
    const server = new FakeServer()
    const { sync } = await setup(server)
    stop = sync.stopLiveUpdates

    server.endStreams()
    await vi.advanceTimersByTimeAsync(1100)
    expect(server.streamRequests).toBe(2)
  })

  it('an agent edit arriving while a node is being typed does not create a conflict copy', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'Spec'))
    const { store, sync } = await setup(server)
    stop = sync.stopLiveUpdates
    store.selectProject('proj-a')
    store.editingNodeId.value = 'n1'
    store.previewNodeDimensions('n1', 'A much longer draft text that makes the node grow a lot')

    server.editRemotely('proj-a', (p) => {
      p.name = 'Spec (agent)'
    })
    server.emit({ projectId: 'proj-a', revision: 2, source: 'mcp', viewIds: ['v1'], nodeIds: [] })
    await vi.waitFor(() =>
      expect(store.projects.value.find((p) => p.id === 'proj-a')?.name).toBe('Spec (agent)')
    )
    expect(store.projects.value.map((p) => p.name)).toEqual(['Spec (agent)'])
  })

  it('syncs again after reconnecting, to catch events missed while disconnected', async () => {
    const server = new FakeServer()
    const { sync } = await setup(server)
    stop = sync.stopLiveUpdates

    server.endStreams()
    await vi.advanceTimersByTimeAsync(100) // the disconnect-triggered sync runs here
    server.requests = []
    await vi.advanceTimersByTimeAsync(1000)
    expect(server.streamRequests).toBe(2)
    await vi.waitFor(() => expect(server.requests).toContain('GET /api/projects'))
  })

  it('reconnects when the stream goes silent (no pings)', async () => {
    const server = new FakeServer()
    const { sync } = await setup(server)
    stop = sync.stopLiveUpdates

    await vi.advanceTimersByTimeAsync(44_000)
    expect(server.streamRequests).toBe(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(server.streamRequests).toBe(2)
  })

  it('a resync event runs a full sync', async () => {
    const server = new FakeServer()
    const { sync } = await setup(server)
    stop = sync.stopLiveUpdates

    server.requests = []
    server.emitRaw('event: resync\ndata: {}\n\n')
    await vi.waitFor(() => expect(server.requests).toContain('GET /api/projects'))
  })
})
