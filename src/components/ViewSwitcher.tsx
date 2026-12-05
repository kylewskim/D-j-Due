// "View as" menu on the profile block at the bottom of the sidebar. For the demo: one click switches
// between the people who use Déjà Due, the District Bridge Inspection Engineer, the District Maintenance Engineer, a town's highway
// superintendent and a crew or contractor lead, so you can show a work order going from one to the next.

import { useEffect, useRef, useState } from 'react'
import '../viewswitch.css'

export type ViewAs = { kind: 'dbie' } | { kind: 'dme' } | { kind: 'town'; town: string } | { kind: 'crew'; crew: string }

export interface ViewChoice {
  view: ViewAs
  avatar: string
  title: string
  sub: string
}

const same = (a: ViewAs, b: ViewAs) =>
  a.kind === b.kind && (a.kind !== 'town' || a.town === (b as { town: string }).town) && (a.kind !== 'crew' || a.crew === (b as { crew: string }).crew)

/** Keep the address bar in step, so a refresh or a shared link opens the same view. */
export function viewUrl(v: ViewAs) {
  const url = new URL(window.location.href)
  url.search = v.kind === 'dme' ? '' : v.kind === 'dbie' ? '?view=dbie' : v.kind === 'town' ? `?view=town&town=${encodeURIComponent(v.town)}` : `?view=crew&crew=${encodeURIComponent(v.crew)}`
  window.history.replaceState(null, '', url)
}

export function ViewSwitcher({
  current,
  me,
  groups,
  onPick,
}: {
  current: ViewAs
  /** What the profile block shows for the current view. */
  me: { avatar: string; title: string; sub: string }
  groups: { title: string; choices: ViewChoice[] }[]
  onPick: (v: ViewAs) => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  function toggle() {
    const r = btn.current?.getBoundingClientRect()
    // The sidebar clips its overflow, so the menu is placed in the viewport, just above the button.
    if (r) setPos({ left: Math.max(8, r.left), bottom: window.innerHeight - r.top + 6 })
    setOpen((o) => !o)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (setOpen(false), btn.current?.focus())
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <>
      <button ref={btn} className={`me me-switch${open ? ' open' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open} title="Switch user view">
        <span className="avatar" aria-hidden="true">
          {me.avatar}
        </span>
        <span className="nav-label">
          <strong>{me.title}</strong>
          <small>{me.sub}</small>
        </span>
        <svg className="me-chevron nav-label" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="m7 15 5 5 5-5M7 9l5-5 5 5" />
        </svg>
      </button>
      {open && pos && (
        <div ref={menu} className="view-menu" role="menu" aria-label="View as" style={{ left: pos.left, bottom: pos.bottom }}>
          <p className="view-menu-head">View as</p>
          {groups.map((g) => (
            <div key={g.title} className="view-group" role="group" aria-label={g.title}>
              <p className="view-group-title">{g.title}</p>
              {g.choices.map((c) => {
                const on = same(c.view, current)
                return (
                  <button
                    key={c.title + c.sub}
                    role="menuitemradio"
                    aria-checked={on}
                    className={`view-item${on ? ' on' : ''}`}
                    onClick={() => {
                      setOpen(false)
                      if (!on) onPick(c.view)
                    }}
                  >
                    <span className="avatar" aria-hidden="true">
                      {c.avatar}
                    </span>
                    <span className="view-text">
                      <strong>{c.title}</strong>
                      <small>{c.sub}</small>
                    </span>
                    {on && (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                        <path d="m5 12 5 5 9-10" />
                      </svg>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
