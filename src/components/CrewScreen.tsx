import { type ReactNode, useMemo, useState } from 'react'
import { type Approval } from '../lib/approvals'
import { EMPTY, FIELD_LABEL, type FieldRecord, type FieldStatus, shrinkPhoto, updateField, useFieldwork } from '../lib/fieldwork'
import { type Finding, findingRef, formatDate, formatSpan, reportUrl } from '../lib/punchlist'
import { type RoutingData } from '../lib/routing'
import { Icon, type IconName } from './Icon'

// The crew's screen, for the truck or the office: the work orders the DME released to this crew or
// contractor, what to fix on each bridge, and a way to record it (each deficiency fixed, a note,
// after photos). Marking a work order done sends it back to the DME's work queue for checking.

interface WorkOrder {
  id: string
  approval: Approval
  findings: Finding[]
}

type View = FieldStatus

const VIEWS: { view: View; label: string; icon: IconName }[] = [
  { view: 'todo', label: 'To do', icon: 'inbox' },
  { view: 'started', label: 'In progress', icon: 'orders' },
  { view: 'done', label: 'Done', icon: 'list' },
]

export function CrewScreen({
  crew,
  onCrew,
  approvals,
  findings,
  routing,
  asOf,
  onBack,
  profile,
}: {
  crew: string
  onCrew: (crew: string) => void
  approvals: Record<string, Approval>
  findings: Finding[]
  routing: RoutingData
  asOf: string
  /** Back to the DME screen, when the DME opened this view. */
  onBack?: () => void
  /** Replaces the profile block, e.g. with the "View as" menu. */
  profile?: ReactNode
}) {
  const field = useFieldwork()
  const [view, setView] = useState<View>('todo')
  const [selected, setSelected] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const info = routing.crews.find((c) => c.crew === crew)
  const homeDistrict = Number(info?.serves_districts[0] ?? 0)

  const orders = useMemo<WorkOrder[]>(() => {
    const byId = new Map(findings.map((f) => [f.id, f]))
    const m = new Map<string, WorkOrder>()
    for (const a of Object.values(approvals)) {
      if (a.assignee !== crew) continue
      const f = byId.get(a.findingId)
      if (!f) continue
      const wo = m.get(a.workOrderId) ?? { id: a.workOrderId, approval: a, findings: [] }
      wo.findings.push(f)
      m.set(a.workOrderId, wo)
    }
    return [...m.values()].sort((x, y) => (x.approval.due ?? '').localeCompare(y.approval.due ?? ''))
  }, [approvals, findings, crew])

  const statusOf = (wo: WorkOrder) => field[wo.id]?.status ?? 'todo'
  const shown = orders.filter((wo) => statusOf(wo) === view)
  const current = orders.find((wo) => wo.id === selected) ?? shown[0] ?? null
  const crewsWithWork = [...new Set([crew, ...Object.values(approvals).map((a) => a.assignee)])].filter((c) =>
    routing.crews.some((x) => x.crew === c),
  )

  return (
    <div className={`app crew-app${drawerOpen ? ' drawer-open' : ''}`}>
      <aside className="sidenav" aria-label="Main navigation">
        <div className="org">
          <span className="org-mark" aria-hidden="true">
            {homeDistrict ? `D${homeDistrict}` : 'MA'}
          </span>
          <div className="org-text">
            <small>{info?.kind === 'on_call_contractor' ? 'On-call contractor' : `MassDOT District ${homeDistrict} · bridge crew`}</small>
            <select value={crew} onChange={(e) => { onCrew(e.target.value); setSelected(null) }} aria-label="Crew">
              {crewsWithWork.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        {onBack && (
          <button className="nav-item back" onClick={onBack}>
            <Icon name="back" />
            <span className="nav-label">Back to the DME screen</span>
          </button>
        )}

        <nav className="nav-group">
          <p className="nav-heading">My work orders</p>
          {VIEWS.map((v) => (
            <button
              key={v.view}
              className={`nav-item${view === v.view ? ' on' : ''}`}
              onClick={() => {
                setView(v.view)
                setSelected(null)
                setDrawerOpen(false)
              }}
            >
              <Icon name={v.icon} />
              <span className="nav-label">{v.label}</span>
              <span className="nav-count">{orders.filter((wo) => statusOf(wo) === v.view).length}</span>
            </button>
          ))}
        </nav>

        <div className="nav-foot">
          {profile ?? (
            <div className="me">
              <span className="avatar" aria-hidden="true">
                {crew.split('-').pop()?.slice(0, 3)}
              </span>
              <span className="nav-label">
                <strong>{info?.kind === 'on_call_contractor' ? 'Contractor lead' : 'Crew lead'}</strong>
                <small>
                  {info ? `${info.crew_size} people · ${info.hours_per_week} h/week` : ''}
                </small>
              </span>
            </div>
          )}
        </div>
      </aside>
      <div className="scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />

      <div className="main">
        <header className="topbar">
          <button className="icon-btn" onClick={() => setDrawerOpen(true)} aria-label="Open navigation" title="Open navigation">
            <Icon name="panel" />
          </button>
          <ol className="crumbs">
            <li>{crew}</li>
            <li aria-current="page">{VIEWS.find((v) => v.view === view)?.label}</li>
          </ol>
        </header>

        <div className="body crew-body">
          <section className="listpane">
            <div className="inbox-scroll">
              <div className="pagehead">
                <h1>{VIEWS.find((v) => v.view === view)?.label}</h1>
                <p>
                  Work orders the District Maintenance Engineer released to {crew}. Each lists the deficiencies to fix, from the signed
                  inspection report. Check each one off on site and add an after photo.
                </p>
              </div>
              {shown.length === 0 ? (
                <p className="none pad">
                  {view === 'todo' ? 'No work orders waiting. New ones appear here when the DME approves them.' : 'Nothing here.'}
                </p>
              ) : (
                <ul className="wo-list">
                  {shown.map((wo) => {
                    const late = wo.approval.due ? Math.round((Date.parse(asOf) - Date.parse(wo.approval.due)) / 86_400_000) : 0
                    const b = wo.findings[0].bridge
                    const rec = field[wo.id] ?? EMPTY
                    const fixed = wo.findings.filter((f) => rec.fixed[f.id]).length
                    return (
                      <li key={wo.id}>
                        <button className={`wo-card${current?.id === wo.id ? ' on' : ''}`} onClick={() => setSelected(wo.id)}>
                          <span className="wo-top">
                            <code>{wo.id}</code>
                            {late > 0 ? <span className="due late">{formatSpan(late)} past due</span> : wo.approval.due && <span className="due">Due {formatDate(wo.approval.due)}</span>}
                          </span>
                          <strong>{wo.approval.title ?? wo.findings[0].description}</strong>
                          <span className="muted">
                            {b.bdept} · {b.name}, {b.town}
                          </span>
                          <span className="wo-meta">
                            {fixed}/{wo.findings.length} fixed{rec.photos.length ? ` · ${rec.photos.length} photo${rec.photos.length > 1 ? 's' : ''}` : ''}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </section>

          <aside className="detailpane">
            {current ? (
              <WorkOrderDetail
                wo={current}
                onStatus={(st) => {
                  // Follow the work order to its new list so it stays open.
                  setSelected(current.id)
                  setView(st)
                }}
              />
            ) : (
              <p className="empty">Pick a work order.</p>
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}

function WorkOrderDetail({ wo, onStatus }: { wo: WorkOrder; onStatus: (s: FieldStatus) => void }) {
  const field = useFieldwork()
  const rec = field[wo.id] ?? EMPTY
  const save = (change: Partial<FieldRecord>) => {
    updateField(wo.id, change)
    if (change.status && change.status !== rec.status) onStatus(change.status)
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const b = wo.findings[0].bridge
  const allFixed = wo.findings.every((f) => rec.fixed[f.id])
  const done = rec.status === 'done'

  async function addPhotos(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    setError(null)
    try {
      const shrunk = await Promise.all([...files].map((f) => shrinkPhoto(f)))
      save({ photos: [...rec.photos, ...shrunk].slice(-6), status: rec.status === 'todo' ? 'started' : rec.status })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="detail crew-detail">
      <header>
        <div className="tags">
          <code>{wo.id}</code>
          <span className={`state ${done ? 'done' : rec.status === 'started' ? 'pending' : 'none'}`}>{FIELD_LABEL[rec.status]}</span>
        </div>
        <h2>{wo.approval.title ?? wo.findings[0].description}</h2>
        <p className="muted">
          {b.bdept} · {b.name} · {b.town} ·{' '}
          <a href={reportUrl(wo.findings[0])} target="_blank" rel="noreferrer">
            Inspection report PDF
          </a>
        </p>
        <p className="small">
          Due {wo.approval.due ? formatDate(wo.approval.due) : '—'} · released by {wo.approval.approvedBy} on {formatDate(wo.approval.approvedAt.slice(0, 10))}
        </p>
      </header>

      <section>
        <h3>Fix on site ({wo.findings.filter((f) => rec.fixed[f.id]).length} of {wo.findings.length})</h3>
        <ul className="fix-list">
          {wo.findings.map((f) => (
            <li key={f.id}>
              <label>
                <input
                  type="checkbox"
                  checked={!!rec.fixed[f.id]}
                  disabled={done}
                  onChange={(e) =>
                    save({
                      fixed: { ...rec.fixed, [f.id]: e.target.checked },
                      status: rec.status === 'todo' ? 'started' : rec.status,
                      startedAt: rec.startedAt ?? new Date().toISOString(),
                    })
                  }
                />
                <span>
                  <strong>{f.description}</strong>
                  <small>
                    {f.component} · {f.element} · {f.qty} {f.unit} · {f.severity} · {f.urgency}
                  </small>
                  <small>
                    Deficiency <code>{findingRef(f)}</code>
                    {f.seen_before.length > 0 && ` · written up ${f.seen_before.length + 1} times since ${formatDate(f.first_seen)}`}
                  </small>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>After photos</h3>
        {rec.photos.length > 0 && (
          <div className="photos">
            {rec.photos.map((src, i) => (
              <figure key={i}>
                <img src={src} alt={`After photo ${i + 1}`} />
                {!done && (
                  <button className="linkish" onClick={() => save({ photos: rec.photos.filter((_, k) => k !== i) })}>
                    Remove
                  </button>
                )}
              </figure>
            ))}
          </div>
        )}
        {!done && (
          <label className="photo-add">
            <input type="file" accept="image/*" capture="environment" multiple onChange={(e) => addPhotos(e.target.files)} />
            {busy ? 'Adding…' : '+ Take or add photos'}
          </label>
        )}
        {error && <p className="error inline">{error}</p>}
      </section>

      <section>
        <h3>Note for the DME</h3>
        <textarea
          className="field-note"
          value={rec.note}
          disabled={done}
          placeholder="What was done, materials and quantities, anything still open"
          onChange={(e) => save({ note: e.target.value })}
          rows={3}
        />
      </section>

      <div className="release-bar">
        {done ? (
          <>
            <p>Marked done {rec.doneAt ? formatDate(rec.doneAt.slice(0, 10)) : ''}. The DME checks it; the next inspection confirms each deficiency ID.</p>
            <button className="ghost" onClick={() => save({ status: 'started', doneAt: undefined })}>
              Reopen
            </button>
          </>
        ) : (
          <>
            <p>{allFixed ? 'Every deficiency is checked off.' : 'Check off each deficiency you fixed. Anything left stays open on the punch list.'}</p>
            {rec.status === 'todo' && (
              <button className="ghost" onClick={() => save({ status: 'started', startedAt: new Date().toISOString() })}>
                Start work
              </button>
            )}
            <button
              className="primary"
              disabled={!wo.findings.some((f) => rec.fixed[f.id])}
              onClick={() => save({ status: 'done', doneAt: new Date().toISOString() })}
            >
              {allFixed ? 'Mark work order done' : 'Mark done, rest still open'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
