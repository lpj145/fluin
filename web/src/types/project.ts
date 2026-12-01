export type NodeKind = 'idea' | 'decision'

export type PortSide = 'top' | 'right' | 'bottom' | 'left'

export interface PresentationLink {
  presentationId: string
  frameId: string
}

export interface PresentationFrame {
  id: string
  viewId: string
  nodeId: string
  /** Optional jump from this frame to a specific frame of another presentation */
  linkTo?: PresentationLink | null
}

export interface Presentation {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  frames: PresentationFrame[]
}

export interface FlowNode {
  id: string
  kind: NodeKind
  text: string
  /** Optional extended notes shown on demand or during presentation */
  notes?: string
  x: number
  y: number
  width: number
  height: number
}

export interface FlowEdge {
  id: string
  source: string
  target: string
  sourcePort?: PortSide
  targetPort?: PortSide
  /** Binary decision outcome when source node is a decision */
  branch?: 'yes' | 'no'
}

export interface ProjectView {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  nodes: FlowNode[]
  edges: FlowEdge[]
}

export interface Project {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  activeViewId: string | null
  views: ProjectView[]
  presentations: Presentation[]
}

export interface CameraState {
  x: number
  y: number
  zoom: number
  targetX: number
  targetY: number
  targetZoom: number
}
