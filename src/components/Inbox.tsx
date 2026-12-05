import { useState } from 'react'
import { type Approval } from '../lib/approvals'
import { type Finding, formatSpan, overdueDays, ownerLabel } from '../lib/punchlist'
import { plainWords, ROUTE_LABEL, type Role, type Section, suggest, TOWN_CHOICE_LABEL, townAdvice } from '../lib/roles'
import { cachedRoute } from '../lib/routing'

interface Props {
  role: Role
  sections: Section[]
  asOf: string
  approvals: Record<string, Approval>
  selectedId: string | null
  onSelect: (f: Finding) => void
  onQuickApprove: (f: Finding) => void
}

const PREVIEW = 5

function Due({ f, asOf }: { f: Finding; asOf: string }) {
  const days = overdueDays(f, asOf)
  return days > 0 ? (
    <span className="due late">{formatSpan(days)} past due</span>
  ) : (
    <span className="due">Due in {formatSpan(days)}</span>
  )
}

function Card(props: Omit<Props, 'sections'> & { f: Finding }) {
  const { f, role, asOf, approvals, selectedId, onSelect, onQuickApprove } = props
  const approval = approvals[f.id]
  const grok = role === 'dme' ? cachedRoute(f.id) : null
  // The plan in words: who would get the work order if this is approved.
  const plan =
    role === 'dme' ? (
      (() => {
        const s = suggest(f, asOf, grok)
        return (
          <span className="plan-line">
            Plan{s.source === 'grok' ? ' (Grok)' : ''}: work order → <b>{s.assignee}</b>
            {s.route !== 'district_crew' && ` (${ROUTE_LABEL[s.route].toLowerCase()})`}
          </span>
        )
      })()
    ) : (
      <span className="plan-line">
        Suggested: <b>{TOWN_CHOICE_LABEL[townAdvice(f).choice]}</b>
      </span>
    )

  return (
    <li className={f.id === selectedId ? 'icard active' : 'icard'}>
      <button className="icard-main" onClick={() => onSelect(f)}>
        <span className={`pill u-${f.urgency}`}>{f.urgency}</span>
        <span className="what">
          <span className="desc">
            {f.closed_then_recurred.length > 0 && <span className="deja back">Closed, came back</span>}
            {f.seen_before.length > 0 && <span className="deja">Déjà due</span>}
            {role === 'town' ? plainWords(f) : f.description}
          </span>
          <small>
            {f.bridge.bdept} · {role === 'dme' ? `${f.bridge.town} · ${ownerLabel(f.bridge.owner)}` : f.bridge.name} ·{' '}
            {f.qty} {f.unit}
            {f.bridge.lowest_rating != null && ` · rated ${f.bridge.lowest_rating}`}
          </small>
        </span>
        <span className="status">
          {approval ? <span className="due ok">{approval.workOrderId}</span> : <Due f={f} asOf={asOf} />}
          <small>{approval ? `Work order for ${approval.assignee}` : plan}</small>
        </span>
      </button>
      {!approval && (
        <button className="quick" onClick={() => onQuickApprove(f)} title="Approve the suggested plan and create a work order">
          Approve
        </button>
      )}
    </li>
  )
}

export function Inbox(props: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  return (
    <div className="inbox">
      {props.sections.map((s) => {
        const shown = s.collapsed && !expanded[s.key] ? s.findings.slice(0, PREVIEW) : s.findings
        return (
          <section key={s.key} id={`sec-${s.key}`} className={`isection t-${s.tone}`}>
            <header>
              <h2>
                {s.title} <span className="n">{s.findings.length}</span>
              </h2>
              <p>{s.hint}</p>
            </header>
            {s.findings.length === 0 ? (
              <p className="none">{s.key === 'done' ? 'Nothing approved yet.' : 'Nothing here. 👍'}</p>
            ) : (
              <ol>
                {shown.map((f) => (
                  <Card key={f.id} {...props} f={f} />
                ))}
              </ol>
            )}
            {shown.length < s.findings.length && (
              <button className="more" onClick={() => setExpanded({ ...expanded, [s.key]: true })}>
                Show all {s.findings.length}
              </button>
            )}
          </section>
        )
      })}
    </div>
  )
}
