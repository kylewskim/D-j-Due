// The DBIE's list of reports: everything uploaded here, plus the reports already signed into the punch
// list, each with how far it has got: read by Grok, signed, released by the DME as work orders, fixed in
// the field. This is the follow-through the inspector never sees today.

import { useMemo, useState } from 'react'
import { useApprovals } from '../lib/approvals'
import { useFieldwork } from '../lib/fieldwork'
import { toFindings, type Upload } from '../lib/intake'
import { groupReports, type Report } from '../lib/packaging'
import { type Finding, formatDate, reportUrl } from '../lib/punchlist'

type Stage = 'reading' | 'failed' | 'review' | 'dme' | 'partly' | 'field' | 'fixed' | 'onrecord'

/** Each stage: its label, who acts next, and how many of the four steps (read, signed, released, fixed) are done. */
const STAGE: Record<Stage, { label: string; next: string; done: number }> = {
  reading: { label: 'Grok is reading', next: 'Grok', done: 0 },
  failed: { label: 'Could not read', next: 'You: try again', done: 0 },
  review: { label: 'Needs your review', next: 'You: check and sign', done: 1 },
  dme: { label: 'Waiting for the DME', next: 'DME: approve work orders', done: 2 },
  partly: { label: 'Partly released', next: 'DME: release the rest', done: 2 },
  field: { label: 'With the crews', next: 'Crews: fix on site', done: 3 },
  fixed: { label: 'Fixed', next: 'Next inspection confirms', done: 4 },
  onrecord: { label: 'Already had work orders', next: '—', done: 3 },
}
const STEPS = ['Read', 'Signed', 'Released', 'Fixed']

/** Status sort: what needs you first, then the furthest behind. */
const STAGE_ORDER: Stage[] = ['failed', 'review', 'reading', 'dme', 'partly', 'field', 'fixed', 'onrecord']

const FILTERS: { key: 'all' | 'mine' | 'open' | 'done'; label: string; stages?: Stage[] }[] = [
  { key: 'all', label: 'All' },
  { key: 'mine', label: 'Needs you', stages: ['review', 'failed'] },
  { key: 'open', label: 'Waiting on others', stages: ['reading', 'dme', 'partly', 'field'] },
  { key: 'done', label: 'Fixed', stages: ['fixed'] },
]

type SortKey = 'last' | 'report' | 'status'

interface Action {
  at: string
  text: string
  /** False when only the day is known (reports signed before this app). */
  precise: boolean
}

interface Row {
  key: string
  bdept: string
  name: string
  town: string
  district: string
  date: string
  kind: string
  upload?: Upload
  file: string | null
  total: number
  open: number
  deja: number
  released: number
  fixed: number
  wos: number
  stage: Stage
  last: Action
}

const latest = (xs: (Action | null | undefined)[]) =>
  xs.filter((x): x is Action => !!x?.at).reduce<Action | null>((a, b) => (!a || b.at > a.at ? b : a), null)

function when(a: Action, now: number) {
  if (!a.precise) return formatDate(a.at.slice(0, 10))
  const d = new Date(a.at)
  const mins = Math.round((now - d.getTime()) / 60_000)
  const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 24 * 60 ? `${Math.round(mins / 60)} h ago` : ''
  const stamp = d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return ago ? `${stamp} · ${ago}` : stamp
}

export function IntakeReports({
  uploads,
  findings,
  onOpenUpload,
  onUpload,
}: {
  uploads: Upload[]
  /** Findings already on record (the prepared punch list). */
  findings: Finding[]
  onOpenUpload: (id: string) => void
  onUpload: () => void
}) {
  const approvals = useApprovals()
  const field = useFieldwork()
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('all')
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'last', desc: true })
  const [now] = useState(() => Date.now())

  const rows = useMemo<Row[]>(() => {
    const progress = (r: Report) => {
      const released = r.open.filter((f) => approvals[f.id])
      const wos = [...new Set(released.map((f) => approvals[f.id].workOrderId))]
      const fixed = released.filter((f) => {
        const rec = field[approvals[f.id].workOrderId]
        return rec?.fixed[f.id] || rec?.status === 'done'
      }).length
      const stage: Stage =
        r.open.length === 0
          ? 'onrecord'
          : released.length === 0
            ? 'dme'
            : released.length < r.open.length
              ? 'partly'
              : fixed < r.open.length
                ? 'field'
                : 'fixed'
      // The latest thing anyone did on this report's work orders.
      const releasedAt = released.map((f) => approvals[f.id].approvedAt).sort().pop()
      const last = latest([
        releasedAt ? { at: releasedAt, text: `DME released ${wos.length} work order${wos.length === 1 ? '' : 's'}`, precise: true } : null,
        ...wos.flatMap((wo) => [
          field[wo]?.startedAt ? { at: field[wo].startedAt!, text: `Crew started ${wo}`, precise: true } : null,
          field[wo]?.doneAt ? { at: field[wo].doneAt!, text: `Crew finished ${wo}`, precise: true } : null,
        ]),
      ])
      return {
        total: r.findings.length,
        open: r.open.length,
        deja: r.open.filter((f) => f.seen_before.length > 0).length,
        released: released.length,
        fixed,
        wos: wos.length,
        stage,
        last,
      }
    }

    const fromUploads: Row[] = uploads.map((u) => {
      const base = {
        key: u.id,
        bdept: u.bdept || '—',
        name: u.bridge?.name ?? u.name,
        town: u.bridge?.town ?? '',
        district: u.bridge?.district ?? '',
        date: u.date || u.uploadedAt.slice(0, 10),
        kind: u.kind,
        upload: u,
        file: null,
      }
      const uploaded: Action = { at: u.uploadedAt, text: 'You uploaded it', precise: true }
      if (u.status !== 'signed') {
        const stage: Stage = u.status === 'error' ? 'failed' : u.status === 'review' ? 'review' : 'reading'
        const text = stage === 'review' ? `Grok listed ${u.rows.length} deficiencies` : stage === 'failed' ? 'Reading failed' : 'You uploaded it'
        return { ...base, total: u.rows.length, open: u.rows.length, deja: 0, released: 0, fixed: 0, wos: 0, stage, last: { ...uploaded, text } }
      }
      const signed: Action = { at: u.signedAt ?? u.uploadedAt, text: 'You signed and sent it to the DME', precise: true }
      const report = groupReports(toFindings(u, findings))[0]
      if (!report) return { ...base, total: 0, open: 0, deja: 0, released: 0, fixed: 0, wos: 0, stage: 'dme' as Stage, last: signed }
      const p = progress(report)
      return { ...base, ...p, last: latest([signed, p.last])! }
    })

    const uploadedFiles = new Set(uploads.map((u) => u.file))
    const earlier: Row[] = groupReports(findings)
      .filter((r) => !uploadedFiles.has(r.file))
      .map((r) => {
        const p = progress(r)
        return {
          key: r.file,
          bdept: r.bridge.bdept,
          name: r.bridge.name,
          town: r.bridge.town,
          district: r.bridge.district,
          date: r.date,
          kind: r.kind,
          file: r.file,
          ...p,
          last: p.last ?? { at: r.date, text: 'Signed', precise: false },
        }
      })

    return [...fromUploads, ...earlier]
  }, [uploads, findings, approvals, field])

  const sorted = useMemo(() => {
    const cmp: Record<SortKey, (a: Row, b: Row) => number> = {
      last: (a, b) => a.last.at.localeCompare(b.last.at),
      report: (a, b) => a.bdept.localeCompare(b.bdept),
      status: (a, b) => STAGE_ORDER.indexOf(b.stage) - STAGE_ORDER.indexOf(a.stage),
    }
    const dir = sort.desc ? -1 : 1
    return [...rows].sort((a, b) => dir * cmp[sort.key](a, b) || b.last.at.localeCompare(a.last.at))
  }, [rows, sort])

  const inFilter = (k: (typeof FILTERS)[number]['key'], r: Row) => {
    const stages = FILTERS.find((f) => f.key === k)?.stages
    return !stages || stages.includes(r.stage)
  }
  const shown = sorted.filter((r) => inFilter(filter, r))

  // A plain function, not a component, so the header buttons keep their focus across re-sorts.
  const th = (k: SortKey, label: string, className?: string) => (
    <th className={className} aria-sort={sort.key === k ? (sort.desc ? 'descending' : 'ascending') : undefined}>
      <button
        className={`th-sort${sort.key === k ? ' on' : ''}`}
        // Status sorts "needs you" first on the first click; time, newest first; report, A to Z.
        onClick={() => setSort((s) => (s.key === k ? { key: k, desc: !s.desc } : { key: k, desc: k !== 'report' }))}
      >
        {label}
        <span aria-hidden>{sort.key === k ? (sort.desc ? '↓' : '↑') : '↕'}</span>
      </button>
    </th>
  )

  return (
    <div className="intake-reports">
      <div className="pagehead reports-head">
        <div>
          <h1>Inspection reports</h1>
          <p>Every report you signed, and how far its deficiencies have got: released by the DME as work orders, then fixed in the field.</p>
        </div>
        <button className="primary" onClick={onUpload}>
          Upload a report
        </button>
      </div>

      <div className="report-filters" role="tablist">
        {FILTERS.map((f) => (
          <button key={f.key} role="tab" aria-selected={filter === f.key} className={filter === f.key ? 'on' : ''} onClick={() => setFilter(f.key)}>
            {f.label} <span className="n">{rows.filter((r) => inFilter(f.key, r)).length}</span>
          </button>
        ))}
      </div>

      <table className="report-table">
        <thead>
          <tr>
            {th('report', 'Report')}
            {th('status', 'Status', 'status-col')}
            <th>Progress</th>
            {th('last', 'Last action', 'last-col')}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => {
            const href = r.file ? reportUrl({ report: { file: r.file } } as Finding) : null
            const st = STAGE[r.stage]
            return (
              <tr key={r.key} className={r.upload ? 'clickable' : ''} onClick={r.upload ? () => onOpenUpload(r.upload!.id) : undefined}>
                <td>
                  <strong>
                    <code>{r.bdept}</code> {r.name}
                  </strong>
                  <small>
                    {r.town}
                    {r.district && ` · District ${Number(r.district)}`} · {r.kind} · inspected {formatDate(r.date)}
                    {r.upload ? ' · uploaded here' : ''}
                    {href && (
                      <>
                        {' · '}
                        <a href={href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                          PDF
                        </a>
                      </>
                    )}
                  </small>
                </td>
                <td className="status-col">
                  <span className={`stage stage-${r.stage}`}>{st.label}</span>
                  <span className={`steps steps-${r.stage}`} title={STEPS.map((s, i) => `${i < st.done ? '✓' : '○'} ${s}`).join('\n')} aria-hidden>
                    {STEPS.map((s, i) => (
                      <i key={s} className={i < st.done ? 'done' : i === st.done ? 'now' : ''} />
                    ))}
                  </span>
                  <small className="next">Next: {st.next}</small>
                </td>
                <td className="progress-cell">
                  {r.stage === 'reading' || r.stage === 'failed' ? (
                    <small className="muted">{r.stage === 'failed' ? r.upload?.error?.slice(0, 90) : '…'}</small>
                  ) : r.stage === 'review' ? (
                    <small className="muted">{r.total} deficiencies found · check and sign</small>
                  ) : r.open === 0 ? (
                    <small className="muted">All {r.total} deficiencies already have a work order</small>
                  ) : (
                    <>
                      <div className="pbar" aria-hidden>
                        <span className="pbar-fixed" style={{ width: `${(100 * r.fixed) / r.open}%` }} />
                        <span className="pbar-released" style={{ width: `${(100 * (r.released - r.fixed)) / r.open}%` }} />
                      </div>
                      <small>
                        {r.released} of {r.open} released{r.wos ? ` as ${r.wos} work order${r.wos > 1 ? 's' : ''}` : ''} · {r.fixed} fixed
                        {r.deja > 0 && <span className="deja-n"> · {r.deja} déjà due</span>}
                      </small>
                    </>
                  )}
                </td>
                <td className="last-col">
                  <span className="last-text">{r.last.text}</span>
                  <small>{when(r.last, now)}</small>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {shown.length === 0 && <p className="none pad">No reports here.</p>}
    </div>
  )
}
