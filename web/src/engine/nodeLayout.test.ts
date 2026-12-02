import { describe, expect, it } from 'vitest'
import cases from '../../../backend/tests/fixtures/node_dimensions.json'
import type { NodeKind } from '../types/project'
import { computeNodeDimensions } from './nodeLayout'

describe('computeNodeDimensions', () => {
  // The backend (agents via MCP) computes node sizes with a Rust port of this function;
  // both sides are checked against the same fixture so they never drift apart.
  it('matches the fixture shared with the backend', () => {
    expect(cases.length).toBeGreaterThan(0)
    for (const c of cases) {
      expect(
        computeNodeDimensions(c.kind as NodeKind, c.text),
        `${c.kind} ${JSON.stringify(c.text)}`
      ).toEqual({
        width: c.width,
        height: c.height,
      })
    }
  })
})
