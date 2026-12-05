// The District Bridge Inspection Engineer's screen: upload a report, check what Grok read from it next
// to the PDF, then sign. Signing sends the report to the District Maintenance Engineer and has Grok
// split it into proposed work orders right away, so the DME opens a report that is ready to review.

import { type ReactNode, useEffect, useState } from 'react'
import {
  attachPhotos,
  blockers,
  getUpload,
  intake,
  patchUpload,
  pdfUrl,
  photoImage,
  removeUpload,
  type ReportPhoto,
  retryUpload,
  type Row,
  SEVERITIES,
  toFindings,
  type Upload,
  URGENCIES,
  useUploads,
} from '../lib/intake'
import { grokPackages, groupReports, saveLiveRun } from '../lib/packaging'
import { type Finding, formatDate, ownerLabel, type Urgency } from '../lib/punchlist'
import { type RoutingData } from '../lib/routing'
import { Icon } from './Icon'
import { IntakeReports } from './IntakeReports'
import '../intake.css'

const SAMPLES = [
  { file: 'ashfield_A-13-025_burton_hill_rd_2025.pdf', title: 'A-13-025 · Burton Hill Rd, Ashfield', note: 'Real 2025 routine report · 26 pages' },
  { file: 'ashfield_A-13-023_bullitt_rd_2025.pdf', title: 'A-13-023 · Bullitt Rd, Ashfield', note: 'Real 2025 routine report' },
  { file: 'B-16-061_4RM_Boston_routine_2024-03-20_SCANNED.pdf', title: 'B-16-061 · I-90 WB over Parsons St, Boston', note: 'Scanned report (simulated) · Grok reads the page images' },
]

/** What Grok (or the browser) is doing on this upload right now, if anything. Runs cut off by a reload are ignored. */
function busyStep(u: Upload): { label: string; short: string; since?: string } | null {
  const fresh = (iso?: string) => !iso || Date.now() - Date.parse(iso) < 5 * 60_000
  if (u.status === 'reading' && fresh(u.uploadedAt)) return { label: 'Reading the PDF', short: 'Reading PDF', since: u.uploadedAt }
  if (u.status === 'extracting' && fresh(u.uploadedAt))
    return { label: u.method === 'vision' ? 'Grok is reading the scanned pages' : 'Grok is listing the deficiencies', short: 'Grok is reading', since: u.uploadedAt }
  if (u.split === 'running' && fresh(u.signedAt)) return { label: 'Grok is splitting it into work orders', short: 'Splitting into work orders', since: u.signedAt }
  if (u.photoMatch === 'running') return { label: 'Grok is matching the photos', short: 'Matching photos' }
  return null
}

/** Re-render every second while something is running, for the elapsed time. */
function useTick(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

/** Bottom-right toasts that stay up while anything is loading, so a long Grok call never looks stuck. */
function BusyToasts({ uploads, loading, onOpen }: { uploads: Upload[]; loading: string | null; onOpen: (id: string) => void }) {
  const busy = uploads.flatMap((u) => {
    const step = busyStep(u)
    return step ? [{ u, step }] : []
  })
  const now = useTick(busy.length > 0 || !!loading)
  if (!busy.length && !loading) return null
  return (
    <div className="busy-toasts" role="status" aria-live="polite">
      {loading && (
        <div className="busy-toast">
          <span className="spinner" aria-hidden />
          <span className="busy-text">
            <strong>Loading the PDF…</strong>
            <small>{loading}</small>
          </span>
          <span className="busy-bar" aria-hidden />
        </div>
      )}
      {busy.map(({ u, step }) => (
        <button key={u.id} className="busy-toast" onClick={() => onOpen(u.id)} title="Open this report">
          <span className="spinner" aria-hidden />
          <span className="busy-text">
            <strong>{step.label}…</strong>
            <small>
              {u.bdept || u.name}
              {step.since && ` · ${Math.max(0, Math.round((now - Date.parse(step.since)) / 1000))}s`}
            </small>
          </span>
          <span className="busy-bar" aria-hidden />
        </button>
      ))}
    </div>
  )
}

const STATUS: Record<Upload['status'], string> = {
  reading: 'Reading PDF…',
  extracting: 'Grok is reading…',
  review: 'To review',
  signed: 'Signed',
  error: 'Failed',
}

export function IntakeScreen({
  routing,
  findings,
  profile,
  onOpenDme,
}: {
  routing: RoutingData
  /** Findings already on record, to spot deficiencies written up before. */
  findings: Finding[]
  profile: ReactNode
  /** Open the DME inbox on this report. */
  onOpenDme: (district: string, file: string) => void
}) {
  const uploads = useUploads()
  const list = Object.values(uploads).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [page, setPage] = useState<'reports' | 'upload'>('reports')
  const [drawerOpen, setDrawerOpen] = useState(false)
  /** A file or sample being fetched and stored, before it has an upload id. */
  const [loading, setLoading] = useState<string | null>(null)
  const selected = selectedId ? uploads[selectedId] : null
  const go = (to: 'reports' | 'upload' | string) => {
    if (to === 'reports' || to === 'upload') {
      setSelectedId(null)
      setPage(to)
    } else setSelectedId(to)
    setDrawerOpen(false)
  }

  async function start(file: File | Blob, name: string) {
    setLoading(name)
    try {
      const id = await intake(file, name)
      setSelectedId(id)
    } finally {
      setLoading(null)
    }
  }

  async function sample(file: string) {
    setLoading(file)
    try {
      const res = await fetch(`/samples/${file}`)
      await start(await res.blob(), file)
    } finally {
      setLoading(null)
    }
  }

  /** Sign, send to the DME, and have Grok split the report into work orders. */
  async function sign(u: Upload) {
    const district = u.bridge?.district ?? ''
    patchUpload(u.id, {
      status: 'signed',
      signedAt: new Date().toISOString(),
      signedBy: `MassDOT District ${Number(district)} Bridge Inspection Engineer`,
      split: 'running',
    })
    try {
      const signed = getUpload(u.id)!
      const report = groupReports(toFindings(signed, findings))[0]
      const run = await grokPackages(routing, report)
      saveLiveRun(run)
      const ok = run.checks.every((c) => c.ok)
      patchUpload(u.id, {
        split: 'done',
        splitNote: ok
          ? `Grok proposed ${run.plans.length} work order${run.plans.length === 1 ? '' : 's'} (${run.seconds}s); all code checks passed.`
          : 'Grok’s split failed a code check, so the DME sees the rule-based split instead.',
      })
    } catch (e) {
      patchUpload(u.id, { split: 'error', splitNote: `Grok could not split it (${(e as Error).message.slice(0, 120)}). The DME sees the rule-based split.` })
    }
  }

  return (
    <div className={`app intake-app${drawerOpen ? ' drawer-open' : ''}`}>
      <aside className="sidenav" aria-label="Main navigation">
        <div className="org">
          <span className="org-mark" aria-hidden="true">
            MA
          </span>
          <div className="org-text">
            <small>MassDOT Highway Division</small>
            <strong className="org-strong">Bridge Inspection</strong>
          </div>
        </div>

        <nav className="nav-group">
          <button className={`nav-item${!selected && page === 'reports' ? ' on' : ''}`} onClick={() => go('reports')}>
            <Icon name="list" />
            <span className="nav-label">Reports</span>
          </button>
          <button className={`nav-item${!selected && page === 'upload' ? ' on' : ''}`} onClick={() => go('upload')}>
            <Icon name="inbox" />
            <span className="nav-label">Upload a report</span>
          </button>
          <p className="nav-heading">Uploaded</p>
          {list.length === 0 && <p className="nav-empty nav-label">Nothing yet</p>}
          {list.map((u) => (
            <button
              key={u.id}
              className={`nav-item upload-item${selected?.id === u.id ? ' on' : ''}`}
              onClick={() => go(u.id)}
              title={u.name}
            >
              <Icon name="report" />
              <span className="nav-label">
                {u.bdept || u.name}
                {busyStep(u) ? (
                  <small className="st st-busy">
                    <span className="spinner" aria-hidden /> {busyStep(u)!.short}…
                  </small>
                ) : (
                  <small className={`st st-${u.status}`}>{STATUS[u.status]}</small>
                )}
              </span>
            </button>
          ))}
        </nav>

        <div className="nav-foot">{profile}</div>
      </aside>
      <div className="scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />

      <div className="main">
        <header className="topbar">
          <button className="icon-btn" onClick={() => setDrawerOpen(true)} aria-label="Open navigation" title="Open navigation">
            <Icon name="panel" />
          </button>
          <ol className="crumbs">
            <li>Bridge Inspection</li>
            <li aria-current="page">{selected ? selected.bdept || selected.name : page === 'reports' ? 'Reports' : 'Upload a report'}</li>
          </ol>
        </header>

        {selected ? (
          <Review key={selected.id} u={selected} onSign={() => sign(selected)} onOpenDme={onOpenDme} onRemove={() => (removeUpload(selected.id), go('reports'))} />
        ) : page === 'reports' ? (
          <IntakeReports uploads={list} findings={findings} onOpenUpload={go} onUpload={() => go('upload')} />
        ) : (
          <UploadPage onFile={(f) => start(f, f.name)} onSample={sample} />
        )}
      </div>
      <BusyToasts uploads={list} loading={loading} onOpen={go} />
    </div>
  )
}

function UploadPage({ onFile, onSample }: { onFile: (f: File) => void; onSample: (file: string) => void }) {
  const [over, setOver] = useState(false)
  return (
    <div className="intake-upload">
      <div className="pagehead">
        <h1>Upload an inspection report</h1>
        <p>
          Grok reads the report and lists every deficiency with the page it is on. You check the list next to the PDF and sign. Signing sends
          the report to the District Maintenance Engineer, already split into proposed work orders.
        </p>
      </div>
      <label
        className={`dropzone${over ? ' over' : ''}`}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          const f = e.dataTransfer.files[0]
          if (f) onFile(f)
        }}
      >
        <input type="file" accept="application/pdf" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        <strong>Drop a report PDF here</strong>
        <span>or click to choose a file · text or scanned</span>
      </label>
      <h3 className="samples-title">Or try one from the hackathon kit</h3>
      <ul className="samples">
        {SAMPLES.map((s) => (
          <li key={s.file}>
            <button onClick={() => onSample(s.file)}>
              <strong>{s.title}</strong>
              <small>{s.note}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Review({ u, onSign, onOpenDme, onRemove }: { u: Upload; onSign: () => void; onOpenDme: (district: string, file: string) => void; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const locked = u.status === 'signed'
  const working = u.status === 'reading' || u.status === 'extracting'
  const blocks = u.status === 'review' ? blockers(u) : []
  const unchecked = u.rows.filter((r) => r.check === 'not-found').length

  useEffect(() => {
    void pdfUrl(u.file).then(setUrl)
  }, [u.file])

  const setRow = (key: string, patch: Partial<Row>) => patchUpload(u.id, { rows: u.rows.map((r) => (r.key === key ? { ...r, ...patch, check: patch.description != null ? undefined : r.check } : r)) })
  const district = u.bridge?.district ?? ''

  return (
    <div className="intake-body">
      <section className="pdf-pane">
        {url ? <iframe key={page} title={u.name} src={`${url}#page=${page}&view=FitH`} /> : <p className="empty">Loading the PDF…</p>}
      </section>

      <section className={`review-pane${busyStep(u) ? ' busy' : ''}`} aria-busy={!!busyStep(u)}>
        <header className="review-head">
          <p className="muted small">{u.name}</p>
          {u.bridge ? (
            <>
              <h2>
                <code>{u.bdept}</code> {u.bridge.name}
              </h2>
              <p className="muted">
                {u.bridge.town} · {ownerLabel(u.bridge.owner)} owned · District {Number(u.bridge.district)} · condition {u.bridge.condition}
              </p>
            </>
          ) : (
            <h2>{u.bdept ? `${u.bdept} (not in the bridge inventory)` : 'Bridge not identified yet'}</h2>
          )}
        </header>

        {working && (
          <div className="working">
            <span className="spinner" aria-hidden />
            <div>
              <strong>{STATUS[u.status]}</strong>
              <p className="muted small">
                {u.status === 'reading'
                  ? 'Reading the text of each page.'
                  : u.method === 'vision'
                    ? `This PDF is a scan: Grok is reading ${Math.min(u.pages, 8)} page images. This can take a minute.`
                    : `Grok is reading ${u.pages} pages of text and listing each deficiency with its page.`}
              </p>
            </div>
          </div>
        )}

        {u.status === 'error' && (
          <div className="working bad">
            <div>
              <strong>Could not read this report</strong>
              <p className="small">{u.error}</p>
              <div className="err-actions">
                <button className="primary" onClick={() => void retryUpload(u.id)}>
                  Try again
                </button>
                <button className="ghost" onClick={onRemove}>
                  Remove
                </button>
              </div>
            </div>
          </div>
        )}

        {(u.status === 'review' || locked) && (
          <>
            <p className="extract-meta">
              Grok ({u.model}) read {u.pages} {u.method === 'vision' ? 'scanned page images' : 'pages of text'} in {u.seconds}s and found{' '}
              <strong>
                {u.rows.length} deficienc{u.rows.length === 1 ? 'y' : 'ies'}
              </strong>
              .{' '}
              {u.method === 'text' &&
                (unchecked ? (
                  <span className="warn-text">{unchecked} not found on the cited page: check those against the PDF.</span>
                ) : (
                  <span className="ok-text">Each one was found on the page it cites.</span>
                ))}
              {u.method === 'vision' && <span className="warn-text">Scanned pages can’t be searched: check each row against the PDF.</span>}
            </p>

            <dl className="report-fields">
              <label>
                <dt>Inspection date</dt>
                <dd>
                  <input type="date" value={u.date} disabled={locked} onChange={(e) => patchUpload(u.id, { date: e.target.value })} />
                </dd>
              </label>
              <label>
                <dt>Kind</dt>
                <dd>
                  <select value={u.kind} disabled={locked} onChange={(e) => patchUpload(u.id, { kind: e.target.value })}>
                    <option value="routine">Routine</option>
                    <option value="special">Special</option>
                  </select>
                </dd>
              </label>
              <label>
                <dt>Team leader</dt>
                <dd>
                  <input value={u.teamLeader} disabled={locked} onChange={(e) => patchUpload(u.id, { teamLeader: e.target.value })} />
                </dd>
              </label>
            </dl>

            <PhotoLine u={u} />
            <ol className="xrows">
              {u.rows.map((r, i) => (
                <RowCard
                  key={r.key}
                  n={i + 1}
                  r={r}
                  u={u}
                  locked={locked}
                  onPage={setPage}
                  onChange={(patch) => setRow(r.key, patch)}
                  onRemove={() => patchUpload(u.id, { rows: u.rows.filter((x) => x.key !== r.key) })}
                />
              ))}
            </ol>
            {!locked && (
              <button
                className="linkish add-row"
                onClick={() =>
                  patchUpload(u.id, {
                    rows: [
                      ...u.rows,
                      { key: `r${Date.now()}`, component: '', element: '', description: '', qty: null, unit: null, severity: 'Minor', urgency: 'Prioritize', code: '', page },
                    ],
                  })
                }
              >
                + Add a deficiency Grok missed
              </button>
            )}

            <footer className="sign-bar">
              {locked ? (
                <div className="signed">
                  <p>
                    <strong>Signed</strong> by {u.signedBy} on {u.signedAt ? formatDate(u.signedAt.slice(0, 10)) : ''}. Sent to the District{' '}
                    {Number(district)} Maintenance Engineer.
                  </p>
                  <p className={`split-note${u.split === 'running' ? ' running' : ''}`}>
                    {u.split === 'running' ? (
                      <>
                        <span className="spinner" aria-hidden /> Grok is splitting it into proposed work orders…
                      </>
                    ) : (
                      u.splitNote
                    )}
                  </p>
                  <button className="primary" onClick={() => onOpenDme(district, u.file)} disabled={u.split === 'running'}>
                    Open in the DME’s inbox →
                  </button>
                </div>
              ) : (
                <>
                  {blocks.length > 0 ? (
                    <p className="blocks">{blocks.join(' · ')}</p>
                  ) : (
                    <p className="muted small">
                      Signing approves this deficiency list as the report of record and sends it to the District {Number(district)} Maintenance
                      Engineer. Grok then proposes work orders.
                    </p>
                  )}
                  <button className="primary" onClick={onSign} disabled={blocks.length > 0}>
                    Sign and send to DME
                  </button>
                </>
              )}
            </footer>
          </>
        )}
      </section>
    </div>
  )
}

function PhotoLine({ u }: { u: Upload }) {
  if (u.method !== 'text') return null
  if (u.photoMatch === 'running')
    return (
      <p className="photo-line">
        <span className="spinner" aria-hidden /> Grok is matching the report’s photos to each deficiency…
      </p>
    )
  return (
    <p className="photo-line">
      {u.photoNote ?? 'Photos not matched yet.'}{' '}
      {u.photoMatch !== 'none' && (
        <button className="linkish" onClick={() => void attachPhotos(u.id)}>
          {u.photoMatch ? 'Match again' : 'Find photos'}
        </button>
      )}
    </p>
  )
}

function Thumb({ file, p, onClick }: { file: string; p: ReportPhoto; onClick: () => void }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void photoImage(file, p).then((url) => live && setSrc(url))
    return () => {
      live = false
    }
  }, [file, p])
  return (
    <button className="thumb" onClick={onClick} title={`Photo ${p.n}: ${p.caption} (p. ${p.page})`}>
      {src ? <img src={src} alt={`Photo ${p.n}: ${p.caption}`} /> : <span className="thumb-wait" />}
      <span className="thumb-n">Photo {p.n}</span>
    </button>
  )
}

/** One deficiency: read-only until the DBIE presses Edit. */
function RowCard({
  n,
  r,
  u,
  locked,
  onPage,
  onChange,
  onRemove,
}: {
  n: number
  r: Row
  u: Upload
  locked: boolean
  onPage: (page: number) => void
  onChange: (patch: Partial<Row>) => void
  onRemove: () => void
}) {
  const [editing, setEditing] = useState(!r.description)
  const photos = (r.photos ?? []).map((k) => u.photoList?.find((p) => p.n === k)).filter((p): p is ReportPhoto => !!p)
  const pageBtn = (
    <button className={`page-link check-${r.check ?? 'none'}`} onClick={() => onPage(r.page)} title="Show this page">
      {r.check === 'found' ? '✓ ' : r.check === 'not-found' ? '⚠ ' : ''}p. {r.page}
    </button>
  )

  if (!editing || locked)
    return (
      <li className={`xrow view d-${r.urgency}`}>
        <div className="xrow-top">
          <span className="xrow-n">{n}</span>
          <span className={`pill u-${r.urgency}`}>{r.urgency}</span>
          <span className="xrow-sev">{r.severity}</span>
          {r.code && <code className="xcode">{r.code}</code>}
          {pageBtn}
          {!locked && (
            <button className="xrow-edit" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
        </div>
        <p className="xrow-what">
          <b>
            {r.component} · {r.element}
          </b>
          {r.qty != null && (
            <span className="muted">
              {' '}
              · {r.qty}
              {r.unit ? ` ${r.unit}` : ''}
            </span>
          )}
        </p>
        <p className="xrow-desc">{r.description}</p>
        {photos.length > 0 && (
          <div className="thumbs">
            {photos.map((p) => (
              <Thumb key={p.n} file={u.file} p={p} onClick={() => onPage(p.page)} />
            ))}
          </div>
        )}
      </li>
    )

  return (
    <li className={`xrow editing d-${r.urgency}`}>
      <div className="xrow-top">
        <span className="xrow-n">{n}</span>
        <select value={r.urgency} onChange={(e) => onChange({ urgency: e.target.value as Urgency })} aria-label="Urgency">
          {URGENCIES.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select value={r.severity} onChange={(e) => onChange({ severity: e.target.value as Row['severity'] })} aria-label="Severity">
          {SEVERITIES.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        {r.code && <code className="xcode">{r.code}</code>}
        {pageBtn}
      </div>
      <div className="xrow-where">
        <input value={r.component} onChange={(e) => onChange({ component: e.target.value })} aria-label="Component" placeholder="Component" />
        <input value={r.element} onChange={(e) => onChange({ element: e.target.value })} aria-label="Element" placeholder="Element" />
        <input
          className="qty"
          value={r.qty == null ? '' : `${r.qty}${r.unit ? ` ${r.unit}` : ''}`}
          placeholder="qty"
          onChange={(e) => {
            const m = e.target.value.match(/^\s*(\d+(?:\.\d+)?)\s*([A-Za-z]*)/)
            onChange(m ? { qty: Number(m[1]), unit: m[2] ? m[2].toUpperCase() : r.unit } : { qty: null })
          }}
          aria-label="Quantity"
        />
      </div>
      <textarea value={r.description} rows={3} onChange={(e) => onChange({ description: e.target.value })} aria-label="Description" placeholder="Description" />
      <div className="xrow-actions">
        <button className="linkish danger" onClick={onRemove}>
          Not a deficiency: remove
        </button>
        <button className="ghost" onClick={() => setEditing(false)}>
          Done
        </button>
      </div>
    </li>
  )
}
