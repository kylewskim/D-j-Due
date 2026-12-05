import { type ReactNode } from 'react'
import {
  ACTION_LABEL,
  actionState,
  daysBetween,
  type Finding,
  formatDate,
  formatSpan,
  overdueDays,
  ownerLabel,
  reportUrl,
  unhandled,
  findingRef,
} from '../lib/punchlist'
import { RoutePanel } from './RoutePanel'

interface Event {
  date: string
  label: string
  detail?: string
  kind: 'seen' | 'report' | 'due' | 'wo' | 'today'
  href?: string
}

function timeline(f: Finding, asOf: string): Event[] {
  const events: Event[] = [
    ...f.seen_before.map((s, i) => ({
      date: s.date,
      kind: 'seen' as const,
      label: i === 0 ? 'First written up' : 'Written up again',
      detail: `${s.qty} ${s.unit} · ${s.severity} · ${s.urgency}`,
      href: `/reports/${encodeURIComponent(s.report)}#page=1`,
    })),
    {
      date: f.report.date,
      kind: 'report',
      label: f.seen_before.length ? 'Written up again (latest report)' : 'Written up (latest report)',
      detail: `${f.qty} ${f.unit} · ${f.severity} · ${f.urgency}`,
      href: reportUrl(f),
    },
    { date: f.due, kind: 'due', label: 'Due', detail: `${f.urgency}: “${f.urgency_rule}” → ${f.due_days} days` },
    ...f.work_orders.map((w) => ({
      date: w.opened,
      kind: 'wo' as const,
      label: `Work order ${w.id} opened`,
      detail: `${w.work_type} · ${w.crew} · ${w.status}${w.closed ? ` ${w.closed}` : ''}`,
    })),
  ]
  const days = overdueDays(f, asOf)
  events.push({
    date: asOf,
    kind: 'today',
    label: 'Today',
    detail: unhandled(f)
      ? days > 0
        ? `${formatSpan(days)} past due · no matching work order`
        : `due in ${formatSpan(days)} · no matching work order yet`
      : 'a possible matching work order (same bridge and work type)',
  })
  return events.sort((a, b) => a.date.localeCompare(b.date))
}

export function FindingDetail({
  f,
  asOf,
  lead,
  children,
}: {
  f: Finding
  asOf: string
  /** Shown right under the heading (the town screen puts the plain-language summary here). */
  lead?: ReactNode
  /** The role's decision panel. Without one, the Grok routing panel is shown. */
  children?: ReactNode
}) {
  const b = f.bridge
  const action = actionState(f)
  const first = f.seen_before[0]
  const ageDays = daysBetween(f.first_seen, asOf)

  return (
    <article className="detail">
      <header>
        <div className="tags">
          <span className={`pill u-${f.urgency}`}>{f.urgency}</span>
          <span className="pill sev">{f.severity}</span>
          {f.seen_before.length > 0 && <span className="deja">Déjà due</span>}
        </div>
        <h2>{f.description}</h2>
        <p className="muted">
          {f.component} / {f.element} · {f.qty} {f.unit} · <code>{findingRef(f)}</code>
        </p>
      </header>

      {lead}

      {f.closed_then_recurred.length > 0 && (
        <section className="callout back">
          Work order {f.closed_then_recurred.map((w) => w.id).join(', ')} ({f.closed_then_recurred[0].work_type}) was closed on{' '}
          {formatDate(f.closed_then_recurred[0].closed ?? f.closed_then_recurred[0].opened)}, yet the next inspection found this again.
        </section>
      )}

      {first && (
        <section className="callout">
          Written up {f.seen_before.length + 1} times since {formatDate(first.date)} ({formatSpan(ageDays)} ago).{' '}
          {first.qty === f.qty && first.urgency === f.urgency
            ? 'Same quantity and urgency as the first time.'
            : `Then ${first.qty} ${first.unit}, ${first.urgency}; now ${f.qty} ${f.unit}, ${f.urgency}.`}
        </section>
      )}

      {children ?? <RoutePanel f={f} />}

      <section>
        <h3>Timeline</h3>
        <ol className="timeline">
          {timeline(f, asOf).map((e, i) => (
            <li key={i} className={`t-${e.kind}`}>
              <time>{formatDate(e.date)}</time>
              <span>
                {e.href ? (
                  <a href={e.href} target="_blank" rel="noreferrer">
                    {e.label}
                  </a>
                ) : (
                  <strong>{e.label}</strong>
                )}
                {e.detail && <small>{e.detail}</small>}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3>Matching work orders</h3>
        <p className={`action a-${action}`}>{ACTION_LABEL[action]}</p>
        {f.route === 'crew' ? (
          <p className="muted">
            A district crew can do this: <strong>{f.crew_work_type}</strong>.{' '}
            {f.work_orders.length
              ? 'Work orders carry no deficiency ID, so this match is by bridge and work type only.'
              : `No “${f.crew_work_type}” work order on ${b.bdept} since the report.`}
          </p>
        ) : (
          <p className="muted">
            Structural or scour work. The crew calendar lists this as “contract required”, and no matching contract work order
            exists in the work order system.
          </p>
        )}
      </section>

      <section>
        <h3>Bridge</h3>
        <dl className="facts">
          <div>
            <dt>Bridge</dt>
            <dd>{b.name}</dd>
          </div>
          <div>
            <dt>BDEPT / BIN</dt>
            <dd>
              {b.bdept} / {b.bin}
            </dd>
          </div>
          <div>
            <dt>Town · District</dt>
            <dd>
              {b.town} · D{Number(b.district)}
            </dd>
          </div>
          <div>
            <dt>Owner</dt>
            <dd>{ownerLabel(b.owner)}</dd>
          </div>
          <div>
            <dt>Condition (NBI)</dt>
            <dd>
              {b.condition}
              {b.lowest_rating != null && ` · lowest rating ${b.lowest_rating}`}
            </dd>
          </div>
          {b.daily_traffic != null && (
            <div>
              <dt>Daily traffic</dt>
              <dd>{b.daily_traffic.toLocaleString()}</dd>
            </div>
          )}
        </dl>
      </section>

      <section>
        <h3>Source</h3>
        <p>
          <a href={reportUrl(f)} target="_blank" rel="noreferrer">
            {f.report.file}
          </a>
          <br />
          <span className="muted">
            Deficiency #{f.n}, page {f.report.page} · {f.report.kind} inspection · {f.report.team_leader} ·{' '}
            {f.report.unit}
          </span>
        </p>
      </section>
    </article>
  )
}
