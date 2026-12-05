// Assignment board for the District Maintenance Engineer: one column per crew, contractor or contract,
// one card per proposed work order. Grok (or the rules) places each card; the DME drags a card to
// another column to reassign it, and our code recomputes start, finish and due-date fit for the new
// assignee. Columns that cannot take a card (a crew asked to do structural work, a crew from another
// district) say why while the card is being dragged. Clicking a card opens its details and approval.

import { useEffect, useMemo, useState } from 'react'
import { type Approval, approvePackages, undoApproval } from '../lib/approvals'
import { blockReason, clearReassignment, moveWarning, reassign, type Reassignment, resetReassignments, type Target, useReassignments } from '../lib/assignments'
import { buildPackage, daysLate, isApproved, type Package, type PackageRun, type Review } from '../lib/packaging'
import { formatDate, formatSpan, reportUrl } from '../lib/punchlist'
import { ROUTE_LABEL } from '../lib/roles'
import { type Crew, type RouteKind, type RoutingData } from '../lib/routing'
import '../board.css'

interface Column extends Target {
  id: string
  title: string
  sub: string
}

interface Card {
  pkg: Package
  review: Review
  /** Where Grok (or the rules) put it. */
  original: { route: RouteKind; assignee: string | null }
  moved?: Reassignment
  district: string
  approved: boolean
  approval?: Approval
}

const ADVERTISED = 'advertised'
const columnId = (route: RouteKind, assignee: string | null) => (route === 'advertised_contract' ? ADVERTISED : (assignee ?? route))
const who = (t: { route: RouteKind; assignee: string | null }) => (t.route === 'advertised_contract' ? 'an advertised contract' : (t.assignee ?? ROUTE_LABEL[t.route]))
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function Due({ p, asOf }: { p: Package; asOf: string }) {
  const late = daysLate(p, asOf)
  return late > 0 ? <span className="due late">{formatSpan(late)} past due</span> : <span className="due">Due {formatDate(p.due)}</span>
}

function crewColumn(c: Crew): Column {
  const contractor = c.kind === 'on_call_contractor'
  return {
    id: c.crew,
    route: c.kind,
    assignee: c.crew,
    crew: c,
    title: c.crew,
    sub: contractor ? 'On-call contractor · structural, shoring, scour' : `District crew · ${c.crew_size} people · ${c.hours_per_week} h/week`,
  }
}

export function AssignBoard({
  reviews,
  routing,
  asOf,
  approvals,
  district,
}: {
  reviews: Review[]
  routing: RoutingData
  asOf: string
  approvals: Record<string, Approval>
  /** Highway district ('01', '04', '06') or 'all'. */
  district: string
}) {
  const moves = useReassignments()
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [overCol, setOverCol] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [urgentOnly, setUrgentOnly] = useState(false)
  const [showReleased, setShowReleased] = useState(false)
  const [flash, setFlash] = useState<string | null>(null)

  const columns = useMemo<Column[]>(() => {
    const crews = routing.crews.filter((c) => district === 'all' || c.serves_districts.includes(district))
    // In-house crews first, then the contractor, then contracts: cheapest and fastest to slowest.
    const sorted = [...crews].sort((a, b) => Number(a.kind !== 'district_crew') - Number(b.kind !== 'district_crew') || a.crew.localeCompare(b.crew))
    return [
      ...sorted.map(crewColumn),
      { id: ADVERTISED, route: 'advertised_contract', assignee: null, title: 'Advertised contract', sub: 'Designed and bid · lead time not in our data' },
    ]
  }, [routing, district])

  // Every proposed work order, with the DME's moves applied and its dates recomputed.
  const cards = useMemo<Card[]>(
    () =>
      reviews.flatMap((review) =>
        review.run.plans.map((plan, i) => {
          const key = `${review.report.file}#${i}`
          const moved = moves[key]
          const pkg = moved ? buildPackage(routing, review.report, { ...plan, route: moved.route, assignee: moved.assignee }, i) : review.packages[i]
          const approved = isApproved(pkg, approvals)
          return {
            pkg,
            review,
            original: { route: plan.route, assignee: plan.assignee },
            moved,
            district: routing.bridges[review.report.bridge.bdept]?.highway_district ?? review.report.bridge.district,
            approved,
            approval: approvals[pkg.findings[0]?.id],
          }
        }),
      ),
    [reviews, routing, moves, approvals],
  )

  const visible = cards.filter((c) => (!urgentOnly || c.pkg.urgent) && (showReleased || !c.approved))
  const pending = cards.filter((c) => !c.approved)
  const byColumn = (col: Column) =>
    visible
      .filter((c) => columnId(c.pkg.route, c.pkg.assignee) === col.id)
      .sort((a, b) => Number(a.approved) - Number(b.approved) || Number(b.pkg.urgent) - Number(a.pkg.urgent) || a.pkg.due.localeCompare(b.pkg.due))
  const orphans = visible.filter((c) => !columns.some((col) => col.id === columnId(c.pkg.route, c.pkg.assignee)))

  const dragging = cards.find((c) => c.pkg.key === dragKey) ?? null
  const blocked = (card: Card, col: Column) => blockReason(card.pkg.findings, card.district, col)
  const open = cards.find((c) => c.pkg.key === openKey) ?? null
  const movedCount = pending.filter((c) => c.moved).length

  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), 3500)
    return () => clearTimeout(t)
  }, [flash])

  function moveTo(card: Card, col: Column) {
    if (columnId(card.pkg.route, card.pkg.assignee) === col.id) return
    const reason = blocked(card, col)
    if (reason) return setFlash(reason)
    reassign(card.pkg.key, card.original, { route: col.route, assignee: col.assignee })
    setFlash(`Moved “${card.pkg.title}” to ${col.title}. Dates recalculated.`)
  }

  function release(cs: Card[]) {
    approvePackages(
      cs.map(({ pkg, review, moved, district: d }) => ({
        findingIds: pkg.findings.filter((f) => !approvals[f.id]).map((f) => f.id),
        route: pkg.route,
        assignee: pkg.assignee ?? 'Advertised contract (to be bid)',
        approvedBy: `MassDOT District ${Number(d)} Maintenance Engineer`,
        basis: moved ? 'manual' : review.run.source === 'grok' ? 'grok' : 'rules',
        note: moved ? `Reassigned by the DME from ${who(moved.from)} to ${who(moved)}` : undefined,
        title: pkg.title,
        packageKey: pkg.key,
        releasedTo: `District ${Number(d)} work queue`,
        due: pkg.due,
      })),
    )
  }

  return (
    <div className="board-wrap">
      <div className="board-bar">
        <p>
          <strong>{plural(pending.length, 'proposed work order')}</strong> from {plural(new Set(pending.map((c) => c.review.report.file)).size, 'report')}.
          Drag a card to reassign it; click it for details.
          {movedCount > 0 && <span className="moved-note"> {plural(movedCount, 'card')} moved by you.</span>}
        </p>
        <div className="board-tools">
          <label className="toggle">
            <input type="checkbox" checked={urgentOnly} onChange={(e) => setUrgentOnly(e.target.checked)} /> Urgent only
          </label>
          <label className="toggle">
            <input type="checkbox" checked={showReleased} onChange={(e) => setShowReleased(e.target.checked)} /> Show released
          </label>
          {movedCount > 0 && (
            <button className="ghost" onClick={resetReassignments}>
              Undo all moves
            </button>
          )}
        </div>
      </div>

      <div className="board" onDragEnd={() => (setDragKey(null), setOverCol(null))}>
        {columns.map((col) => {
          const list = byColumn(col)
          const reason = dragging ? blocked(dragging, col) : null
          const home = dragging && columnId(dragging.pkg.route, dragging.pkg.assignee) === col.id
          const hours = list.filter((c) => !c.approved).reduce((n, c) => n + (c.pkg.estHours ?? 0), 0)
          return (
            <section
              key={col.id}
              className={`col${reason ? ' blocked' : ''}${dragging && !reason && !home ? ' droppable' : ''}${overCol === col.id && !reason ? ' over' : ''}`}
              onDragOver={(e) => {
                if (!dragging || reason) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (overCol !== col.id) setOverCol(col.id)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverCol(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragging) moveTo(dragging, col)
                setDragKey(null)
                setOverCol(null)
              }}
              aria-label={col.title}
            >
              <header className="col-head">
                <div className="col-title">
                  <strong>{col.title}</strong>
                  <span className="col-count">{list.filter((c) => !c.approved).length}</span>
                </div>
                <small>{col.sub}</small>
                {col.crew && (
                  <small className="col-load">
                    Booked through {formatDate(col.crew.booked_through)} · {col.crew.open_work_orders.est_hours} h already open
                    {hours > 0 && <strong> · +{hours} h here</strong>}
                  </small>
                )}
              </header>
              {reason && <p className="col-blocked">{reason}</p>}
              <div className="col-cards">
                {list.map((c) => (
                  <BoardCard key={c.pkg.key} card={c} asOf={asOf} dragging={dragKey === c.pkg.key} onOpen={() => setOpenKey(c.pkg.key)} onDragStart={() => setDragKey(c.pkg.key)} />
                ))}
                {list.length === 0 && <p className="col-empty">{dragging && !reason ? 'Drop here' : 'Nothing assigned'}</p>}
              </div>
            </section>
          )
        })}
        {orphans.length > 0 && (
          <section className="col">
            <header className="col-head">
              <div className="col-title">
                <strong>Not on the crew calendar</strong>
                <span className="col-count">{orphans.length}</span>
              </div>
              <small>Assignee unknown; drag to a crew or contract</small>
            </header>
            <div className="col-cards">
              {orphans.map((c) => (
                <BoardCard key={c.pkg.key} card={c} asOf={asOf} dragging={dragKey === c.pkg.key} onOpen={() => setOpenKey(c.pkg.key)} onDragStart={() => setDragKey(c.pkg.key)} />
              ))}
            </div>
          </section>
        )}
      </div>

      {flash && (
        <div className="board-toast" role="status">
          {flash}
        </div>
      )}

      {open && (
        <CardDetail
          card={open}
          columns={columns}
          asOf={asOf}
          blockedBy={(col) => blocked(open, col)}
          onMove={(col) => moveTo(open, col)}
          onUndoMove={() => clearReassignment(open.pkg.key)}
          onApprove={() => release([open])}
          onClose={() => setOpenKey(null)}
        />
      )}
    </div>
  )
}

function BoardCard({ card, asOf, dragging, onOpen, onDragStart }: { card: Card; asOf: string; dragging: boolean; onOpen: () => void; onDragStart: () => void }) {
  const { pkg, review, moved, approved, approval } = card
  const repeats = pkg.findings.filter((f) => f.seen_before.length || f.closed_then_recurred.length).length
  const warn = moveWarning(pkg.findings, pkg)
  const b = review.report.bridge
  return (
    <article
      className={`bcard${approved ? ' approved' : ''}${dragging ? ' dragging' : ''}${pkg.urgent ? ' urgent' : ''}`}
      draggable={!approved}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', pkg.key)
        e.dataTransfer.effectAllowed = 'move'
        onDragStart()
      }}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
      tabIndex={0}
      role="button"
      aria-label={`${pkg.title}, ${b.bdept}. Open details.`}
    >
      <div className="bcard-top">
        <span className={`pill tiny u-${pkg.urgent ? 'Immediate' : pkg.urgency}`}>{pkg.urgent ? 'Urgent' : pkg.urgency}</span>
        {repeats > 0 && <span className="deja">Déjà due</span>}
        <span className="bcard-due">
          <Due p={pkg} asOf={asOf} />
        </span>
      </div>
      <h4>{pkg.title}</h4>
      <p className="bcard-bridge">
        {b.bdept} · {b.town} · {b.name}
      </p>
      <p className="bcard-meta">
        {plural(pkg.findings.length, 'deficiency', 'deficiencies')}
        {pkg.estHours != null && ` · ${pkg.estHours} h`}
        {pkg.start && ` · starts ${formatDate(pkg.start)}`}
      </p>
      {/* Already past due is shown in red above; this flags a deadline still ahead that the schedule misses. */}
      {pkg.meetsDue === false && !approved && daysLate(pkg, asOf) <= 0 && <p className="bcard-flag late">Finishes after the due date</p>}
      {warn && !approved && <p className="bcard-flag warn">{warn}</p>}
      <footer className="bcard-foot">
        {approved ? (
          <span className="pill released">{approval?.workOrderId} released</span>
        ) : moved ? (
          <span className="moved">Moved from {who(moved.from)}</span>
        ) : (
          <span className="by">{review.run.source === 'grok' ? 'Grok' : 'Rules'}</span>
        )}
      </footer>
    </article>
  )
}

function CardDetail({
  card,
  columns,
  asOf,
  blockedBy,
  onMove,
  onUndoMove,
  onApprove,
  onClose,
}: {
  card: Card
  columns: Column[]
  asOf: string
  blockedBy: (col: Column) => string | null
  onMove: (col: Column) => void
  onUndoMove: () => void
  onApprove: () => void
  onClose: () => void
}) {
  const { pkg, review, moved, approved, approval } = card
  const run: PackageRun = review.run
  const current = columnId(pkg.route, pkg.assignee)
  const warn = moveWarning(pkg.findings, pkg)
  const b = review.report.bridge
  const homeBlocked = blockedBy(columns.find((c) => c.id === current) ?? columns[0])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={pkg.title} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <div className="sheet-tags">
            <span className={`pill u-${pkg.urgent ? 'Immediate' : pkg.urgency}`}>{pkg.urgent ? 'Urgent' : pkg.urgency}</span>
            <Due p={pkg} asOf={asOf} />
            {approved && <span className="pill released">{approval?.workOrderId} released</span>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <h2>{pkg.title}</h2>
        <p className="muted">
          {b.bdept} · {b.name}, {b.town} · from the {review.report.kind} inspection signed {formatDate(review.report.date)}
        </p>

        <section className="sheet-assign">
          <label>
            <span>Assigned to</span>
            <select
              value={current}
              disabled={approved}
              onChange={(e) => {
                const col = columns.find((c) => c.id === e.target.value)
                if (col) onMove(col)
              }}
            >
              {columns.map((col) => {
                const reason = blockedBy(col)
                return (
                  <option key={col.id} value={col.id} disabled={!!reason && col.id !== current}>
                    {col.title}
                    {reason && col.id !== current ? ' (can’t do this work)' : ''}
                  </option>
                )
              })}
            </select>
          </label>
          {moved ? (
            <p className="moved-line">
              You moved this from <strong>{who(moved.from)}</strong> ({run.source === 'grok' ? 'Grok’s' : 'the rules’'} proposal).{' '}
              {!approved && (
                <button className="linkish" onClick={onUndoMove}>
                  Put it back
                </button>
              )}
            </p>
          ) : (
            <p className="muted small">Proposed by {run.source === 'grok' ? `Grok (${run.model ?? 'grok'})` : 'the crew calendar rules'}. Drag the card or pick here to reassign.</p>
          )}
        </section>

        <dl className="sheet-facts">
          <div>
            <dt>When</dt>
            <dd>
              {pkg.start ? (
                <>
                  {formatDate(pkg.start)}
                  {pkg.finish && ` → ${formatDate(pkg.finish)}`}{' '}
                  {pkg.meetsDue != null && <span className={pkg.meetsDue ? 'ok' : 'late'}>{pkg.meetsDue ? 'meets due date' : 'misses due date'}</span>}
                </>
              ) : (
                'Not scheduled: lead time not in our data'
              )}
            </dd>
          </div>
          {pkg.estHours != null && (
            <div>
              <dt>Hours</dt>
              <dd>{pkg.estHours} crew hours (median of past work orders)</dd>
            </div>
          )}
          {pkg.notes.length > 0 && (
            <div>
              <dt>Notes</dt>
              <dd className="muted">{pkg.notes.join('. ')}</dd>
            </div>
          )}
        </dl>
        {homeBlocked && <p className="bcard-flag late">{homeBlocked}</p>}
        {warn && <p className="bcard-flag warn">{warn}</p>}
        {pkg.interim_action && (
          <p className="interim">
            <strong>Until then:</strong> {pkg.interim_action}
          </p>
        )}

        <section>
          <h3>Why these are one work order</h3>
          <p>{pkg.why_together}</p>
          <h3>Why it is separate from the others</h3>
          <p>{pkg.why_separate}</p>
        </section>

        <section>
          <h3>{plural(pkg.findings.length, 'Deficiency', 'Deficiencies')} in this work order</h3>
          <ul className="sheet-items">
            {pkg.findings.map((f) => (
              <li key={f.id}>
                <div className="item-top">
                  <span className={`pill tiny u-${f.urgency}`}>{f.urgency}</span>
                  <span className="pill tiny sev">{f.severity}</span>
                  {f.seen_before.length > 0 && <span className="deja">Déjà due · also in {f.seen_before.map((s) => s.date.slice(0, 4)).join(', ')}</span>}
                  {f.closed_then_recurred.length > 0 && <span className="deja">Fixed before, came back</span>}
                  <span className="muted small item-due">Due {formatDate(f.due)}</span>
                </div>
                <p>{f.description}</p>
                <p className="muted small">
                  {f.component} / {f.element} · {f.qty} {f.unit} · <code>{f.id}</code> ·{' '}
                  <a href={reportUrl(f)} target="_blank" rel="noreferrer">
                    Report, page {f.report.page}
                  </a>
                </p>
              </li>
            ))}
          </ul>
        </section>

        {pkg.reasons.length > 0 && (
          <details className="pkg-sources">
            <summary>Sources ({pkg.reasons.length})</summary>
            <ul className="reasons">
              {pkg.reasons.map((r, i) => (
                <li key={i}>
                  {r.text} <cite className={r.source === 'judgment' ? 'judgment' : ''}>{r.source}</cite>
                </li>
              ))}
            </ul>
          </details>
        )}

        <footer className="sheet-actions">
          {approved ? (
            <>
              <p className="muted small">
                Released to the {approval?.releasedTo ?? 'work queue'} {approval ? `on ${formatDate(approval.approvedAt.slice(0, 10))}` : ''}. The work order carries{' '}
                {plural(pkg.findings.length, 'deficiency ID', 'deficiency IDs')}.
              </p>
              <button className="ghost" onClick={() => undoApproval(pkg.findings[0].id)}>
                Undo approval
              </button>
            </>
          ) : (
            <>
              <p className="muted small">Approving creates one work order carrying these deficiency IDs and sends it to {who(pkg)}.</p>
              <button className="primary" onClick={onApprove} disabled={!!homeBlocked}>
                Approve and release
              </button>
            </>
          )}
        </footer>
      </aside>
    </div>
  )
}
