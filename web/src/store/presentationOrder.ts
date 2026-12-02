import type { FlowEdge, FlowNode } from '../types/project'

/**
 * Suggested reading order for a view: breadth-first from the root nodes (no incoming edges),
 * "yes" branches before the others, ties broken left-to-right then top-to-bottom. Nodes that
 * cannot be reached from a root (e.g. pure cycles) are appended in positional order.
 */
export function computePresentationOrder(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  if (nodes.length === 0) return []
  const incomingCount = new Map<string, number>()
  const outgoing = new Map<string, FlowEdge[]>()
  const nodeMap = new Map<string, FlowNode>()

  for (const n of nodes) {
    incomingCount.set(n.id, 0)
    outgoing.set(n.id, [])
    nodeMap.set(n.id, n)
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) continue
    incomingCount.set(e.target, (incomingCount.get(e.target) ?? 0) + 1)
    outgoing.get(e.source)!.push(e)
  }

  const sortByPosition = (a: FlowNode, b: FlowNode) => {
    if (Math.abs(a.x - b.x) > 45) return a.x - b.x
    return a.y - b.y
  }

  const roots = nodes.filter((n) => (incomingCount.get(n.id) ?? 0) === 0).sort(sortByPosition)
  const visited = new Set<string>()
  const ordered: FlowNode[] = []

  const enqueueFrom = (startNodes: FlowNode[]) => {
    const queue = [...startNodes]
    while (queue.length > 0) {
      const current = queue.shift()!
      if (visited.has(current.id)) continue
      visited.add(current.id)
      ordered.push(current)

      const outs = [...(outgoing.get(current.id) ?? [])]
      outs.sort((ea, eb) => {
        if (ea.branch === 'yes' && eb.branch !== 'yes') return -1
        if (eb.branch === 'yes' && ea.branch !== 'yes') return 1
        return sortByPosition(nodeMap.get(ea.target)!, nodeMap.get(eb.target)!)
      })

      for (const edge of outs) {
        const next = nodeMap.get(edge.target)
        if (next && !visited.has(next.id)) queue.push(next)
      }
    }
  }

  enqueueFrom(roots)
  enqueueFrom(nodes.filter((n) => !visited.has(n.id)).sort(sortByPosition))
  return ordered
}
