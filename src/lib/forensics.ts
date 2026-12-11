import type { EvidenceRecord, SignalStatus } from '../types'

export interface ConsistencyCheck { label: string; status: SignalStatus; detail: string }

const DAY = 24 * 60 * 60 * 1000
const EDITING_SOFTWARE = /photoshop|lightroom|gimp|affinity|pixelmator|snapseed|picsart|facetune|faceapp|canva|meitu|airbrush|fotor|paint\.net|krita|befunky|polarr|vsco|remini|lensa|photopea|luminar|capture one/i

const time = (value?: string) => { if (!value) return undefined; const parsed = new Date(value).getTime(); return Number.isNaN(parsed) ? undefined : parsed }

/**
 * Heuristic checks on the metadata trace already reads. Each result is a prompt for closer review,
 * never a finding that content is authentic or manipulated.
 */
export function metadataChecks(evidence: EvidenceRecord): ConsistencyCheck[] {
  if (evidence.kind !== 'image') return [{ label: 'Metadata consistency', status: 'Unsupported', detail: `Consistency checks currently cover images only, not ${evidence.kind === 'pdf' ? 'PDFs' : `${evidence.kind} files`}.` }]
  const { software, capturedAt, cameraMake, cameraModel } = evidence.metadata
  const checks: ConsistencyCheck[] = []

  if (software && EDITING_SOFTWARE.test(software)) checks.push({ label: 'Editing software', status: 'Inconsistent', detail: `Metadata names editing software ("${software}"). The file was saved by an editor at some point. This does not show what, if anything, was changed.` })
  else if (software) checks.push({ label: 'Editing software', status: 'Available', detail: `Saved by "${software}". This is not a known photo editor.` })
  else checks.push({ label: 'Editing software', status: 'Not present', detail: 'No software name is recorded in the metadata.' })

  const captured = time(capturedAt); const modified = time(evidence.fileLastModified); const imported = time(evidence.importedAt)
  if (captured === undefined) checks.push({ label: 'Timestamp order', status: 'Not present', detail: 'No embedded capture time, so timestamps cannot be compared.' })
  else if (imported !== undefined && captured > imported + DAY) checks.push({ label: 'Timestamp order', status: 'Inconsistent', detail: 'The embedded capture time is in the future relative to when the file was imported. The device clock may have been wrong, or the metadata was edited.' })
  else if (modified !== undefined && captured > modified + DAY) checks.push({ label: 'Timestamp order', status: 'Inconsistent', detail: 'The embedded capture time is more than a day after the file was last modified, which should not normally happen.' })
  else checks.push({ label: 'Timestamp order', status: 'Available', detail: 'The capture time comes before the file\'s last-modified and import times.' })

  const camera = [cameraMake, cameraModel].filter(Boolean).join(' ')
  if (!camera && captured === undefined) checks.push({ label: 'Camera metadata', status: 'Not present', detail: 'No camera details. This is typical of screenshots and of images sent through messaging or social apps, which remove metadata. On its own it is neither suspicious nor reassuring.' })
  else if (!camera || captured === undefined) checks.push({ label: 'Camera metadata', status: 'Inconclusive', detail: `Only partial camera metadata is present (${camera ? `device "${camera}" but no capture time` : 'a capture time but no device'}). Some apps write partial metadata, and editing can remove some fields.` })
  else checks.push({ label: 'Camera metadata', status: 'Available', detail: `Recorded device: ${camera}.` })

  return checks
}

/**
 * Error level analysis: re-save the image as JPEG at a fixed quality and amplify the per-pixel difference.
 * Regions saved a different number of times (for example pasted or retouched areas) can stand out.
 * Browser only; the original Blob is never modified.
 */
export async function errorLevelAnalysis(blob: Blob, quality = 0.9, amplify = 20, maxSize = 1600): Promise<Blob> {
  const source = await createImageBitmap(blob)
  const scale = Math.min(1, maxSize / Math.max(source.width, source.height))
  const width = Math.max(1, Math.round(source.width * scale)); const height = Math.max(1, Math.round(source.height * scale))
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Canvas is not available')
  context.drawImage(source, 0, 0, width, height); source.close()
  const original = context.getImageData(0, 0, width, height)
  const resaved = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not re-encode the image')), 'image/jpeg', quality))
  const recompressed = await createImageBitmap(resaved)
  context.clearRect(0, 0, width, height); context.drawImage(recompressed, 0, 0); recompressed.close()
  const compared = context.getImageData(0, 0, width, height)
  const output = context.createImageData(width, height)
  for (let i = 0; i < original.data.length; i += 4) {
    const difference = Math.max(Math.abs(original.data[i] - compared.data[i]), Math.abs(original.data[i + 1] - compared.data[i + 1]), Math.abs(original.data[i + 2] - compared.data[i + 2]))
    const level = Math.min(255, difference * amplify)
    output.data[i] = level; output.data[i + 1] = Math.round(level * 0.55); output.data[i + 2] = Math.round(level * 0.75); output.data[i + 3] = 255
  }
  context.putImageData(output, 0, 0)
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not render the analysis')), 'image/png'))
}
