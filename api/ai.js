// Server-side AI proxy — Google Gemini.
//
// The Gemini API key lives ONLY on the server, in an env var (GEMINI_API_KEY) —
// it is never shipped in the client bundle, stored in the browser, or sent in
// outbound browser requests. The client posts { provider, path, body } to this
// endpoint; we look up a FIXED internal Gemini endpoint (the client can never
// supply an arbitrary upstream URL), inject the key as a header, forward the
// request, and stream the response back. Demo mode never touches this endpoint.
//
// This is a standard Node serverless function (Vercel `api/` convention). The
// same handler is mounted into the Vite dev server (see vite.config.js) so
// `npm run dev` proxies locally too, reading the key from `.env`.
//
// Deploy: set GEMINI_API_KEY in the host's environment.

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta'

// Fixed, allow-listed operation per logical path. The model goes in the URL, so
// the client can never point the proxy at an arbitrary host or endpoint.
const UPSTREAM = {
  gemini: {
    envKey: 'GEMINI_API_KEY',
    ops: {
      chat: 'generateContent',
      chatStream: 'streamGenerateContent',
      embeddings: 'batchEmbedContents',
    },
  },
}

// Only these models may pass through, so the proxy can't be abused as an
// open-ended gateway to the account's API credits.
const ALLOWED_MODELS = new Set(['gemini-3.6-flash', 'gemini-embedding-001'])

// ---------------------------------------------------------------------------
// Per-visitor rate limit — so nobody can drain the Gemini credits.
//
// Sliding window per visitor (client IP). Card generation and chat share one
// budget; embeddings (used to index PDFs) get their own, larger budget because
// one PDF needs several small embedding batches.
//
// The counters live in this server instance's memory: no extra service and no
// extra keys. On a serverless host each warm instance keeps its own counters,
// so the limit is best-effort rather than exact — it still stops a single
// visitor (or a script) from hammering the endpoint.
// ---------------------------------------------------------------------------
const HOUR_MS = 60 * 60 * 1000
export const RATE_LIMITS = {
  generate: { max: 20, windowMs: HOUR_MS }, // chat + card generation
  embeddings: { max: 60, windowMs: HOUR_MS }, // PDF indexing batches
}
const MAX_TRACKED_VISITORS = 10000 // memory guard

const hits = new Map() // `${bucket}:${visitor}` -> timestamps (ms, oldest first)

function bucketFor(path) {
  return path === 'embeddings' ? 'embeddings' : 'generate'
}

// Visitor identity: the client IP. Behind a proxy/CDN (e.g. Vercel) the first
// x-forwarded-for entry is the real client.
function visitorId(req) {
  const fwd = req.headers?.['x-forwarded-for']
  const first = (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim()
  return first || req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown'
}

function recent(key, windowMs, now) {
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs)
  if (list.length) hits.set(key, list)
  else hits.delete(key)
  return list
}

// Read-only view of a visitor's budget (no request is counted).
function peekLimit(bucket, visitor, now = Date.now()) {
  const { max, windowMs } = RATE_LIMITS[bucket]
  const list = recent(`${bucket}:${visitor}`, windowMs, now)
  const remaining = Math.max(0, max - list.length)
  const resetAt = list.length ? list[0] + windowMs : now
  return { max, remaining, resetAt }
}

// Count one request. Returns { ok, max, remaining, resetAt }.
function takeLimit(bucket, visitor, now = Date.now()) {
  const { max, windowMs } = RATE_LIMITS[bucket]
  const key = `${bucket}:${visitor}`
  const list = recent(key, windowMs, now)
  if (list.length >= max) return { ok: false, max, remaining: 0, resetAt: list[0] + windowMs }

  if (!hits.has(key) && hits.size >= MAX_TRACKED_VISITORS) {
    // Drop expired entries first; if still full, drop the oldest visitor.
    for (const k of hits.keys()) recent(k, RATE_LIMITS[k.split(':')[0]]?.windowMs || HOUR_MS, now)
    if (hits.size >= MAX_TRACKED_VISITORS) hits.delete(hits.keys().next().value)
  }
  list.push(now)
  hits.set(key, list)
  return { ok: true, max, remaining: max - list.length, resetAt: list[0] + windowMs }
}

function setLimitHeaders(res, limit) {
  res.setHeader('X-RateLimit-Limit', String(limit.max))
  res.setHeader('X-RateLimit-Remaining', String(limit.remaining))
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(limit.resetAt / 1000)))
}

// Test hook: clear all counters.
export function resetRateLimits() {
  hits.clear()
}

function hasKey(provider) {
  const cfg = UPSTREAM[provider]
  return !!(cfg && process.env[cfg.envKey])
}

// Read a JSON body whether the platform pre-parsed it (Vercel) or handed us a
// raw stream (Vite dev middleware / Node).
async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body
  if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {}
  let raw = ''
  for await (const chunk of req) raw += chunk
  return raw ? JSON.parse(raw) : {}
}

// Build the fixed upstream Gemini URL for a validated model + operation. `stream`
// selects the SSE variant for chat.
function geminiUrl(cfg, path, model, stream) {
  const op = stream && path === 'chat' ? cfg.ops.chatStream : cfg.ops[path]
  const url = `${GEMINI_BASE}/models/${encodeURIComponent(model)}:${op}`
  return stream && path === 'chat' ? `${url}?alt=sse` : url
}

export default async function handler(req, res) {
  // Status probe: whether Gemini is configured, plus this visitor's remaining
  // generation budget. Reveals no secret material — only whether a key is
  // present — so the UI can pick Gemini or fall back to preview mode.
  if (req.method === 'GET') {
    const limit = peekLimit('generate', visitorId(req))
    return res.status(200).json({ providers: { gemini: hasKey('gemini') }, limit })
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  let payload
  try {
    payload = await readJson(req)
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body.' })
  }

  const { provider, path, body } = payload || {}
  const cfg = UPSTREAM[provider]
  if (!cfg) return res.status(400).json({ error: `Unknown provider "${provider}".` })
  if (!cfg.ops[path]) return res.status(400).json({ error: `Unsupported path "${path}" for ${provider}.` })
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Missing request body.' })
  if (!body.model || !ALLOWED_MODELS.has(body.model)) {
    return res.status(400).json({ error: `Model "${body.model}" is not allowed through this proxy.` })
  }

  const key = process.env[cfg.envKey]
  if (!key) {
    return res.status(501).json({
      error: `Gemini is not configured on this server. Set ${cfg.envKey} to enable it, or use Demo mode.`,
    })
  }

  // Rate limit — counted only for valid requests that would reach Gemini.
  const limit = takeLimit(bucketFor(path), visitorId(req))
  setLimitHeaders(res, limit)
  if (!limit.ok) {
    const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))
    res.setHeader('Retry-After', String(retryAfter))
    return res.status(429).json({
      error: `Free AI limit reached (${limit.max} requests per hour). Try again in about ${Math.ceil(retryAfter / 60)} min.`,
      code: 'RATE_LIMITED',
      bucket: bucketFor(path),
      retryAfter,
    })
  }

  // Gemini takes the model in the URL and never accepts `model`/`stream` in the
  // request body — strip them and forward only the real provider payload.
  const { model, stream, ...forward } = body
  const url = geminiUrl(cfg, path, model, stream)
  const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': key }

  // Streaming path: the client asked for token-by-token output (stream: true).
  // Gemini's :streamGenerateContent?alt=sse emits Server-Sent Events — forward
  // them straight through to the browser.
  if (stream && path === 'chat') {
    // Cancel the upstream request if the browser disconnects mid-stream.
    const ac = new AbortController()
    let finished = false
    res.on('close', () => {
      if (!finished) ac.abort()
    })

    let upstream
    try {
      upstream = await fetch(url, { method: 'POST', headers, body: JSON.stringify(forward), signal: ac.signal })
    } catch (e) {
      finished = true
      return res.status(502).json({ error: `Upstream request failed: ${e?.message || e}` })
    }

    // A pre-stream failure (bad key, quota, …) comes back as JSON, not SSE —
    // pass it through so the client can surface a real error.
    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text().catch(() => '')
      finished = true
      res.status(upstream.status || 502)
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
      return res.send(text || JSON.stringify({ error: 'Upstream error.' }))
    }

    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    if (typeof res.flushHeaders === 'function') res.flushHeaders()

    const reader = upstream.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        res.write(Buffer.from(value))
      }
    } catch {
      // Client disconnect or upstream cut the stream — just stop writing.
    } finally {
      finished = true
      res.end()
    }
    return
  }

  try {
    const upstream = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(forward),
    })
    const text = await upstream.text()
    res.status(upstream.status)
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json')
    return res.send(text)
  } catch (e) {
    return res.status(502).json({ error: `Upstream request failed: ${e?.message || e}` })
  }
}
