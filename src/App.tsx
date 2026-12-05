import { useEffect, useMemo, useState } from 'react'
import { AllFindings } from './components/AllFindings'
import { CrewScreen } from './components/CrewScreen'
import { IntakeScreen } from './components/IntakeScreen'
import { DmeDecision, TownDecision } from './components/DecisionPanel'
import { FindingDetail } from './components/FindingDetail'
import { Icon, type IconName } from './components/Icon'
import { Inbox } from './components/Inbox'
import { Splitter, useSplit } from './components/Splitter'
import { type ViewAs, type ViewChoice, ViewSwitcher, viewUrl } from './components/ViewSwitcher'
import { type ReportGroup, ReportList, ReportReview, WorkQueue } from './components/Reports'
import { approve, resetApprovals, useApprovals } from './lib/approvals'
import { isUploadedReport, restorePdfUrls, toFindings, useUploads } from './lib/intake'
import { useSplits } from './lib/splits'
import { type Finding, formatDate, isMunicipal, loadPunchList, type PunchListData } from './lib/punchlist'
import {
  dmeName,
  inScope,
  isOpen,
  isUrgent,
  plainWords,
  type Role,
  sectionsFor,
  suggest,
  TOWN_CHOICE_LABEL,
  townAdvice,
  townName,
} from './lib/roles'
import { buildPackage, dmeReport, groupReports, loadPrepared, type PackagesFile, pendingOf, type Review, runFor, verifyPackages } from './lib/packaging'
import { cachedRoute, loadRouting, type RoutingData } from './lib/routing'
import './roles.css'

// Two screens over the same findings: the MassDOT District Maintenance Engineer and the town that owns
// a bridge. The DME works report by report: each signed inspection report is a folder holding the work
// orders Grok proposes for it, with why it split them that way. Approving releases them to the district's
// work queue. The town screen still works finding by finding. "All findings" keeps the full filterable list.
// The site opens as the District Maintenance Engineer. The town screen opens from "Town bridges in this
// district", or directly with ?view=town&town=Conway (one link per town, as a town would get it).
// The starter's map and Grok chat (components/MapView, components/GrokPanel) are kept but not shown.

type Tab = 'inbox' | 'all' | 'orders' | 'towns'

const DISTRICTS: { value: string; label: string }[] = [
  { value: '06', label: 'District 6 · Greater Boston' },
  { value: '01', label: 'District 1 · Western MA' },
  { value: '04', label: 'District 4' },
  { value: 'all', label: 'All districts' },
]

function TownLead({ f }: { f: Finding }) {
  return (
    <section className="plain">
      <p className="plain-big">{plainWords(f)}</p>
      <p className="muted small">
        Inspector’s words: “{f.description}” ({f.qty} {f.unit}, {f.severity.toLowerCase()})
      </p>
      <p className="small">
        <strong>Deadline:</strong> {f.urgency} means “{f.urgency_rule.toLowerCase()}”. Reported {formatDate(f.report.date)}, due{' '}
        {formatDate(f.due)}.
      </p>
    </section>
  )
}

export default function App() {
  const [data, setData] = useState<PunchListData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [params] = useState(() => new URLSearchParams(window.location.search))
  const [role, setRole] = useState<Role>(params.get('view') === 'town' ? 'town' : 'dme')
  const [district, setDistrict] = useState('06')
  const [town, setTown] = useState(params.get('town') ?? 'Conway')
  /** The DME opened a town's list from the district screen, so offer the way back. */
  const [fromDistrict, setFromDistrict] = useState(false)
  /** Crew screen: ?view=crew&crew=D6-BRG1, or opened by the DME from the work queue. */
  const [crewView, setCrewView] = useState<string | null>(params.get('view') === 'crew' ? (params.get('crew') ?? 'D6-BRG1') : null)
  const [crewFromDme, setCrewFromDme] = useState(false)
  /** Bridge inspection screen: ?view=dbie. The DBIE uploads and signs reports for the DME. */
  const [dbieView, setDbieView] = useState(params.get('view') === 'dbie')
  const [tab, setTab] = useState<Tab>('inbox')
  /** Desktop: sidebar shrinks to icons. Small screens: sidebar is a drawer, closed by default. */
  const [navCollapsed, setNavCollapsed] = useState(() => window.innerWidth < 1200)
  const [drawerOpen, setDrawerOpen] = useState(false)
  /** The detail / review panel on the right; closing it gives the list the full width. */
  const [detailOpen, setDetailOpen] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** DME: the open report folder, and the proposed work order in focus. */
  const [reportFile, setReportFile] = useState<string | null>(null)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [routing, setRouting] = useState<RoutingData | null>(null)
  const [prepared, setPrepared] = useState<PackagesFile | null>(null)
  /** Bumped after a live Grok re-run so the report's packages are rebuilt. */
  const [runs, setRuns] = useState(0)
  const approvals = useApprovals()
  /** The DME's own splits, made on a report's review board: they replace Grok's split everywhere. */
  const splits = useSplits()
  /** Reports the DBIE uploaded in this browser; signed ones join the punch list. */
  const uploads = useUploads()

  useEffect(() => {
    loadPunchList()
      .then(setData)
      .catch((e: Error) => setError(e.message))
    loadRouting()
      .then(setRouting)
      .catch((e: Error) => setError(e.message))
    loadPrepared().then(setPrepared)
    restorePdfUrls()
  }, [])

  const asOf = data?.as_of ?? ''
  const all = useMemo(() => {
    const base = data?.findings ?? []
    const signed = Object.values(uploads).flatMap((u) => toFindings(u, base))
    // A re-signed report replaces the findings of the prepared one with the same id.
    const ids = new Set(signed.map((f) => f.id))
    return [...base.filter((f) => !ids.has(f.id)), ...signed]
  }, [data, uploads])
  const scope = useMemo(() => ({ role, value: role === 'dme' ? district : town }), [role, district, town])
  const scoped = useMemo(() => all.filter((f) => inScope(f, scope)), [all, scope])
  const sections = useMemo(() => sectionsFor(role, scoped, approvals, asOf), [role, scoped, approvals, asOf])

  // Towns with bridges in the data, most urgent open findings first.
  const towns = useMemo(() => {
    const m = new Map<string, { urgent: number; open: number }>()
    for (const f of all) {
      if (!isMunicipal(f.bridge.owner)) continue
      const t = m.get(f.bridge.town) ?? { urgent: 0, open: 0 }
      if (isOpen(f, approvals)) {
        t.open++
        if (isUrgent(f)) t.urgent++
      }
      m.set(f.bridge.town, t)
    }
    return [...m.entries()].sort((a, b) => b[1].urgent - a[1].urgent || b[1].open - a[1].open || a[0].localeCompare(b[0]))
  }, [all, approvals])

  // For the DME: town bridges in the same district, read-only, so both sides see one picture.
  const townsInDistrict = useMemo(() => {
    if (role !== 'dme') return []
    const m = new Map<string, { urgent: number; open: number; planned: number }>()
    for (const f of all) {
      if (!isMunicipal(f.bridge.owner) || (district !== 'all' && f.bridge.district !== district)) continue
      const t = m.get(f.bridge.town) ?? { urgent: 0, open: 0, planned: 0 }
      if (approvals[f.id]) t.planned++
      else if (isOpen(f, approvals)) {
        t.open++
        if (isUrgent(f)) t.urgent++
      }
      m.set(f.bridge.town, t)
    }
    return [...m.entries()].sort((a, b) => b[1].urgent - a[1].urgent || b[1].open - a[1].open)
  }, [all, approvals, role, district])

  // DME: one review per report: the report, the proposal (Grok's or the rules'), and its work orders.
  const reviews = useMemo<Review[]>(() => {
    if (!routing || role !== 'dme') return []
    void runs
    return groupReports(all)
      // Reports signed in the DBIE screen go to the DME whoever owns the bridge (the demo's real reports are town bridges).
      .filter((r) => dmeReport(r, district) || (isUploadedReport(r.file) && (district === 'all' || r.bridge.district === district)))
      .map((report) => {
        const proposed = runFor(routing, report, prepared)
        const own = splits[report.file]
        // Ignore a saved split that no longer covers the report's open deficiencies (e.g. data rebuilt).
        const mine = !!own && own.flatMap((p) => p.finding_ids).sort().join() === report.open.map((f) => f.id).sort().join()
        const plans = mine ? own : proposed.plans
        // A regrouped report is checked again, so "Checked by code" describes what will be approved.
        const run = mine ? { ...proposed, checks: verifyPackages(routing, report, plans), corrected: [] } : proposed
        // Archiving alone keeps Grok's split; moving a deficiency or a crew makes it the DME's.
        const edited = mine && plans.some((p) => p.edited)
        return { report, run, packages: plans.map((p, i) => buildPackage(routing, report, p, i)), edited }
      })
  }, [all, routing, prepared, role, district, runs, splits])

  const reportGroups = useMemo<ReportGroup[]>(() => {
    const waiting = reviews.filter((r) => pendingOf(r, approvals).length > 0)
    const urgentFirst = (a: Review, b: Review) =>
      Number(pendingOf(b, approvals).some((p) => p.urgent)) - Number(pendingOf(a, approvals).some((p) => p.urgent)) ||
      Math.min(...pendingOf(a, approvals).map((p) => Date.parse(p.due))) - Math.min(...pendingOf(b, approvals).map((p) => Date.parse(p.due)))
    return [
      {
        key: 'review',
        title: 'Needs your approval',
        hint: 'Signed reports with proposed work orders. Urgent first, then the longest past due.',
        tone: 'red',
        reviews: [...waiting].sort(urgentFirst),
      },
      {
        key: 'released',
        title: 'Released to the district',
        hint: 'Every proposed work order approved and in the work queue.',
        tone: 'green',
        reviews: reviews.filter((r) => r.packages.length > 0 && pendingOf(r, approvals).length === 0),
      },
      {
        key: 'clear',
        title: 'Nothing new to route',
        hint: 'Every deficiency in these reports already has a matching work order.',
        tone: 'gray',
        reviews: reviews.filter((r) => r.packages.length === 0),
        collapsed: true,
      },
    ]
  }, [reviews, approvals])

  const firstReport = reportGroups.find((g) => g.reviews.length)?.reviews[0] ?? null
  const review = reviews.find((r) => r.report.file === reportFile) ?? (tab === 'inbox' ? firstReport : null)
  const pendingPackages = reviews.flatMap((r) => pendingOf(r, approvals))
  const releasedCount = new Set(Object.values(approvals).filter((a) => a.releasedTo).map((a) => a.workOrderId)).size
  const reportsView = role === 'dme' && (tab === 'inbox' || tab === 'orders')

  // Hold on to the report shown by default, so editing it (which can reorder the list) doesn't swap it.
  const shownFile = review?.report.file ?? null
  useEffect(() => {
    if (tab === 'inbox' && !reportFile && shownFile) setReportFile(shownFile)
  }, [tab, reportFile, shownFile])

  // A new report starts at its top, e.g. after approving one moves on to the next.
  const reviewFile = review?.report.file
  useEffect(() => {
    if (!focusKey) document.querySelector('.detailpane')?.scrollTo({ top: 0 })
  }, [reviewFile, focusKey])

  function openReport(file: string, packageKey?: string) {
    setDetailOpen(true)
    setReportFile(file)
    setFocusKey(packageKey ?? null)
    if (packageKey) requestAnimationFrame(() => document.getElementById(`pkg-${packageKey}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const firstToDecide = sections.find((s) => s.key !== 'done' && s.findings.length)?.findings[0] ?? null
  const firstApproved = sections.find((s) => s.key === 'done')?.findings[0] ?? null
  const fallback = tab === 'inbox' ? firstToDecide : tab === 'orders' ? firstApproved : scoped[0]
  const selected = scoped.find((f) => f.id === selectedId) ?? fallback ?? null

  const count = (key: string) => sections.find((s) => s.key === key)?.findings.length ?? 0
  const stats =
    role === 'dme'
      ? [
          { key: 'review', label: 'Reports to review', value: reportGroups[0]?.reviews.length ?? 0, hot: false, note: 'signed, not yet routed' },
          { key: 'review', label: 'Proposed work orders', value: pendingPackages.length, hot: false, note: 'waiting for approval' },
          { key: 'review', label: 'Urgent', value: pendingPackages.filter((p) => p.urgent).length, hot: true, note: 'immediate or critical inside' },
          { key: 'done', label: 'Released', value: releasedCount, hot: false, note: 'in the district work queue' },
        ]
      : [
          { key: 'now', label: 'Needs action now', value: count('now'), hot: true, note: 'critical or immediate' },
          { key: 'late', label: 'Past due', value: count('late'), hot: true, note: 'deadline passed' },
          { key: 'plan', label: 'To plan', value: count('plan'), hot: false, note: 'not due yet' },
          { key: 'done', label: 'Plans shared', value: count('done'), hot: false, note: 'visible to MassDOT' },
        ]

  function quickApprove(f: Finding) {
    if (role === 'dme') {
      const s = suggest(f, asOf, cachedRoute(f.id))
      approve({ findingId: f.id, route: s.route, assignee: s.assignee, approvedBy: dmeName(f), basis: s.source })
    } else {
      const c = townAdvice(f).choice
      approve({ findingId: f.id, route: c, assignee: `${townName(f)}: ${TOWN_CHOICE_LABEL[c]}`, approvedBy: townName(f), basis: 'rules' })
    }
    setSelectedId(f.id)
  }

  function switchRole(next: Role, nextTown?: string) {
    setFromDistrict(next === 'town' && role === 'dme')
    setRole(next)
    if (nextTown) setTown(nextTown)
    setSelectedId(null)
    setTab('inbox')
    setDrawerOpen(false)
  }

  function go(next: Tab) {
    setTab(next)
    setSelectedId(null)
    setReportFile(null)
    setFocusKey(null)
    setDrawerOpen(false)
  }

  /** Summary numbers jump to their section; approved ones open the work order page. */
  function jump(key: string) {
    if (key === 'done') return go('orders')
    document.getElementById(`sec-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const openCount = sections.filter((s) => s.key !== 'done').reduce((n, s) => n + s.findings.length, 0)
  const ordersSections = sections.filter((s) => s.key === 'done')
  const nav: { tab: Tab; icon: IconName; label: string; count?: number }[] = [
    role === 'dme'
      ? { tab: 'inbox', icon: 'report', label: 'Inspection reports', count: reportGroups[0]?.reviews.length ?? 0 }
      : { tab: 'inbox', icon: 'inbox', label: 'Decide first', count: openCount },
    { tab: 'all', icon: 'list', label: 'All findings', count: scoped.length },
    { tab: 'orders', icon: 'orders', label: role === 'dme' ? 'Work queue' : 'Plans shared', count: role === 'dme' ? releasedCount : count('done') },
    ...(role === 'dme' ? [{ tab: 'towns' as Tab, icon: 'town' as IconName, label: 'Town bridges', count: townsInDistrict.length }] : []),
  ]
  const scopeLabel = role === 'dme' ? (DISTRICTS.find((d) => d.value === district)?.label ?? '') : `Town of ${town}`
  const orgMark = role === 'dme' ? (district === 'all' ? 'MA' : `D${Number(district)}`) : town.slice(0, 2).toUpperCase()
  const page: Record<Tab, { title: string; sub: string }> = {
    inbox:
      role === 'dme'
        ? {
            title: 'Inspection reports',
            sub: 'Each signed report is split into proposed work orders, with the reason for each split. Approve them to release them to the district work queue. Every work order carries its deficiency IDs, so the next inspection can confirm the fix.',
          }
        : {
            title: 'Decide first',
            sub: 'Each row is a deficiency from a signed inspection report, not a work order. Approving its plan creates one work order that carries the deficiency ID, so the next inspection can confirm the fix.',
          },
    all: { title: 'All findings', sub: `Every deficiency in approved inspection reports for ${scopeLabel}, open or not.` },
    orders: {
      title: role === 'dme' ? `${scopeLabel.split(' · ')[0]} work queue` : 'Plans shared',
      sub:
        role === 'dme'
          ? 'Approved work orders, as the crews and contractors see them. Each one carries its deficiency IDs.'
          : 'Plans you shared. MassDOT sees them next to the inspection findings.',
    },
    towns: { title: 'Town bridges', sub: 'Owned and approved by the towns. You see their status; open one to see its list.' },
  }
  const showDetail = tab !== 'towns'
  // The work queue is a table: full width until a work order is picked.
  const detailShown = showDetail && detailOpen && !(role === 'dme' && tab === 'orders' && !review)
  // List-pane width (% of the body), dragged with the divider. Report review gives the detail more room.
  const splitDefault = reportsView ? 30 : 57
  const [split, setSplit] = useSplit(reportsView ? 'review' : 'list', splitDefault)

  // "View as" menu on the profile block: DME, a town, or a crew / contractor lead.
  const currentView: ViewAs = dbieView ? { kind: 'dbie' } : crewView ? { kind: 'crew', crew: crewView } : role === 'dme' ? { kind: 'dme' } : { kind: 'town', town }
  const shownTowns = towns.slice(0, 6).some(([name]) => name === town) || role !== 'town' ? towns.slice(0, 6) : [...towns.slice(0, 5), ...towns.filter(([name]) => name === town)]
  const viewGroups: { title: string; choices: ViewChoice[] }[] = [
    {
      title: 'MassDOT',
      choices: [
        { view: { kind: 'dbie' }, avatar: 'DBIE', title: 'District Bridge Inspection Engineer', sub: 'Uploads and signs inspection reports' },
        { view: { kind: 'dme' }, avatar: 'DME', title: 'District Maintenance Engineer', sub: DISTRICTS.find((d) => d.value === district)?.label ?? '' },
      ],
    },
    {
      title: 'Town (bridge owner)',
      choices: shownTowns.map(([name, t]) => ({
        view: { kind: 'town', town: name },
        avatar: name.slice(0, 2).toUpperCase(),
        title: `Town of ${name}`,
        sub: `Highway Superintendent${t.urgent ? ` · ${t.urgent} urgent` : t.open ? ` · ${t.open} open` : ''}`,
      })),
    },
    {
      title: 'Crews and contractors',
      choices: (routing?.crews ?? []).map((c) => ({
        view: { kind: 'crew', crew: c.crew },
        avatar: c.crew.split('-').pop()?.slice(0, 3) ?? '',
        title: c.crew,
        sub: c.kind === 'on_call_contractor' ? 'On-call contractor lead' : `Crew lead · ${c.crew_size} people`,
      })),
    },
  ]

  function pickView(v: ViewAs) {
    viewUrl(v)
    setDbieView(v.kind === 'dbie')
    if (v.kind === 'dbie') {
      setCrewView(null)
      return
    }
    if (v.kind === 'crew') {
      setCrewFromDme(false)
      setCrewView(v.crew)
      return
    }
    setCrewView(null)
    switchRole(v.kind, v.kind === 'town' ? v.town : undefined)
    setFromDistrict(false)
  }

  const crewInfo = crewView ? routing?.crews.find((c) => c.crew === crewView) : undefined

  if (dbieView && data && routing)
    return (
      <IntakeScreen
        routing={routing}
        findings={data.findings}
        profile={
          <ViewSwitcher
            current={currentView}
            me={{ avatar: 'DBIE', title: 'Bridge Inspection Engineer', sub: 'MassDOT District Bridge Inspection' }}
            groups={viewGroups}
            onPick={pickView}
          />
        }
        onOpenDme={(d, file) => {
          viewUrl({ kind: 'dme' })
          setDbieView(false)
          setCrewView(null)
          switchRole('dme')
          setFromDistrict(false)
          if (d) setDistrict(d)
          setDetailOpen(true)
          setReportFile(file)
          setFocusKey(null)
        }}
      />
    )

  if (crewView && data && routing)
    return (
      <CrewScreen
        crew={crewView}
        onCrew={(c) => {
          setCrewView(c)
          viewUrl({ kind: 'crew', crew: c })
        }}
        profile={
          <ViewSwitcher
            current={currentView}
            me={{
              avatar: crewView.split('-').pop()?.slice(0, 3) ?? '',
              title: crewInfo?.kind === 'on_call_contractor' ? 'Contractor lead' : 'Crew lead',
              sub: crewInfo ? `${crewInfo.crew} · ${crewInfo.crew_size} people` : crewView,
            }}
            groups={viewGroups}
            onPick={pickView}
          />
        }
        approvals={approvals}
        findings={all}
        routing={routing}
        asOf={asOf}
        onBack={crewFromDme ? () => setCrewView(null) : undefined}
      />
    )

  return (
    <div className={`app${navCollapsed ? ' nav-collapsed' : ''}${drawerOpen ? ' drawer-open' : ''}`}>
      <aside className="sidenav" aria-label="Main navigation">
        <div className="org">
          <span className="org-mark" aria-hidden="true">
            {orgMark}
          </span>
          <div className="org-text">
            <small>{role === 'dme' ? 'MassDOT Highway Division' : 'Highway Department'}</small>
            {role === 'dme' ? (
              <select value={district} onChange={(e) => { setDistrict(e.target.value); setSelectedId(null) }} aria-label="District">
                {DISTRICTS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            ) : (
              <select value={town} onChange={(e) => { setTown(e.target.value); setSelectedId(null) }} aria-label="Town">
                {towns.map(([name, t]) => (
                  <option key={name} value={name}>
                    Town of {name}
                    {t.urgent ? ` · ${t.urgent} urgent` : t.open ? ` · ${t.open} open` : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {role === 'town' && fromDistrict && (
          <button className="nav-item back" onClick={() => switchRole('dme')} title={`Back to District ${Number(district) || ''}`}>
            <Icon name="back" />
            <span className="nav-label">Back to District {Number(district) || ''}</span>
          </button>
        )}

        <nav className="nav-group">
          <p className="nav-heading">Bridge findings</p>
          {nav.map((n) => (
            <button
              key={n.tab}
              className={`nav-item${tab === n.tab ? ' on' : ''}`}
              aria-current={tab === n.tab ? 'page' : undefined}
              onClick={() => go(n.tab)}
              title={n.label}
            >
              <Icon name={n.icon} />
              <span className="nav-label">{n.label}</span>
              {n.count != null && <span className="nav-count">{n.count}</span>}
            </button>
          ))}
        </nav>

        <div className="nav-foot">
          <ViewSwitcher
            current={currentView}
            me={{
              avatar: role === 'dme' ? 'DME' : 'HD',
              title: role === 'dme' ? 'District Maintenance Engineer' : 'Highway Superintendent',
              sub: data ? `Data as of ${formatDate(asOf)}` : 'Loading…',
            }}
            groups={viewGroups}
            onPick={pickView}
          />
          <details className="about">
            <summary>
              <Icon name="info" size={14} />
              <span className="nav-label">About this data</span>
            </summary>
            <p>
              SIMULATED inspection reports and work orders from the hackathon kit; bridge identity and condition from the real 2025
              NBI. Due dates assume Immediate {data?.due_days.Immediate ?? 7} days, ASAP {data?.due_days.ASAP ?? 30}, Prioritize{' '}
              {data?.due_days.Prioritize ?? 365}, Schedule {data?.due_days.Schedule ?? 730}. Approvals are saved in this browser.
            </p>
            {Object.keys(approvals).length > 0 && (
              <button className="linkish" onClick={resetApprovals}>
                Reset demo approvals
              </button>
            )}
          </details>
        </div>
      </aside>
      <div className="scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />

      <div className="main">
        <header className="topbar">
          <button
            className="icon-btn"
            onClick={() => (window.matchMedia('(max-width: 900px)').matches ? setDrawerOpen(true) : setNavCollapsed(!navCollapsed))}
            aria-label="Toggle navigation"
            title="Toggle navigation"
          >
            <Icon name="panel" />
          </button>
          <ol className="crumbs">
            <li>{scopeLabel}</li>
            <li aria-current="page">{page[tab].title}</li>
          </ol>
          {showDetail && (
            <button
              className={`icon-btn detail-toggle${detailOpen ? ' on' : ''}`}
              onClick={() => setDetailOpen(!detailOpen)}
              aria-label={detailOpen ? 'Close details' : 'Open details'}
              title={detailOpen ? 'Close details' : 'Open details'}
            >
              <Icon name="panelRight" />
            </button>
          )}
        </header>

        {error && <p className="error">{error}</p>}

        {data && (
          <div
            className={`body${detailShown ? (reportsView ? ' wide-detail split' : ' split') : ' single'}`}
            style={detailShown ? { gridTemplateColumns: `minmax(0, ${split}%) 0px minmax(0, 1fr)` } : undefined}
          >
            <section className="listpane">
              <div className="inbox-scroll">
                <div className="pagehead">
                  <h1>{page[tab].title}</h1>
                  <p>{page[tab].sub}</p>
                  {tab === 'inbox' && (
                    <div className="summary">
                      {stats.map((s) => (
                        <button key={s.label} className={s.hot && s.value ? 'hot' : ''} onClick={() => jump(s.key)}>
                          <span className="s-label">{s.label}</span>
                          <span className="s-value">{s.value}</span>
                          <span className="s-note">{s.note}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {tab === 'inbox' && role === 'dme' && (
                  <ReportList
                    groups={reportGroups}
                    asOf={asOf}
                    approvals={approvals}
                    selected={review?.report.file ?? null}
                    focusKey={focusKey}
                    onSelect={openReport}
                  />
                )}
                {tab === 'orders' && role === 'dme' && (
                  <WorkQueue
                    approvals={approvals}
                    reviews={reviews}
                    asOf={asOf}
                    selected={review?.report.file ?? null}
                    onSelect={openReport}
                    onOpenCrew={(c) => {
                      setCrewFromDme(true)
                      setCrewView(c)
                    }}
                  />
                )}
                {tab === 'inbox' && role === 'town' && (
                  <Inbox
                    role={role}
                    sections={sections.filter((s) => s.key !== 'done')}
                    asOf={asOf}
                    approvals={approvals}
                    selectedId={selected?.id ?? null}
                    onSelect={(f) => { setSelectedId(f.id); setDetailOpen(true) }}
                    onQuickApprove={quickApprove}
                  />
                )}
                {tab === 'orders' && role === 'town' && (
                  <Inbox
                    role={role}
                    sections={ordersSections}
                    asOf={asOf}
                    approvals={approvals}
                    selectedId={selected?.id ?? null}
                    onSelect={(f) => { setSelectedId(f.id); setDetailOpen(true) }}
                    onQuickApprove={quickApprove}
                  />
                )}
                {tab === 'all' && (
                  <AllFindings findings={scoped} asOf={asOf} selectedId={selected?.id ?? null} onSelect={(f) => { setSelectedId(f.id); setDetailOpen(true) }} />
                )}
                {tab === 'towns' && (
                  <ul className="towns">
                    <li className="towns-head" aria-hidden="true">
                      <span>Town</span>
                      <span>Urgent</span>
                      <span>Open</span>
                      <span>Planned</span>
                    </li>
                    {townsInDistrict.map(([name, t]) => (
                      <li key={name}>
                        <button onClick={() => switchRole('town', name)}>
                          <strong>{name}</strong>
                          <span className={t.urgent ? 'late' : 'muted'}>{t.urgent}</span>
                          <span className="muted">{t.open}</span>
                          <span className={t.planned ? 'ok' : 'muted'}>{t.planned}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            {detailShown && <Splitter value={split} onChange={setSplit} />}
            {detailShown && (
              <aside className="detailpane">
                <button className="icon-btn detail-close" onClick={() => setDetailOpen(false)} aria-label="Close details" title="Close details">
                  ×
                </button>
                {reportsView ? (
                  review && routing ? (
                    <ReportReview
                      key={review.report.file}
                      review={review}
                      routing={routing}
                      asOf={asOf}
                      approvals={approvals}
                      focusKey={focusKey}
                      approver={`MassDOT District ${Number(review.report.bridge.district)} Maintenance Engineer`}
                      queue={`District ${Number(review.report.bridge.district)} work queue`}
                      onRerun={() => setRuns((n) => n + 1)}
                      // Released: move to the work queue, where the same report now shows each work order's progress.
                      onReleased={() => {
                        setReportFile(review.report.file)
                        setFocusKey(null)
                        setTab('orders')
                        requestAnimationFrame(() => document.querySelector('.detailpane')?.scrollTo({ top: 0 }))
                      }}
                      onOpenCrew={(c) => {
                        setCrewFromDme(true)
                        setCrewView(c)
                      }}
                    />
                  ) : (
                    <p className="empty">{tab === 'orders' ? 'Select a work order to see its report.' : 'No reports to review.'}</p>
                  )
                ) : selected ? (
                  role === 'dme' ? (
                    <FindingDetail key={selected.id} f={selected} asOf={asOf}>
                      <DmeDecision key={selected.id} f={selected} asOf={asOf} approval={approvals[selected.id]} onApproved={() => setSelectedId(selected.id)} />
                    </FindingDetail>
                  ) : (
                    <FindingDetail key={selected.id} f={selected} asOf={asOf} lead={<TownLead f={selected} />}>
                      <TownDecision key={selected.id} f={selected} approval={approvals[selected.id]} onApproved={() => setSelectedId(selected.id)} />
                    </FindingDetail>
                  )
                ) : (
                  <p className="empty">Nothing to decide here.</p>
                )}
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
