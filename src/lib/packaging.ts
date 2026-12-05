// Work order packaging: when a signed inspection report comes in, split its open deficiencies into
// proposed work orders (one per crew visit, contractor call-out or contract) and say why.
//
// Grok proposes the grouping and explains it. Our code computes every date, hour and due date from
// public/data/routing.json and checks each package (every deficiency in exactly one work order, real
// crews only, crew work only for crews, urgent work never held for routine work). The District
// Maintenance Engineer approves; approved work orders are released to the district's work queue.
//
// Grok's packages for all reports are prepared ahead by scripts/package_reports.ts into
// public/data/packages.json. A report without one falls back to the rules below.

import { config } from '../config'
import { type Approval } from './approvals'
import { type InputItem, type JsonSchema, respond } from './grok'
import { type Finding, isMunicipal, unhandled, type Urgency, urgencyRank } from './punchlist'
import { addDays, afterWinter, type Check, DAY, maxDate, type RouteKind, type RoutingData } from './routing'

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export interface Report {
  file: string
  kind: string
  date: string
  teamLeader: string
  unit: string
  bridge: Finding['bridge']
  findings: Finding[]
  /** No matching work order: these get packaged. */
  open: Finding[]
  /** A matching work order already exists for these. */
  onRecord: Finding[]
}

/** One report per source PDF, newest first. */
export function groupReports(findings: Finding[]): Report[] {
  const byFile = new Map<string, Finding[]>()
  for (const f of findings) byFile.set(f.report.file, [...(byFile.get(f.report.file) ?? []), f])
  return [...byFile.entries()]
    .map(([file, fs]) => {
      const sorted = [...fs].sort((a, b) => a.n - b.n)
      const r = sorted[0].report
      return {
        file,
        kind: r.kind,
        date: r.date,
        teamLeader: r.team_leader,
        unit: r.unit,
        bridge: sorted[0].bridge,
        findings: sorted,
        open: sorted.filter(unhandled),
        onRecord: sorted.filter((f) => !unhandled(f)),
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date))
}

// ---------------------------------------------------------------------------
// Packages
// ---------------------------------------------------------------------------

/** What Grok (or the rules) proposes for one work order. */
export interface PackagePlan {
  title: string
  finding_ids: string[]
  route: RouteKind
  /** Crew or contractor id from the crew calendar; null for an advertised contract. */
  assignee: string | null
  why_together: string
  why_separate: string
  reasons: { text: string; source: string }[]
  interim_action: string | null
  /** The DME regrouped this work order on the review board; Grok's reasons were for its own grouping. */
  edited?: boolean
  /** The DME set this work order aside: it is not released, and its deficiencies stay open on the punch list. */
  archived?: boolean
}

/** A plan plus the facts our code computes for it. */
export interface Package extends PackagePlan {
  key: string
  findings: Finding[]
  urgency: Urgency
  urgent: boolean
  /** Earliest due date among its deficiencies. */
  due: string
  estHours: number | null
  start: string | null
  finish: string | null
  /** null when we cannot schedule it (advertised contract). */
  meetsDue: boolean | null
  notes: string[]
}

export interface PackageRun {
  report: string
  source: 'grok' | 'rules'
  model?: string
  ranAt: string
  seconds?: number
  /** One or two sentences: how the report was split. */
  summary: string
  plans: PackagePlan[]
  checks: Check[]
  /** Checks Grok's first answer failed, sent back for one correction round. */
  corrected: string[]
}

export const isUrgentFinding = (f: Finding) => f.urgency === 'Immediate' || f.severity === 'Critical'
type Tier = 'urgent' | 'asap' | 'planned'
const tierOf = (f: Finding): Tier => (isUrgentFinding(f) ? 'urgent' : f.urgency === 'ASAP' ? 'asap' : 'planned')

const crewsFor = (data: RoutingData, district: string) => data.crews.filter((c) => c.serves_districts.includes(district))
const districtOf = (data: RoutingData, r: Report) => data.bridges[r.bridge.bdept]?.highway_district ?? r.bridge.district
const winterBound = (data: RoutingData, f: Finding) => !!f.crew_work_type && data.winter_window.restricted_work_types.includes(f.crew_work_type)

/** Dates, hours and due date for a plan. All from our data, never from Grok. */
export function buildPackage(data: RoutingData, report: Report, plan: PackagePlan, i: number): Package {
  const findings = plan.finding_ids.map((id) => report.findings.find((f) => f.id === id)).filter((f): f is Finding => !!f)
  const urgency = findings.reduce<Urgency>((u, f) => (urgencyRank(f.urgency) < urgencyRank(u) ? f.urgency : u), 'Schedule')
  const due = findings.reduce((d, f) => (f.due < d ? f.due : d), '9999-12-31')
  const notes: string[] = []
  const crew = data.crews.find((c) => c.crew === plan.assignee)
  let start: string | null = null
  let finish: string | null = null
  let estHours: number | null = null

  if (crew && (plan.route === 'district_crew' || plan.route === 'on_call_contractor')) {
    start = maxDate(data.as_of, addDays(crew.booked_through, 1))
    if (start > data.as_of) notes.push(`${crew.crew} is booked through ${crew.booked_through}`)
    if (crew.kind === 'district_crew' && findings.some((f) => winterBound(data, f))) {
      const s = afterWinter(start, data.winter_window)
      if (s !== start) notes.push(`Winter rule: no deck concrete or joint work Dec 1 – Mar 31, so not before ${s}`)
      start = s
    }
    if (crew.kind === 'district_crew') {
      const hours = findings.map((f) => (f.crew_work_type ? data.typical_hours[f.crew_work_type]?.median_est_hours : undefined))
      if (hours.every((h) => h != null)) {
        estHours = hours.reduce((a, b) => a + (b ?? 0), 0)
        finish = addDays(start, Math.max(1, Math.ceil((estHours / crew.hours_per_week) * 7)))
      }
    } else {
      notes.push('Contractor hours depend on the repair design; earliest start shown')
    }
  } else if (plan.route === 'advertised_contract') {
    notes.push('Advertised contract: design and bid lead time not in our data')
  }
  const end = finish ?? start
  return {
    ...plan,
    // Grok sometimes writes "None" instead of null.
    interim_action: plan.interim_action && !/^(none|n\/a|null)\.?$/i.test(plan.interim_action.trim()) ? plan.interim_action : null,
    key: `${report.file}#${i}`,
    findings,
    urgency,
    urgent: findings.some(isUrgentFinding),
    due,
    estHours,
    start,
    finish,
    meetsDue: end ? end <= due : null,
    notes,
  }
}

/** Who gets a new work order of this kind on this report by default. */
export function defaultAssignee(data: RoutingData, report: Report, route: RouteKind): string | null {
  const crews = crewsFor(data, districtOf(data, report))
  if (route === 'district_crew')
    return [...crews].filter((c) => c.kind === 'district_crew').sort((a, b) => a.open_work_orders.est_hours - b.open_work_orders.est_hours)[0]?.crew ?? null
  if (route === 'on_call_contractor') return crews.find((c) => c.kind === 'on_call_contractor')?.crew ?? null
  return null
}

/** The district crews and contractors that serve this report's bridge. */
export const crewsForReport = (data: RoutingData, report: Report) => crewsFor(data, districtOf(data, report))
export const reportDistrict = (data: RoutingData, report: Report) => districtOf(data, report)

/** A plain title from what is in the work order, for work orders the DME regrouped. */
export function autoTitle(route: RouteKind, findings: Finding[]): string {
  const types = [...new Set(findings.map((f) => f.crew_work_type ?? ''))].filter(Boolean)
  const elements = [...new Set(findings.map((f) => f.element))]
  if (route === 'district_crew' && types.length) return list(types)
  if (route === 'on_call_contractor') return `Contractor repairs: ${list(elements)}`
  if (route === 'advertised_contract') return `Contract repairs: ${list(elements)}`
  return list(elements)
}

// ---------------------------------------------------------------------------
// Rules: the fallback when Grok has not packaged a report
// ---------------------------------------------------------------------------

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

export function rulesPackages(data: RoutingData, report: Report): PackageRun {
  const district = districtOf(data, report)
  const crews = crewsFor(data, district)
  const crew = crews
    .filter((c) => c.kind === 'district_crew')
    .sort((a, b) => a.open_work_orders.est_hours - b.open_work_orders.est_hours)[0]
  const contractor = crews.find((c) => c.kind === 'on_call_contractor')

  const groups = new Map<string, Finding[]>()
  for (const f of report.open) {
    const tier = tierOf(f)
    const route: RouteKind = f.crew_work_type ? 'district_crew' : tier === 'planned' ? 'advertised_contract' : 'on_call_contractor'
    const key = `${route}|${tier === 'planned' ? 'planned' : 'now'}|${route === 'district_crew' && winterBound(data, f) ? 'winter' : ''}`
    groups.set(key, [...(groups.get(key) ?? []), f])
  }

  const plans: PackagePlan[] = [...groups.entries()].map(([key, fs]) => {
    const [route, when, winter] = key.split('|') as [RouteKind, string, string]
    const assignee = route === 'district_crew' ? (crew?.crew ?? null) : route === 'on_call_contractor' ? (contractor?.crew ?? null) : null
    const ids = fs.map((f) => f.id)
    const elements = [...new Set(fs.map((f) => f.element))]
    const types = [...new Set(fs.map((f) => f.crew_work_type ?? ''))].filter(Boolean)
    const title =
      route === 'district_crew' ? list(types) : route === 'on_call_contractor' ? `Urgent repairs: ${list(elements)}` : `Contract repairs: ${list(elements)}`
    const why_together =
      route === 'district_crew'
        ? `All ${fs.length} are crew work (${list(types).toLowerCase()}), so one ${assignee} visit covers them.`
        : route === 'on_call_contractor'
          ? `All ${fs.length} need structural work the crews cannot do and are due now, so the on-call contractor takes them without waiting for a bid.`
          : `All ${fs.length} need a contractor but are not urgent, so they can go into one advertised contract and one lane closure.`
    const why_separate =
      winter === 'winter'
        ? 'Deck work cannot start before April 1 under the winter rule, so it is kept apart from crew work that can start sooner.'
        : when === 'now'
          ? 'Kept apart from routine items so urgent work is not held for them.'
          : 'Routine items, kept apart so they do not slow down urgent work.'
    const reasons = [
      { text: route === 'district_crew' ? 'Crew-doable work types from the crew calendar' : 'Not in any crew’s CAN_DO list', source: 'rule:crew-limits' },
      ...(when === 'now' ? [{ text: 'ASAP and immediate items are acted on upon receipt of the report', source: 'rule:urgency-codes' }] : []),
      ...(winter === 'winter' ? [{ text: 'No deck concrete or joint work Dec 1 – Mar 31', source: 'rule:winter' }] : []),
    ]
    return { title, finding_ids: ids, route, assignee, why_together, why_separate, reasons, interim_action: null }
  })
  plans.sort((a, b) => rank(report, a) - rank(report, b))
  return {
    report: report.file,
    source: 'rules',
    ranAt: new Date().toISOString(),
    summary: `${report.open.length} open deficienc${report.open.length === 1 ? 'y' : 'ies'} split by who can do the work, how soon it is due and the winter rule.`,
    plans,
    checks: verifyPackages(data, report, plans),
    corrected: [],
  }
}

/** Most urgent package first. */
function rank(report: Report, p: PackagePlan) {
  const fs = report.findings.filter((f) => p.finding_ids.includes(f.id))
  return Math.min(...fs.map((f) => (isUrgentFinding(f) ? -1 : urgencyRank(f.urgency))))
}

// ---------------------------------------------------------------------------
// Checks: run on every proposal, Grok's or the rules'
// ---------------------------------------------------------------------------

export function citable(data: RoutingData, report: Report): string[] {
  const district = districtOf(data, report)
  return [
    'bridge',
    'judgment',
    ...report.findings.map((f) => `finding:${f.id}`),
    ...data.rules.map((r) => `rule:${r.id}`),
    ...crewsFor(data, district).map((c) => `crew:${c.crew}`),
  ]
}

export function verifyPackages(data: RoutingData, report: Report, plans: PackagePlan[]): Check[] {
  const checks: Check[] = []
  const openIds = new Set(report.open.map((f) => f.id))
  const seen = new Map<string, number>()
  plans.forEach((p) => p.finding_ids.forEach((id) => seen.set(id, (seen.get(id) ?? 0) + 1)))
  const missing = [...openIds].filter((id) => !seen.has(id))
  const twice = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id)
  const stray = [...seen.keys()].filter((id) => !openIds.has(id))
  checks.push(
    missing.length || twice.length || stray.length
      ? {
          ok: false,
          text: [
            missing.length && `Not in any work order: ${missing.join(', ')}`,
            twice.length && `In more than one work order: ${twice.join(', ')}`,
            stray.length && `Not an open deficiency of this report: ${stray.join(', ')}`,
          ]
            .filter(Boolean)
            .join('; '),
        }
      : { ok: true, text: `Each of the ${openIds.size} open deficiencies is in exactly one work order` },
  )

  const district = districtOf(data, report)
  const crews = crewsFor(data, district)
  const badAssignee = plans.filter((p) =>
    p.route === 'advertised_contract'
      ? p.assignee != null && p.assignee !== ''
      : p.route === 'municipality'
        ? false
        : !crews.some((c) => c.crew === p.assignee && c.kind === p.route),
  )
  checks.push(
    badAssignee.length
      ? { ok: false, text: `Assignee not a ${district} crew of that kind: ${badAssignee.map((p) => `“${p.title}” → ${p.assignee}`).join('; ')}` }
      : { ok: true, text: `Every assignee is a District ${Number(district)} crew or contractor in the crew calendar` },
  )

  const byId = new Map(report.findings.map((f) => [f.id, f]))
  const notCrewWork = plans
    .filter((p) => p.route === 'district_crew')
    .flatMap((p) => p.finding_ids.filter((id) => byId.get(id) && !byId.get(id)!.crew_work_type))
  checks.push(
    notCrewWork.length
      ? { ok: false, text: `Crew work orders include work no crew can do: ${notCrewWork.join(', ')}` }
      : { ok: true, text: 'Crew work orders hold only work in the crews’ CAN_DO list' },
  )

  const mixed = plans.filter((p) => {
    const tiers = new Set(p.finding_ids.map((id) => byId.get(id)).filter(Boolean).map((f) => tierOf(f!)))
    return tiers.has('urgent') && tiers.has('planned')
  })
  checks.push(
    mixed.length
      ? { ok: false, text: `Urgent work bundled with routine work: ${mixed.map((p) => `“${p.title}”`).join(', ')}` }
      : { ok: true, text: 'No urgent deficiency waits on routine work' },
  )

  const sources = citable(data, report)
  const unknown = plans.flatMap((p) => p.reasons.map((r) => r.source)).filter((s) => !sources.includes(s))
  checks.push(
    unknown.length
      ? { ok: false, text: `Citations not found in the data: ${[...new Set(unknown)].join(', ')}` }
      : { ok: true, text: `All ${plans.reduce((n, p) => n + p.reasons.length, 0)} citations point at real records` },
  )
  return checks
}

// ---------------------------------------------------------------------------
// Grok
// ---------------------------------------------------------------------------

const PLAN_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'packages'],
  properties: {
    summary: { type: 'string', description: 'One or two sentences: how this report was split into work orders and why.' },
    packages: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'finding_ids', 'route', 'assignee', 'why_together', 'why_separate', 'reasons', 'interim_action'],
        properties: {
          title: { type: 'string', description: 'Short work order title, e.g. "Deck patching and joint reseal".' },
          finding_ids: { type: 'array', items: { type: 'string' } },
          route: { type: 'string', enum: ['district_crew', 'on_call_contractor', 'advertised_contract'] },
          assignee: { type: ['string', 'null'], description: 'Crew id from CREWS; null for advertised_contract.' },
          why_together: { type: 'string', description: 'Why these deficiencies belong in one work order.' },
          why_separate: { type: 'string', description: 'Why this is not merged with the other work orders.' },
          reasons: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['text', 'source'],
              properties: { text: { type: 'string' }, source: { type: 'string' } },
            },
          },
          interim_action: { type: ['string', 'null'] },
        },
      },
    },
  },
}

function instructions(asOf: string) {
  return `You prepare work orders for a MassDOT District Maintenance Engineer (DME). Today is ${asOf}.
You get ONE signed inspection report: the bridge, its open deficiencies (no matching work order yet), the district's crews and contractors, and the rules.
Split the open deficiencies into proposed work orders. A work order is one job for one assignee.

How to split:
- Merge deficiencies that the same assignee can do in the same visit or contract, with similar deadlines.
- Split when the assignee differs (crew vs contractor vs advertised contract), when urgent work (Immediate or Critical, or ASAP) would otherwise wait on routine work, or when the winter rule (rule:winter) holds some crew work until April.
- district_crew only for deficiencies that have a crew_work_type (rule:crew-limits). Structural, steel, substructure and scour work goes to the on_call_contractor when ASAP/urgent, otherwise to an advertised_contract.
- Every open deficiency goes in exactly one work order. Use only crew ids from CREWS. advertised_contract has assignee null.
- Do not compute dates, hours or costs; our code does that.

Explain like a senior engineer to the DME, short and concrete, in plain English. In summary, title, why_together,
why_separate and interim_action never write field names, codes or ids (no "district_crew", "crew_work_type", "rule:winter",
finding ids): say "district crew", "on-call contractor", "advertised contract", "winter rule", and name crews like D6-BRG1.
Ids belong only in reasons[].source.
- why_together: why these belong in one work order.
- why_separate: why it is not merged with the others.
- reasons: each cites exactly one source id: "finding:<id>", "bridge", "rule:<id>", "crew:<id>" or "judgment" (engineering judgment, no invented numbers).
- interim_action: a temporary measure if urgent work cannot start soon (e.g. signs, lane restriction, shoring), else null.`
}

function reportBrief(data: RoutingData, report: Report) {
  const district = districtOf(data, report)
  return JSON.stringify({
    report: { file: report.file, kind: report.kind, date: report.date, team_leader: report.teamLeader },
    bridge: { ...report.bridge, ...data.bridges[report.bridge.bdept] },
    open_deficiencies: report.open.map((f) => ({
      id: f.id,
      component: f.component,
      element: f.element,
      description: f.description,
      quantity: `${f.qty} ${f.unit}`,
      severity: f.severity,
      urgency: f.urgency,
      due: f.due,
      crew_work_type: f.crew_work_type,
      written_up_before: f.seen_before.length,
    })),
    already_on_record: report.onRecord.map((f) => ({ id: f.id, description: f.description, work_orders: f.work_orders.map((w) => w.id) })),
    CREWS: crewsFor(data, district).map((c) => ({
      cite: `crew:${c.crew}`,
      crew: c.crew,
      kind: c.kind,
      can_do: c.can_do,
      cannot_do: c.cannot_do,
      booked_through: c.booked_through,
      backlog: c.open_work_orders,
    })),
    winter_rule: data.winter_window,
    RULES: data.rules.map((r) => ({ cite: `rule:${r.id}`, text: r.text })),
  })
}

/** Ask Grok to package one report; one correction round if our checks fail. */
export async function grokPackages(
  data: RoutingData,
  report: Report,
  opts: { model?: string; signal?: AbortSignal } = {},
): Promise<PackageRun> {
  const model = opts.model ?? config.routingModel
  const started = Date.now()
  const timeout = AbortSignal.timeout(150_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  type Out = { summary: string; packages: PackagePlan[] }
  const messages: InputItem[] = [
    { role: 'system', content: instructions(data.as_of) },
    { role: 'user', content: `Split this report into work orders:\n${reportBrief(data, report)}` },
  ]
  const ask = (items: InputItem[]) => respond<Out>(items, { model, schema: { name: 'work_order_packages', schema: PLAN_SCHEMA }, signal })

  let res = await ask(messages)
  if (!res.json) throw new Error(`Grok did not return packages: ${res.text.slice(0, 300)}`)
  let out = res.json
  let checks = verifyPackages(data, report, out.packages)
  const corrected = checks.filter((c) => !c.ok).map((c) => c.text)
  if (corrected.length) {
    res = await ask([
      ...messages,
      { role: 'assistant', content: JSON.stringify(out) },
      { role: 'user', content: `Our code checked your work orders and these checks failed:\n- ${corrected.join('\n- ')}\nReturn the corrected work orders.` },
    ])
    if (!res.json) throw new Error(`Grok did not return corrected packages: ${res.text.slice(0, 300)}`)
    out = res.json
    checks = verifyPackages(data, report, out.packages)
  }
  const plans = [...out.packages].sort((a, b) => rank(report, a) - rank(report, b))
  return {
    report: report.file,
    source: 'grok',
    model,
    ranAt: new Date().toISOString(),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    summary: out.summary,
    plans,
    checks,
    corrected,
  }
}

// ---------------------------------------------------------------------------
// Prepared runs (public/data/packages.json) and live re-runs (this browser)
// ---------------------------------------------------------------------------

export interface PackagesFile {
  as_of: string
  model: string
  runs: Record<string, PackageRun>
}

let prepared: Promise<PackagesFile | null> | null = null
export function loadPrepared(): Promise<PackagesFile | null> {
  prepared ??= fetch('/data/packages.json')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  return prepared
}

const liveKey = (file: string) => `dejadue:packages:${file}`
export function liveRun(file: string): PackageRun | null {
  try {
    return JSON.parse(localStorage.getItem(liveKey(file)) ?? 'null')
  } catch {
    return null
  }
}
export function saveLiveRun(run: PackageRun) {
  localStorage.setItem(liveKey(run.report), JSON.stringify(run))
}

/** Grok's run if we have one that passes the checks, otherwise the rules. */
export function runFor(data: RoutingData, report: Report, file: PackagesFile | null): PackageRun {
  const candidates = [liveRun(report.file), file?.runs[report.file]].filter((r): r is PackageRun => !!r)
  const good = candidates.find((r) => r.checks.every((c) => c.ok) && r.plans.flatMap((p) => p.finding_ids).length === report.open.length)
  return good ?? rulesPackages(data, report)
}

/** DME scope: state-owned bridges in the district. */
export const dmeReport = (r: Report, district: string) =>
  !isMunicipal(r.bridge.owner) && (district === 'all' || r.bridge.district === district)

export const daysLate = (pkg: Package, asOf: string) => Math.round((Date.parse(asOf) - Date.parse(pkg.due)) / DAY)

/** A report with the work orders proposed for it. */
export interface Review {
  report: Report
  run: PackageRun
  packages: Package[]
  /** The DME regrouped this report on the review board. */
  edited?: boolean
}

/** Just the plan part of a package, to store. */
export const toPlan = (p: PackagePlan): PackagePlan => ({
  title: p.title,
  finding_ids: p.finding_ids,
  route: p.route,
  assignee: p.assignee,
  why_together: p.why_together,
  why_separate: p.why_separate,
  reasons: p.reasons,
  interim_action: p.interim_action,
  ...(p.edited ? { edited: true } : {}),
  ...(p.archived ? { archived: true } : {}),
})

export const isApproved = (p: Package, approvals: Record<string, Approval>) => p.findings.every((f) => approvals[f.id])
export const pendingOf = (r: Review, approvals: Record<string, Approval>) =>
  r.packages.filter((p) => !p.archived && !isApproved(p, approvals))
