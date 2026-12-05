// What the crew records on a released work order: started, each deficiency fixed, a note and photos.
//
// This is the closure evidence today's work orders lack: the DME sees which deficiency IDs the crew
// says are fixed, with an after photo, and the next inspection confirms it. Kept in this browser's
// localStorage for the demo, like approvals; photos are shrunk to 800 px JPEG before saving.

import { useSyncExternalStore } from 'react'

export type FieldStatus = 'todo' | 'started' | 'done'

export interface FieldRecord {
  status: FieldStatus
  startedAt?: string
  doneAt?: string
  /** Deficiency id → fixed on site. */
  fixed: Record<string, boolean>
  note: string
  /** Small JPEG data URLs. */
  photos: string[]
}

export const EMPTY: FieldRecord = { status: 'todo', fixed: {}, note: '', photos: [] }

const KEY = 'dejadue:fieldwork:v1'
const listeners = new Set<() => void>()

function read(): Record<string, FieldRecord> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

let snapshot = read()

function write(next: Record<string, FieldRecord>) {
  snapshot = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage full (photos): keep it in memory for this visit.
  }
  listeners.forEach((l) => l())
}

export function useFieldwork(): Record<string, FieldRecord> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => snapshot,
  )
}

export function updateField(workOrderId: string, change: Partial<FieldRecord>) {
  write({ ...snapshot, [workOrderId]: { ...EMPTY, ...snapshot[workOrderId], ...change } })
}

export function resetFieldwork() {
  write({})
}

export const FIELD_LABEL: Record<FieldStatus, string> = { todo: 'Not started', started: 'In progress', done: 'Done, waiting for DME check' }

/** Shrink a photo so a few fit in localStorage. */
export function shrinkPhoto(file: File, max = 800): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(url)
      resolve(canvas.toDataURL('image/jpeg', 0.7))
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read that photo'))
    }
    img.src = url
  })
}
