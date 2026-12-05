// Vercel serverless function: the deployed twin of the grokProxy plugin in vite.config.ts.
// The browser calls /api/grok/<path>; vercel.json rewrites that to /api/grok?path=<path>,
// and this forwards it to the xAI API with the key attached, so the key never reaches the browser.

const XAI_BASE = 'https://api.x.ai/v1'

// Only the endpoints the app uses, so the deployed proxy can't be used for anything else.
const ALLOWED = new Set(['responses', 'chat/completions'])

function fail(status: number, message: string): Response {
  return Response.json({ error: message }, { status })
}

export async function POST(request: Request): Promise<Response> {
  const apiKey = process.env.XAI_API_KEY
  if (!apiKey) return fail(500, 'XAI_API_KEY is not set. Add it in the Vercel project settings and redeploy.')

  const url = new URL(request.url)
  const path = (url.searchParams.get('path') ?? '').replace(/^\/+/, '')
  if (!ALLOWED.has(path)) return fail(404, `Not proxied: /${path}`)

  // Browsers send Origin on POST; refuse calls made from other sites.
  const origin = request.headers.get('origin')
  if (origin && new URL(origin).host !== url.host) return fail(403, 'Cross-origin calls are not allowed.')

  try {
    const upstream = await fetch(`${XAI_BASE}/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: await request.text(),
    })
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-cache' },
    })
  } catch (e) {
    return fail(502, `Could not reach the xAI API: ${(e as Error).message}`)
  }
}
