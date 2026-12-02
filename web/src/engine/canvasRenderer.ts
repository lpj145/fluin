import { runtimeEdgeProgress, runtimeNodeScales, runtimePortal } from '../store/runtime'
import type { CameraState, FlowEdge, FlowNode, NodeKind, PortSide } from '../types/project'

export interface RenderState {
  nodes: FlowNode[]
  edges: FlowEdge[]
  camera: CameraState
  width: number
  height: number
  time: number
  selectedNodeId: string | null
  selectedEdgeId: string | null
  hoveredNodeId: string | null
  hoveredEdgeId: string | null
  hoveredPort: { nodeId: string; side: PortSide } | null
  editingNodeId: string | null
  isPresenting: boolean
  presentationNodeId: string | null
  portalLabels: Record<string, string>
  placementPreview: {
    kind: NodeKind
    worldX: number
    worldY: number
  } | null
  connectPreview: {
    sourceId: string
    sourcePort: PortSide
    worldX: number
    worldY: number
    snapNodeId: string | null
    snapPort: PortSide | null
  } | null
}

const PORT_SIDES: PortSide[] = ['top', 'right', 'bottom', 'left']

// Cached background gradient (only recreated when viewport size changes)
let cachedBg: { width: number; height: number; grad: CanvasGradient } | null = null

// Bounded cache for wrapped text lines to avoid running ctx.measureText 60x/s on static labels
const wrapTextCache = new Map<string, string[]>()

function getNodeScale(node: FlowNode): number {
  return runtimeNodeScales.get(node.id) ?? 1
}

export function getNodePortPosition(node: FlowNode, side: PortSide): { x: number; y: number } {
  const s = getNodeScale(node)
  const hw = (node.width * s) / 2
  const hh = (node.height * s) / 2

  switch (side) {
    case 'top':
      return { x: node.x, y: node.y - hh }
    case 'right':
      return { x: node.x + hw, y: node.y }
    case 'bottom':
      return { x: node.x, y: node.y + hh }
    case 'left':
      return { x: node.x - hw, y: node.y }
  }
}

export function getPortNormal(side: PortSide): { nx: number; ny: number } {
  switch (side) {
    case 'top':
      return { nx: 0, ny: -1 }
    case 'right':
      return { nx: 1, ny: 0 }
    case 'bottom':
      return { nx: 0, ny: 1 }
    case 'left':
      return { nx: -1, ny: 0 }
  }
}

export function getBestPorts(
  source: FlowNode,
  target: FlowNode
): { sourcePort: PortSide; targetPort: PortSide } {
  const dx = target.x - source.x
  const dy = target.y - source.y

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { sourcePort: 'right', targetPort: 'left' }
      : { sourcePort: 'left', targetPort: 'right' }
  }
  return dy >= 0
    ? { sourcePort: 'bottom', targetPort: 'top' }
    : { sourcePort: 'top', targetPort: 'bottom' }
}

export function getEdgeCurvePoints(
  source: FlowNode,
  target: FlowNode,
  sourcePort?: PortSide,
  targetPort?: PortSide
): {
  sx: number
  sy: number
  c1x: number
  c1y: number
  c2x: number
  c2y: number
  tx: number
  ty: number
} {
  const best = getBestPorts(source, target)
  const sp = sourcePort ?? best.sourcePort
  const tp = targetPort ?? best.targetPort

  const start = getNodePortPosition(source, sp)
  const end = getNodePortPosition(target, tp)

  const dist = Math.hypot(end.x - start.x, end.y - start.y)
  const handleLen = Math.max(44, Math.min(140, dist * 0.42))

  const sn = getPortNormal(sp)
  const tn = getPortNormal(tp)

  return {
    sx: start.x,
    sy: start.y,
    c1x: start.x + sn.nx * handleLen,
    c1y: start.y + sn.ny * handleLen,
    c2x: end.x + tn.nx * handleLen,
    c2y: end.y + tn.ny * handleLen,
    tx: end.x,
    ty: end.y,
  }
}

export function pointOnCubicBezier(
  sx: number,
  sy: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  tx: number,
  ty: number,
  t: number
): { x: number; y: number } {
  const u = 1 - t
  const uu = u * u
  const tt = t * t
  return {
    x: uu * u * sx + 3 * uu * t * c1x + 3 * u * tt * c2x + tt * t * tx,
    y: uu * u * sy + 3 * uu * t * c1y + 3 * u * tt * c2y + tt * t * ty,
  }
}

function tangentOnCubicBezier(
  sx: number,
  sy: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  tx: number,
  ty: number,
  t: number
): { dx: number; dy: number } {
  const u = 1 - t
  return {
    dx: 3 * u * u * (c1x - sx) + 6 * u * t * (c2x - c1x) + 3 * t * t * (tx - c2x),
    dy: 3 * u * u * (c1y - sy) + 6 * u * t * (c2y - c1y) + 3 * t * t * (ty - c2y),
  }
}

export function hitTestNode(node: FlowNode, worldX: number, worldY: number): boolean {
  const s = getNodeScale(node)
  const hw = (node.width * s) / 2
  const hh = (node.height * s) / 2
  const dx = Math.abs(worldX - node.x)
  const dy = Math.abs(worldY - node.y)

  if (node.kind === 'decision') {
    return dx / hw + dy / hh <= 1.04
  }
  return dx <= hw && dy <= hh
}

export function hitTestNodePort(
  node: FlowNode,
  worldX: number,
  worldY: number,
  hitRadius = 11
): PortSide | null {
  for (const side of PORT_SIDES) {
    const pt = getNodePortPosition(node, side)
    if (Math.hypot(worldX - pt.x, worldY - pt.y) <= hitRadius) {
      return side
    }
  }
  return null
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function diamondPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  hw: number,
  hh: number
): void {
  ctx.beginPath()
  ctx.moveTo(cx, cy - hh)
  ctx.lineTo(cx + hw, cy)
  ctx.lineTo(cx, cy + hh)
  ctx.lineTo(cx - hw, cy)
  ctx.closePath()
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  font: string,
  maxLines = 3
): string[] {
  const key = `${font}|${Math.round(maxWidth)}|${maxLines}|${text}`
  const cached = wrapTextCache.get(key)
  if (cached) return cached

  const rawLines = text.split('\n')
  const result: string[] = []

  for (const raw of rawLines) {
    const words = raw.split(' ')
    let current = ''
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate
      } else {
        result.push(current)
        current = word
      }
    }
    result.push(current)
  }

  let finalLines = result
  if (result.length > maxLines) {
    const trimmed = result.slice(0, maxLines)
    let last = trimmed[maxLines - 1] ?? ''
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1)
    }
    trimmed[maxLines - 1] = `${last.trimEnd()}…`
    finalLines = trimmed
  }

  if (wrapTextCache.size > 400) {
    wrapTextCache.clear()
  }
  wrapTextCache.set(key, finalLines)
  return finalLines
}

function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  size: number,
  color: string
): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(-size, -size * 0.55)
  ctx.lineTo(-size * 0.7, 0)
  ctx.lineTo(-size, size * 0.55)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}

function drawEdge(
  ctx: CanvasRenderingContext2D,
  edge: FlowEdge,
  source: FlowNode,
  target: FlowNode,
  isSelected: boolean,
  isHovered: boolean,
  dimmed: boolean
): void {
  const { sx, sy, c1x, c1y, c2x, c2y, tx, ty } = getEdgeCurvePoints(
    source,
    target,
    edge.sourcePort,
    edge.targetPort
  )

  const progress = Math.min(1, Math.max(0.02, runtimeEdgeProgress.get(edge.id) ?? 1))

  ctx.save()
  if (dimmed) {
    ctx.globalAlpha = 0.2
  }

  // Soft selection / hover glow
  if (isSelected || isHovered) {
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty)
    ctx.strokeStyle = isSelected ? 'rgba(56, 189, 248, 0.42)' : 'rgba(148, 163, 184, 0.25)'
    ctx.lineWidth = isSelected ? 7 : 5
    ctx.lineCap = 'round'
    ctx.stroke()
    ctx.restore()
  }

  const branchColor = edge.branch === 'yes' ? '#34d399' : edge.branch === 'no' ? '#fb7185' : null

  const startColor = branchColor ?? (source.kind === 'decision' ? '#fbbf24' : '#38bdf8')
  const endColor = branchColor ?? (target.kind === 'decision' ? '#fbbf24' : '#a78bfa')

  const grad = ctx.createLinearGradient(sx, sy, tx, ty)
  grad.addColorStop(0, startColor)
  grad.addColorStop(1, endColor)

  // Draw progressive curve segments during draw-in, or full bezier once complete
  ctx.save()
  ctx.beginPath()
  if (progress >= 0.99) {
    ctx.moveTo(sx, sy)
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty)
  } else {
    const steps = 24
    ctx.moveTo(sx, sy)
    for (let i = 1; i <= steps; i++) {
      const t = (i / steps) * progress
      const pt = pointOnCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, t)
      ctx.lineTo(pt.x, pt.y)
    }
  }
  ctx.strokeStyle = grad
  // Multiply alpha so dimmed edges stay properly dimmed
  ctx.globalAlpha *= isSelected ? 1 : isHovered ? 0.94 : 0.78
  ctx.lineWidth = isSelected ? 2.6 : isHovered ? 2.2 : 1.85
  ctx.stroke()
  ctx.restore()

  if (progress >= 0.98) {
    const size = isSelected ? 9.5 : 8

    // Arrowhead at target port
    const endTan = tangentOnCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.98)
    drawArrowhead(ctx, tx, ty, Math.atan2(endTan.dy, endTan.dx), size, endColor)

    // Second arrowhead at source port when bidirectional (A ↔ B)
    if (edge.bidirectional) {
      const startTan = tangentOnCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.02)
      drawArrowhead(ctx, sx, sy, Math.atan2(-startTan.dy, -startTan.dx), size, startColor)
    }

    // Binary decision badge ("Yes" / "No") at curve midpoint
    if (edge.branch) {
      const mid = pointOnCubicBezier(sx, sy, c1x, c1y, c2x, c2y, tx, ty, 0.5)
      const label = edge.branch === 'yes' ? 'Yes' : 'No'
      const badgeColor = edge.branch === 'yes' ? '#34d399' : '#fb7185'

      ctx.save()
      ctx.font = '600 11px Inter, system-ui, -apple-system, sans-serif'
      const textW = ctx.measureText(label).width
      const boxW = textW + 16
      const boxH = 20

      roundRectPath(ctx, mid.x - boxW / 2, mid.y - boxH / 2, boxW, boxH, 10)
      ctx.fillStyle = 'rgba(11, 15, 26, 0.92)'
      ctx.fill()
      ctx.lineWidth = isSelected ? 1.8 : 1.2
      ctx.strokeStyle = badgeColor
      ctx.stroke()

      ctx.fillStyle = badgeColor
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, mid.x, mid.y + 0.5)
      ctx.restore()
    }
  }
  ctx.restore()
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  node: FlowNode,
  isSelected: boolean,
  isHovered: boolean,
  isEditing: boolean,
  showPorts: boolean,
  hoveredPortSide: PortSide | null,
  snapPortSide: PortSide | null,
  dimmed: boolean,
  isFocusedPresentation: boolean,
  portalLabel: string | undefined
): void {
  const s = getNodeScale(node)
  const w = node.width * s
  const h = node.height * s
  const hw = w / 2
  const hh = h / 2

  const isDecision = node.kind === 'decision'
  const accent = isDecision ? '#fbbf24' : '#38bdf8'
  const portal = runtimePortal.current
  const isDiveTarget = Boolean(portal && !portal.swapped && portal.diveNodeId === node.id)
  const diveFade = isDiveTarget
    ? Math.max(0, 1 - Math.max(0, portal!.diveProgress - 0.28) / 0.62)
    : 1

  ctx.save()
  if (dimmed) {
    const extraDim = portal && !portal.swapped ? Math.max(0, 1 - portal.diveProgress * 1.4) : 1
    ctx.globalAlpha *= 0.3 * extraDim
  }

  // Only apply expensive shadowBlur when active/highlighted/focused
  if (isFocusedPresentation || isSelected || isHovered) {
    ctx.shadowColor = accent
    ctx.shadowBlur = isFocusedPresentation ? 26 : isSelected ? 18 : 12
    ctx.shadowOffsetY = 3
  }

  // Body fill gradient
  const grad = ctx.createLinearGradient(node.x - hw, node.y - hh, node.x + hw, node.y + hh)
  if (isDecision) {
    grad.addColorStop(0, 'rgba(42, 33, 22, 0.92)')
    grad.addColorStop(1, 'rgba(17, 24, 39, 0.95)')
  } else {
    grad.addColorStop(0, 'rgba(20, 32, 54, 0.92)')
    grad.addColorStop(1, 'rgba(13, 19, 34, 0.96)')
  }

  if (isDecision) {
    diamondPath(ctx, node.x, node.y, hw, hh)
  } else {
    roundRectPath(ctx, node.x - hw, node.y - hh, w, h, 14)
  }

  ctx.fillStyle = grad
  ctx.fill()

  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0
  ctx.lineWidth = isFocusedPresentation || isSelected ? 2.4 : isHovered ? 2 : 1.5
  ctx.strokeStyle =
    isFocusedPresentation || isSelected || isHovered
      ? accent
      : isDecision
        ? 'rgba(251, 191, 36, 0.55)'
        : 'rgba(56, 189, 248, 0.55)'
  ctx.stroke()

  if (!isEditing && diveFade > 0.01) {
    ctx.save()
    ctx.globalAlpha *= diveFade
    const label = node.text.trim() || (isDecision ? 'Decision?' : 'New idea')
    const font = `500 ${(11.5 * s).toFixed(1)}px Inter, system-ui, -apple-system, sans-serif`
    ctx.font = font
    ctx.fillStyle = node.text.trim() ? '#f1f5f9' : '#64748b'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    const maxTextW = isDecision ? w * 0.6 : w - 24
    const lines = wrapText(ctx, label, maxTextW, font)
    const lineHeight = 15.5 * s
    const startY = node.y - ((lines.length - 1) * lineHeight) / 2

    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i]!, node.x, startY + i * lineHeight)
    }
    ctx.restore()
  }

  // Subtle note indicator dot when node has extended notes
  if (node.notes?.trim() && diveFade > 0.05) {
    ctx.save()
    ctx.globalAlpha *= diveFade
    ctx.beginPath()
    if (isDecision) {
      ctx.arc(node.x, node.y - hh + 14, 3.2, 0, Math.PI * 2)
    } else {
      ctx.arc(node.x + hw - 12, node.y - hh + 12, 3.2, 0, Math.PI * 2)
    }
    ctx.fillStyle = '#a78bfa'
    ctx.fill()
    ctx.restore()
  }

  // Spec status badge on the upper-left (the notes dot owns the upper-right / top vertex)
  if (node.status && diveFade > 0.05) {
    const isOpen = node.status === 'open'
    const color = isOpen ? '#fb923c' : '#34d399'
    const bx = isDecision ? node.x - hw * 0.5 : node.x - hw + 13
    const by = isDecision ? node.y - hh * 0.5 : node.y - hh + 13
    ctx.save()
    ctx.globalAlpha *= diveFade
    ctx.beginPath()
    ctx.arc(bx, by, 7.5 * s, 0, Math.PI * 2)
    ctx.fillStyle = '#0f172a'
    ctx.fill()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = color
    ctx.stroke()
    ctx.font = `700 ${(9.5 * s).toFixed(1)}px Inter, system-ui, -apple-system, sans-serif`
    ctx.fillStyle = color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(isOpen ? '?' : '✓', bx, by + 0.5)
    ctx.restore()
  }

  // Subtle portal badge below blocks that dive into another View/Presentation
  if (portalLabel && diveFade > 0.05) {
    ctx.save()
    ctx.globalAlpha *= diveFade
    const badgeFont = '600 10px Inter, system-ui, -apple-system, sans-serif'
    ctx.font = badgeFont
    const badgeText = `↘ ${portalLabel}`
    const tw = ctx.measureText(badgeText).width
    const bw = Math.min(200, tw + 16)
    const bh = 19
    const by = node.y + hh + 13

    roundRectPath(ctx, node.x - bw / 2, by - bh / 2, bw, bh, 9.5)
    ctx.fillStyle = isFocusedPresentation ? 'rgba(76, 29, 149, 0.92)' : 'rgba(20, 18, 42, 0.88)'
    ctx.fill()
    ctx.lineWidth = isFocusedPresentation ? 1.4 : 1.1
    ctx.strokeStyle = isFocusedPresentation ? '#c4b5fd' : 'rgba(167, 139, 250, 0.6)'
    ctx.stroke()

    ctx.fillStyle = '#ddd6fe'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(badgeText, node.x, by + 0.5, bw - 10)
    ctx.restore()
  }

  // Connection ports on hover / selection / while connecting
  if (showPorts) {
    for (const side of PORT_SIDES) {
      const pt = getNodePortPosition(node, side)
      const activePort = hoveredPortSide === side || snapPortSide === side
      const radius = activePort ? 6 : 4.5

      const portAccent =
        isDecision && side === 'right'
          ? '#34d399'
          : isDecision && side === 'bottom'
            ? '#fb7185'
            : accent

      ctx.beginPath()
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2)
      ctx.fillStyle = activePort ? portAccent : '#0f172a'
      ctx.fill()
      ctx.lineWidth = 1.8
      ctx.strokeStyle = portAccent
      ctx.stroke()

      if (isDecision && (side === 'right' || side === 'bottom')) {
        ctx.font = '600 10px Inter, system-ui, -apple-system, sans-serif'
        ctx.fillStyle = portAccent
        ctx.textAlign = side === 'right' ? 'left' : 'center'
        ctx.textBaseline = 'middle'
        if (side === 'right') {
          ctx.fillText('Yes', pt.x + 10, pt.y)
        } else {
          ctx.fillText('No', pt.x, pt.y + 14)
        }
      }
    }
  }

  ctx.restore()
}

function drawPlacementGhost(
  ctx: CanvasRenderingContext2D,
  kind: NodeKind,
  worldX: number,
  worldY: number
): void {
  const isDecision = kind === 'decision'
  const w = isDecision ? 168 : 176
  const h = isDecision ? 112 : 76
  const hw = w / 2
  const hh = h / 2
  const color = isDecision ? '#fbbf24' : '#38bdf8'

  ctx.save()
  ctx.globalAlpha = 0.5
  ctx.setLineDash([6, 5])
  if (isDecision) {
    diamondPath(ctx, worldX, worldY, hw, hh)
  } else {
    roundRectPath(ctx, worldX - hw, worldY - hh, w, h, 14)
  }
  ctx.fillStyle = isDecision ? 'rgba(251, 191, 36, 0.08)' : 'rgba(56, 189, 248, 0.08)'
  ctx.fill()
  ctx.lineWidth = 1.6
  ctx.strokeStyle = color
  ctx.stroke()

  ctx.setLineDash([])
  ctx.font = '500 12px Inter, system-ui, -apple-system, sans-serif'
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(isDecision ? 'Click to place Decision' : 'Click to place Idea', worldX, worldY)
  ctx.restore()
}

function drawConnectPreview(
  ctx: CanvasRenderingContext2D,
  source: FlowNode,
  sourcePort: PortSide,
  worldX: number,
  worldY: number,
  time: number
): void {
  const start = getNodePortPosition(source, sourcePort)
  const sn = getPortNormal(sourcePort)
  const dist = Math.hypot(worldX - start.x, worldY - start.y)
  const handle = Math.max(40, Math.min(120, dist * 0.4))

  const previewColor =
    source.kind === 'decision'
      ? sourcePort === 'right'
        ? '#34d399'
        : sourcePort === 'bottom' || sourcePort === 'left'
          ? '#fb7185'
          : '#fbbf24'
      : '#38bdf8'

  ctx.save()
  ctx.beginPath()
  ctx.moveTo(start.x, start.y)
  ctx.quadraticCurveTo(start.x + sn.nx * handle, start.y + sn.ny * handle, worldX, worldY)
  ctx.setLineDash([7, 6])
  ctx.lineDashOffset = -time * 40
  ctx.strokeStyle = previewColor
  ctx.lineWidth = 2.2
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(worldX, worldY, 5, 0, Math.PI * 2)
  ctx.fillStyle = previewColor
  ctx.fill()
  ctx.restore()
}

export function renderCanvas(ctx: CanvasRenderingContext2D, state: RenderState): void {
  const { width, height, camera, nodes, edges, time } = state

  // 1. Clean dark blue radial background (cached per viewport size)
  if (!cachedBg || cachedBg.width !== width || cachedBg.height !== height) {
    const grad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.42,
      40,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.78
    )
    grad.addColorStop(0, '#111827')
    grad.addColorStop(1, '#080b12')
    cachedBg = { width, height, grad }
  }
  ctx.fillStyle = cachedBg.grad
  ctx.fillRect(0, 0, width, height)

  // 2. World transform
  ctx.save()
  if (runtimePortal.current) {
    ctx.globalAlpha = Math.max(0, Math.min(1, runtimePortal.current.sceneAlpha))
  }
  ctx.translate(width / 2, height / 2)
  ctx.scale(camera.zoom, camera.zoom)
  ctx.translate(-camera.x, -camera.y)

  const nodeMap = new Map<string, FlowNode>()
  for (const n of nodes) nodeMap.set(n.id, n)

  // 3. Edges
  for (const edge of edges) {
    const source = nodeMap.get(edge.source)
    const target = nodeMap.get(edge.target)
    if (!source || !target) continue

    const dimmed =
      state.isPresenting &&
      state.presentationNodeId !== null &&
      edge.source !== state.presentationNodeId &&
      edge.target !== state.presentationNodeId

    drawEdge(
      ctx,
      edge,
      source,
      target,
      !state.isPresenting && edge.id === state.selectedEdgeId,
      !state.isPresenting && edge.id === state.hoveredEdgeId,
      dimmed
    )
  }

  // 4. Connection preview
  if (!state.isPresenting && state.connectPreview) {
    const source = nodeMap.get(state.connectPreview.sourceId)
    if (source) {
      drawConnectPreview(
        ctx,
        source,
        state.connectPreview.sourcePort,
        state.connectPreview.worldX,
        state.connectPreview.worldY,
        time
      )
    }
  }

  // 5. Ghost placement preview
  if (!state.isPresenting && state.placementPreview) {
    drawPlacementGhost(
      ctx,
      state.placementPreview.kind,
      state.placementPreview.worldX,
      state.placementPreview.worldY
    )
  }

  // 6. Nodes (focused/selected/hovered on top)
  const ordered = [...nodes].sort((a, b) => {
    const score = (n: FlowNode) =>
      n.id === state.presentationNodeId
        ? 3
        : n.id === state.selectedNodeId
          ? 2
          : n.id === state.hoveredNodeId
            ? 1
            : 0
    return score(a) - score(b)
  })

  const isConnecting = !state.isPresenting && state.connectPreview !== null

  for (const node of ordered) {
    const isFocusedPresentation = state.isPresenting && node.id === state.presentationNodeId
    const dimmed = state.isPresenting && state.presentationNodeId !== null && !isFocusedPresentation

    const isSelected = !state.isPresenting && node.id === state.selectedNodeId
    const isHovered = !state.isPresenting && node.id === state.hoveredNodeId
    const isSnapNode = !state.isPresenting && state.connectPreview?.snapNodeId === node.id
    const showPorts = !state.isPresenting && (isSelected || isHovered || isConnecting)

    drawNode(
      ctx,
      node,
      isSelected,
      isHovered,
      !state.isPresenting && node.id === state.editingNodeId,
      showPorts,
      state.hoveredPort?.nodeId === node.id ? state.hoveredPort.side : null,
      isSnapNode ? (state.connectPreview?.snapPort ?? null) : null,
      dimmed,
      isFocusedPresentation,
      state.portalLabels[node.id]
    )
  }

  ctx.restore()

  // 7. Clean borderless floating context title in screen space during portal transitions
  const portal = runtimePortal.current
  if (portal && portal.titleAlpha > 0.01) {
    ctx.save()
    ctx.globalAlpha = Math.max(0, Math.min(1, portal.titleAlpha))
    ctx.translate(width / 2, height / 2)
    ctx.scale(portal.titleScale, portal.titleScale)

    const kicker = portal.direction === 'in' ? 'ENTERING CONTEXT' : 'RETURNING TO CONTEXT'
    ctx.font = '600 11px Inter, system-ui, -apple-system, sans-serif'
    ctx.fillStyle = portal.direction === 'in' ? '#7dd3fc' : '#c4b5fd'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(kicker, 0, -18)

    ctx.font = '700 26px Inter, system-ui, -apple-system, sans-serif'
    ctx.fillStyle = '#f8fafc'
    ctx.fillText(portal.targetViewName, 0, 12)
    ctx.restore()
  }
}
