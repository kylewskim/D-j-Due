import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeWebStream } from 'node:stream/web'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const XAI_BASE = 'https://api.x.ai/v1'

/**
 * Forwards /api/grok/* to the xAI API and adds the API key on the server side,
 * so the key never reaches the browser. Works with `npm run dev` and `npm run preview`.
 */
function grokProxy(apiKey: string | undefined): Plugin {
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const fail = (status: number, message: string) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: message }))
    }

    if (!apiKey) return fail(500, 'XAI_API_KEY is not set. Add it to .env.local and restart the dev server.')

    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD'

      const upstream = await fetch(XAI_BASE + (req.url ?? ''), {
        method: req.method,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: hasBody ? Buffer.concat(chunks) : undefined,
      })

      res.statusCode = upstream.status
      res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/json')
      res.setHeader('Cache-Control', 'no-cache')
      if (!upstream.body) return res.end()
      Readable.fromWeb(upstream.body as unknown as NodeWebStream).pipe(res)
    } catch (e) {
      fail(502, `Could not reach the xAI API: ${(e as Error).message}`)
    }
  }

  return {
    name: 'grok-proxy',
    configureServer: (server) => void server.middlewares.use('/api/grok', handler),
    configurePreviewServer: (server) => void server.middlewares.use('/api/grok', handler),
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // Third argument '' loads variables without the VITE_ prefix (server side only).
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), grokProxy(env.XAI_API_KEY)],
    // maplibre-gl ships its worker as an ES module.
    worker: { format: 'es' },
  }
})
