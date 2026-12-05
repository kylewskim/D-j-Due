// Routing agent: Grok recommends who should fix one finding (district crew, on-call contractor,
// advertised contract, or the town that owns the bridge), with reasons that cite the data.
//
// Grok decides and explains. The facts and date math come from our code: every number it uses
// comes back from one of the tools below, which read public/data/routing.json
// (built by scripts/build_routing.py). The District Maintenance Engineer approves; the agent only recommends.

import { config } from '../config'
import { type AgentStep, type AgentTool, type InputItem, type JsonSchema, runAgent } from './grok'
import { type Finding } from './punchlist'

export interface Crew {
  crew: string
  kind: 'district_crew' | 'on_call_contractor'
  serves_districts: string[]
  district: string
  crew_size: number
  hours_per_week: number
  can_do: string
  cannot_do: string | null
  winter_restriction: string
  booked_through: string
  open_work_orders: { open: number; scheduled: number; deferred_winter: number; est_hours: number }
}

export interface RoutingData {
  as_of: string
  winter_window: { start: string; end: string; restricted_work_types: string[] }
  crews: Crew[]
  typical_hours: Record<string, { median_est_hours: number; work_orders: number }>
  bid_items: {
    item: string
    unit: string
    low_bid_unit_usd: number | null
    office_estimate_unit_usd: number | null
    avg_other_bids_unit_usd: number | null
    project: string
    bid_open_date: string
    item_no: string
    source_pdf: string
  }[]
  work_history: Record<string, { id: string; opened: string; type: string; category: string; crew: string; status: string; closed: string | null }[]>
  bridges: Record<string, { maintainer: string; owner: string; highway_district: string; scour_critical_item_113: string; open_closed_posted_item_41: string }>
  rules: { id: string; source: string; text: string }[]
}

export type RouteKind = 'district_crew' | 'on_call_contractor' | 'advertised_contract' | 'municipality'

export interface Recommendation {
  route: RouteKind
  assignee: string
  work_type: string
  headline: string
  start_date: string | null
  finish_date: string | null
  meets_due: boolean
  est_hours: number | null
  cost_low_usd: number | null
  cost_high_usd: number | null
  cost_basis: string | null
  interim_action: string | null
  reasons: { text: string; source: string }[]
  alternatives: { option: string; why_not: string }[]
  dme_decision: string
  confidence: 'low' | 'medium' | 'high'
}

/** A check our code runs on Grok's answer against the tool results. */
export interface Check {
  ok: boolean
  text: string
}

export interface RouteRun {
  findingId: string
  model: string
  ranAt: string
  seconds: number
  steps: AgentStep[]
  recommendation: Recommendation
  checks: Check[]
  /** Checks that failed on Grok's first answer and were sent back to it to fix (empty if none). */
  corrected: string[]
}

let routingData: Promise<RoutingData> | null = null
export function loadRouting(): Promise<RoutingData> {
  routingData ??= fetch('/data/routing.json').then((r) => {
    if (!r.ok) throw new Error(`Could not load routing data (${r.status}). Run scripts/build_routing.py.`)
    return r.json()
  })
  return routingData
}

export const DAY = 86_400_000
export const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY).toISOString().slice(0, 10)
export const maxDate = (a: string, b: string) => (a > b ? a : b)

/** If `iso` falls in the Dec 1 - Mar 31 window, the next April 1; otherwise `iso`. */
export function afterWinter(iso: string, w: RoutingData['winter_window']): string {
  const md = iso.slice(5)
  const year = Number(iso.slice(0, 4))
  if (md >= w.start) return `${year + 1}-04-01`
  if (md <= w.end) return `${year}-04-01`
  return iso
}

/**
 * Everything Grok may cite. Tools hand out these ids (the `cite` fields) and our code checks every
 * citation against this list afterwards, so a citation always points at real data:
 * the finding, the bridge record, a rule, a crew, a work order on the bridge, a bid item, or "judgment"
 * (engineering judgment, shown as such in the app).
 */
function citableSources(data: RoutingData, f: Finding): string[] {
  const district = data.bridges[f.bridge.bdept]?.highway_district ?? f.bridge.district
  return [
    'finding',
    'bridge',
    'judgment',
    ...data.rules.map((r) => `rule:${r.id}`),
    ...data.crews.filter((c) => c.serves_districts.includes(district)).map((c) => `crew:${c.crew}`),
    ...(data.work_history[f.bridge.bdept] ?? []).map((w) => `wo:${w.id}`),
    ...data.bid_items.map(bidId),
  ]
}

const bidId = (b: RoutingData['bid_items'][number]) => `bid:${b.project.split(' ')[0]}/${b.item_no}`

const RECOMMENDATION_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'route', 'assignee', 'work_type', 'headline', 'start_date', 'finish_date', 'meets_due', 'est_hours',
    'cost_low_usd', 'cost_high_usd', 'cost_basis', 'interim_action', 'reasons', 'alternatives', 'dme_decision',
    'confidence',
  ],
  properties: {
    route: { type: 'string', enum: ['district_crew', 'on_call_contractor', 'advertised_contract', 'municipality'] },
    assignee: { type: 'string', description: 'Crew id (e.g. D1-BRG1), contractor id, "Advertised contract", or "Town of X".' },
    work_type: { type: 'string', description: 'Crew work order type if a crew does it, else a short scope of work.' },
    headline: { type: 'string', description: 'One sentence a busy engineer reads first.' },
    start_date: { type: ['string', 'null'], description: 'YYYY-MM-DD from check_schedule, or null if not scheduled by us.' },
    finish_date: { type: ['string', 'null'] },
    meets_due: { type: 'boolean' },
    est_hours: { type: ['number', 'null'] },
    cost_low_usd: { type: ['number', 'null'] },
    cost_high_usd: { type: ['number', 'null'] },
    cost_basis: { type: ['string', 'null'], description: 'Bid items used and every quantity assumption.' },
    interim_action: { type: ['string', 'null'], description: 'Stopgap until the repair, if the repair cannot meet the due date.' },
    reasons: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'source'],
        properties: {
          text: { type: 'string' },
          source: {
            type: 'string',
            description: 'One id: finding, bridge, judgment, rule:<id>, crew:<id>, wo:<id> or bid:<project>/<item>, as given in tool results.',
          },
        },
      },
    },
    alternatives: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['option', 'why_not'],
        properties: { option: { type: 'string' }, why_not: { type: 'string' } },
      },
    },
    dme_decision: { type: 'string', description: 'What the District Maintenance Engineer has to decide or approve.' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
  },
}

function instructions(asOf: string) {
  return `You are the routing assistant for a MassDOT District Maintenance Engineer (DME). Today is ${asOf}.
For ONE deficiency from an approved inspection report, recommend who should fix it and when.

Options:
- district_crew: an in-house district bridge crew (only work in its CAN_DO list).
- on_call_contractor: the district's on-call contractor (structural repairs, emergency shoring, scour countermeasures).
- advertised_contract: a bid construction contract, for work too large for a work order (replacements, large steel or deck repairs, full painting).
- municipality: the town or city is the responsible party for its own bridges (rule municipal-bridges). Still say what kind of work and who could do it.

How to work:
1. Call get_bridge and get_rules first. Then call list_crews for the bridge's district.
2. For every crew or contractor you consider, call check_schedule. Use its dates; never compute dates yourself.
3. Get hours from typical_hours and prices from find_bid_prices. Never invent a number. If you convert units
   (e.g. SF of spall to CY of concrete, LF of flange to LB of steel), state each assumption in cost_basis.
4. If the repair cannot meet the due date (winter rule, booking, contract lead time), propose an interim_action
   that can, using the rules (e.g. temporary asphalt patch, shoring, signs), or null if none is needed.
5. Every reason cites exactly one source id: "finding", "bridge", "judgment", or a \`cite\` id a tool returned. State as fact only what a tool returned or the
   finding says. For engineering judgment (e.g. what repair a defect needs), cite "judgment" and give no
   numbers that no tool returned: no invented lead times, durations, crews or prices.
6. Only crews returned by list_crews exist. An advertised contract has no schedule in our data: leave its
   dates null and say the lead time is unknown.
7. You recommend; the DME decides. Say plainly what the DME must decide.
Keep text short and concrete.`
}

function findingBrief(f: Finding) {
  return JSON.stringify({
    finding_id: f.id,
    bridge: { bdept: f.bridge.bdept, name: f.bridge.name, town: f.bridge.town, district: f.bridge.district, condition: f.bridge.condition, lowest_rating: f.bridge.lowest_rating, daily_traffic: f.bridge.daily_traffic },
    component: f.component,
    element: f.element,
    description: f.description,
    quantity: `${f.qty} ${f.unit}`,
    severity: f.severity,
    urgency: f.urgency,
    urgency_rule: f.urgency_rule,
    report_date: f.report.date,
    due: f.due,
    first_seen: f.first_seen,
    written_up_before: f.seen_before.map((s) => ({ date: s.date, qty: `${s.qty} ${s.unit}`, severity: s.severity, urgency: s.urgency })),
    crew_work_type_if_crew_doable: f.crew_work_type,
    possible_work_orders_since_report: f.work_orders,
  })
}

function tools(data: RoutingData, f: Finding): AgentTool[] {
  const crewsFor = (district: string) => data.crews.filter((c) => c.serves_districts.includes(district))
  return [
    {
      name: 'get_bridge',
      description: 'Who maintains and owns the bridge (NBI items 21/22), its posting and scour codes, and recent work orders on it.',
      parameters: { type: 'object', properties: { bdept: { type: 'string' } }, required: ['bdept'], additionalProperties: false },
      run: ({ bdept }) => {
        const b = data.bridges[String(bdept)]
        if (!b) return { error: `Unknown bridge ${bdept}` }
        const recent = (data.work_history[String(bdept)] ?? []).slice(-12).map((w) => ({ cite: `wo:${w.id}`, ...w }))
        return { cite: 'bridge', bdept, ...b, recent_work_orders: recent }
      },
    },
    {
      name: 'get_rules',
      description: 'Handbook and crew-calendar rules: urgency-codes, severity-codes, corrective-action, municipal-bridges, crew-limits, winter, district-coverage.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run: () => data.rules.map((r) => ({ cite: `rule:${r.id}`, ...r })),
    },
    {
      name: 'list_crews',
      description: 'District crews and on-call contractors that serve a highway district, with skills, limits, winter restriction, booking and open backlog.',
      parameters: {
        type: 'object',
        properties: { district: { type: 'string', description: 'Highway district code, e.g. "01" or "06".' } },
        required: ['district'],
        additionalProperties: false,
      },
      run: ({ district }) => {
        const list = crewsFor(String(district).padStart(2, '0'))
        return list.length ? list.map((c) => ({ cite: `crew:${c.crew}`, ...c })) : { error: `No crews in the calendar for district ${district}` }
      },
    },
    {
      name: 'typical_hours',
      description: 'Median estimated hours for a crew work order type, from past work orders.',
      parameters: { type: 'object', properties: { work_type: { type: 'string' } }, required: ['work_type'], additionalProperties: false },
      run: ({ work_type }) => {
        const h = data.typical_hours[String(work_type)]
        return h ? { work_type, ...h } : { error: 'Unknown work type', known_work_types: Object.keys(data.typical_hours) }
      },
    },
    {
      name: 'check_schedule',
      description:
        'Earliest start and finish for a crew or contractor, applying its booking and the Dec 1 - Mar 31 winter rule, and whether it meets the finding due date.',
      parameters: {
        type: 'object',
        properties: {
          crew: { type: 'string' },
          work_type: { type: 'string', description: 'Crew work order type, or a short scope for a contractor.' },
          est_hours: { type: 'number' },
        },
        required: ['crew', 'work_type', 'est_hours'],
        additionalProperties: false,
      },
      run: ({ crew, work_type, est_hours }) => {
        const c = data.crews.find((x) => x.crew === crew)
        if (!c) return { error: `Unknown crew ${crew}`, known_crews: data.crews.map((x) => x.crew) }
        const notes: string[] = []
        let start = maxDate(data.as_of, addDays(c.booked_through, 1))
        if (start > data.as_of) notes.push(`booked through ${c.booked_through}`)
        const winterBlocked = c.kind === 'district_crew' && data.winter_window.restricted_work_types.includes(String(work_type))
        if (winterBlocked) {
          const s = afterWinter(start, data.winter_window)
          if (s !== start) notes.push(`winter rule: no deck concrete or joint work Dec 1 - Mar 31, so not before ${s}`)
          start = s
        }
        if (c.kind === 'on_call_contractor') notes.push('concrete placement only with cold-weather protection in winter')
        const hours = Number(est_hours) || 0
        const finish = addDays(start, Math.max(1, Math.ceil((hours / c.hours_per_week) * 7)))
        return {
          cite: `crew:${c.crew}`,
          crew: c.crew,
          work_type,
          est_hours: hours,
          hours_per_week: c.hours_per_week,
          start,
          finish,
          due: f.due,
          meets_due: finish <= f.due,
          days_late_at_finish: Math.max(0, Math.round((Date.parse(finish) - Date.parse(f.due)) / DAY)),
          notes,
          backlog: c.open_work_orders,
        }
      },
    },
    {
      name: 'find_bid_prices',
      description: 'Unit prices from real MassDOT bid tabulations (2026). Search by words in the item name, e.g. "steel repair", "riprap", "patching", "shoring", "bearing".',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      run: ({ query }) => {
        const words = String(query).toLowerCase().split(/\s+/).filter(Boolean)
        const hits = data.bid_items.filter((b) => words.some((w) => b.item.toLowerCase().includes(w)))
        return hits.length ? hits.slice(0, 12).map((b) => ({ cite: bidId(b), ...b })) : { error: 'No match', items_available: [...new Set(data.bid_items.map((b) => b.item))] }
      },
    },
  ]
}

/** Check Grok's answer against what the tools actually returned. Shown to the engineer as-is. */
function verify(rec: Recommendation, steps: AgentStep[], data: RoutingData, citable: string[]): Check[] {
  const checks: Check[] = []
  const unknown = rec.reasons.filter((r) => !citable.includes(r.source)).map((r) => r.source)
  checks.push(
    unknown.length
      ? { ok: false, text: `Citations not found in the data: ${unknown.join(', ')}` }
      : { ok: true, text: `All ${rec.reasons.length} citations point at real records` },
  )
  const called = (name: string) => steps.filter((s) => s.call.name === name)
  checks.push(
    steps.length
      ? { ok: true, text: `Grok made ${steps.length} lookups before answering` }
      : { ok: false, text: 'Grok answered without looking anything up' },
  )
  if (rec.route === 'district_crew' || rec.route === 'on_call_contractor') {
    const crew = data.crews.find((c) => c.crew === rec.assignee)
    checks.push(crew ? { ok: true, text: `${rec.assignee} is in the crew calendar` } : { ok: false, text: `${rec.assignee} is not in the crew calendar` })
    const sched = called('check_schedule')
      .map((s) => s.result as { crew?: string; start?: string; finish?: string })
      .filter((r) => r.crew === rec.assignee)
    const match = sched.find((r) => r.start === rec.start_date && r.finish === rec.finish_date)
    checks.push(
      match
        ? { ok: true, text: `Dates ${rec.start_date} → ${rec.finish_date} come from check_schedule` }
        : { ok: false, text: sched.length ? 'Dates differ from check_schedule' : `No check_schedule run for ${rec.assignee}` },
    )
  } else if (rec.start_date || rec.finish_date) {
    checks.push({ ok: false, text: 'Dates given for a route we cannot schedule' })
  }
  if (rec.cost_low_usd == null && (rec.route === 'on_call_contractor' || rec.route === 'advertised_contract')) {
    checks.push({ ok: false, text: 'No cost estimate for contract work: look up bid prices' })
  }
  if (rec.cost_low_usd != null) {
    checks.push(
      called('find_bid_prices').length
        ? { ok: true, text: 'Cost is based on bid prices looked up (unit conversions are Grok’s assumptions)' }
        : { ok: false, text: 'Cost given without looking up bid prices' },
    )
  }
  const judgment = rec.reasons.filter((r) => r.source === 'judgment').length
  if (judgment) checks.push({ ok: true, text: `${judgment} reason${judgment > 1 ? 's are' : ' is'} engineering judgment, marked as such` })
  return checks
}

const cacheKey = (id: string) => `dejadue:route:${id}`

export function cachedRoute(id: string): RouteRun | null {
  try {
    const raw = localStorage.getItem(cacheKey(id))
    if (!raw) return null
    const run = JSON.parse(raw) as RouteRun
    // Runs saved before the DBE -> DME rename carry the old field name.
    const rec = run.recommendation as (RouteRun['recommendation'] & { dbe_decision?: string }) | undefined
    if (rec && rec.dme_decision == null && rec.dbe_decision) rec.dme_decision = rec.dbe_decision
    return run
  } catch {
    return null
  }
}

export async function recommendRoute(
  f: Finding,
  onStep: (s: AgentStep) => void,
  signal?: AbortSignal,
  model: string = config.routingModel,
): Promise<RouteRun> {
  const data = await loadRouting()
  const started = performance.now()
  const citable = citableSources(data, f)
  // Never leave the engineer waiting on a stuck request.
  const timeout = AbortSignal.timeout(120_000)
  signal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const opts = {
    model,
    schema: { name: 'route_recommendation', schema: RECOMMENDATION_SCHEMA },
    firstTurnToolChoice: 'required' as const,
    maxTurns: 12,
    onStep,
    signal,
  }
  const messages: InputItem[] = [
    { role: 'system', content: instructions(data.as_of) },
    { role: 'user', content: `Route this finding:\n${findingBrief(f)}` },
  ]
  let result = await runAgent<Recommendation>(messages, tools(data, f), opts)
  if (!result.json) throw new Error(`Grok did not return a recommendation: ${result.text.slice(0, 300)}`)
  let steps = result.steps
  let checks = verify(result.json, steps, data, citable)

  // One correction round: send the failed checks back so Grok makes the lookups it skipped.
  const failed = checks.filter((c) => !c.ok).map((c) => c.text)
  if (failed.length) {
    result = await runAgent<Recommendation>(
      [
        ...messages,
        { role: 'assistant', content: JSON.stringify(result.json) },
        {
          role: 'user',
          content: `Our code checked your answer against the tool results and these checks failed:\n- ${failed.join('\n- ')}\nCall the tools you need and return the corrected recommendation.`,
        },
      ],
      tools(data, f),
      opts,
    )
    if (!result.json) throw new Error(`Grok did not return a corrected recommendation: ${result.text.slice(0, 300)}`)
    steps = [...steps, ...result.steps]
    checks = verify(result.json, steps, data, citable)
  }

  const run: RouteRun = {
    findingId: f.id,
    model,
    ranAt: new Date().toISOString(),
    seconds: Math.round((performance.now() - started) / 100) / 10,
    steps,
    recommendation: result.json,
    checks,
    corrected: failed,
  }
  localStorage.setItem(cacheKey(f.id), JSON.stringify(run))
  return run
}
