// Who is looking, what they own, and what they should decide first.
//
// Two screens share one set of findings:
// - the District Maintenance Engineer (DME) at MassDOT, for state-owned bridges in a district;
// - a town (or city) official, for the bridges the town owns.
// The report form makes the DME "or the Responsible Party (if not a State owned bridge)" act on
// ASAP and Prioritize findings (the 2015 handbook says District Bridge Engineer; the forms in use
// say DME), so each side approves its own bridges and can see the other's status.

import { type Approval } from './approvals'
import { type Finding, isMunicipal, overdueDays, ownerLabel, unhandled } from './punchlist'
import { type RouteKind, type RouteRun } from './routing'

export type Role = 'dme' | 'town'

/** Who approves for each side. */
export const dmeName = (f: Finding) => `MassDOT District ${Number(f.bridge.district)} Maintenance Engineer`
export const townName = (f: Finding) => `${ownerLabel(f.bridge.owner) === 'City' ? 'City' : 'Town'} of ${f.bridge.town}`


export interface Scope {
  role: Role
  /** DME: highway district ('01', '04', '06') or 'all'. Town: the town name. */
  value: string
}

export const inScope = (f: Finding, s: Scope) =>
  s.role === 'dme'
    ? !isMunicipal(f.bridge.owner) && (s.value === 'all' || f.bridge.district === s.value)
    : isMunicipal(f.bridge.owner) && f.bridge.town === s.value

/** Still needs a decision: nobody approved a plan and no matching work order exists. */
export const isOpen = (f: Finding, approvals: Record<string, Approval>) => unhandled(f) && !approvals[f.id]

export const isUrgent = (f: Finding) => f.urgency === 'Immediate' || f.severity === 'Critical'
export const isRepeat = (f: Finding) => f.seen_before.length > 0 || f.closed_then_recurred.length > 0

export interface Section {
  key: string
  title: string
  hint: string
  tone: 'red' | 'orange' | 'purple' | 'gray' | 'green'
  findings: Finding[]
  /** Show only the first few until the user asks for all. */
  collapsed?: boolean
}

/** Worst bridge first, then busiest, then longest past due. */
export function byPriority(asOf: string) {
  return (a: Finding, b: Finding) =>
    (a.bridge.lowest_rating ?? 9) - (b.bridge.lowest_rating ?? 9) ||
    (b.bridge.daily_traffic ?? 0) - (a.bridge.daily_traffic ?? 0) ||
    overdueDays(b, asOf) - overdueDays(a, asOf)
}

/** Each open finding lands in the first section that matches, so nothing is listed twice. */
export function sectionsFor(role: Role, findings: Finding[], approvals: Record<string, Approval>, asOf: string): Section[] {
  const open = findings.filter((f) => isOpen(f, approvals)).sort(byPriority(asOf))
  const taken = new Set<string>()
  const take = (pred: (f: Finding) => boolean) => {
    const out = open.filter((f) => !taken.has(f.id) && pred(f))
    out.forEach((f) => taken.add(f.id))
    return out
  }
  const pastDue = (f: Finding) => overdueDays(f, asOf) > 0
  const decided = findings
    .filter((f) => approvals[f.id])
    .sort((a, b) => approvals[b.id].approvedAt.localeCompare(approvals[a.id].approvedAt))

  if (role === 'dme') {
    return [
      { key: 'safety', title: 'Safety first', hint: 'Immediate or critical, and no matching work order', tone: 'red', findings: take(isUrgent) },
      { key: 'asap', title: 'ASAP, past due', hint: '“Initiated upon receipt of the report”, and still no matching work order', tone: 'orange', findings: take((f) => f.urgency === 'ASAP' && pastDue(f)) },
      { key: 'repeat', title: 'Déjà due', hint: 'Written up in the previous report too, or a work order was closed and it came back', tone: 'purple', findings: take(isRepeat) },
      { key: 'new', title: 'Not routed yet', hint: 'Everything else from approved reports with no owner yet', tone: 'gray', findings: take(() => true), collapsed: true },
      { key: 'done', title: 'Approved', hint: 'Plans you approved, each work order carries its finding ID', tone: 'green', findings: decided },
    ]
  }
  return [
    { key: 'now', title: 'Needs action now', hint: 'The inspector marked these critical or immediate', tone: 'red', findings: take(isUrgent) },
    { key: 'late', title: 'Past due', hint: 'The report’s deadline has passed and there is no matching work order', tone: 'orange', findings: take(pastDue) },
    { key: 'plan', title: 'Plan and budget', hint: 'Not due yet: time to plan the work or the funding', tone: 'gray', findings: take(() => true) },
    { key: 'done', title: 'Plans shared with MassDOT', hint: 'Your approved plans, visible to the District Maintenance Engineer', tone: 'green', findings: decided },
  ]
}

// ---------------------------------------------------------------------------
// Suggested route without Grok: the crew calendar and handbook rules, applied directly.
// The Grok routing agent (lib/routing.ts) replaces this when the engineer runs it.
// ---------------------------------------------------------------------------

const WINTER_TYPES = ['Patch potholes on bridge deck', 'Reseal deck joint', 'Seal deck cracks']
const inWinter = (iso: string) => iso.slice(5) >= '12-01' || iso.slice(5) <= '03-31'

export interface Suggestion {
  route: RouteKind
  assignee: string
  why: string[]
  source: 'rules' | 'grok'
}

export const ROUTE_LABEL: Record<RouteKind, string> = {
  district_crew: 'District crew',
  on_call_contractor: 'On-call contractor',
  advertised_contract: 'Advertised contract',
  municipality: 'Town / city (owner)',
}

export function suggest(f: Finding, asOf: string, grok: RouteRun | null): Suggestion {
  if (grok) {
    const r = grok.recommendation
    return { route: r.route, assignee: r.assignee, why: [r.headline], source: 'grok' }
  }
  const d = Number(f.bridge.district)
  const urgent = f.urgency === 'Immediate' || f.urgency === 'ASAP'
  const hasCrews = d === 1 || d === 6
  if (f.route === 'crew') {
    const why = [`Crew work: “${f.crew_work_type}” is on the crew calendar’s can-do list.`]
    if (f.crew_work_type && WINTER_TYPES.includes(f.crew_work_type) && inWinter(asOf)) {
      why.push('Crews do no deck concrete or joint work Dec 1 – Mar 31.')
      if (urgent) {
        why.push(`${f.urgency}: too urgent to wait for April; the on-call contractor can place concrete with cold-weather protection.`)
        return { route: 'on_call_contractor', assignee: hasCrews ? `D${d}-CONTRACTOR` : `District ${d} on-call contractor`, why, source: 'rules' }
      }
      why.push('Not urgent: schedule the crew for April.')
    }
    return { route: 'district_crew', assignee: hasCrews ? `D${d} bridge crew` : `District ${d} crew`, why, source: 'rules' }
  }
  const why = ['Structural or scour work: the crew calendar says “contract required”.']
  if (urgent) {
    why.push(`${f.urgency}: use the on-call contractor rather than wait for a bid.`)
    return { route: 'on_call_contractor', assignee: hasCrews ? `D${d}-CONTRACTOR` : `District ${d} on-call contractor`, why, source: 'rules' }
  }
  why.push(`${f.urgency}: bundle into an advertised contract.`)
  return { route: 'advertised_contract', assignee: 'Advertised contract', why, source: 'rules' }
}

// ---------------------------------------------------------------------------
// Town screen: plain language and the options a town actually has.
// ---------------------------------------------------------------------------

const PLAIN: [RegExp, string][] = [
  [/^Section loss on bottom flanges/i, 'Steel beams have rusted thin near the supports they rest on.'],
  [/^Diaphragm connections with rusted-through bolts/i, 'Bolts holding the cross-braces between the beams have rusted through.'],
  [/^Vertical cracks with efflorescence at abutment/i, 'The concrete wall at the end of the bridge is cracked, with water seeping through.'],
  [/^Paint system failed/i, 'The paint has failed and the steel beams are rusting.'],
  [/^Pier cap spalling/i, 'Concrete is breaking off the top of a pier, exposing the steel bars inside.'],
  [/^Spalled bridge seat/i, 'Concrete under the beam supports is breaking off, so the beams rest on less.'],
  [/^Map cracking and efflorescence/i, 'The underside of the bridge deck is cracked and leaking.'],
  [/^Potholes and delaminated patches/i, 'Potholes and loose patches in the road surface on the bridge.'],
  [/^Wingwall rotation/i, 'A side wall at the end of the bridge is tilting and pulling away.'],
  [/^Spalls with exposed rebar in wheel paths/i, 'The road surface is breaking up where tires run, exposing steel bars.'],
  [/^Joint seal torn/i, 'The seal in a deck joint is torn, so water drips onto the beam supports.'],
  [/^Bearings frozen and tipped/i, 'The supports the beams sit on are stuck and tilted, and their base plates are rusting.'],
  [/^Undermining at abutment footing/i, 'Water has washed soil out from under an end support.'],
  [/^Bank erosion near abutment/i, 'The riverbank next to the bridge is washing away.'],
  [/^Railing posts loose/i, 'Railing posts are loose, and part of the railing was hit by a vehicle.'],
  [/^Debris accumulation/i, 'Debris has piled up against the bridge on the upstream side.'],
]

export const plainWords = (f: Finding) => PLAIN.find(([re]) => re.test(f.description))?.[1] ?? f.description

export type TownChoice = 'town_crew' | 'contractor' | 'funding' | 'ask_massdot'

export const TOWN_CHOICE_LABEL: Record<TownChoice, string> = {
  town_crew: 'Our highway crew',
  contractor: 'Hire a contractor',
  funding: 'Plan a project and apply for funding',
  ask_massdot: 'Ask MassDOT for help',
}

/** Municipal Small Bridge Program: town-owned bridges with spans of 10 to 20 feet. */
export function smallBridge(f: Finding): { eligible: boolean; text: string } {
  const span = f.bridge.max_span_ft
  if (span == null) return { eligible: false, text: 'Span length unknown: ask your District Maintenance Engineer about the Small Bridge Program.' }
  if (span >= 10 && span <= 20)
    return { eligible: true, text: `Longest span ${span} ft: may qualify for the MassDOT Small Bridge Program (10–20 ft spans; up to $100k design, $500k construction).` }
  return { eligible: false, text: `Longest span ${span} ft: outside the Small Bridge Program (10–20 ft spans). Ask your District Maintenance Engineer about other funding.` }
}

export function townAdvice(f: Finding): { choice: TownChoice; text: string } {
  if (f.route === 'crew')
    return { choice: 'town_crew', text: `A highway crew can usually do this (“${f.crew_work_type}”), no contract needed.` }
  if (isUrgent(f) || f.urgency === 'ASAP')
    return { choice: 'contractor', text: 'This is structural or scour work and it is urgent: hire a qualified contractor now and tell MassDOT.' }
  return { choice: 'funding', text: 'This is structural or scour work: it needs a contractor, so plan it as a project with a budget.' }
}
