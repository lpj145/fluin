import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, type App } from 'vue'

let app: App | null = null
let host: HTMLElement | null = null

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = null
  host = null
})

async function mountWithSelectedNode() {
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem('fluin:seed:aaron-membership:v3', '1')
  const store = (await import('../composables/useProjectsStore')).useProjectsStore()
  const NodeDetailsBar = (await import('./NodeDetailsBar.vue')).default
  const node = store.addNode('idea', 0, 0)
  store.updateNodeNotes(node.id, 'first')
  store.selectedNodeId.value = node.id
  host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(NodeDetailsBar)
  app.mount(host)
  await nextTick()
  host.querySelector<HTMLButtonElement>('.pill-btn')!.click() // Notes
  await nextTick()
  const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!
  return { store, node, textarea }
}

describe('NodeDetailsBar notes', () => {
  it('shows notes changed elsewhere (e.g. by an agent) while the field is not focused', async () => {
    const { store, node, textarea } = await mountWithSelectedNode()
    expect(textarea.value).toBe('first')
    store.activeNodes.value.find((n) => n.id === node.id)!.notes = 'written by the agent'
    await nextTick()
    expect(textarea.value).toBe('written by the agent')
  })

  it('keeps what the user is typing when notes change elsewhere', async () => {
    const { store, node, textarea } = await mountWithSelectedNode()
    textarea.focus()
    textarea.value = 'my draft'
    textarea.dispatchEvent(new Event('input'))
    await nextTick()
    store.activeNodes.value.find((n) => n.id === node.id)!.notes = 'written by the agent'
    await nextTick()
    expect(textarea.value).toBe('my draft')
  })
})
