import JSZip from 'jszip'
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage } from 'pdf-lib'
import type { CaseRecord, DerivedFileRecord, EvidenceRecord, ExportManifest, ExportManifestFile, TimelineEntry } from '../types'
import { sha256Blob } from './hash'
import { metadataChecks } from './forensics'

const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]+/g, '_')

export function selectedTimeline(caseRecord: CaseRecord): TimelineEntry[] {
  return caseRecord.timeline.filter(item => caseRecord.report.timelineIds.includes(item.id))
}

const PAGE_SIZE: [number, number] = [612, 792]
const MARGIN = 54
const CONTENT_WIDTH = PAGE_SIZE[0] - MARGIN * 2
const BOTTOM = 64

/** Standard PDF fonts only encode WinAnsi, so map common punctuation and replace anything else. */
const pdfSafe = (text: string) => text.normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\t/g, ' ').replace(/[^\n\x20-\x7E\xA0-\xFF]/g, '?')

function wrapText(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of pdfSafe(text).split(/\r?\n/)) {
    let line = ''
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue }
      if (line) lines.push(line)
      let rest = word
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--
        lines.push(rest.slice(0, cut)); rest = rest.slice(cut)
      }
      line = rest
    }
    lines.push(line)
  }
  return lines
}

const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((value, index) => bytes[index] === value)

/** Re-encode through the browser decoder so EXIF orientation and formats like WebP or GIF render. Returns undefined outside a browser. */
async function rasterize(blob: Blob): Promise<Uint8Array | undefined> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return undefined
  try {
    const bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return undefined
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close()
    const output = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
    return output ? new Uint8Array(await output.arrayBuffer()) : undefined
  } catch { return undefined }
}

async function embedImage(pdf: PDFDocument, blob: Blob): Promise<PDFImage | undefined> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const isPng = startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])
  if (isPng) { try { return await pdf.embedPng(bytes) } catch { /* fall through to rasterizing */ } }
  const raster = await rasterize(blob)
  if (raster) { try { return await pdf.embedJpg(raster) } catch { /* fall through */ } }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) { try { return await pdf.embedJpg(bytes) } catch { /* not embeddable */ } }
  return undefined
}

/** The copy chosen for export: the redacted working copy when selected and available, otherwise the original. */
export function chosenCopy(caseRecord: CaseRecord, item: EvidenceRecord, derived: DerivedFileRecord[]): DerivedFileRecord | undefined {
  const working = derived.filter(file => file.evidenceId === item.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  return (caseRecord.report.copyChoice[item.id] ?? 'original') === 'working-copy' ? working : undefined
}

const formatDate = (value?: string) => { if (!value) return 'Not supplied'; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString() }

export async function generateReportPdf(caseRecord: CaseRecord, evidence: EvidenceRecord[], derived: DerivedFileRecord[] = []): Promise<Blob> {
  const pdf = await PDFDocument.create()
  pdf.setTitle(pdfSafe(`${caseRecord.title} - trace report`)); pdf.setCreator('trace'); pdf.setProducer('trace (generated locally)')
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const mono = await pdf.embedFont(StandardFonts.Courier)
  const pink = rgb(0.73, 0.27, 0.45)
  const dark = rgb(0.12, 0.11, 0.12)
  const muted = rgb(0.38, 0.36, 0.38)
  const rule = rgb(0.82, 0.8, 0.81)
  const exportedAt = new Date()
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'
  let page = pdf.addPage(PAGE_SIZE); let y = PAGE_SIZE[1] - 62
  const newPage = () => { page = pdf.addPage(PAGE_SIZE); y = PAGE_SIZE[1] - 62 }
  const ensure = (height: number) => { if (y - height < BOTTOM) newPage() }
  const draw = (text: string, size = 10, font: PDFFont = regular, color = dark, indent = 0) => {
    for (const line of wrapText(text, font, size, CONTENT_WIDTH - indent)) { ensure(size + 6); page.drawText(line, { x: MARGIN + indent, y, size, font, color }); y -= size + 6 }
  }
  const heading = (text: string, size = 15) => { ensure(size + 40); y -= 8; draw(text, size, bold); page.drawLine({ start: { x: MARGIN, y: y + 3 }, end: { x: MARGIN + CONTENT_WIDTH, y: y + 3 }, thickness: 0.6, color: rule }); y -= 12 }
  const field = (label: string, value: string, font: PDFFont = regular, size = 9) => draw(`${label}: ${value}`, size, font, muted)

  draw('trace', 24, bold, pink); draw(caseRecord.title, 22, bold); y -= 4
  field('Report generated', `${exportedAt.toLocaleString()} (${timeZone}) / ${exportedAt.toISOString()}`)
  field('Case created', formatDate(caseRecord.createdAt))
  field('Exhibits', String(evidence.length))
  field('Integrity method', 'SHA-256 calculated locally in the browser when each file was imported')
  y -= 6
  draw(caseRecord.description || 'No case summary was included.', 11)

  const timeline = selectedTimeline(caseRecord)
  if (timeline.length) {
    heading('Timeline')
    for (const item of timeline) {
      draw(`${item.occurredAt ? formatDate(item.occurredAt) : 'Date not supplied'}  -  ${item.title}`, 11, bold)
      if (item.description) draw(item.description, 10, regular, dark, 12)
      const linked = item.evidenceIds.map(id => evidence.findIndex(file => file.id === id)).filter(index => index >= 0).map(index => `Exhibit ${index + 1}`)
      if (linked.length) draw(`Linked: ${linked.join(', ')}`, 9, regular, muted, 12)
      y -= 4
    }
  }

  heading('Exhibits')
  for (const [index, item] of evidence.entries()) {
    const copy = chosenCopy(caseRecord, item, derived)
    ensure(80)
    draw(`Exhibit ${index + 1}: ${item.filename}`, 12, bold)
    if (copy) draw('Shown as a redacted working copy. The original file is preserved unchanged and its hash is listed below.', 9, regular, pink)
    draw(item.context.description || 'No caption supplied.', 10)
    if (item.kind === 'image') {
      const image = await embedImage(pdf, copy?.blob ?? item.originalBlob)
      if (image) {
        const maxHeight = 360
        const scale = Math.min(1, CONTENT_WIDTH / image.width, maxHeight / image.height)
        const width = image.width * scale; const height = image.height * scale
        ensure(height + 16); y -= 4
        page.drawImage(image, { x: MARGIN, y: y - height, width, height })
        page.drawRectangle({ x: MARGIN, y: y - height, width, height, borderColor: rule, borderWidth: 0.6 })
        y -= height + 12
      } else draw('This image format could not be rendered in the PDF. The file is included in the ZIP package.', 9, regular, muted)
    } else draw(`${item.kind.toUpperCase()} file: not rendered in this report. Include the ZIP package to provide the file itself.`, 9, regular, muted)
    if (caseRecord.report.includeContext) {
      field('Source', item.context.source || 'Not supplied')
      field('First seen', item.context.firstSeenAt ? formatDate(item.context.firstSeenAt) : 'Not supplied')
      field('Accounts involved', item.context.accounts || 'Not supplied')
    }
    if (caseRecord.report.includeNotes && item.context.privateNotes) draw(`Included note: ${item.context.privateNotes}`, 9)
    if (caseRecord.report.includeMetadata) {
      field('File', `${item.mimeType || 'unknown type'}, ${item.size.toLocaleString()} bytes`)
      field('File last modified', formatDate(item.fileLastModified))
      field('Imported into trace', formatDate(item.importedAt))
      if (item.metadata.width && item.metadata.height) field('Dimensions', `${item.metadata.width} x ${item.metadata.height} px`)
      if (item.metadata.capturedAt) field('Capture time in metadata', formatDate(item.metadata.capturedAt))
      if (item.metadata.cameraMake || item.metadata.cameraModel) field('Device in metadata', [item.metadata.cameraMake, item.metadata.cameraModel].filter(Boolean).join(' '))
      if (item.metadata.software) field('Software in metadata', item.metadata.software)
      const flagged = metadataChecks(item).filter(check => check.status === 'Inconsistent')
      if (item.kind === 'image') draw(flagged.length ? `Consistency checks flagged for review: ${flagged.map(check => `${check.label} - ${check.detail}`).join(' ')}` : 'Consistency checks: no metadata inconsistencies flagged (this does not establish authenticity).', 9, regular, flagged.length ? pink : muted)
    }
    if (caseRecord.report.includeHashes) {
      field('SHA-256 of original', item.sha256 || 'Not calculated', mono, 8)
      if (copy) field('SHA-256 of redacted copy', copy.sha256, mono, 8)
    }
    y -= 12
  }

  ensure(110)
  heading('Limitations', 13)
  draw('trace records integrity without judging whether content is true. A SHA-256 match shows that a file is byte-for-byte identical to the file imported; it does not show when, where or by whom the content was created. Metadata may be absent, altered or unsupported. Consistency checks are automated heuristics: a flag does not prove editing and a clean result does not prove authenticity. This report is not legal advice or a forensic determination.', 9, regular, muted)

  ensure(150)
  heading('Preserving and reporting (United States)', 13)
  const guidance = [
    'Keep the original devices, accounts and files unchanged. Ask each platform to preserve the content and account records; law enforcement can send a formal preservation request (18 U.S.C. § 2703(f)).',
    'Report threats, stalking and harassment to local police. Online threats, extortion and sextortion can also be reported to the FBI at tips.fbi.gov or ic3.gov.',
    'Sexual images of anyone under 18: NCMEC CyberTipline (report.cybertip.org) and Take It Down (takeitdown.ncmec.org). Intimate images of adults shared without consent: StopNCII.org.',
    'Support: National Domestic Violence Hotline 1-800-799-7233 (thehotline.org). 988 Suicide & Crisis Lifeline: call or text 988. In immediate danger, call 911.',
  ]
  for (const text of guidance) { draw(`-  ${text}`, 9, regular, muted); y -= 1 }

  newPage()
  draw('Declaration authenticating electronic records', 16, bold); y -= 2
  draw('Template for U.S. use. It is written as testimony from a witness with knowledge (Federal Rule of Evidence 901(b)(1) and state equivalents), and the hash values help identify the exact files (compare Rule 902(14)). Federal courts and many states accept unsworn declarations under penalty of perjury (28 U.S.C. § 1746); some courts and agencies require a notarized affidavit instead. Records held by a platform, such as account ownership or message logs, usually need a separate records-custodian certification from that platform (Rule 902(11)). Check what is required with your attorney, a victim advocate or the prosecutor before signing.', 8, regular, muted)
  y -= 8
  const blank = '______________________________'
  draw(`I, ${blank} (full name), declare as follows:`, 10); y -= 4
  const statements = [
    'I am over 18 years of age and competent to make this declaration. I have personal knowledge of the facts stated here.',
    'I received or viewed the content shown in the exhibits listed below on the device(s) and account(s) described in this declaration, which I own or regularly use.',
    'Each exhibit is a true and accurate copy of the content as it appeared to me on the date indicated. I captured each one myself, by screenshot, download or export, as noted below.',
    'I have not altered the content of any exhibit. Where an exhibit is marked as a redacted copy, personal information has only been covered, and the unredacted original is preserved.',
    'On the import dates shown, I saved each file in trace, which calculated a SHA-256 hash value for it. Any file with the same hash value is bit-for-bit identical to the file I saved.',
  ]
  statements.forEach((text, index) => { draw(`${index + 1}.  ${text}`, 10, regular, dark, 0); y -= 2 })
  y -= 6
  draw('Device and account details', 11, bold); y -= 2
  for (const label of ['Device make and model', 'Phone number or account names', 'Apps or websites where the content appeared']) { draw(`${label}: ${'_'.repeat(44)}`, 10); y -= 4 }
  y -= 4
  draw('Exhibits', 11, bold)
  for (const [index, item] of evidence.entries()) {
    const copy = chosenCopy(caseRecord, item, derived)
    ensure(52)
    draw(`Exhibit ${index + 1}  ${item.filename}${copy ? ' (redacted copy)' : ''}  -  imported ${formatDate(item.importedAt)}`, 9)
    draw(`SHA-256 of original: ${item.sha256 || 'Not calculated'}`, 8, mono, muted, 12)
    if (copy) draw(`SHA-256 of redacted copy: ${copy.sha256}`, 8, mono, muted, 12)
    draw(`How and when I captured it: ${'_'.repeat(52)}`, 9, regular, dark, 12); y -= 2
  }
  y -= 10; ensure(120)
  draw(`I declare under penalty of perjury under the laws of the United States of America and the State of ______________ that the foregoing is true and correct.`, 10, bold); y -= 10
  draw(`Executed on ${blank} (date) at ${blank} (city, state).`, 10); y -= 16
  draw(`Signature: ${blank}            Printed name: ${blank}`, 10); y -= 14

  const pages = pdf.getPages()
  pages.forEach((p, index) => p.drawText(pdfSafe(`${caseRecord.title}  |  Generated locally by trace  |  Page ${index + 1} of ${pages.length}`), { x: MARGIN, y: 28, size: 8, font: regular, color: muted }))
  return new Blob([new Uint8Array(await pdf.save())], { type: 'application/pdf' })
}

export async function buildManifest(caseRecord: CaseRecord, evidence: EvidenceRecord[], derived: DerivedFileRecord[], exportedAt = new Date().toISOString()): Promise<ExportManifest> {
  const files: ExportManifestFile[] = []
  for (const item of evidence) {
    const working = chosenCopy(caseRecord, item, derived)
    const useDerived = working !== undefined
    const blob = useDerived ? working.blob : item.originalBlob
    const filename = useDerived ? working.filename : item.filename
    files.push({
      evidenceId: useDerived ? working.id : item.id,
      relationship: useDerived ? 'derived' : 'original',
      sourceEvidenceId: useDerived ? item.id : undefined,
      path: `${useDerived ? 'derived' : 'originals'}/${safeName(filename)}`,
      originalFilename: item.filename,
      mimeType: blob.type || (useDerived ? working.mimeType : item.mimeType),
      fileSize: blob.size,
      sha256: await sha256Blob(blob),
      context: caseRecord.report.includeContext ? { description: item.context.description, source: item.context.source, firstSeenAt: item.context.firstSeenAt, accounts: item.context.accounts, ...(caseRecord.report.includeNotes ? { privateNotes: item.context.privateNotes } : {}) } : undefined,
    })
  }
  return { formatVersion: 1, caseId: caseRecord.id, exportedAt, files }
}

export async function generateZip(caseRecord: CaseRecord, evidence: EvidenceRecord[], derived: DerivedFileRecord[], pdf: Blob): Promise<Blob> {
  const zip = new JSZip()
  const manifest = await buildManifest(caseRecord, evidence, derived)
  zip.file('trace-report.pdf', pdf)
  for (const entry of manifest.files) {
    const original = evidence.find(item => item.id === (entry.sourceEvidenceId ?? entry.evidenceId))!
    const derivedFile = derived.find(item => item.id === entry.evidenceId)
    zip.file(entry.path, derivedFile?.blob ?? original.originalBlob)
  }
  zip.file('manifest.json', JSON.stringify(manifest, null, 2))
  zip.file('README.txt', 'trace evidence package\n\nGenerated entirely in your browser. SHA-256 values describe the included files. They do not verify that content is true or authentic. Keep this package only where you intend to share it.\n')
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}
