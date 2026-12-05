// Draggable divider between the list pane and the detail pane. The list width is a percentage of the
// body, snapped to a few stops so the layout lands somewhere tidy. Double-click resets it; arrow keys
// step between stops. The width is remembered per view in localStorage.

import { useCallback, useRef, useState } from 'react'
import '../splitter.css'

/** Where the divider sticks, as % of the body taken by the list pane. */
const SPLIT_STOPS = [25, 33, 40, 50, 60, 67]
const SNAP = 3 // % within which the divider jumps to a stop
const MIN_LIST_PX = 280
const MIN_DETAIL_PX = 380

const key = (view: string) => `dejadue:split:${view}`

/** List-pane width for a view: the saved one, or the view's default. */
export function useSplit(view: string, fallback: number): [number, (pct: number | null) => void] {
  const [saved, setSaved] = useState<Record<string, number>>(() => {
    const out: Record<string, number> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith('dejadue:split:')) out[k.slice(14)] = Number(localStorage.getItem(k))
    }
    return out
  })
  const set = useCallback(
    (pct: number | null) => {
      setSaved((s) => {
        const next = { ...s }
        if (pct == null) {
          delete next[view]
          localStorage.removeItem(key(view))
        } else {
          next[view] = pct
          localStorage.setItem(key(view), String(pct))
        }
        return next
      })
    },
    [view],
  )
  return [saved[view] ?? fallback, set]
}

function snap(pct: number, width: number): number {
  const min = (MIN_LIST_PX / width) * 100
  const max = 100 - (MIN_DETAIL_PX / width) * 100
  const clamped = Math.min(Math.max(pct, min), max)
  const near = SPLIT_STOPS.filter((s) => s >= min && s <= max).find((s) => Math.abs(s - clamped) <= SNAP)
  return Math.round((near ?? clamped) * 10) / 10
}

export function Splitter({ value, onChange }: { value: number; onChange: (pct: number | null) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)

  const body = () => ref.current?.parentElement?.getBoundingClientRect()

  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return
    e.preventDefault()
    ref.current?.setPointerCapture(e.pointerId)
    setDragging(true)
    document.documentElement.classList.add('resizing')
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!dragging) return
    const r = body()
    if (!r) return
    onChange(snap(((e.clientX - r.left) / r.width) * 100, r.width))
  }

  function end(e: React.PointerEvent) {
    if (!dragging) return
    ref.current?.releasePointerCapture(e.pointerId)
    setDragging(false)
    document.documentElement.classList.remove('resizing')
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const r = body()
    if (!r) return
    const stops = SPLIT_STOPS.map((s) => snap(s, r.width))
    if (e.key === 'ArrowLeft') onChange([...stops].reverse().find((s) => s < value - 0.5) ?? stops[0])
    else if (e.key === 'ArrowRight') onChange(stops.find((s) => s > value + 0.5) ?? stops[stops.length - 1])
    else if (e.key === 'Home' || e.key === 'Enter') onChange(null)
    else return
    e.preventDefault()
  }

  return (
    <div
      ref={ref}
      className={`splitter${dragging ? ' dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panes"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onChange(null)}
      onKeyDown={onKeyDown}
    >
    </div>
  )
}
