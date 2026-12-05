// Report intake for the District Bridge Inspection Engineer (DBIE).
//
// The handbook's order (4.7): the team leader writes the report, the DBIE reviews and approves it, then
// forwards it to the district for corrective action. Here the DBIE uploads the PDF, Grok reads it and
// lists every deficiency with the page it is on, our code checks each row against the PDF text, the
// DBIE corrects and signs, and the signed report joins the punch list in the District Maintenance
// Engineer's inbox. On signing, Grok also splits it into proposed work orders, so the DME opens a report
// that is ready to review.
//
// Uploads and their extracted rows are kept in this browser (localStorage, PDFs in IndexedDB) for the demo.

// The legacy build carries polyfills (e.g. Math.sumPrecise, used while reading fonts), so Safari can read PDFs too.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { useSyncExternalStore } from 'react'
import { config } from '../config'
import { type InputPart, type JsonSchema, respond } from './grok'
import { type Finding, type PastSighting, uploadedPdfs, type Urgency } from './punchlist'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// pdf.js reads page text with `for await (… of readableStream)`. Safari's ReadableStream can't be iterated
// that way yet ("undefined is not a function … readableStream"), so add the iterator where it is missing.
{
  const proto = ReadableStream.prototype as unknown as Record<symbol, unknown>
  if (!proto[Symbol.asyncIterator])
    proto[Symbol.asyncIterator] = async function* (this: ReadableStream) {
      const reader = this.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return
          yield value
        }
      } finally {
        reader.releaseLock()
      }
    }
}

// ---------------------------------------------------------------------------
// Same rules as scripts/build_punchlist.py, so an uploaded report becomes the same kind of finding.
// ---------------------------------------------------------------------------

export const DUE_DAYS: Record<Urgency, number> = { Immediate: 7, ASAP: 30, Prioritize: 365, Schedule: 730 }
const URGENCY_RULE: Record<Urgency, string> = {
  Immediate: 'Act now, notify District Maintenance Engineer',
  ASAP: 'Within weeks',
  Prioritize: 'Next maintenance cycle',
  Schedule: 'Routine maintenance',
}
const CREW_WORK: [RegExp, string][] = [
  [/pothole|delaminated patch|spalls? with exposed rebar in wheel/i, 'Patch potholes on bridge deck'],
  [/map cracking/i, 'Seal deck cracks'],
  [/joint seal/i, 'Reseal deck joint'],
  [/paint system|active corrosion at fascia/i, 'Spot-paint corroded steel'],
  [/bearings frozen/i, 'Clean and lubricate bearings'],
  [/railing|guard ?rail/i, 'Repair guardrail / bridge railing after collision'],
  [/debris accumulation|debris/i, 'Remove debris at piers / upstream face'],
  [/posting|object marker|sign/i, 'Install / replace signs (clearance, posting, object markers)'],
  [/graffiti/i, 'Remove graffiti'],
  [/vegetation/i, 'Clear vegetation from abutments and wingwalls'],
]
const crewWork = (d: string) => CREW_WORK.find(([re]) => re.test(d))?.[1] ?? null

export const SEVERITIES = ['Minor', 'Moderate', 'Severe', 'Critical'] as const
export const URGENCIES: Urgency[] = ['Immediate', 'ASAP', 'Prioritize', 'Schedule']

export type Bridge = Finding['bridge']

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface Row {
  key: string
  component: string
  element: string
  description: string
  qty: number | null
  unit: string | null
  severity: (typeof SEVERITIES)[number]
  urgency: Urgency
  /** The code as the report wrote it, e.g. "S-A". */
  code: string
  page: number
  /** Our check against the PDF text: found on that page, not found, or a scanned page we cannot search. */
  check?: 'found' | 'not-found' | 'image'
  /** Report photo numbers ("Photo N:") Grok matched to this deficiency. */
  photos?: number[]
}

/** A captioned photo in the report: its number, page and where it sits on the page (PDF points, top-left origin). */
export interface ReportPhoto {
  n: number
  page: number
  caption: string
  box: [number, number, number, number]
}

export interface Upload {
  id: string
  /** Unique file name, used as the report's file everywhere else in the app. */
  file: string
  name: string
  uploadedAt: string
  status: 'reading' | 'extracting' | 'review' | 'signed' | 'error'
  error?: string
  pages: number
  method?: 'text' | 'vision'
  model?: string
  seconds?: number
  bdept: string
  bridge: Bridge | null
  date: string
  kind: string
  teamLeader: string
  unit: string
  rows: Row[]
  signedAt?: string
  signedBy?: string
  /** Captioned photos found in the PDF, and Grok matching them to the deficiencies. */
  photoList?: ReportPhoto[]
  photoMatch?: 'running' | 'done' | 'error' | 'none'
  photoNote?: string
  /** Grok's work order split, run when the DBIE signs. */
  split?: 'running' | 'done' | 'error'
  splitNote?: string
}

const KEY = 'dejadue:intake:v1'
const listeners = new Set<() => void>()
function read(): Record<string, Upload> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}
let snapshot = read()
function write(next: Record<string, Upload>) {
  snapshot = next
  localStorage.setItem(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}
export function useUploads(): Record<string, Upload> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snapshot,
  )
}
export const getUpload = (id: string) => snapshot[id]
export function patchUpload(id: string, patch: Partial<Upload>) {
  if (!snapshot[id]) return
  write({ ...snapshot, [id]: { ...snapshot[id], ...patch } })
}
export function removeUpload(id: string) {
  const u = snapshot[id]
  const next = { ...snapshot }
  delete next[id]
  write(next)
  if (u) void idb('readwrite', (s) => s.delete(u.file))
}

// PDFs in IndexedDB (too big for localStorage), shown through object URLs.
function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('dejadue', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('pdfs')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const req = fn(open.result.transaction('pdfs', mode).objectStore('pdfs'))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    }
  })
}

/** Object URL for an uploaded PDF, restored from IndexedDB after a reload. */
export async function pdfUrl(file: string): Promise<string | null> {
  const known = uploadedPdfs.get(file)
  if (known) return known
  const blob = await idb<Blob | undefined>('readonly', (s) => s.get(file)).catch(() => undefined)
  if (!blob) return null
  const url = URL.createObjectURL(blob)
  uploadedPdfs.set(file, url)
  return url
}

/** Restore every uploaded PDF's URL, so report links in the DME screens work after a reload. */
export function restorePdfUrls() {
  for (const u of Object.values(snapshot)) void pdfUrl(u.file)
}

// ---------------------------------------------------------------------------
// Reading the PDF
// ---------------------------------------------------------------------------

interface PdfRead {
  pages: string[]
  /** Page images when the PDF has no text layer (a scan). */
  images: string[]
}

async function readPdf(data: ArrayBuffer): Promise<PdfRead> {
  const doc = await pdfjs.getDocument({ data }).promise
  const pages: string[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent()
    pages.push(
      content.items
        .map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
  }
  const images: string[] = []
  if (pages.join('').length < 100 * doc.numPages) {
    // A scan: render the pages for Grok to read. Cap the count to keep the request small.
    for (let i = 1; i <= Math.min(doc.numPages, 8); i++) {
      const page = await doc.getPage(i)
      const viewport = page.getViewport({ scale: 1.6 })
      const canvas = document.createElement('canvas')
      canvas.width = viewport.width
      canvas.height = viewport.height
      await page.render({ canvas, viewport }).promise
      images.push(canvas.toDataURL('image/jpeg', 0.72))
    }
  }
  return { pages, images }
}

// ---------------------------------------------------------------------------
// Grok extraction
// ---------------------------------------------------------------------------

const SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['report', 'deficiencies'],
  properties: {
    report: {
      type: 'object',
      additionalProperties: false,
      required: ['bdept', 'inspection_date', 'kind', 'team_leader', 'inspection_unit'],
      properties: {
        bdept: { type: ['string', 'null'], description: 'Bridge department number like A-13-025 or B-16-061.' },
        inspection_date: { type: ['string', 'null'], description: 'YYYY-MM-DD' },
        kind: { type: 'string', enum: ['routine', 'special', 'other'] },
        team_leader: { type: ['string', 'null'] },
        inspection_unit: { type: ['string', 'null'], description: 'Agency or consultant that inspected.' },
      },
    },
    deficiencies: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['component', 'element', 'description', 'qty', 'unit', 'code', 'severity', 'urgency', 'page'],
        properties: {
          component: { type: 'string', description: 'DECK, SUPER, SUB, CULVERT, APPROACH, CHANNEL, or as written.' },
          element: { type: 'string', description: 'e.g. Railing, Bearings, Abutment, Wearing surface.' },
          description: { type: 'string', description: 'The inspector’s words for this one deficiency, short.' },
          qty: { type: ['number', 'null'] },
          unit: { type: ['string', 'null'], description: 'SF, LF, EA, CY, SY, LS…' },
          code: { type: 'string', description: 'Severity-urgency code as written, e.g. "S-A", "M-P", "C-S-I".' },
          severity: { type: 'string', enum: ['Minor', 'Moderate', 'Severe', 'Critical'] },
          urgency: { type: 'string', enum: ['Immediate', 'ASAP', 'Prioritize', 'Schedule'] },
          page: { type: 'integer', description: 'PDF page number (1-based) where this deficiency is written.' },
        },
      },
    },
  },
}

const INSTRUCTIONS = `You read MassDOT bridge inspection reports for the District Bridge Inspection Engineer.
List every open deficiency the report records, one row each, with the PDF page it is written on.
- One row per deficient element. An element is deficient when the rating table gives it a DEF code (e.g. "Deck Condition 5 M-P", "Bearing Devices 4 S-A") or a narrative note says "DEF=S/A", "DEF S-A" or "(M-P)". A condition rating without a DEF code is not a deficiency.
- Never list the same element twice: the table code and the narrative note for that element are one row.
- Describe each row with the inspector's narrative note for that element (later pages, e.g. "Item 59.9 - Bearing Devices ..."), copied in plain words without the item number or code, and cite the page of that note. Only if there is no narrative note, describe it from the table and cite the table page.
- Skip items the report says were repaired or are no longer present.
- Codes: M = Minor, S = Severe/Major, C-S or C-H = Critical. P = Prioritize, A = ASAP, I = Immediate. If a row has no urgency code, use Schedule for minor items and Prioritize otherwise. Use Moderate only if the report says moderate.
- If a note covers several locations of the same defect (e.g. several railing posts), keep one row and say how many in the description.
- Do not invent quantities. qty and unit null if not stated.
- Never guess a bridge number; null if not on the report.`

/** Split words for the "is it on that page" check. */
const words = (s: string) => (s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !['with', 'from', 'that', 'this', 'near', 'over', 'along'].includes(w))

function checkRow(r: Omit<Row, 'check' | 'key'>, pages: string[], vision: boolean): Row['check'] {
  if (vision) return 'image'
  const text = (pages[r.page - 1] ?? '').toLowerCase()
  const ws = words(r.description)
  if (!ws.length) return 'not-found'
  const hit = ws.filter((w) => text.includes(w)).length / ws.length
  return hit >= 0.6 ? 'found' : 'not-found'
}

let bridgeIndex: Promise<Record<string, Bridge>> | null = null
const loadBridges = () => (bridgeIndex ??= fetch('/data/bridge_index.json').then((r) => r.json()))

/** Bridge number from the file name, e.g. "B-16-061_4RM_Boston..." or "ashfield_A-13-025_...". */
const bdeptFromName = (name: string) => name.match(/\b([A-Z])-?(\d{2})-?(\d{3})\b/)?.slice(1).join('-') ?? ''

export async function intake(file: File | Blob, name: string): Promise<string> {
  const id = Math.random().toString(36).slice(2, 8)
  const safe = `${id}__${name.replace(/[^\w.-]+/g, '_')}`
  const blob = file instanceof Blob ? file : new Blob([file])
  uploadedPdfs.set(safe, URL.createObjectURL(blob))
  await idb('readwrite', (s) => s.put(blob, safe)).catch(() => undefined)
  write({
    ...snapshot,
    [id]: {
      id,
      file: safe,
      name,
      uploadedAt: new Date().toISOString(),
      status: 'reading',
      pages: 0,
      bdept: bdeptFromName(name),
      bridge: null,
      date: '',
      kind: 'routine',
      teamLeader: '',
      unit: '',
      rows: [],
    },
  })
  void extract(id, blob)
  return id
}

async function extract(id: string, blob: Blob) {
  let stage = 'Reading the PDF'
  try {
    const pdf = await readPdf(await blob.arrayBuffer())
    stage = 'Asking Grok for the deficiency table'
    const vision = pdf.images.length > 0
    patchUpload(id, { status: 'extracting', pages: pdf.pages.length, method: vision ? 'vision' : 'text' })
    const content: InputPart[] = vision
      ? [
          { type: 'input_text', text: `This report is a scan of ${pdf.pages.length} pages. Page images follow in order, page 1 first.` },
          ...pdf.images.flatMap((url, i): InputPart[] => [
            { type: 'input_text', text: `=== PAGE ${i + 1} ===` },
            { type: 'input_image', image_url: url, detail: 'high' },
          ]),
        ]
      : [{ type: 'input_text', text: pdf.pages.map((t, i) => `=== PAGE ${i + 1} ===\n${t}`).join('\n\n') }]

    type Out = {
      report: { bdept: string | null; inspection_date: string | null; kind: string; team_leader: string | null; inspection_unit: string | null }
      deficiencies: Omit<Row, 'key' | 'check'>[]
    }
    const started = Date.now()
    const ask = (model: string) =>
      respond<Out>(
        [
          { role: 'system', content: INSTRUCTIONS },
          { role: 'user', content },
        ],
        { model, schema: { name: 'inspection_report', schema: SCHEMA }, signal: AbortSignal.timeout(180_000) },
      )
    let model = config.routingModel
    let res
    try {
      res = await ask(model)
    } catch (e) {
      // Fall back to the larger model if the fast one refuses the request (e.g. image input).
      if (!vision) throw e
      model = config.grokModel
      res = await ask(model)
    }
    if (!res.json) throw new Error(`Grok did not return a deficiency table: ${res.text.slice(0, 200)}`)
    const out = res.json
    const bridges = await loadBridges()
    const bdept = (out.report.bdept ?? '').toUpperCase() || getUpload(id)?.bdept || ''
    patchUpload(id, {
      status: 'review',
      model,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      bdept,
      bridge: bridges[bdept] ?? null,
      date: out.report.inspection_date ?? '',
      kind: out.report.kind === 'special' ? 'special' : 'routine',
      teamLeader: out.report.team_leader ?? '',
      unit: out.report.inspection_unit ?? '',
      rows: out.deficiencies.map((d, i) => ({
        ...d,
        page: Math.min(Math.max(1, d.page), pdf.pages.length),
        key: `r${i}`,
        check: checkRow(d, pdf.pages, vision),
      })),
    })
    if (!vision) void attachPhotos(id)
  } catch (e) {
    const err = e as Error
    const msg = err.name === 'TimeoutError' ? 'Grok took longer than 3 minutes.' : err.message || String(e)
    console.error(`[intake] ${stage} failed`, e)
    patchUpload(id, { status: 'error', error: `${stage} failed: ${msg}` })
  }
}

/** Read an upload again from the PDF kept in this browser, e.g. after a timeout. */
export async function retryUpload(id: string) {
  const u = snapshot[id]
  if (!u) return
  const blob = await idb<Blob | undefined>('readonly', (s) => s.get(u.file)).catch(() => undefined)
  if (!blob) return patchUpload(id, { status: 'error', error: 'The PDF is no longer stored in this browser. Remove it and upload it again.' })
  patchUpload(id, { status: 'reading', error: undefined, rows: [] })
  void extract(id, blob)
}

/** Problems that block signing. */
export function blockers(u: Upload): string[] {
  const out: string[] = []
  if (!u.bridge) out.push(u.bdept ? `Bridge ${u.bdept} is not in the bridge inventory` : 'No bridge number')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(u.date)) out.push('Inspection date missing')
  if (!u.rows.length) out.push('No deficiencies listed')
  const bad = u.rows.filter((r) => r.urgency === 'Immediate' && r.severity !== 'Critical')
  if (bad.length) out.push(`Immediate is only for critical deficiencies (${bad.length} row${bad.length > 1 ? 's' : ''})`)
  return out
}

// ---------------------------------------------------------------------------
// Signed uploads become findings, like the ones from the prepared punch list.
// ---------------------------------------------------------------------------

const addDays = (iso: string, d: number) => new Date(Date.parse(iso) + d * 86_400_000).toISOString().slice(0, 10)

export function toFindings(u: Upload, existing: Finding[]): Finding[] {
  if (u.status !== 'signed' || !u.bridge) return []
  const compact = u.date.replace(/-/g, '')
  return u.rows.map((r, i) => {
    const desc = r.description
    // Same element on the same bridge in an earlier report, with words in common: written up before.
    const ws = new Set(words(desc))
    const before: PastSighting[] = existing
      .filter(
        (f) =>
          f.bridge.bdept === u.bdept &&
          f.report.date < u.date &&
          f.element.toLowerCase() === r.element.toLowerCase() &&
          words(f.description).filter((w) => ws.has(w)).length >= 2,
      )
      .map((f) => ({ report: f.report.file, date: f.report.date, qty: f.qty, unit: f.unit, severity: f.severity, urgency: f.urgency }))
    const work = crewWork(desc)
    return {
      id: `${u.bdept}-${u.bridge!.bin}-${compact}-U${String(i + 1).padStart(2, '0')}`,
      n: i + 1,
      component: r.component.toUpperCase(),
      element: r.element,
      description: desc,
      qty: r.qty ?? 1,
      unit: r.unit ?? (r.qty == null ? 'LS' : 'EA'),
      severity: r.severity,
      urgency: r.urgency,
      bridge: { ...u.bridge!, bdept: u.bdept },
      report: { file: u.file, kind: u.kind, date: u.date, page: r.page, team_leader: u.teamLeader, unit: u.unit },
      urgency_rule: URGENCY_RULE[r.urgency],
      due_days: DUE_DAYS[r.urgency],
      due: addDays(u.date, DUE_DAYS[r.urgency]),
      first_seen: before.reduce((d, s) => (s.date < d ? s.date : d), u.date),
      seen_before: before,
      route: work ? 'crew' : 'contract',
      crew_work_type: work,
      work_orders: [],
      closed_then_recurred: [],
    }
  })
}

export const isUploadedReport = (file: string) => Object.values(snapshot).some((u) => u.file === file)

// ---------------------------------------------------------------------------
// Photos: find the captioned photos in the PDF, then have Grok say which deficiency each one shows.
// ---------------------------------------------------------------------------

const LABEL = /^Photo\s+(\d+)\s*:?$/i

type Box = [number, number, number, number]

/** Image boxes on a page, from its drawing operators (top-left origin, PDF points). */
async function imageBoxes(page: pdfjs.PDFPageProxy): Promise<Box[]> {
  const vp = page.getViewport({ scale: 1 })
  const ops = await page.getOperatorList()
  const { OPS, Util } = pdfjs
  let ctm = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  const boxes: Box[] = []
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i]
    const a = ops.argsArray[i]
    if (fn === OPS.save) stack.push(ctm)
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm
    else if (fn === OPS.transform) ctm = Util.transform(ctm, a)
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm)
      if (a?.[0]) ctm = Util.transform(ctm, a[0])
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageXObjectRepeat) {
      const pts = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([x, y]) => vp.convertToViewportPoint(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]))
      const xs = pts.map((q) => q[0])
      const ys = pts.map((q) => q[1])
      const box: Box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      // Skip logos and stamps: a photo is a good share of the page.
      if ((box[2] - box[0]) * (box[3] - box[1]) > 0.04 * vp.width * vp.height) boxes.push(box)
    }
  }
  return boxes
}

/** Every "Photo N:" in the report with its caption and the image just above the label. */
async function findPhotos(doc: pdfjs.PDFDocumentProxy): Promise<ReportPhoto[]> {
  const out: ReportPhoto[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const vp = page.getViewport({ scale: 1 })
    const items = (await page.getTextContent()).items
      .filter((it): it is Extract<typeof it, { str: string }> => 'str' in it && it.str.trim() !== '')
      .map((it) => {
        const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5])
        return { x, y, s: it.str.trim() }
      })
    const labels = items.filter((it) => LABEL.test(it.s))
    if (!labels.length) continue
    const boxes = await imageBoxes(page)
    for (const l of labels) {
      const n = Number(l.s.match(LABEL)![1])
      // The photo is the image whose bottom edge sits just above its label.
      const box = boxes.filter((b) => b[3] <= l.y + 4 && b[0] <= l.x + 200).sort((a, b) => b[3] - a[3])[0]
      if (!box) continue
      const next = boxes.filter((b) => b[1] > l.y).map((b) => b[1])
      const until = next.length ? Math.min(...next) : l.y + 60
      const caption = items
        .filter((it) => it !== l && !LABEL.test(it.s) && it.x > l.x && it.y >= l.y - 3 && it.y < Math.min(until, l.y + 60))
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map((it) => it.s)
        .join(' ')
      out.push({ n, page: p, caption, box: box.map((v) => Math.round(v)) as Box })
    }
  }
  return out.sort((a, b) => a.n - b.n)
}

const MATCH_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['matches'],
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['row', 'photos'],
        properties: {
          row: { type: 'integer', description: 'Deficiency row number as listed.' },
          photos: { type: 'array', items: { type: 'integer' }, description: 'Photo numbers that show this deficiency.' },
        },
      },
    },
  },
}

const MATCH_INSTRUCTIONS = `You match the captioned photos of a bridge inspection report to its deficiency rows.
- A photo belongs to a row only when its caption shows that deficiency: the same element and the same kind of defect (e.g. "Beam 2 west face with section loss" goes with a beam section loss row).
- Overview photos (elevations, approaches, typical topside or underside) belong to no row unless the caption notes the defect.
- A photo can go with at most one row. A row can have several photos or none.
- Only use photo numbers from the list.`

const docs = new Map<string, Promise<pdfjs.PDFDocumentProxy>>()
async function openPdf(file: string): Promise<pdfjs.PDFDocumentProxy | null> {
  if (!docs.has(file)) {
    const blob = await idb<Blob | undefined>('readonly', (s) => s.get(file)).catch(() => undefined)
    if (!blob) return null
    docs.set(file, blob.arrayBuffer().then((data) => pdfjs.getDocument({ data }).promise))
  }
  return docs.get(file)!
}

/** Find the report's photos and have Grok attach them to the deficiency rows. Works on signed uploads too. */
export async function attachPhotos(id: string) {
  const u = snapshot[id]
  if (!u) return
  patchUpload(id, { photoMatch: 'running', photoNote: undefined })
  try {
    const doc = await openPdf(u.file)
    if (!doc) throw new Error('The PDF is no longer stored in this browser.')
    const photos = await findPhotos(doc)
    if (!photos.length) return patchUpload(id, { photoList: [], photoMatch: 'none', photoNote: 'No captioned photos in this report.' })
    const rows = getUpload(id)!.rows
    const started = Date.now()
    const res = await respond<{ matches: { row: number; photos: number[] }[] }>(
      [
        { role: 'system', content: MATCH_INSTRUCTIONS },
        {
          role: 'user',
          content: [
            'Deficiency rows:',
            ...rows.map((r, i) => `${i + 1}. ${r.component} / ${r.element}: ${r.description}`),
            '',
            'Photos:',
            ...photos.map((p) => `Photo ${p.n}: ${p.caption}`),
          ].join('\n'),
        },
      ],
      { model: config.routingModel, schema: { name: 'photo_matches', schema: MATCH_SCHEMA }, signal: AbortSignal.timeout(90_000) },
    )
    if (!res.json) throw new Error('Grok did not return photo matches.')
    // Our check: only photos that exist, only rows that exist, each photo once.
    const known = new Set(photos.map((p) => p.n))
    const used = new Set<number>()
    const byRow = new Map<number, number[]>()
    for (const m of res.json.matches) {
      if (m.row < 1 || m.row > rows.length) continue
      const ok = m.photos.filter((n) => known.has(n) && !used.has(n))
      ok.forEach((n) => used.add(n))
      byRow.set(m.row, [...(byRow.get(m.row) ?? []), ...ok])
    }
    const now = getUpload(id)!
    patchUpload(id, {
      photoList: photos,
      photoMatch: 'done',
      photoNote: `Grok matched ${used.size} of ${photos.length} photos to deficiencies (${Math.round((Date.now() - started) / 100) / 10}s).`,
      rows: now.rows.map((r) => {
        const i = rows.findIndex((x) => x.key === r.key)
        return i >= 0 ? { ...r, photos: byRow.get(i + 1) ?? [] } : r
      }),
    })
  } catch (e) {
    console.error('[intake] photo matching failed', e)
    patchUpload(id, { photoMatch: 'error', photoNote: `Could not match photos: ${(e as Error).message}` })
  }
}

const crops = new Map<string, Promise<string | null>>()
/** A photo cut out of its page, as a JPEG data URL. */
export function photoImage(file: string, p: ReportPhoto, scale = 2): Promise<string | null> {
  const key = `${file}#${p.n}`
  if (!crops.has(key))
    crops.set(
      key,
      (async () => {
        const doc = await openPdf(file)
        if (!doc) return null
        const page = await doc.getPage(p.page)
        const vp = page.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = vp.width
        canvas.height = vp.height
        await page.render({ canvas, viewport: vp }).promise
        const [x1, y1, x2, y2] = p.box.map((v) => v * scale)
        const out = document.createElement('canvas')
        out.width = x2 - x1
        out.height = y2 - y1
        out.getContext('2d')!.drawImage(canvas, x1, y1, x2 - x1, y2 - y1, 0, 0, x2 - x1, y2 - y1)
        return out.toDataURL('image/jpeg', 0.8)
      })(),
    )
  return crops.get(key)!
}
