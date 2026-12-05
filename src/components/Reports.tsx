import { useState } from 'react'
import { type Approval, approvePackages, undoApproval } from '../lib/approvals'
import { daysLate, grokPackages, isApproved, type Package, pendingOf, type Review, saveLiveRun } from '../lib/packaging'
import { findingRef, formatDate, formatSpan, reportUrl } from '../lib/punchlist'
import { type RoutingData } from '../lib/routing'
import { Icon } from './Icon'
import { SplitBoard } from './SplitBoard'
import { clearSplit } from '../lib/splits'
import { type FieldRecord, FIELD_LABEL, useFieldwork } from '../lib/fieldwork'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const KIND: Record<string, string> = {
  routine: 'Routine inspection',
  special: 'Special inspection',
}

function Due({ p, asOf }: { p: Package; asOf: string }) {
  const late = daysLate(p, asOf)
  return late > 0 ? <span className="due late">{formatSpan(late)} past due</span> : <span className="due">Due {formatDate(p.due)}</span>
}

const stamp = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

/** Has the crew done anything on this work order yet? Undoing it then pulls work out from under them. */
const touched = (rec?: FieldRecord) => !!rec && (rec.status !== 'todo' || Object.values(rec.fixed).some(Boolean) || rec.photos.length > 0)

function confirmUndo(wos: { wo: string; assignee: string; rec?: FieldRecord }[]) {
  const started = wos.filter((w) => touched(w.rec))
  if (!started.length) return true
  return window.confirm(
    `${started.map((w) => `${w.assignee} has already started ${w.wo}`).join('. ')}.\n\nUndo anyway? The work order leaves their queue and its deficiencies go back to waiting for your approval.`,
  )
}

/** After release: each work order as the crew works it, with its deficiency IDs, and an undo. */
function Tracking({
  released,
  approvals,
  asOf,
  onOpenCrew,
}: {
  released: Package[]
  approvals: Record<string, Approval>
  asOf: string
  onOpenCrew?: (crew: string) => void
}) {
  const field = useFieldwork()
  const items = released.map((p) => {
    const a = approvals[p.findings[0].id]
    const rec = field[a.workOrderId]
    const fixed = p.findings.filter((f) => rec?.fixed[f.id]).length
    return { p, a, rec, fixed, st: rec?.status ?? 'todo' }
  })
  const done = items.filter((i) => i.st === 'done').length
  const started = items.filter((i) => i.st === 'started').length

  return (
    <section className="tracking">
      <h3>
        Tracking {plural(items.length, 'work order')}
        <span className="muted">
          {' '}
          · {done} done · {started} in progress · {items.length - done - started} not started
        </span>
      </h3>
      <ol className="track-list">
        {items.map(({ p, a, rec, fixed, st }) => {
          const late = a.due ? Math.round((Date.parse(asOf) - Date.parse(a.due)) / 86_400_000) : 0
          const crew = a.route === 'district_crew' || a.route === 'on_call_contractor'
          return (
            <li key={a.workOrderId} id={`pkg-${p.key}`} className={`track track-${st}`}>
              <div className="track-head">
                <code>{a.workOrderId}</code>
                <strong>{a.title ?? p.title}</strong>
                <span className={`state ${st === 'done' ? 'done' : st === 'started' ? 'pending' : 'none'}`}>{FIELD_LABEL[st]}</span>
              </div>
              <p className="track-meta">
                {crew && onOpenCrew ? (
                  <button className="linkish" onClick={() => onOpenCrew(a.assignee)} title={`Open ${a.assignee}'s screen`}>
                    {a.assignee} ↗
                  </button>
                ) : (
                  a.assignee
                )}
                {a.due && <> · due {formatDate(a.due)}</>}
                {late > 0 && st !== 'done' && <span className="late"> · {formatSpan(late)} past due</span>}
              </p>
              <div className="track-bar" aria-label={`${fixed} of ${p.findings.length} fixed`}>
                <span style={{ width: `${(100 * fixed) / p.findings.length}%` }} />
              </div>
              <ul className="track-items">
                {p.findings.map((f) => (
                  <li key={f.id} className={rec?.fixed[f.id] ? 'fixed' : ''}>
                    <span className="tick" aria-label={rec?.fixed[f.id] ? 'Fixed' : 'Open'}>
                      {rec?.fixed[f.id] ? '✓' : '○'}
                    </span>
                    <code>{findingRef(f)}</code>
                    <span>{f.description}</span>
                  </li>
                ))}
              </ul>
              {rec?.note && <p className="track-note">“{rec.note}”</p>}
              {rec && rec.photos.length > 0 && (
                <div className="track-photos">
                  {rec.photos.map((src, i) => (
                    <img key={i} src={src} alt={`Crew photo ${i + 1} for ${a.workOrderId}`} />
                  ))}
                </div>
              )}
              <div className="track-foot">
                <small>
                  Released {stamp(a.approvedAt)}
                  {rec?.startedAt && <> · started {stamp(rec.startedAt)}</>}
                  {rec?.doneAt && <> · finished {stamp(rec.doneAt)}</>}
                </small>
                <button
                  className="linkish undo"
                  onClick={() => confirmUndo([{ wo: a.workOrderId, assignee: a.assignee, rec }]) && undoApproval(p.findings[0].id)}
                  title="Take this work order back: its deficiencies return to waiting for approval"
                >
                  Undo release
                </button>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Left: reports as folders, proposed work orders inside
// ---------------------------------------------------------------------------

export interface ReportGroup {
  key: string
  title: string
  hint: string
  tone: string
  reviews: Review[]
  collapsed?: boolean
}

export function ReportList({
  groups,
  asOf,
  approvals,
  selected,
  focusKey,
  onSelect,
}: {
  groups: ReportGroup[]
  asOf: string
  approvals: Record<string, Approval>
  selected: string | null
  focusKey: string | null
  onSelect: (file: string, packageKey?: string) => void
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [showAll, setShowAll] = useState<Record<string, boolean>>({})

  return (
    <div className="inbox">
      {groups.map((g) => {
        const shown = g.collapsed && !showAll[g.key] ? g.reviews.slice(0, 4) : g.reviews
        return (
          <section key={g.key} id={`sec-${g.key}`} className={`isection t-${g.tone}`}>
            <header>
              <h2>
                {g.title} <span className="n">{g.reviews.length}</span>
              </h2>
              <p>{g.hint}</p>
            </header>
            {g.reviews.length === 0 ? (
              <p className="none">Nothing here.</p>
            ) : (
              <ul className="folders">
                {shown.map((r) => {
                  const file = r.report.file
                  const pending = pendingOf(r, approvals)
                  const expanded = open[file] ?? file === selected
                  const urgent = pending.some((p) => p.urgent)
                  const repeats = r.report.open.filter((f) => f.seen_before.length > 0).length
                  return (
                    <li key={file} className={`folder${file === selected ? ' active' : ''}`}>
                      <div className="folder-row">
                        <button
                          className="twisty"
                          aria-expanded={expanded}
                          aria-label={expanded ? 'Collapse report' : 'Expand report'}
                          onClick={() => setOpen({ ...open, [file]: !expanded })}
                        >
                          <Icon name={expanded ? 'folderOpen' : 'folder'} />
                        </button>
                        <button className="folder-main" onClick={() => onSelect(file)}>
                          <span className="folder-title">
                            <strong>{r.report.bridge.bdept}</strong> {r.report.bridge.name}
                          </span>
                          <small>
                            {KIND[r.report.kind] ?? r.report.kind} · {formatDate(r.report.date)} · {r.report.bridge.town}
                          </small>
                          <span className="folder-sum">
                            {plural(r.report.open.length, 'deficiency', 'deficiencies')} → {plural(r.packages.length, 'work order')}
                            {r.run.source === 'grok' && <span className="by">Grok</span>}
                            {urgent && <span className="pill u-Immediate tiny">Urgent</span>}
                            {repeats > 0 && <span className="deja">Déjà due {repeats}</span>}
                          </span>
                        </button>
                        <span className={`state ${r.packages.length === 0 ? 'none' : pending.length ? 'pending' : 'done'}`}>
                          {r.packages.length === 0 ? 'Nothing new' : pending.length ? `${pending.length} to approve` : 'Released'}
                        </span>
                      </div>
                      {expanded && r.packages.length > 0 && (
                        <ol className="children">
                          {r.packages.map((p, i) => {
                            const a = approvals[p.findings[0]?.id]
                            return (
                              <li key={p.key}>
                                <button className={`child${p.key === focusKey ? ' on' : ''}`} onClick={() => onSelect(file, p.key)}>
                                  <span className="child-n">{a && isApproved(p, approvals) ? a.workOrderId : `WO ${i + 1}`}</span>
                                  <span className="child-title">
                                    {p.title}
                                    <small>
                                      {p.assignee ?? 'To be bid'} · {plural(p.findings.length, 'item')}
                                    </small>
                                  </span>
                                  {isApproved(p, approvals) ? <span className="due ok">Released</span> : <Due p={p} asOf={asOf} />}
                                </button>
                              </li>
                            )
                          })}
                        </ol>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
            {shown.length < g.reviews.length && (
              <button className="more" onClick={() => setShowAll({ ...showAll, [g.key]: true })}>
                Show all {g.reviews.length}
              </button>
            )}
          </section>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Right: the report's work orders as a board, then approve
// ---------------------------------------------------------------------------

export function ReportReview({
  review,
  routing,
  asOf,
  approvals,
  focusKey,
  approver,
  queue,
  onRerun,
  onReleased,
  onOpenCrew,
}: {
  review: Review
  routing: RoutingData
  asOf: string
  approvals: Record<string, Approval>
  focusKey: string | null
  approver: string
  /** Where approved work orders go, e.g. "District 6 work queue". */
  queue: string
  onRerun: () => void
  /** Called after release, e.g. to move on to the work queue where it is tracked. */
  onReleased?: () => void
  onOpenCrew?: (crew: string) => void
}) {
  const { report, run, packages } = review
  const field = useFieldwork()
  /** Once released, the split board steps aside for tracking; this brings it back. */
  const [showBoard, setShowBoard] = useState(false)
  const pending = pendingOf(review, approvals)
  const released = packages.filter((p) => isApproved(p, approvals))
  const archived = packages.filter((p) => p.archived)
  const merges = packages.filter((p) => p.finding_ids.length > 1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const failed = run.checks.filter((c) => !c.ok)

  function release(ps: Package[]) {
    approvePackages(
      ps.map((p) => ({
        findingIds: p.findings.filter((f) => !approvals[f.id]).map((f) => f.id),
        route: p.route,
        assignee: p.assignee ?? 'Advertised contract (to be bid)',
        approvedBy: approver,
        basis: p.edited ? 'manual' : run.source === 'grok' ? 'grok' : 'rules',
        ...(p.edited ? { note: 'Regrouped by the DME on the review board' } : {}),
        title: p.title,
        packageKey: p.key,
        releasedTo: queue,
        due: p.due,
      })),
    )
    onReleased?.()
  }

  function undoRelease() {
    const wos = released.map((p) => {
      const a = approvals[p.findings[0].id]
      return {
        wo: a.workOrderId,
        assignee: a.assignee,
        rec: field[a.workOrderId],
      }
    })
    if (!confirmUndo(wos)) return
    for (const p of released) undoApproval(p.findings[0].id)
  }
  const showSplit = pending.length > 0 || released.length === 0 || showBoard

  async function rerun() {
    setBusy(true)
    setError(null)
    try {
      const next = await grokPackages(routing, report)
      const bad = next.checks.filter((c) => !c.ok)
      if (bad.length) {
        setError(`Grok’s new split failed ${plural(bad.length, 'check')} (${bad[0].text}), so the current split is kept.`)
        return
      }
      saveLiveRun(next)
      clearSplit(report.file)
      onRerun()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="detail review">
      <header className="review-head">
        <p className="review-kicker">
          {KIND[report.kind] ?? report.kind} · signed {formatDate(report.date)} ·{' '}
          <a href={reportUrl(report.findings[0])} target="_blank" rel="noreferrer">
            Report PDF
          </a>
        </p>
        <h2>
          <span className="mono">{report.bridge.bdept}</span> {report.bridge.name}
        </h2>
        <p className="muted small">
          {report.bridge.town} · lowest rating {report.bridge.lowest_rating ?? '?'} · {report.bridge.daily_traffic?.toLocaleString() ?? '?'} vehicles a day
        </p>
      </header>

      {packages.length > 0 && showSplit && (
        <section className={`proposal${failed.length ? ' has-bad' : ''}`}>
          <div className="proposal-top">
            <div className="proposal-title">
              <p className="proposal-kicker">
                {review.edited ? 'Your regrouping' : run.source === 'grok' ? `Proposed by Grok · ${run.model}` : 'Proposed by the rules'}
              </p>
              <h3>
                {plural(report.open.length, 'open deficiency', 'open deficiencies')} → {plural(packages.length, 'work order')}
              </h3>
            </div>
            {released.length === 0 && (
              <div className="proposal-actions">
                {review.edited && (
                  <button className="btn-quiet" onClick={() => clearSplit(report.file)} title="Throw away your changes and go back to Grok’s proposal">
                    Undo my changes
                  </button>
                )}
                <button className="btn-quiet" onClick={rerun} disabled={busy} title="Ask Grok for a fresh split of this report">
                  <span className={busy ? 'spin' : ''}>
                    <Icon name="refresh" size={14} />
                  </span>
                  {busy ? 'Grok is splitting…' : 'Ask Grok again'}
                </button>
              </div>
            )}
          </div>

          {failed.length ? (
            <div className="proposal-check bad">
              <strong>⚠ {failed.length === 1 ? 'One thing to fix before approving' : `${failed.length} things to fix before approving`}</strong>
              <ul>
                {failed.map((c, i) => (
                  <li key={i}>{c.text}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="proposal-check ok">
              <strong>✓ Checked by code.</strong> Every deficiency is in one work order, crews only get work they can do, and nothing urgent waits on routine
              work.
            </p>
          )}

          {review.edited ? (
            <p className="proposal-note">You moved things around, so the dates and checks above are for your version. Grok’s reasons were for its own.</p>
          ) : merges.length > 0 ? (
            <ul className="proposal-merges">
              {merges.map((p) => (
                <li key={p.key}>
                  <button
                    className="linkish"
                    onClick={() =>
                      document.getElementById(`pkg-${p.key}`)?.scrollIntoView({
                        behavior: 'smooth',
                        block: 'center',
                      })
                    }
                  >
                    {p.title}
                  </button>{' '}
                  <span className="muted">groups {p.finding_ids.length}:</span> {p.why_together}
                </li>
              ))}
            </ul>
          ) : (
            <p className="proposal-note">Nothing was merged: each deficiency needs a different crew, contract or timing.</p>
          )}

          <details className="proposal-more">
            <summary>{run.source === 'grok' ? 'Grok’s full reasoning and all checks' : 'How the rules split it, and all checks'}</summary>
            <p>{run.summary}</p>
            <ul className="checks">
              {run.corrected.length > 0 && <li className="fixed">↻ Grok’s first answer failed {plural(run.corrected.length, 'check')}; sent back to fix</li>}
              {run.checks.map((c, i) => (
                <li key={i} className={c.ok ? 'ok' : 'bad'}>
                  {c.ok ? '✓' : '✗'} {c.text}
                </li>
              ))}
            </ul>
            <p className="muted small">
              {run.source === 'grok'
                ? `Grok (${run.model}${run.seconds ? `, ${run.seconds}s` : ''}) proposed the grouping and reasons. Dates, hours and due dates are computed by our code from the crew calendar.`
                : 'Grok has not split this report yet.'}
            </p>
          </details>
        </section>
      )}
      {error && <p className="error inline">{error}</p>}

      {released.length > 0 && <Tracking released={released} approvals={approvals} asOf={asOf} onOpenCrew={onOpenCrew} />}
      {released.length > 0 && pending.length === 0 && (
        <button className="linkish show-board" onClick={() => setShowBoard((v) => !v)}>
          {showBoard ? 'Hide how it was split' : 'Show how Grok split it'}
        </button>
      )}

      {packages.length === 0 ? (
        <p className="muted">Every deficiency in this report already has a matching work order.</p>
      ) : (
        showSplit && <SplitBoard review={review} routing={routing} asOf={asOf} approvals={approvals} focusKey={focusKey} />
      )}

      {report.onRecord.length > 0 && (
        <div className="review-more">
          {
            <details>
              <summary>Already has a matching work order ({report.onRecord.length})</summary>
              <ul className="pkg-items">
                {report.onRecord.map((f) => (
                  <li key={f.id}>
                    <span className={`pill u-${f.urgency}`}>{f.urgency}</span>
                    <span>
                      {f.description}
                      <small>{f.work_orders.map((w) => `${w.id} (${w.status.toLowerCase()})`).join(', ')}</small>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          }
        </div>
      )}

      {packages.length > 0 && (
        <div className={`release-bar${pending.length === 0 && released.length > 0 ? ' done' : ''}`}>
          {pending.length > 0 ? (
            <>
              <p>
                Sends {plural(pending.length, 'work order')} to the <strong>{queue}</strong>
                {archived.length > 0 && <> · {plural(archived.length, 'archived work order')} stays on the punch list</>}.
              </p>
              <button className="primary" onClick={() => release(pending)}>
                {pending.length > 1 ? `Approve all ${pending.length} and release` : 'Approve and release'}
              </button>
            </>
          ) : released.length > 0 ? (
            <>
              <p>
                ✓ Released to the <strong>{queue}</strong> as {released.map((p) => approvals[p.findings[0].id]?.workOrderId).join(', ')}
                {archived.length > 0 && <> · {archived.length} archived</>}.
              </p>
              <button className="ghost" onClick={undoRelease}>
                Undo release
              </button>
            </>
          ) : (
            <p>Every work order is archived. Nothing will be sent; the deficiencies stay open on the punch list.</p>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// The district's side: approved work orders
// ---------------------------------------------------------------------------

export function WorkQueue({
  approvals,
  reviews,
  asOf,
  selected,
  onSelect,
  onOpenCrew,
}: {
  approvals: Record<string, Approval>
  reviews: Review[]
  asOf: string
  selected: string | null
  onSelect: (file: string, packageKey?: string) => void
  /** Open the crew's own screen, as the crew sees it. */
  onOpenCrew: (crew: string) => void
}) {
  const field = useFieldwork()
  const byWo = new Map<string, Approval[]>()
  for (const a of Object.values(approvals)) byWo.set(a.workOrderId, [...(byWo.get(a.workOrderId) ?? []), a])
  const files = new Map(reviews.flatMap((r) => r.report.findings.map((f) => [f.id, r] as const)))
  const rows = [...byWo.entries()]
    .map(([wo, as]) => ({
      wo,
      a: as[0],
      ids: as.map((x) => x.findingId),
      review: files.get(as[0].findingId),
    }))
    .filter((r) => r.review)
    .sort((x, y) => y.wo.localeCompare(x.wo))

  if (!rows.length)
    return <p className="none pad">No work orders released yet. Approve a report’s proposed work orders and they appear here for the district.</p>

  return (
    <table className="queue">
      <thead>
        <tr>
          <th>Work order</th>
          <th>Job</th>
          <th>Assigned to</th>
          <th>Field status</th>
          <th>Due</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ wo, a, ids, review }) => {
          const late = a.due ? Math.round((Date.parse(asOf) - Date.parse(a.due)) / 86_400_000) : 0
          return (
            <tr key={wo} className={review!.report.file === selected ? 'on' : ''} onClick={() => onSelect(review!.report.file, a.packageKey)}>
              <td>
                <code>{wo}</code>
              </td>
              <td>
                {a.title ?? review!.report.findings.find((f) => f.id === ids[0])?.description}
                <small>
                  {review!.report.bridge.bdept} · {review!.report.bridge.town} · {plural(ids.length, 'deficiency', 'deficiencies')}
                </small>
              </td>
              <td>
                {a.route === 'district_crew' || a.route === 'on_call_contractor' ? (
                  <button
                    className="linkish"
                    title={`Open ${a.assignee}'s screen`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenCrew(a.assignee)
                    }}
                  >
                    {a.assignee} ↗
                  </button>
                ) : (
                  a.assignee
                )}
              </td>
              <td>
                {(() => {
                  const rec = field[wo]
                  const st = rec?.status ?? 'todo'
                  const fixed = rec ? ids.filter((id) => rec.fixed[id]).length : 0
                  return (
                    <>
                      <span className={`state ${st === 'done' ? 'done' : st === 'started' ? 'pending' : 'none'}`}>{FIELD_LABEL[st]}</span>
                      {rec && (
                        <small>
                          {fixed}/{ids.length} fixed
                          {rec.photos.length ? ` · ${rec.photos.length} photo${rec.photos.length > 1 ? 's' : ''}` : ''}
                        </small>
                      )}
                    </>
                  )
                })()}
              </td>
              <td>
                {a.due ? formatDate(a.due) : '—'}
                {late > 0 && <small className="late">{formatSpan(late)} past due</small>}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
