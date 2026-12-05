import { useEffect, useMemo, useState } from 'react'
import { FindingDetail } from './components/FindingDetail'
import { PunchList } from './components/PunchList'
import {
  type Finding,
  isMunicipal,
  loadPunchList,
  overdueDays,
  type PunchListData,
  unhandled,
  type Urgency,
  URGENCIES,
  urgencyRank,
} from './lib/punchlist'

// The map and Grok chat from the starter (components/MapView, components/GrokPanel) are kept
// but not shown: the punch list is the main screen.

type Status = 'all' | 'past-due' | 'none' | 'wo'
type Route = 'all' | 'crew' | 'contract'
type Owner = 'all' | 'state' | 'municipal'
type Sort = 'urgency' | 'overdue' | 'bridge'

export default function App() {
  const [data, setData] = useState<PunchListData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const [urgency, setUrgency] = useState<Urgency | 'all'>('all')
  const [status, setStatus] = useState<Status>('past-due')
  const [route, setRoute] = useState<Route>('all')
  const [owner, setOwner] = useState<Owner>('all')
  const [dejaOnly, setDejaOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>('urgency')

  useEffect(() => {
    loadPunchList()
      .then(setData)
      .catch((e: Error) => setError(e.message))
  }, [])

  const asOf = data?.as_of ?? ''
  const all = useMemo(() => data?.findings ?? [], [data])

  const stats = useMemo(() => {
    const pastDue = all.filter((f) => unhandled(f) && overdueDays(f, asOf) > 0)
    return {
      total: all.length,
      reports: new Set(all.map((f) => f.report.file)).size,
      bridges: new Set(all.map((f) => f.bridge.bdept)).size,
      pastDue: pastDue.length,
      pastDueUrgent: pastDue.filter((f) => f.urgency === 'Immediate' || f.urgency === 'ASAP').length,
      deja: all.filter((f) => f.seen_before.length).length,
      crewNoWo: all.filter((f) => f.route === 'crew' && unhandled(f)).length,
      contract: all.filter((f) => f.route === 'contract').length,
    }
  }, [all, asOf])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const keep = (f: Finding) =>
      (urgency === 'all' || f.urgency === urgency) &&
      (status === 'all' ||
        (status === 'past-due' && unhandled(f) && overdueDays(f, asOf) > 0) ||
        (status === 'none' && unhandled(f)) ||
        (status === 'wo' && !unhandled(f))) &&
      (route === 'all' || f.route === route) &&
      (owner === 'all' || (owner === 'municipal') === isMunicipal(f.bridge.owner)) &&
      (!dejaOnly || f.seen_before.length > 0) &&
      (!q ||
        [f.description, f.bridge.bdept, f.bridge.town, f.bridge.name, f.component, f.id]
          .join(' ')
          .toLowerCase()
          .includes(q))
    const order: Record<Sort, (a: Finding, b: Finding) => number> = {
      urgency: (a, b) => urgencyRank(a.urgency) - urgencyRank(b.urgency) || overdueDays(b, asOf) - overdueDays(a, asOf),
      overdue: (a, b) => overdueDays(b, asOf) - overdueDays(a, asOf),
      bridge: (a, b) => a.bridge.bdept.localeCompare(b.bridge.bdept) || a.n - b.n,
    }
    return all.filter(keep).sort(order[sort])
  }, [all, asOf, urgency, status, route, owner, dejaOnly, query, sort])

  const selected = all.find((f) => f.id === selectedId) ?? shown[0] ?? null

  return (
    <div className="dd">
      <header className="top">
        <div className="brand">
          <h1>
            Déjà Due <span>bridge punch list</span>
          </h1>
          <p>
            Every deficiency in approved inspection reports, tracked until something is done about it.
            {data && <> As of {asOf}.</>}
          </p>
        </div>
        {data && (
          <dl className="stats">
            <div>
              <dt>Findings</dt>
              <dd>{stats.total}</dd>
              <small>
                {stats.reports} reports · {stats.bridges} bridges
              </small>
            </div>
            <div className="hot">
              <dt>Past due, nothing on record</dt>
              <dd>{stats.pastDue}</dd>
              <small>{stats.pastDueUrgent} of them Immediate or ASAP</small>
            </div>
            <div className="hot">
              <dt>Déjà due</dt>
              <dd>{stats.deja}</dd>
              <small>already in the previous report</small>
            </div>
            <div>
              <dt>Crew could fix, no work order</dt>
              <dd>{stats.crewNoWo}</dd>
              <small>{stats.contract} more need a contract</small>
            </div>
          </dl>
        )}
      </header>

      {error && <p className="error">{error}</p>}

      {data && (
        <div className="body">
          <section className="listpane">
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
                  <option value="past-due">Past due, nothing on record</option>
                  <option value="none">Nothing on record</option>
                  <option value="wo">Possible work order</option>
                  <option value="all">Any status</option>
                </select>
                <select value={route} onChange={(e) => setRoute(e.target.value as Route)} aria-label="Who can fix it">
                  <option value="all">Crew or contract</option>
                  <option value="crew">Crew can fix</option>
                  <option value="contract">Needs contract</option>
                </select>
                <select value={owner} onChange={(e) => setOwner(e.target.value as Owner)} aria-label="Owner">
                  <option value="all">All owners</option>
                  <option value="state">State owned</option>
                  <option value="municipal">Town / city owned</option>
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
                {shown.length} of {all.length} findings
              </p>
            </div>
            <PunchList findings={shown} asOf={asOf} selectedId={selected?.id ?? null} onSelect={(f) => setSelectedId(f.id)} />
          </section>

          <aside className="detailpane">
            {selected ? <FindingDetail key={selected.id} f={selected} asOf={asOf} /> : <p className="empty">Pick a finding.</p>}
          </aside>
        </div>
      )}

      <footer className="foot">
        Data: SIMULATED inspection reports and work orders from the hackathon kit; bridge identity and condition from the
        real 2025 NBI. Due dates assume Immediate {data?.due_days.Immediate ?? 7} days, ASAP {data?.due_days.ASAP ?? 30},
        Prioritize {data?.due_days.Prioritize ?? 365}, Schedule {data?.due_days.Schedule ?? 730} (the reports give words,
        not days).
      </footer>
    </div>
  )
}
