import { useState } from 'react'
import { type Approval, approvePackages, undoApproval } from '../lib/approvals'
import { daysLate, grokPackages, isApproved, type Package, pendingOf, type Review, saveLiveRun } from '../lib/packaging'
import { formatDate, formatSpan, reportUrl } from '../lib/punchlist'
import { type RoutingData } from '../lib/routing'
import { Icon } from './Icon'
import { SplitBoard } from './SplitBoard'
import { clearSplit } from '../lib/splits'
import { FIELD_LABEL, useFieldwork } from '../lib/fieldwork'


const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const KIND: Record<string, string> = { routine: 'Routine inspection', special: 'Special inspection' }


function Due({ p, asOf }: { p: Package; asOf: string }) {
  const late = daysLate(p, asOf)
  return late > 0 ? <span className="due late">{formatSpan(late)} past due</span> : <span className="due">Due {formatDate(p.due)}</span>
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
                          {r.packages.length === 0
                            ? 'Nothing new'
                            : pending.length
                              ? `${pending.length} to approve`
                              : 'Released'}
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
}) {
  const { report, run, packages } = review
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
  }

  function undoRelease() {
    for (const p of released) undoApproval(p.findings[0].id)
  }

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
          {report.bridge.town} · lowest rating {report.bridge.lowest_rating ?? '?'} · {report.bridge.daily_traffic?.toLocaleString() ?? '?'}{' '}
          vehicles a day
        </p>
      </header>

      <div className="split-line">
        <span>
          <strong>{report.open.length}</strong> open {report.open.length === 1 ? 'deficiency' : 'deficiencies'}
        </span>
        <span className="arrow" aria-hidden="true">
          →
        </span>
        <span>
          <strong>{packages.length}</strong> {packages.length === 1 ? 'work order' : 'work orders'}
        </span>
        <span className="by">{review.edited ? 'Regrouped by you' : run.source === 'grok' ? `Grok · ${run.model}` : 'Rules'}</span>
        <span className={`check-chip ${failed.length ? 'bad' : 'ok'}`} title={run.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.text}`).join('\n')}>
          {failed.length ? `✗ ${failed.length} check${failed.length > 1 ? 's' : ''} failed` : `✓ ${run.checks.length} checks passed`}
        </span>
        {review.edited && (
          <button className="linkish" onClick={() => clearSplit(report.file)}>
            Back to Grok’s split
          </button>
        )}
        {released.length === 0 && (
          <button className="resplit" onClick={rerun} disabled={busy} title="Ask Grok for a new split of this report">
            <span className={busy ? 'spin' : ''}>
              <Icon name="refresh" size={14} />
            </span>
            {busy ? 'Grok is splitting…' : 'Ask Grok again'}
          </button>
        )}
      </div>
      {error && <p className="error inline">{error}</p>}

      {packages.length > 0 && (
        <section className="split-why">
          <h3>
            Why {report.open.length} → {packages.length}
          </h3>
          {review.edited ? (
            <p className="muted">You regrouped this report, so Grok’s reasons below were for its own split. Dates and checks are recomputed for yours.</p>
          ) : merges.length === 0 ? (
            <p>Nothing merged: each deficiency needs a different crew, contract or timing.</p>
          ) : (
            <ul>
              {merges.map((p) => (
                <li key={p.key}>
                  <button className="linkish" onClick={() => document.getElementById(`pkg-${p.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                    {p.title}
                  </button>{' '}
                  <span className="merge-n">{p.finding_ids.length} merged</span>
                  <span className="merge-why">{p.why_together}</span>
                </li>
              ))}
            </ul>
          )}
          <details>
            <summary>{run.source === 'grok' ? 'Grok’s full reasoning' : 'How the rules split it'}</summary>
            <p>{run.summary}</p>
            <p className="muted small">
              {run.source === 'grok'
                ? `Proposed by Grok (${run.model}${run.seconds ? `, ${run.seconds}s` : ''}). Dates, hours and due dates are computed by our code from the crew calendar.`
                : 'Proposed by the rules: Grok has not split this report yet.'}
            </p>
          </details>
        </section>
      )}

      {packages.length === 0 ? (
        <p className="muted">Every deficiency in this report already has a matching work order.</p>
      ) : (
        <SplitBoard review={review} routing={routing} asOf={asOf} approvals={approvals} focusKey={focusKey} />
      )}

      <div className="review-more">
        <details open={failed.length > 0}>
          <summary>Checked by code ({failed.length ? `${failed.length} failed` : `all ${run.checks.length} passed`})</summary>
          <ul className="checks">
            {run.corrected.length > 0 && (
              <li className="fixed">↻ Grok’s first answer failed {plural(run.corrected.length, 'check')}; sent back to fix</li>
            )}
            {run.checks.map((c, i) => (
              <li key={i} className={c.ok ? 'ok' : 'bad'}>
                {c.ok ? '✓' : '✗'} {c.text}
              </li>
            ))}
          </ul>
        </details>
        {report.onRecord.length > 0 && (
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
        )}
      </div>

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
    .map(([wo, as]) => ({ wo, a: as[0], ids: as.map((x) => x.findingId), review: files.get(as[0].findingId) }))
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
                          {fixed}/{ids.length} fixed{rec.photos.length ? ` · ${rec.photos.length} photo${rec.photos.length > 1 ? 's' : ''}` : ''}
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
