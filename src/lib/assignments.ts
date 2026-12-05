// Reassignments the DME makes on the board before approving: one per proposed work order.
//
// Grok (or the rules) proposes who does each work order. Dragging a card to another column stores the
// new assignee here, keyed by the package key (`<report file>#<index>`). Dates and hours are then
// recomputed for the new assignee by buildPackage, so the DME sees what the move does to the due date.
// Kept in this browser's localStorage for the demo, like approvals.

import { useSyncExternalStore } from 'react'
import { type Finding } from './punchlist'
import { type Crew, type RouteKind } from './routing'

export interface Reassignment {
  route: RouteKind
  /** Crew id, or null for an advertised contract. */
  assignee: string | null
  /** Who it was before the move, for the audit trail. */
  from: { route: RouteKind; assignee: string | null }
  at: string
}

const KEY = 'dejadue:reassign:v1'
const listeners = new Set<() => void>()

function read(): Record<string, Reassignment> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

let snapshot = read()

function write(next: Record<string, Reassignment>) {
  snapshot = next
  localStorage.setItem(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

export function useReassignments(): Record<string, Reassignment> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snapshot,
  )
}

export function getReassignment(key: string): Reassignment | undefined {
  return snapshot[key]
}

/** Move a proposed work order. Moving it back to where Grok put it clears the override. */
export function reassign(key: string, original: { route: RouteKind; assignee: string | null }, to: { route: RouteKind; assignee: string | null }) {
  const next = { ...snapshot }
  if (to.route === original.route && to.assignee === original.assignee) delete next[key]
  else next[key] = { ...to, from: original, at: new Date().toISOString() }
  write(next)
}

export function clearReassignment(key: string) {
  const next = { ...snapshot }
  delete next[key]
  write(next)
}

export function resetReassignments() {
  write({})
}

// ---------------------------------------------------------------------------
// Can this assignee take this work? Same rules the package checks use.
// ---------------------------------------------------------------------------

export interface Target {
  route: RouteKind
  assignee: string | null
  crew?: Crew
}

/** null when the move is allowed; otherwise the reason it is not. */
export function blockReason(findings: Finding[], district: string, t: Target): string | null {
  if (t.crew && !t.crew.serves_districts.includes(district))
    return `${t.crew.crew} serves District ${t.crew.serves_districts.map(Number).join(' and ')}, not District ${Number(district)}.`
  if (t.route === 'district_crew') {
    const notCrew = findings.filter((f) => !f.crew_work_type)
    if (notCrew.length)
      return `District crews can’t do ${notCrew.length === findings.length ? 'this work' : `${notCrew.length} of these ${findings.length} items`} (${[...new Set(notCrew.map((f) => f.element))].join(', ')}). The crew calendar says structural, bearing and scour work needs a contract.`
  }
  return null
}

/** Allowed, but worth a second look. */
export function moveWarning(findings: Finding[], t: Target): string | null {
  const urgent = findings.some((f) => f.urgency === 'Immediate' || f.urgency === 'ASAP' || f.severity === 'Critical')
  if (t.route === 'advertised_contract' && urgent) return 'Urgent work in an advertised contract waits for design and bidding.'
  return null
}
