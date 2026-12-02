import { describe, expect, it } from 'vitest'
import { contentFingerprint } from './persistence'
import { remoteProject } from './testServer'

describe('contentFingerprint', () => {
  it('is unchanged for projects without statuses (stored demo fingerprints stay valid)', () => {
    expect(contentFingerprint(remoteProject('p1', 'Spec'))).toBe('126:9zxql7')
  })

  it('changes when only a node status changes', () => {
    const plain = remoteProject('p1', 'Spec')
    const open = remoteProject('p1', 'Spec')
    open.views[0]!.nodes[0]!.status = 'open'
    const done = remoteProject('p1', 'Spec')
    done.views[0]!.nodes[0]!.status = 'implemented'
    const prints = new Set([plain, open, done].map(contentFingerprint))
    expect(prints.size).toBe(3)
  })
})
