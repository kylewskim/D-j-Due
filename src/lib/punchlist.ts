// Punch list data: one row per deficiency from the inspection reports.
// Built by scripts/build_punchlist.py into public/data/punchlist.json.

export type Urgency = 'Immediate' | 'ASAP' | 'Prioritize' | 'Schedule'

export interface PastSighting {
  report: string
  date: string
  qty: number
  unit: string
  severity: string
  urgency: Urgency
}

export interface WorkOrderMatch {
  id: string
  opened: string
  closed: string | null
  status: string
  crew: string
  work_type: string
}

export interface Finding {
  id: string
  n: number
  component: string
  element: string
  description: string
  qty: number
  unit: string
  severity: string
  urgency: Urgency
  bridge: {
    bdept: string
    bin: string
    owner: string
    structure_number: string
    name: string
    town: string
    district: string
    condition: string
    lowest_rating: number | null
    daily_traffic: number | null
    max_span_ft: number | null
  }
  report: { file: string; kind: string; date: string; page: number; team_leader: string; unit: string }
  urgency_rule: string
  due_days: number
  due: string
  first_seen: string
  seen_before: PastSighting[]
  route: 'crew' | 'contract'
  crew_work_type: string | null
  work_orders: WorkOrderMatch[]
  /** Matching work orders closed between the previous report and this one, yet the finding came back. */
  closed_then_recurred: WorkOrderMatch[]
}

export interface PunchListData {
  as_of: string
  due_days: Record<Urgency, number>
  source: string
  findings: Finding[]
}

export const URGENCIES: Urgency[] = ['Immediate', 'ASAP', 'Prioritize', 'Schedule']
export const urgencyRank = (u: Urgency) => URGENCIES.indexOf(u)

export async function loadPunchList(url = '/data/punchlist.json'): Promise<PunchListData> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status}). Run scripts/build_punchlist.py.`)
  return res.json()
}

const DAY = 86_400_000
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY)

/** Matching work orders for this finding. Work orders carry no deficiency id, so a match is only "possible". */
export type ActionState = 'none' | 'contract' | 'wo-open' | 'wo-closed'

export function actionState(f: Finding): ActionState {
  if (f.work_orders.length) return f.work_orders.some((w) => w.status === 'Closed') ? 'wo-closed' : 'wo-open'
  return f.route === 'contract' ? 'contract' : 'none'
}

export const ACTION_LABEL: Record<ActionState, string> = {
  none: 'No work order since report',
  contract: 'Needs contract · no matching work order',
  'wo-open': 'Possible work order · open',
  'wo-closed': 'Possible work order · closed',
}

/** No matching work order acts on the finding. */
export const unhandled = (f: Finding) => f.work_orders.length === 0

/** Days past due (negative = days left). */
export const overdueDays = (f: Finding, asOf: string) => daysBetween(f.due, asOf)

export const ownerLabel = (owner: string) =>
  ({
    'State Highway Agency': 'MassDOT',
    'Other State Agencies': 'Other state agency',
    'Town or Township Highway Agency': 'Town',
    'City or Municipal Highway Agency': 'City',
  })[owner] ?? owner

export const isMunicipal = (owner: string) => /Town|City|Municipal/.test(owner)

/** A report's reference: the bridge and the inspection date, e.g. A-13-023-20250331. */
export const reportRef = (f: Pick<Finding, 'bridge' | 'report'>) => `${f.bridge.bdept}-${f.report.date.replace(/-/g, '')}`

/** A deficiency's reference: its report and its item number there, e.g. A-13-023-20250331-3. It stays the same when
 * the deficiency moves to another work order, so a crew, the DME and the next inspection can all point to it. */
export const findingRef = (f: Pick<Finding, 'bridge' | 'report' | 'n'>) => `${reportRef(f)}-${f.n}`

export function formatDate(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

export function formatSpan(days: number) {
  const d = Math.abs(days)
  if (d < 60) return `${d} day${d === 1 ? '' : 's'}`
  if (d < 730) return `${Math.round(d / 30.4)} months`
  return `${(d / 365.25).toFixed(1)} years`
}

/** Object URLs of reports the DBIE uploaded in this browser (lib/intake.ts), by report file. */
export const uploadedPdfs = new Map<string, string>()

export const reportUrl = (f: { report: { file: string; page: number } }) =>
  `${uploadedPdfs.get(f.report.file) ?? `/reports/${encodeURIComponent(f.report.file)}`}#page=${f.report.page}`
