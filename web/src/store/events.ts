/**
 * Live change notifications from the backend (`GET /api/events`, server-sent events).
 *
 * Read with `fetch` + a stream reader instead of `EventSource`, so the bearer token travels in
 * a header and never in the URL. Reconnects with exponential backoff.
 */

export interface ProjectEvent {
  projectId: string
  /** New revision; `null` when the project was deleted. */
  revision: number | null
  /** `mcp`: written by an agent; `api`: written by a browser. */
  source: 'api' | 'mcp'
  /** Views touched, most recent first (agent writes). */
  viewIds: string[]
  /** Nodes created or changed (agent writes). */
  nodeIds: string[]
}

const FIRST_RETRY_MS = 1000
const MAX_RETRY_MS = 30_000
/** The server pings every 20s; this much silence means a dead (half-open) connection. */
const IDLE_TIMEOUT_MS = 45_000

/** Incremental `text/event-stream` parser: feed it chunks, get `(event, data)` per message. */
export function createSseParser(onMessage: (event: string, data: string) => void) {
  let buffer = ''
  return (chunk: string): void => {
    buffer += chunk.replace(/\r\n?/g, '\n')
    let end: number
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      let event = 'message'
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
      }
      if (data.length > 0) onMessage(event, data.join('\n'))
    }
  }
}

export interface EventStreamHandlers {
  onEvent: (event: ProjectEvent) => void
  /** The server dropped events for this listener: run a full sync. */
  onResync: () => void
  /** The connection failed or ended (the server may be down). */
  onDisconnect: () => void
  /** Connected again after a drop: events may have been missed, so sync. */
  onReconnect: () => void
}

/** Opens the stream and keeps it open until the returned function is called. */
export function startEventStream(
  url: string,
  headers: () => Record<string, string>,
  handlers: EventStreamHandlers
): () => void {
  let stopped = false
  let controller: AbortController | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let delay = FIRST_RETRY_MS
  let everConnected = false

  const parser = () =>
    createSseParser((event, data) => {
      if (event === 'resync') {
        handlers.onResync()
        return
      }
      if (event !== 'project') return
      try {
        handlers.onEvent(JSON.parse(data) as ProjectEvent)
      } catch {
        handlers.onResync()
      }
    })

  async function connectOnce(): Promise<void> {
    controller = new AbortController()
    try {
      const res = await fetch(url, {
        headers: { ...headers(), Accept: 'text/event-stream' },
        signal: controller.signal,
      })
      const isStream = res.headers.get('Content-Type')?.startsWith('text/event-stream')
      if (!res.ok || !res.body || !isStream) return
      delay = FIRST_RETRY_MS
      if (everConnected) handlers.onReconnect()
      everConnected = true
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      const push = parser()
      const current = controller
      let idle: ReturnType<typeof setTimeout> | null = null
      const armIdle = () => {
        if (idle !== null) clearTimeout(idle)
        idle = setTimeout(() => {
          current.abort()
          void reader.cancel().catch(() => undefined)
        }, IDLE_TIMEOUT_MS)
      }
      armIdle()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          armIdle()
          push(decoder.decode(value, { stream: true }))
        }
      } finally {
        if (idle !== null) clearTimeout(idle)
      }
    } catch {
      // Offline, aborted, or idle timeout: handled below.
    }
  }

  async function loop(): Promise<void> {
    await connectOnce()
    if (stopped) return
    handlers.onDisconnect()
    retryTimer = setTimeout(() => {
      retryTimer = null
      void loop()
    }, delay)
    delay = Math.min(delay * 2, MAX_RETRY_MS)
  }

  void loop()
  return () => {
    stopped = true
    controller?.abort()
    if (retryTimer !== null) clearTimeout(retryTimer)
  }
}
