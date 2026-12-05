// The DME's own split of a report, made on the review board by dragging deficiencies between work orders.
//
// Stored per report as the full list of work order plans, so it survives Grok re-runs and reloads.
// Dates, hours and the code checks are recomputed from it like any other proposal. Kept in this
// browser's localStorage for the demo, like approvals.

import { useSyncExternalStore } from 'react'
import { autoTitle, defaultAssignee, type PackagePlan, type Report } from './packaging'
import { type RouteKind, type RoutingData } from './routing'

const KEY = 'dejadue:splits:v1'
const listeners = new Set<() => void>()

function read(): Record<string, PackagePlan[]> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

let snapshot = read()

function write(next: Record<string, PackagePlan[]>) {
  snapshot = next
  localStorage.setItem(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

export function useSplits(): Record<string, PackagePlan[]> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snapshot,
  )
}

export function saveSplit(file: string, plans: PackagePlan[]) {
  write({ ...snapshot, [file]: plans })
}

/** Back to Grok's (or the rules') split. */
export function clearSplit(file: string) {
  const next = { ...snapshot }
  delete next[file]
  write(next)
}

export function resetSplits() {
  write({})
}

/**
 * Move one deficiency into another work order, or into a new one of `route` when `toIndex` is null.
 * Work orders left empty disappear. Changed work orders get a plain title and are marked edited.
 */
export function moveFinding(
  data: RoutingData,
  report: Report,
  plans: PackagePlan[],
  findingId: string,
  route: RouteKind,
  toIndex: number | null,
  /** For a new work order: who gets it. Defaults to the least-booked crew of that kind. */
  assignee?: string | null,
): PackagePlan[] {
  const byId = new Map(report.findings.map((f) => [f.id, f]))
  const retitle = (p: PackagePlan): PackagePlan => ({
    ...p,
    edited: true,
    title: autoTitle(p.route, p.finding_ids.map((id) => byId.get(id)!).filter(Boolean)),
  })
  let next = plans.map((p) =>
    p.finding_ids.includes(findingId)
      ? retitle({
          ...p,
          finding_ids: p.finding_ids.filter((id) => id !== findingId),
        })
      : p,
  )
  if (toIndex != null && next[toIndex]) {
    next = next.map((p, i) => (i === toIndex ? retitle({ ...p, finding_ids: [...p.finding_ids, findingId] }) : p))
  } else {
    next.push(
      retitle({
        title: '',
        finding_ids: [findingId],
        route,
        assignee: assignee !== undefined ? assignee : defaultAssignee(data, report, route),
        why_together: '',
        why_separate: '',
        reasons: [],
        interim_action: null,
      }),
    )
  }
  return next.filter((p) => p.finding_ids.length > 0)
}

/** Give a work order another crew (district crews only; the contractor and contracts have one choice). */
export function setAssignee(plans: PackagePlan[], index: number, assignee: string): PackagePlan[] {
  return plans.map((p, i) => (i === index ? { ...p, assignee, edited: true } : p))
}

/** Set a work order aside, or bring it back. Not a regrouping, so Grok's reasons still apply. */
export function setArchived(plans: PackagePlan[], index: number, archived: boolean): PackagePlan[] {
  return plans.map((p, i) => (i === index ? { ...p, archived } : p))
}

/** Hand a whole work order to another crew, the contractor, a bid contract or the town. */
export function setRoute(plans: PackagePlan[], index: number, route: RouteKind, assignee: string | null): PackagePlan[] {
  return plans.map((p, i) => (i === index ? { ...p, route, assignee, edited: true } : p))
}

/** A new work order holding these deficiencies, taken out of the work orders they were in. */
export function newWorkOrder(data: RoutingData, report: Report, plans: PackagePlan[], ids: string[], route: RouteKind, assignee: string | null): PackagePlan[] {
  const byId = new Map(report.findings.map((f) => [f.id, f]))
  const take = new Set(ids)
  const retitle = (p: PackagePlan): PackagePlan => ({
    ...p,
    edited: true,
    title: autoTitle(p.route, p.finding_ids.map((id) => byId.get(id)!).filter(Boolean)),
  })
  const rest = plans.map((p) =>
    p.finding_ids.some((id) => take.has(id))
      ? retitle({
          ...p,
          finding_ids: p.finding_ids.filter((id) => !take.has(id)),
        })
      : p,
  )
  const created = retitle({
    title: '',
    finding_ids: ids,
    route,
    assignee: assignee !== undefined ? assignee : defaultAssignee(data, report, route),
    why_together: '',
    why_separate: '',
    reasons: [],
    interim_action: null,
  })
  return [...rest.filter((p) => p.finding_ids.length > 0), created]
}
