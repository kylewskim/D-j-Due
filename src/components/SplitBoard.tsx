import { useState } from 'react'
import { type Approval } from '../lib/approvals'
import { moveWarning } from '../lib/assignments'
import { crewsForReport, daysLate, isApproved, isUrgentFinding, type Review, toPlan } from '../lib/packaging'
import { findingRef, formatDate, formatSpan, isMunicipal } from '../lib/punchlist'
import { addDays, type Crew, DAY, maxDate, type RouteKind, type RoutingData } from '../lib/routing'
import { moveFinding, newWorkOrder, saveSplit, setArchived, setRoute } from '../lib/splits'
import { Icon } from './Icon'

// A report's work orders as a board with one column per party that can take a work order: the
// district's own crews and its on-call contractor (from the crew calendar), then a bid contract for
// work too big for a work order, and the town only when it owns the bridge. Drag a deficiency to
// another work order, or a whole work order to another crew. The report is approved as a whole in the
// bar below; a work order can be archived so it is not sent. Touch users get a "Move to" menu.

interface Column {
  key: string
  route: RouteKind
  /** Crew id for crew and contractor columns. */
  assignee: string | null
  label: string
  sub: string
  hint: string
  cap?: Capacity
}

interface Capacity {
  level: 'free' | 'busy' | 'full'
  label: string
  /** First day the crew can start new work. */
  from: string
  /** Hours already waiting for this crew. */
  queued: number
  tip: string
}

/** How busy a crew is, from the crew calendar: the same "booked through" date our dates use. */
function capacityOf(c: Crew, asOf: string, hoursHere: number): Capacity {
  const from = maxDate(asOf, addDays(c.booked_through, 1))
  const weeks = (Date.parse(from) - Date.parse(asOf)) / (7 * DAY)
  const level = weeks <= 3 ? 'free' : weeks <= 8 ? 'busy' : 'full'
  const o = c.open_work_orders
  const backlogWeeks = Math.round((o.est_hours / c.hours_per_week) * 10) / 10
  return {
    level,
    label: level === 'free' ? 'Available' : level === 'busy' ? 'Busy' : 'Booked up',
    from,
    queued: o.est_hours,
    tip: [
      `Booked through ${formatDate(c.booked_through)}, so new work starts ${formatDate(from)}.`,
      `Backlog: ${o.open} open, ${o.scheduled} scheduled, ${o.deferred_winter} waiting for spring · ${o.est_hours} h ≈ ${backlogWeeks} weeks at ${c.hours_per_week} h/week.`,
      hoursHere ? `This report adds ${hoursHere} h.` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

/** "Mar 20 ’25": fits beside the card's two icons. */
const formatCompact = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`)
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ’${String(d.getFullYear()).slice(2)}`
}

const formatShort = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })

/** A short label for a cited source: "finding:B-16-061-4RM-20240320-03" → "Item 03", "rule:crew-limits" → "Rule: crew limits". */
const citeLabel = (src: string) => {
  const [kind, rest = ''] = src.split(/:(.*)/)
  if (kind === 'finding') return `Item ${rest.split('-').pop()}`
  if (kind === 'rule') return `Rule: ${rest.replace(/[-_]/g, ' ')}`
  if (rest) return `${kind[0].toUpperCase()}${kind.slice(1)} ${rest}`
  return src
}

const DRAG = 'application/x-deficiency'
const DRAG_WO = 'application/x-work-order'

export function SplitBoard({
  review,
  routing,
  asOf,
  approvals,
  focusKey,
}: {
  review: Review
  routing: RoutingData
  asOf: string
  approvals: Record<string, Approval>
  focusKey: string | null
}) {
  const { report, packages } = review
  const plans = packages.map(toPlan)
  const [message, setMessage] = useState<{
    tone: 'bad' | 'warn' | 'ok'
    text: string
  } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  /** A deficiency is being dragged: only then show where a new work order can start. */
  const [dragging, setDragging] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  const [pickCol, setPickCol] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const toggle = (key: string) =>
    setOpen((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  const byId = new Map(report.findings.map((f) => [f.id, f]))
  const ownerIsTown = isMunicipal(report.bridge.owner)
  const crews = crewsForReport(routing, report)
  const crewIds = crews.filter((c) => c.kind === 'district_crew').map((c) => c.crew)
  const locked = (i: number) => isApproved(packages[i], approvals)
  const mixed = (fs: { urgency: string; severity: string }[]) =>
    fs.some((f) => isUrgentFinding(f as never)) && fs.some((f) => !isUrgentFinding(f as never) && f.urgency !== 'ASAP')
  const daysPast = (due: string) => Math.round((Date.parse(asOf) - Date.parse(due)) / DAY)
  const hoursFor = (crew: string) => packages.filter((p) => !p.archived && p.assignee === crew).reduce((h, p) => h + (p.estHours ?? 0), 0)

  const columns: Column[] = [
    ...crews
      .filter((c) => c.kind === 'district_crew')
      .map((c) => ({
        key: c.crew,
        route: 'district_crew' as const,
        assignee: c.crew,
        label: c.crew,
        sub: 'District crew',
        hint: `Can do: ${c.can_do}`,
        cap: capacityOf(c, routing.as_of, hoursFor(c.crew)),
      })),
    ...crews
      .filter((c) => c.kind === 'on_call_contractor')
      .map((c) => ({
        key: c.crew,
        route: 'on_call_contractor' as const,
        assignee: c.crew,
        label: c.crew,
        sub: 'On-call · no bid needed',
        hint: c.can_do,
        cap: capacityOf(c, routing.as_of, hoursFor(c.crew)),
      })),
    {
      key: 'bid',
      route: 'advertised_contract',
      assignee: null,
      label: 'Bid contract',
      sub: 'Advertised for bids',
      hint: 'Advertised for bids, like the bid tabulations: months before work starts.',
    },
    ...(ownerIsTown
      ? [
          {
            key: 'town',
            route: 'municipality' as const,
            assignee: null,
            label: report.bridge.town,
            sub: 'Town owns the bridge',
            hint: 'The town repairs it.',
          },
        ]
      : []),
  ]

  const archivedOnes = packages.map((p, i) => ({ p, i })).filter(({ p }) => p.archived)

  const inColumn = (col: Column, route: RouteKind, assignee: string | null) =>
    route === col.route && (col.route !== 'district_crew' || assignee === col.assignee || (!crewIds.includes(assignee ?? '') && col.assignee === crewIds[0]))

  function canTake(route: RouteKind, findingId: string): string | null {
    const f = byId.get(findingId)
    if (!f) return 'Unknown deficiency'
    if (route === 'municipality' && !ownerIsTown) return 'MassDOT owns this bridge, so the town is not the responsible party.'
    if (route === 'district_crew' && !f.crew_work_type)
      return `District crews can’t do “${f.element}” work. The crew calendar says structural, bearing and scour work needs a contractor.`
    return null
  }

  function move(findingId: string, col: Column, toIndex: number | null) {
    const from = packages.findIndex((p) => p.finding_ids.includes(findingId))
    if (from === toIndex) return
    if ((from >= 0 && locked(from)) || (toIndex != null && locked(toIndex)))
      return setMessage({
        tone: 'bad',
        text: 'This report is already released. Undo the release to change it.',
      })
    const blocked = canTake(col.route, findingId)
    if (blocked) return setMessage({ tone: 'bad', text: blocked })
    const f = byId.get(findingId)!
    saveSplit(report.file, moveFinding(routing, report, plans, findingId, col.route, toIndex, col.assignee))
    const warn = moveWarning([f], { route: col.route, assignee: col.assignee })
    setMessage(
      warn
        ? { tone: 'warn', text: warn }
        : {
            tone: 'ok',
            text: `Moved “${f.description}”. Dates and checks updated.`,
          },
    )
  }

  function archive(i: number) {
    if (locked(i))
      return setMessage({
        tone: 'bad',
        text: 'This report is already released. Undo the release to change it.',
      })
    saveSplit(report.file, setArchived(plans, i, true))
    setMessage({
      tone: 'ok',
      text: `“${packages[i].title}” archived. It won’t be sent; Restore brings it back.`,
    })
  }

  function create() {
    const col = columns.find((c) => c.key === pickCol) ?? columns[0]
    const ids = [...picked].filter((id) => !canTake(col.route, id))
    if (!ids.length) return
    saveSplit(report.file, newWorkOrder(routing, report, plans, ids, col.route, col.assignee))
    setMessage({
      tone: 'ok',
      text: `New work order for ${col.label} with ${ids.length} ${ids.length === 1 ? 'deficiency' : 'deficiencies'}.`,
    })
    setCreating(false)
    setPicked(new Set())
  }

  function reassign(i: number, col: Column) {
    const p = packages[i]
    if (inColumn(col, p.route, p.assignee)) return
    if (locked(i))
      return setMessage({
        tone: 'bad',
        text: 'This report is already released. Undo the release to change it.',
      })
    const blocked = p.finding_ids.map((id) => canTake(col.route, id)).find(Boolean)
    if (blocked)
      return setMessage({
        tone: 'bad',
        text: p.finding_ids.length > 1 ? `${blocked} Drag the deficiencies a crew can do one at a time instead.` : blocked,
      })
    saveSplit(report.file, setRoute(plans, i, col.route, col.assignee))
    const warn = moveWarning(p.findings, {
      route: col.route,
      assignee: col.assignee,
    })
    setMessage(
      warn
        ? { tone: 'warn', text: warn }
        : {
            tone: 'ok',
            text: `“${p.title}” now goes to ${col.label}. Dates and checks updated.`,
          },
    )
  }

  const dropProps = (zone: string, col: Column, toIndex: number | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG)) return
      e.preventDefault()
      e.stopPropagation()
      setOver(zone)
    },
    onDragLeave: () => setOver((z) => (z === zone ? null : z)),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(DRAG)
      if (!id) return
      e.preventDefault()
      e.stopPropagation()
      setOver(null)
      move(id, col, toIndex)
    },
  })

  const colDrop = (col: Column) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_WO)) return
      e.preventDefault()
      setOver(`col-${col.key}`)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((z) => (z === `col-${col.key}` ? null : z))
    },
    onDrop: (e: React.DragEvent) => {
      const i = e.dataTransfer.getData(DRAG_WO)
      if (i === '') return
      e.preventDefault()
      setOver(null)
      reassign(Number(i), col)
    },
  })

  const movable = packages.flatMap((p, i) => (p.archived || locked(i) ? [] : p.findings))
  const colOf = (route: RouteKind, assignee: string | null) => columns.find((c) => inColumn(c, route, assignee))
  const targets = [
    ...packages
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => !p.archived && !locked(i) && colOf(p.route, p.assignee))
      .map(({ p, i }) => ({
        value: `${i}`,
        label: `WO ${i + 1} (${colOf(p.route, p.assignee)!.label}): ${p.title}`,
        col: colOf(p.route, p.assignee)!,
        index: i as number | null,
      })),
    ...columns.map((c) => ({
      value: `new:${c.key}`,
      label: `New work order for ${c.label}`,
      col: c,
      index: null as number | null,
    })),
  ]

  return (
    <div
      className="board-wrap"
      // Capture phase: the deficiency card stops its dragstart from bubbling. Show the "new work order" drop
      // zones on the next tick, because changing the DOM inside dragstart cancels the drag.
      onDragStartCapture={(e) => (e.target as HTMLElement).closest?.('.dcard') && setTimeout(() => setDragging(true), 0)}
      onDragEnd={() => setDragging(false)}
      onDropCapture={() => setDragging(false)}
    >
      <div className="board-toolbar">
        <p className="urgency-legend" aria-label="Colour key">
          <span className="legend-title">Left edge = urgency</span>
          {(['Immediate', 'ASAP', 'Prioritize', 'Schedule'] as const).map((u) => (
            <span key={u} className="legend-item">
              <span className={`legend-swatch d-${u}`} aria-hidden />
              {u}
            </span>
          ))}
          <span className="legend-item">
            <span className="deja-tag">Déjà due</span> written up before, never fixed
          </span>
        </p>
        {movable.length > 0 && (
          <button className={`btn-new${creating ? ' on' : ''}`} onClick={() => (setCreating((v) => !v), setPickCol((k) => k || columns[0].key))}>
            + New work order
          </button>
        )}
      </div>
      {creating && (
        <div className="new-wo">
          <div className="new-wo-row">
            <label>
              <span>Who does it</span>
              <select value={pickCol} onChange={(e) => setPickCol(e.target.value)}>
                {columns.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                    {c.cap ? ` · ${c.cap.label.toLowerCase()}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <span className="muted small">Pick the deficiencies to take out of their work orders.</span>
          </div>
          <ul className="new-wo-list">
            {movable.map((f) => {
              const col = columns.find((c) => c.key === pickCol) ?? columns[0]
              const why = canTake(col.route, f.id)
              return (
                <li key={f.id} className={why ? 'blocked' : ''} title={why ?? undefined}>
                  <label>
                    <input
                      type="checkbox"
                      disabled={!!why}
                      checked={picked.has(f.id) && !why}
                      onChange={(e) =>
                        setPicked((s) => {
                          const n = new Set(s)
                          if (e.target.checked) n.add(f.id)
                          else n.delete(f.id)
                          return n
                        })
                      }
                    />
                    <span className={`d-dot d-${f.urgency}`} aria-hidden />
                    <span className="d-ref">#{f.n}</span>
                    <span className="new-wo-desc">{f.description}</span>
                    {why && <span className="muted small"> · not for {col.label}</span>}
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="new-wo-actions">
            <button className="ghost" onClick={() => (setCreating(false), setPicked(new Set()))}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={![...picked].some((id) => !canTake((columns.find((c) => c.key === pickCol) ?? columns[0]).route, id))}
              onClick={create}
            >
              Create work order
            </button>
          </div>
        </div>
      )}
      {message && (
        <p className={`board-msg ${message.tone}`} role="status">
          {message.text}
          <button className="linkish" onClick={() => setMessage(null)} aria-label="Dismiss">
            ×
          </button>
        </p>
      )}
      <div
        className="split-board"
        style={{
          gridTemplateColumns: columns
            .map((c): string => (packages.some((p) => !p.archived && inColumn(c, p.route, p.assignee)) ? 'minmax(150px, 1fr)' : 'minmax(78px, 0.4fr)'))
            .concat(archivedOnes.length ? 'minmax(140px, 0.8fr)' : 'minmax(78px, 0.4fr)')
            .join(' '),
        }}
      >
        {columns.map((col) => {
          const stacks = packages.map((p, i) => ({ p, i })).filter(({ p }) => !p.archived && inColumn(col, p.route, p.assignee))
          const live = stacks
          return (
            <section key={col.key} className={`split-col${live.length ? '' : ' empty'}${over === `col-${col.key}` ? ' over' : ''}`} {...colDrop(col)}>
              <header title={col.hint}>
                <h3>
                  <span className={col.assignee ? 'mono' : ''}>{col.label}</span>
                  {live.length > 0 && <span className="n">{live.length}</span>}
                </h3>
                {col.cap ? (
                  <p className={`cap cap-${col.cap.level}`} title={col.cap.tip}>
                    <b>{col.cap.label}</b>
                    <span className="cap-from">from {formatShort(col.cap.from)}</span>
                  </p>
                ) : (
                  <p>{col.sub}</p>
                )}
              </header>

              {stacks.map(({ p, i }) => {
                const late = daysLate(p, asOf)
                const approved = locked(i)
                const a = approvals[p.findings[0]?.id]
                const zone = `wo-${i}`
                const isOpen = open.has(p.key)

                return (
                  <article
                    key={p.key}
                    id={`pkg-${p.key}`}
                    className={`stack${over === zone ? ' over' : ''}${approved ? ' locked' : ''}${p.key === focusKey ? ' focus' : ''}${p.urgent ? ' urgent' : ''}`}
                    draggable={!approved}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_WO, `${i}`)
                      e.dataTransfer.effectAllowed = 'move'
                    }}
                    {...(approved ? {} : dropProps(zone, col, i))}
                  >
                    {(approved || p.urgent || mixed(p.findings)) && (
                      <div className="stack-tags">
                        {approved && a && <span className="tag tag-ok">{a.workOrderId}</span>}
                        {p.urgent && !approved && <span className="tag tag-bad">Urgent</span>}
                        {!approved && mixed(p.findings) && (
                          <span className="tag tag-warn" title="Urgent work would wait for the routine work in this work order. Move the routine items out.">
                            ⚠ Mixes urgent and routine
                          </span>
                        )}
                      </div>
                    )}
                    <p className="stack-title">{p.title}</p>

                    <ul>
                      {p.finding_ids.map((id) => {
                        const f = byId.get(id)
                        if (!f) return null
                        return (
                          <li
                            key={id}
                            className={`dcard d-${f.urgency}`}
                            title={`${f.urgency} · ${f.element} · ${f.qty} ${f.unit} · ${f.severity}`}
                            draggable={!approved}
                            onDragStart={(e) => {
                              e.stopPropagation()
                              e.dataTransfer.setData(DRAG, id)
                              e.dataTransfer.effectAllowed = 'move'
                            }}
                          >
                            <span className="dcard-text">
                              <span className="d-meta">
                                <span className="d-ref" title={`Deficiency ${findingRef(f)}`}>
                                  #{f.n}
                                </span>
                                {f.seen_before.length > 0 && (
                                  <span
                                    className="deja-tag"
                                    title={`Déjà due: also written up in ${f.seen_before.length} earlier report${f.seen_before.length > 1 ? 's' : ''} and never fixed`}
                                  >
                                    Déjà due
                                  </span>
                                )}
                              </span>
                              {f.description}
                              {daysPast(f.due) > 0 && <small className="d-late">{formatSpan(daysPast(f.due))} late</small>}
                            </span>
                            {!approved && (
                              <span className="move-wrap">
                                <span aria-hidden>⋯</span>
                                <select
                                  className="move-to"
                                  value=""
                                  aria-label={`Move “${f.description}”`}
                                  onChange={(e) => {
                                    const t = targets.find((x) => x.value === e.target.value)
                                    if (t) move(id, t.col, t.index)
                                  }}
                                >
                                  <option value="">Move to…</option>
                                  {targets
                                    .filter((t) => t.index !== i)
                                    .map((t) => (
                                      <option key={t.value} value={t.value} disabled={!!canTake(t.col.route, id)}>
                                        {t.label}
                                      </option>
                                    ))}
                                </select>
                              </span>
                            )}
                          </li>
                        )
                      })}
                    </ul>

                    <footer className="stack-foot">
                      <span className={`stack-due${late > 0 ? ' late' : ''}`} title={`Due ${formatDate(p.due)}`}>
                        Due {formatCompact(p.due)}
                      </span>
                      <button
                        className={`stack-icon${isOpen ? ' on' : ''}`}
                        onClick={() => toggle(p.key)}
                        aria-expanded={isOpen}
                        title="Dates and Grok’s reasons"
                        aria-label="Dates and Grok’s reasons"
                      >
                        <Icon name="info" size={15} />
                      </button>
                      {!approved && (
                        <button
                          className="stack-icon"
                          onClick={() => archive(i)}
                          title="Archive: don’t send this work order. Its deficiencies stay open on the punch list."
                          aria-label="Archive work order"
                        >
                          <Icon name="archive" size={15} />
                        </button>
                      )}
                    </footer>

                    {isOpen && (
                      <div className="stack-detail">
                        {p.start && (
                          <p>
                            <b>{p.finish ? 'Work' : 'Start'}</b> {p.finish ? `${formatDate(p.start)} → ${formatDate(p.finish)}` : `from ${formatDate(p.start)}`}
                            {p.estHours != null && ` · ${p.estHours} h`}
                          </p>
                        )}
                        {p.interim_action && (
                          <p>
                            <b>Until then</b> {p.interim_action}
                          </p>
                        )}
                        {p.edited ? (
                          <p>You regrouped this. Dates and checks are recomputed.</p>
                        ) : (
                          <>
                            <p>
                              <b>Together</b> {p.why_together}
                            </p>
                            <p>
                              <b>Separate</b> {p.why_separate}
                            </p>
                          </>
                        )}
                        {p.reasons.length > 0 && (
                          <ul className="reasons">
                            {p.reasons.map((r, k) => (
                              <li key={k}>
                                {r.text}{' '}
                                <cite className={r.source === 'judgment' ? 'judgment' : ''} title={r.source}>
                                  {citeLabel(r.source)}
                                </cite>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </article>
                )
              })}

              {(live.length === 0 || dragging) && (
                <div className={`new-zone${over === `new-${col.key}` ? ' over' : ''}`} {...dropProps(`new-${col.key}`, col, null)}>
                  {live.length ? 'Drop here for a separate work order' : 'Drop here'}
                </div>
              )}
            </section>
          )
        })}

        <section
          className={`split-col archive-col${archivedOnes.length ? '' : ' empty'}${over === 'col-archive' ? ' over' : ''}`}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(DRAG_WO)) return
            e.preventDefault()
            setOver('col-archive')
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((z) => (z === 'col-archive' ? null : z))
          }}
          onDrop={(e) => {
            const i = e.dataTransfer.getData(DRAG_WO)
            if (i === '') return
            e.preventDefault()
            setOver(null)
            archive(Number(i))
          }}
        >
          <header title="Work orders you set aside. They are not sent; their deficiencies stay open on the punch list.">
            <h3>
              <span>Archived</span>
              {archivedOnes.length > 0 && <span className="n">{archivedOnes.length}</span>}
            </h3>
            <p>Not sent</p>
          </header>
          {archivedOnes.map(({ p, i }) => (
            <article key={p.key} id={`pkg-${p.key}`} className="stack archived">
              <p className="stack-title">{p.title}</p>
              <p className="archived-meta">
                {p.finding_ids.length} {p.finding_ids.length === 1 ? 'deficiency' : 'deficiencies'} · stays on the punch list
              </p>
              <button className="stack-restore" onClick={() => saveSplit(report.file, setArchived(plans, i, false))}>
                Restore
              </button>
            </article>
          ))}
          {archivedOnes.length === 0 && <div className="new-zone">Drag a work order here to set it aside</div>}
        </section>
      </div>
    </div>
  )
}
