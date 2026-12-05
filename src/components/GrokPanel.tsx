import { useEffect, useRef, useState, type FormEvent } from 'react'
import { config } from '../config'
import { chatStream, type ChatMessage } from '../lib/grok'
import type { PointFeature } from '../lib/geo'

const SYSTEM = `You are an analyst helping public infrastructure staff in Massachusetts.
Answer only from the record you are given. If the record does not contain what is needed, say so plainly.
Be brief: a few short sentences, no preamble.`

const DEFAULT_QUESTION = 'Summarize this record and say how urgent it looks, with the reason.'

export function GrokPanel({ selected }: { selected: PointFeature | null }) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  // Clear the previous answer when another point is picked.
  useEffect(() => {
    abort.current?.abort()
    setAnswer('')
    setError(null)
    setBusy(false)
  }, [selected])

  if (!selected) return <section className="grok muted">Select a point to ask Grok about it.</section>

  const ask = async (e: FormEvent) => {
    e.preventDefault()
    const { _id, ...record } = selected.properties
    const [longitude, latitude] = selected.geometry.coordinates
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `Record:\n${JSON.stringify({ ...record, latitude, longitude }, null, 2)}\n\nQuestion: ${question.trim() || DEFAULT_QUESTION}`,
      },
    ]

    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setAnswer('')
    setError(null)
    setBusy(true)
    try {
      for await (const piece of chatStream(messages, { signal: controller.signal })) {
        setAnswer((prev) => prev + piece)
      }
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      if (abort.current === controller) setBusy(false)
    }
  }

  return (
    <section className="grok">
      <form onSubmit={ask}>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={`Ask about ${String(selected.properties[config.nameField] ?? 'this point')}`}
        />
        <button type="submit" disabled={busy}>
          {busy ? 'Asking' : 'Ask Grok'}
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {answer && <p className="answer">{answer}</p>}
    </section>
  )
}
