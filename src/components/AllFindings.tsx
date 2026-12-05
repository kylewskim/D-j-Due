import { useMemo, useState } from 'react'
import { type Finding, overdueDays, unhandled, type Urgency, URGENCIES, urgencyRank } from '../lib/punchlist'
import { PunchList } from './PunchList'

type Status = 'all' | 'past-due' | 'none' | 'wo'
type Route = 'all' | 'crew' | 'contract'
type Sort = 'urgency' | 'overdue' | 'bridge'

interface Props {
  findings: Finding[]
  asOf: string
  selectedId: string | null
  onSelect: (f: Finding) => void
}

/** Every finding in scope, with filters: for looking things up rather than deciding. */
export function AllFindings({ findings, asOf, selectedId, onSelect }: Props) {
  const [urgency, setUrgency] = useState<Urgency | 'all'>('all')
  const [status, setStatus] = useState<Status>('all')
  const [route, setRoute] = useState<Route>('all')
  const [dejaOnly, setDejaOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('urgency')

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const keep = (f: Finding) =>
      (urgency === 'all' || f.urgency === urgency) &&
      (status === 'all' ||
        (status === 'past-due' && unhandled(f) && overdueDays(f, asOf) > 0) ||
        (status === 'none' && unhandled(f)) ||
        (status === 'wo' && !unhandled(f))) &&
      (route === 'all' || f.route === route) &&
      (!dejaOnly || f.seen_before.length > 0) &&
      (!q ||
        [f.description, f.bridge.bdept, f.bridge.town, f.bridge.name, f.component, f.id].join(' ').toLowerCase().includes(q))
    const order: Record<Sort, (a: Finding, b: Finding) => number> = {
      urgency: (a, b) => urgencyRank(a.urgency) - urgencyRank(b.urgency) || overdueDays(b, asOf) - overdueDays(a, asOf),
      overdue: (a, b) => overdueDays(b, asOf) - overdueDays(a, asOf),
      bridge: (a, b) => a.bridge.bdept.localeCompare(b.bridge.bdept) || a.n - b.n,
    }
    return findings.filter(keep).sort(order[sort])
  }, [findings, asOf, urgency, status, route, dejaOnly, query, sort])

  return (
    <>
      <div className="filters">
        <div className="chips" role="group" aria-label="Urgency">
          {(['all', ...URGENCIES] as const).map((u) => (
            <button key={u} className={urgency === u ? 'chip on' : 'chip'} onClick={() => setUrgency(u)}>
              {u === 'all' ? 'All urgencies' : u}
            </button>
          ))}
        </div>
        <div className="selects">
          <select value={status} onChange={(e) => setStatus(e.target.value as Status)} aria-label="Status">
            <option value="all">Any status</option>
            <option value="past-due">Past due, no matching work order</option>
            <option value="none">No matching work order</option>
            <option value="wo">Possible work order</option>
          </select>
          <select value={route} onChange={(e) => setRoute(e.target.value as Route)} aria-label="Who can fix it">
            <option value="all">Crew or contract</option>
            <option value="crew">Crew can fix</option>
            <option value="contract">Needs contract</option>
          </select>
          <label className="check">
            <input type="checkbox" checked={dejaOnly} onChange={(e) => setDejaOnly(e.target.checked)} />
            Déjà due only
          </label>
        </div>
        <div className="selects">
          <input
            type="search"
            placeholder="Search bridge, town, BDEPT, deficiency…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
            <option value="urgency">Sort: urgency, then most overdue</option>
            <option value="overdue">Sort: most overdue</option>
            <option value="bridge">Sort: bridge</option>
          </select>
        </div>
        <p className="count">
          {shown.length} of {findings.length} findings
        </p>
      </div>
      <PunchList findings={shown} asOf={asOf} selectedId={selectedId} onSelect={onSelect} />
    </>
  )
}
