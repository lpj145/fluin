import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../types/project'
import { FakeServer, remoteProject } from './testServer'

const SEED_FLAG = 'fluin:seed:aaron-membership:v3'

async function setup(server: FakeServer) {
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem(SEED_FLAG, '1')
  vi.stubGlobal('fetch', server.fetch)
  const store = (await import('../composables/useProjectsStore')).useProjectsStore()
  return store
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('sync with the backend', () => {
  it('keeps working from browser storage when no server is reachable', async () => {
    const server = new FakeServer()
    server.online = false
    const store = await setup(server)
    store.addNode('idea', 0, 0)

    await store.syncNow()
    expect(store.syncStatus.value).toBe('local-only')
    expect(store.activeNodes.value).toHaveLength(1)
    expect(store.syncMessage.value).toBeNull()
  })

  it('uploads local projects and then only what changed, with the right base revision', async () => {
    const server = new FakeServer()
    const store = await setup(server)
    const id = store.activeProjectId.value!
    store.addNode('idea', 0, 0)

    await store.syncNow()
    expect(store.syncStatus.value).toBe('synced')
    expect(server.projects.get(id)?.revision).toBe(1)

    server.requests = []
    await store.syncNow() // nothing changed
    expect(server.requests.filter((r) => r.startsWith('PUT'))).toHaveLength(0)

    store.renameProject(id, 'Renamed')
    await store.syncNow()
    expect(server.projects.get(id)?.revision).toBe(2)
    expect(server.projects.get(id)?.project.name).toBe('Renamed')
  })

  it('downloads projects that only exist on the server', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-remote', 'From another device'))
    const store = await setup(server)

    await store.syncNow()
    const pulled = store.projects.value.find((p) => p.id === 'proj-remote')
    expect(pulled?.name).toBe('From another device')
    expect(pulled?.views[0]?.nodes[0]?.text).toBe('Remote node')
  })

  it('a new browser joining a server drops its own blank starter project', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-remote', 'Existing'))
    const store = await setup(server)
    const starterId = store.activeProjectId.value!

    await store.syncNow()
    expect(server.projects.has(starterId)).toBe(false)
    expect(store.projects.value.map((p) => p.id)).toEqual(['proj-remote'])
    expect(store.activeProjectId.value).toBe('proj-remote')
  })

  it('a new browser does not bring back a demo project deleted elsewhere', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-remote', 'Existing'))
    vi.resetModules()
    localStorage.clear() // no seed flag: this browser seeds the demo
    vi.stubGlobal('fetch', server.fetch)
    const store = (await import('../composables/useProjectsStore')).useProjectsStore()
    expect(store.projects.value.some((p) => p.id === 'proj-aaron-membership')).toBe(true)

    await store.syncNow()
    expect(server.projects.has('proj-aaron-membership')).toBe(false)
    expect(store.projects.value.map((p) => p.id)).toEqual(['proj-remote'])
  })

  it('uploads empty projects the user creates after the first sync', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-remote', 'Existing'))
    const store = await setup(server)
    await store.syncNow()

    const fresh = store.createProject('Planning')
    await store.syncNow()
    expect(server.projects.get(fresh.id)?.project.name).toBe('Planning')
  })

  it('applies remote edits when there are no local edits', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-remote', 'Shared'))
    const store = await setup(server)
    await store.syncNow()

    server.editRemotely('proj-remote', (p) => {
      p.name = 'Edited elsewhere'
    })
    await store.syncNow()
    expect(store.projects.value.find((p) => p.id === 'proj-remote')?.name).toBe('Edited elsewhere')
    expect(store.projects.value.some((p) => p.name.includes('conflict copy'))).toBe(false)
  })

  it('keeps both versions when the same project changed locally and remotely', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-remote', 'Shared'))
    const store = await setup(server)
    await store.syncNow()

    server.editRemotely('proj-remote', (p) => {
      p.name = 'Their change'
    })
    store.renameProject('proj-remote', 'My change')

    await store.syncNow()
    const names = store.projects.value.map((p) => p.name)
    expect(names).toContain('Their change')
    expect(names).toContain('My change (conflict copy)')
    expect(store.syncMessage.value).toMatch(/conflict copy/)

    // The copy is a new project and gets uploaded on the next pass.
    await store.syncNow()
    const serverNames = [...server.projects.values()].map((e) => e.project.name)
    expect(serverNames).toContain('My change (conflict copy)')
    expect(server.projects.get('proj-remote')?.project.name).toBe('Their change')
  })

  it('propagates deletions in both directions', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    server.seed(remoteProject('proj-b', 'B'))
    const store = await setup(server)
    await store.syncNow()

    store.removeProject('proj-a')
    await store.syncNow()
    expect(server.projects.has('proj-a')).toBe(false)

    server.projects.delete('proj-b')
    await store.syncNow()
    expect(store.projects.value.some((p) => p.id === 'proj-b')).toBe(false)
  })

  it('does not lose local edits to a project deleted on another device', async () => {
    const server = new FakeServer()
    server.seed(remoteProject('proj-a', 'A'))
    const store = await setup(server)
    await store.syncNow()

    server.projects.delete('proj-a')
    store.renameProject('proj-a', 'A (edited)')
    await store.syncNow()

    expect(store.projects.value.find((p) => p.id === 'proj-a')?.name).toBe('A (edited)')
    expect(server.projects.get('proj-a')?.project.name).toBe('A (edited)')
  })

  it('adopts an identical copy that exists on both sides without making a conflict copy', async () => {
    const server = new FakeServer()
    const shared = remoteProject('proj-demo', 'Demo')
    server.seed(shared, 4)
    const store = await setup(server)
    store.importProjects(JSON.stringify({ ...shared, createdAt: 'different', updatedAt: 'times' }))
    // Import gives a colliding id a new id; put it back to simulate the same seeded project.
    store.projects.value[0]!.id = 'proj-demo'

    await store.syncNow()
    expect(store.projects.value.filter((p) => p.id === 'proj-demo')).toHaveLength(1)
    expect(store.projects.value.some((p) => p.name.includes('conflict copy'))).toBe(false)
    expect(server.projects.get('proj-demo')?.revision).toBe(4)
  })

  function twoViewProject(): Project {
    const p = remoteProject('proj-views', 'Views')
    p.views.push({ ...structuredClone(p.views[0]!), id: 'v2', name: 'Second' })
    return p
  }

  it('switching views is not a local change', async () => {
    const server = new FakeServer()
    server.seed(twoViewProject())
    const store = await setup(server)
    await store.syncNow()

    store.selectView('v2')
    server.requests = []
    await store.syncNow()
    expect(server.requests.filter((r) => r.startsWith('PUT'))).toHaveLength(0)
  })

  it('a remote update keeps the view this browser has open', async () => {
    const server = new FakeServer()
    server.seed(twoViewProject())
    const store = await setup(server)
    await store.syncNow()
    store.selectView('v2')

    server.editRemotely('proj-views', (p) => {
      p.name = 'Renamed elsewhere'
    })
    await store.syncNow()
    expect(store.activeProject.value?.name).toBe('Renamed elsewhere')
    expect(store.activeViewId.value).toBe('v2')
    expect(store.projects.value.some((p) => p.name.includes('conflict copy'))).toBe(false)
  })

  it('falls back to the server view when the open view was deleted remotely', async () => {
    const server = new FakeServer()
    server.seed(twoViewProject())
    const store = await setup(server)
    await store.syncNow()
    store.selectView('v2')

    server.editRemotely('proj-views', (p) => {
      p.views = p.views.filter((v) => v.id !== 'v2')
    })
    await store.syncNow()
    expect(store.activeViewId.value).toBe('v1')
  })

  it('explains how to provide a token when the server requires one', async () => {
    const server = new FakeServer()
    server.token = 'secret'
    const store = await setup(server)

    await store.syncNow()
    expect(store.syncStatus.value).toBe('error')
    expect(store.syncMessage.value).toMatch(/fluin:api-token/)

    localStorage.setItem('fluin:api-token', 'secret')
    store.dismissSyncMessage()
    store.addNode('idea', 0, 0)
    await store.syncNow()
    expect(store.syncStatus.value).toBe('synced')
    expect(server.projects.size).toBe(1)
  })
})
