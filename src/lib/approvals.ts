// Approved plans, one per finding. Approving creates a work order that carries the finding ID,
// which is the link today's work order system does not have.
//
// Kept in this browser's localStorage for the demo, so the DME screen and the town screen see the
// same approvals. A real deployment would write these to the district's work order system.

import { useSyncExternalStore } from 'react'
import { type RouteKind } from './routing'
import { type TownChoice } from './roles'

export interface Approval {
  findingId: string
  workOrderId: string
  /** DME: a route from the routing agent or rules. Town: what the town chose. */
  route: RouteKind | TownChoice
  assignee: string
  approvedBy: string
  approvedAt: string
  /** Where the plan came from: Grok's recommendation, the rules, or the approver's own choice. */
  basis: 'grok' | 'rules' | 'manual'
  note?: string
  /** Work orders approved from a report: every deficiency the work order covers, and its title. */
  findingIds?: string[]
  title?: string
  packageKey?: string
  /** Where the approved work order went, e.g. "District 6 work queue". */
  releasedTo?: string
  due?: string
}

const KEY = 'dejadue:approvals:v1'
const listeners = new Set<() => void>()

function read(): Record<string, Approval> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

let snapshot = read()

function write(next: Record<string, Approval>) {
  snapshot = next
  localStorage.setItem(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

export function useApprovals(): Record<string, Approval> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snapshot,
  )
}

// Next number after the highest one in use.
const nextWorkOrderId = (from: Record<string, Approval>) =>
  `DD-WO-${String(Math.max(0, ...Object.values(from).map((x) => Number(x.workOrderId.slice(6)))) + 1).padStart(4, '0')}`

export function approve(a: Omit<Approval, 'workOrderId' | 'approvedAt'>): Approval {
  const approval: Approval = { ...a, workOrderId: nextWorkOrderId(snapshot), approvedAt: new Date().toISOString() }
  write({ ...snapshot, [a.findingId]: approval })
  return approval
}

/** One work order for several deficiencies of a report. Each deficiency points at the same work order. */
export function approvePackages(
  packages: (Omit<Approval, 'workOrderId' | 'approvedAt' | 'findingId'> & { findingIds: string[] })[],
) {
  const next = { ...snapshot }
  const approvedAt = new Date().toISOString()
  for (const p of packages) {
    const workOrderId = nextWorkOrderId(next)
    for (const id of p.findingIds) next[id] = { ...p, findingId: id, workOrderId, approvedAt }
  }
  write(next)
}

/** Undo a work order: every deficiency it covered goes back to waiting for approval. */
export function undoApproval(findingId: string) {
  const wo = snapshot[findingId]?.workOrderId
  const next = Object.fromEntries(Object.entries(snapshot).filter(([id, a]) => id !== findingId && a.workOrderId !== wo))
  write(next)
}

export function resetApprovals() {
  write({})
}
