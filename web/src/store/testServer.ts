import type { Project } from '../types/project'

/** In-memory stand-in for the Rust backend, with the same revision rules. */
export class FakeServer {
  projects = new Map<string, { revision: number; project: Project }>()
  online = true
  token: string | null = null
  requests: string[] = []
  /** Number of `/api/events` connections opened. */
  streamRequests = 0
  private streams: ReadableStreamDefaultController<Uint8Array>[] = []

  /** Sends a raw SSE block to every open `/api/events` connection. */
  emitRaw(text: string): void {
    const bytes = new TextEncoder().encode(text)
    for (const c of this.streams) c.enqueue(bytes)
  }

  emit(event: Record<string, unknown>): void {
    this.emitRaw(`event: project\ndata: ${JSON.stringify(event)}\n\n`)
  }

  endStreams(): void {
    for (const c of this.streams) c.close()
    this.streams = []
  }

  seed(project: Project, revision = 1): void {
    this.projects.set(project.id, { revision, project: structuredClone(project) })
  }

  /** Simulates an edit made by another device. */
  editRemotely(id: string, change: (p: Project) => void): void {
    const entry = this.projects.get(id)!
    change(entry.project)
    entry.revision += 1
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (!this.online) throw new TypeError('Failed to fetch')
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    this.requests.push(`${method} ${url.pathname}${url.search}`)
    const json = (status: number, body?: unknown) =>
      new Response(body === undefined ? null : JSON.stringify(body), { status })

    if (url.pathname === '/api/health') return json(200, { status: 'ok' })
    const auth = new Headers(init?.headers).get('Authorization')
    if (this.token && auth !== `Bearer ${this.token}`) return json(401, { error: 'unauthorized' })

    if (url.pathname === '/api/events') {
      this.streamRequests += 1
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          this.streams.push(controller)
        },
      })
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }

    if (url.pathname === '/api/projects' && method === 'GET') {
      return json(
        200,
        [...this.projects.entries()].map(([id, e]) => ({
          id,
          name: e.project.name,
          revision: e.revision,
          updatedAt: '',
        }))
      )
    }

    const id = decodeURIComponent(url.pathname.replace('/api/projects/', ''))
    const entry = this.projects.get(id)
    const current = entry
      ? { revision: entry.revision, updatedAt: '', project: entry.project }
      : null

    if (method === 'GET') return entry ? json(200, current) : json(404, { error: 'not_found' })

    if (method === 'PUT') {
      const body = JSON.parse(String(init!.body)) as {
        baseRevision: number | null
        project: Project
      }
      const ok = body.baseRevision === null ? !entry : entry?.revision === body.baseRevision
      if (!ok) return json(409, { error: 'conflict', current })
      const revision = (entry?.revision ?? 0) + 1
      this.projects.set(id, { revision, project: body.project })
      return json(200, { revision, updatedAt: '' })
    }

    if (method === 'DELETE') {
      const base = url.searchParams.get('baseRevision')
      if (entry && base !== null && Number(base) !== entry.revision) {
        return json(409, { error: 'conflict', current })
      }
      this.projects.delete(id)
      return json(204)
    }
    return json(404, { error: 'not_found' })
  }
}

export function remoteProject(id: string, name: string, nodeText = 'Remote node'): Project {
  return {
    id,
    name,
    createdAt: '',
    updatedAt: '',
    activeViewId: 'v1',
    views: [
      {
        id: 'v1',
        name: 'Main',
        createdAt: '',
        updatedAt: '',
        nodes: [
          { id: 'n1', kind: 'idea', text: nodeText, notes: '', x: 0, y: 0, width: 180, height: 74 },
        ],
        edges: [],
      },
    ],
    presentations: [],
  }
}
