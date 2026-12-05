import {
  ACTION_LABEL,
  actionState,
  type Finding,
  formatSpan,
  overdueDays,
  ownerLabel,
  unhandled,
} from '../lib/punchlist'

interface Props {
  findings: Finding[]
  asOf: string
  selectedId: string | null
  onSelect: (f: Finding) => void
}

export function DueStatus({ f, asOf }: { f: Finding; asOf: string }) {
  const days = overdueDays(f, asOf)
  if (!unhandled(f)) return <span className="due muted">Due {f.due.slice(0, 7)}</span>
  if (days > 0) return <span className="due late">{formatSpan(days)} past due</span>
  return <span className="due">Due in {formatSpan(days)}</span>
}

export function PunchList({ findings, asOf, selectedId, onSelect }: Props) {
  if (!findings.length) return <p className="empty">No findings match these filters.</p>
  return (
    <ol className="punchlist">
      {findings.map((f) => {
        const action = actionState(f)
        return (
          <li key={f.id}>
            <button className={f.id === selectedId ? 'row active' : 'row'} onClick={() => onSelect(f)}>
              <span className={`pill u-${f.urgency}`}>{f.urgency}</span>
              <span className="what">
                <span className="desc">
                  {f.seen_before.length > 0 && <span className="deja">Déjà due</span>}
                  {f.description}
                </span>
                <small>
                  {f.bridge.bdept} · {f.bridge.town} · {ownerLabel(f.bridge.owner)} · {f.component.toLowerCase()} ·{' '}
                  {f.qty} {f.unit}
                </small>
              </span>
              <span className="status">
                <DueStatus f={f} asOf={asOf} />
                <small className={`action a-${action}`}>{ACTION_LABEL[action]}</small>
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}
