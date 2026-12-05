import { useRef, useState } from 'react'
import { type AgentStep } from '../lib/grok'
import { type Finding, formatDate } from '../lib/punchlist'
import { cachedRoute, recommendRoute, type RouteKind, type RouteRun } from '../lib/routing'

const ROUTE_LABEL: Record<RouteKind, string> = {
  district_crew: 'District crew',
  on_call_contractor: 'On-call contractor',
  advertised_contract: 'Advertised contract',
  municipality: 'Town / city (owner)',
}

const money = (n: number) => `$${n >= 10_000 ? `${Math.round(n / 1000).toLocaleString()}k` : Math.round(n).toLocaleString()}`

/** One line per tool call, so the engineer can see what the agent looked at. */
function stepLine({ call, result }: AgentStep): string {
  const a = call.args
  const r = (result ?? {}) as Record<string, unknown>
  if (r.error) return `${call.name}: ${String(r.error)}`
  switch (call.name) {
    case 'get_bridge':
      return `Checked bridge ${String(a.bdept)}: maintained by ${String(r.maintainer)}`
    case 'get_rules':
      return 'Read handbook and crew calendar rules'
    case 'list_crews':
      return `Listed crews for district ${String(a.district)}: ${(result as { crew: string }[]).map((c) => c.crew).join(', ')}`
    case 'typical_hours':
      return `Typical hours for “${String(a.work_type)}”: ${String(r.median_est_hours)} h (${String(r.work_orders)} past work orders)`
    case 'check_schedule':
      return `Schedule ${String(a.crew)}: ${String(r.start)} → ${String(r.finish)}${r.meets_due ? ', meets due date' : `, ${String(r.days_late_at_finish)} days past due`}${(r.notes as string[]).length ? ` (${(r.notes as string[]).join('; ')})` : ''}`
    case 'find_bid_prices':
      return `Bid prices for “${String(a.query)}”: ${Array.isArray(result) ? `${result.length} items` : 'none'}`
    default:
      return call.name
  }
}

export function RoutePanel({ f, onRun }: { f: Finding; onRun?: (run: RouteRun) => void }) {
  const [run, setRun] = useState<RouteRun | null>(() => cachedRoute(f.id))
  const [steps, setSteps] = useState<AgentStep[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  async function start() {
    abort.current?.abort()
    abort.current = new AbortController()
    setBusy(true)
    setError(null)
    setSteps([])
    try {
      const result = await recommendRoute(f, (s) => setSteps((prev) => [...prev, s]), abort.current.signal)
      setRun(result)
      onRun?.(result)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const rec = run?.recommendation
  const shownSteps = busy ? steps : (run?.steps ?? [])

  return (
    <section className="route">
      <h3>Who fixes it</h3>
      {!busy && !rec && (
        <p className="muted">
          Grok checks the crew calendar, winter rule, past work orders and MassDOT bid prices, then recommends a route.
          You approve.
        </p>
      )}

      {rec && !busy && (
        <div className="rec">
          <div className="rec-head">
            <span className={`route-pill r-${rec.route}`}>{ROUTE_LABEL[rec.route]}</span>
            <strong>{rec.assignee}</strong>
            <span className={`conf c-${rec.confidence}`}>{rec.confidence} confidence</span>
          </div>
          <p className="headline">{rec.headline}</p>
          <dl className="facts">
            <div>
              <dt>Work</dt>
              <dd>{rec.work_type}</dd>
            </div>
            {(rec.start_date || rec.finish_date) && (
              <div>
                <dt>When</dt>
                <dd>
                  {rec.start_date ? formatDate(rec.start_date) : '?'} → {rec.finish_date ? formatDate(rec.finish_date) : '?'}{' '}
                  <span className={rec.meets_due ? 'ok' : 'late'}>{rec.meets_due ? 'meets due date' : 'misses due date'}</span>
                </dd>
              </div>
            )}
            {rec.est_hours != null && (
              <div>
                <dt>Hours</dt>
                <dd>{rec.est_hours} crew hours</dd>
              </div>
            )}
            {rec.cost_low_usd != null && (
              <div>
                <dt>Cost</dt>
                <dd>
                  {money(rec.cost_low_usd)}
                  {rec.cost_high_usd != null && rec.cost_high_usd !== rec.cost_low_usd && ` – ${money(rec.cost_high_usd)}`}
                  {rec.cost_basis && <small>{rec.cost_basis}</small>}
                </dd>
              </div>
            )}
          </dl>
          {rec.interim_action && (
            <p className="interim">
              <strong>Until then:</strong> {rec.interim_action}
            </p>
          )}
          <h4>Why</h4>
          <ul className="reasons">
            {rec.reasons.map((r, i) => (
              <li key={i}>
                {r.text} <cite className={r.source === 'judgment' ? 'judgment' : ''}>{r.source}</cite>
              </li>
            ))}
          </ul>
          {rec.alternatives.length > 0 && (
            <>
              <h4>Not chosen</h4>
              <ul className="reasons">
                {rec.alternatives.map((a, i) => (
                  <li key={i}>
                    <strong>{a.option}:</strong> {a.why_not}
                  </li>
                ))}
              </ul>
            </>
          )}
          {run?.checks?.length ? (
            <>
              <h4>Checked by code</h4>
              <ul className="checks">
                {run.corrected?.length ? (
                  <li className="fixed">
                    ↻ First answer failed {run.corrected.length} check{run.corrected.length > 1 ? 's' : ''} ({run.corrected.join('; ')}); sent back to Grok to fix
                  </li>
                ) : null}
                {run.checks.map((c, i) => (
                  <li key={i} className={c.ok ? 'ok' : 'bad'}>
                    {c.ok ? '✓' : '✗'} {c.text}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="decide">
            <strong>For the District Maintenance Engineer:</strong> {rec.dme_decision}
          </p>
        </div>
      )}

      {shownSteps.length > 0 && (
        <details className="steps" open={busy}>
          <summary>
            {busy ? `Grok is working… ${shownSteps.length} checks so far` : `${shownSteps.length} checks by ${run?.model} in ${run?.seconds}s`}
          </summary>
          <ol>
            {shownSteps.map((s, i) => (
              <li key={i}>{stepLine(s)}</li>
            ))}
          </ol>
        </details>
      )}
      {busy && shownSteps.length === 0 && <p className="muted">Grok is reading the finding…</p>}
      {error && <p className="error inline">{error}</p>}

      <div className="route-actions">
        <button className="primary" onClick={start} disabled={busy}>
          {busy ? 'Routing…' : rec ? 'Ask Grok again' : 'Recommend a route with Grok'}
        </button>
        {busy && (
          <button onClick={() => abort.current?.abort()} className="ghost">
            Stop
          </button>
        )}
      </div>
    </section>
  )
}
