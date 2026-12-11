import { describe, expect, it } from 'vitest'
import type { EvidenceRecord } from '../types'
import { DATA_VERSION } from '../types'
import { metadataChecks } from './forensics'

const base: EvidenceRecord = { version: DATA_VERSION, id: 'e1', caseId: 'c1', filename: 'photo.jpg', mimeType: 'image/jpeg', kind: 'image', size: 10, importedAt: '2026-06-10T00:00:00Z', fileLastModified: '2026-06-05T00:00:00Z', sha256: '', originalBlob: new Blob(['x']), metadata: { c2paDetected: false, warnings: [] }, context: { description: '', source: '', firstSeenAt: '', accounts: '', privateNotes: '' } }
const withMeta = (metadata: Partial<EvidenceRecord['metadata']>, extra: Partial<EvidenceRecord> = {}): EvidenceRecord => ({ ...base, ...extra, metadata: { ...base.metadata, ...metadata } })
const find = (record: EvidenceRecord, label: string) => metadataChecks(record).find(check => check.label === label)!

describe('metadata consistency checks', () => {
  it('flags known editing software', () => {
    expect(find(withMeta({ software: 'Adobe Photoshop 25.0' }), 'Editing software').status).toBe('Inconsistent')
    expect(find(withMeta({ software: 'iOS 17.4' }), 'Editing software').status).toBe('Available')
  })

  it('flags a capture time after the file was last modified', () => {
    expect(find(withMeta({ capturedAt: '2026-06-08T00:00:00Z' }), 'Timestamp order').status).toBe('Inconsistent')
    expect(find(withMeta({ capturedAt: '2026-06-01T00:00:00Z' }), 'Timestamp order').status).toBe('Available')
  })

  it('flags a capture time in the future relative to import', () => {
    expect(find(withMeta({ capturedAt: '2027-01-01T00:00:00Z' }, { fileLastModified: '2027-02-01T00:00:00Z' }), 'Timestamp order').status).toBe('Inconsistent')
  })

  it('treats stripped metadata as not present rather than suspicious', () => {
    const checks = metadataChecks(base)
    expect(checks.every(check => check.status !== 'Inconsistent')).toBe(true)
    expect(find(base, 'Camera metadata').status).toBe('Not present')
  })

  it('reports partial camera metadata as inconclusive', () => {
    expect(find(withMeta({ cameraMake: 'Apple', cameraModel: 'iPhone 15' }), 'Camera metadata').status).toBe('Inconclusive')
    expect(find(withMeta({ cameraMake: 'Apple', cameraModel: 'iPhone 15', capturedAt: '2026-06-01T00:00:00Z' }), 'Camera metadata').status).toBe('Available')
  })

  it('marks non-image evidence as unsupported', () => {
    expect(metadataChecks({ ...base, kind: 'video' })[0].status).toBe('Unsupported')
  })
})
