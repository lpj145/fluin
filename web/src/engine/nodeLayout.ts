import type { NodeKind } from '../types/project'

export function computeNodeDimensions(
  kind: NodeKind,
  text: string
): { width: number; height: number } {
  const clean = text.trim() || (kind === 'idea' ? 'Nova ideia' : 'Decisão?')
  const chars = clean.length

  if (kind === 'idea') {
    const width = Math.max(176, Math.min(280, 120 + Math.min(chars, 42) * 3.8))
    const charsPerLine = Math.max(16, Math.floor((width - 28) / 7.5))
    const rawLines = clean.split('\n')
    let totalLines = 0
    for (const line of rawLines) {
      totalLines += Math.max(1, Math.ceil(line.length / charsPerLine))
    }
    const clampedLines = Math.max(1, Math.min(3, totalLines))
    const height = Math.max(74, 44 + clampedLines * 20)
    return { width: Math.round(width), height: Math.round(height) }
  }

  const width = Math.max(168, Math.min(256, 136 + Math.min(chars, 36) * 3.4))
  const charsPerLine = Math.max(11, Math.floor((width * 0.56) / 7.5))
  const rawLines = clean.split('\n')
  let totalLines = 0
  for (const line of rawLines) {
    totalLines += Math.max(1, Math.ceil(line.length / charsPerLine))
  }
  const clampedLines = Math.max(1, Math.min(3, totalLines))
  const height = Math.max(112, 78 + clampedLines * 22)
  return { width: Math.round(width), height: Math.round(height) }
}
