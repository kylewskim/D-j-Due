import { useState } from 'react'
import { approve, type Approval, undoApproval } from '../lib/approvals'
import { type Finding, formatDate } from '../lib/punchlist'
import {
  dmeName,
  ROUTE_LABEL,
  smallBridge,
  suggest,
  TOWN_CHOICE_LABEL,
  type TownChoice,
  townAdvice,
  townName,
} from '../lib/roles'
import { cachedRoute, type RouteKind, type RouteRun } from '../lib/routing'
import { RoutePanel } from './RoutePanel'


function Approved({ a, f }: { a: Approval; f: Finding }) {
  return (
    <div className="approved">
      <p className="wo">
        Work order <strong>{a.workOrderId}</strong> created
      </p>
      <dl className="facts">
        <div>
          <dt>Assigned to</dt>
          <dd>{a.assignee}</dd>
        </div>
        <div>
          <dt>Plan</dt>
          <dd>{a.route in ROUTE_LABEL ? ROUTE_LABEL[a.route as RouteKind] : TOWN_CHOICE_LABEL[a.route as TownChoice]}</dd>
        </div>
        <div>
          <dt>Fixes finding</dt>
          <dd>
            <code>{f.id}</code>
          </dd>
        </div>
        <div>
          <dt>Approved by</dt>
          <dd>
            {a.approvedBy} · {formatDate(a.approvedAt.slice(0, 10))}
            {a.basis === 'grok' ? ' · from Grok’s recommendation' : a.basis === 'rules' ? ' · from the rules' : ' · own choice'}
          </dd>
        </div>
      </dl>
      <p className="muted small">
        The work order carries the finding ID, so closing it closes this finding, and both MassDOT and the owner see it.
      </p>
      <button className="ghost" onClick={() => undoApproval(f.id)}>
        Undo approval
      </button>
    </div>
  )
}

/** DME: Grok's recommendation (or the rules), then approve or change it. */
export function DmeDecision({ f, asOf, approval, onApproved }: { f: Finding; asOf: string; approval?: Approval; onApproved?: () => void }) {
  const [grok, setGrok] = useState<RouteRun | null>(() => cachedRoute(f.id))
  const s = suggest(f, asOf, grok)
  const [route, setRoute] = useState<RouteKind | null>(null)
  const chosen = route ?? s.route

  return (
    <>
      <RoutePanel f={f} onRun={setGrok} />
      <section className="decision">
        <h3>Your decision</h3>
        {approval ? (
          <Approved a={approval} f={f} />
        ) : (
          <>
            <p className="suggest">
              <span className={`route-pill r-${s.route}`}>{ROUTE_LABEL[s.route]}</span> <strong>{s.assignee}</strong>{' '}
              <span className="muted">· suggested by {s.source === 'grok' ? 'Grok' : 'the rules'}</span>
            </p>
            {s.source === 'rules' && (
              <ul className="why">
                {s.why.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            <div className="approve-row">
              <select value={chosen} onChange={(e) => setRoute(e.target.value as RouteKind)} aria-label="Route">
                {(Object.keys(ROUTE_LABEL) as RouteKind[]).map((k) => (
                  <option key={k} value={k}>
                    {ROUTE_LABEL[k]}
                  </option>
                ))}
              </select>
              <button
                className="primary"
                onClick={() => {
                  approve({
                    findingId: f.id,
                    route: chosen,
                    assignee: chosen === s.route ? s.assignee : ROUTE_LABEL[chosen],
                    approvedBy: dmeName(f),
                    basis: chosen === s.route ? s.source : 'manual',
                  })
                  onApproved?.()
                }}
              >
                Approve and create work order
              </button>
            </div>
          </>
        )}
      </section>
    </>
  )
}

/** Town: what it means in plain words, the options a town has, and funding. */
export function TownDecision({ f, approval, onApproved }: { f: Finding; approval?: Approval; onApproved?: () => void }) {
  const advice = townAdvice(f)
  const [choice, setChoice] = useState<TownChoice>(advice.choice)
  const sb = smallBridge(f)

  return (
    <section className="decision">
      <h3>What to do</h3>
      <p>{advice.text}</p>
      {f.route === 'contract' && <p className={sb.eligible ? 'funding yes' : 'funding'}>{sb.text}</p>}
      <p className="muted small">
        Questions or funding help: {dmeName(f)} (District {Number(f.bridge.district)}).
      </p>
      {approval ? (
        <Approved a={approval} f={f} />
      ) : (
        <>
          <fieldset className="choices">
            <legend>Our plan</legend>
            {(Object.keys(TOWN_CHOICE_LABEL) as TownChoice[]).map((k) => (
              <label key={k}>
                <input type="radio" name={`choice-${f.id}`} checked={choice === k} onChange={() => setChoice(k)} />
                {TOWN_CHOICE_LABEL[k]}
                {k === advice.choice && <span className="muted"> · suggested</span>}
              </label>
            ))}
          </fieldset>
          <button
            className="primary"
            onClick={() => {
              approve({
                findingId: f.id,
                route: choice,
                assignee: `${townName(f)}: ${TOWN_CHOICE_LABEL[choice]}`,
                approvedBy: townName(f),
                basis: choice === advice.choice ? 'rules' : 'manual',
              })
              onApproved?.()
            }}
          >
            Approve plan and share with MassDOT
          </button>
        </>
      )}
    </section>
  )
}
