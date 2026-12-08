// Client wrapper for the server-side AI proxy (`/api/ai`).
//
// The browser never calls OpenAI / Anthropic directly and never holds a provider
// key — it posts the request body to our own endpoint, which injects the key
// server-side (see api/ai.js). This module is the single place the client talks
// to that proxy. Demo mode doesn't use it. It also tracks whether Gemini is
// usable right now (configured on the server, and within the visitor's limit).

const ENDPOINT = '/api/ai'

function labelFor(provider) {
  return provider === 'gemini' ? 'Gemini' : 'AI'
}

// ---------------------------------------------------------------------------
// Shared AI status — is Gemini usable right now?
//
//   configured   : null (unknown yet) | true | false  — server has a key
//   limitedUntil : ms timestamp; while in the future this visitor has used up
//                  the free hourly budget for cards + chat (server returned 429)
//   embedLimitedUntil : same, for the separate embeddings (PDF indexing) budget
//
// Every service checks geminiUsable() before calling Gemini and falls back to
// the offline preview generator otherwise. The UI subscribes to show why.
// ---------------------------------------------------------------------------
let aiStatus = { configured: null, limitedUntil: 0, embedLimitedUntil: 0 }
const listeners = new Set()

function setAiStatus(patch) {
  const next = { ...aiStatus, ...patch }
  if (Object.keys(next).every((k) => next[k] === aiStatus[k])) return
  aiStatus = next
  listeners.forEach((fn) => fn())
}

export function subscribeAiStatus(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getAiStatus() {
  return aiStatus
}

// Test hook: forget what we've learned about availability / limits.
export function resetAiStatus() {
  aiStatus = { configured: null, limitedUntil: 0, embedLimitedUntil: 0 }
}

export function isRateLimited(now = Date.now()) {
  return aiStatus.limitedUntil > now
}

// Gemini can be tried unless the server said it has no key, or this visitor is
// over the hourly limit.
export function geminiUsable(now = Date.now()) {
  return aiStatus.configured !== false && !isRateLimited(now)
}

// Same check for Gemini embeddings (their own, larger budget).
export function geminiEmbeddingsUsable(now = Date.now()) {
  return aiStatus.configured !== false && aiStatus.embedLimitedUntil <= now
}

// Turn a failed proxy response into an Error carrying `status` and `code`, and
// record what it tells us about availability.
function proxyError(provider, res, json, text) {
  const detail = json?.error?.message || json?.error || text || ''
  const err = new Error(`${labelFor(provider)} request failed (${res.status}). ${String(detail).slice(0, 200)}`)
  err.status = res.status
  if (res.status === 429) {
    // Two sources of 429: this app's own hourly limit (json.code RATE_LIMITED),
    // or Google's quota on the API key itself (json.error.details).
    const ownLimit = json?.code === 'RATE_LIMITED'
    const google = ownLimit ? null : googleQuota(json)
    const secs =
      Number(res.headers?.get?.('retry-after')) || Number(json?.retryAfter) || google?.retrySecs || 60 * 60
    const until = Date.now() + secs * 1000
    const embeddings = json?.bucket === 'embeddings' || google?.embeddings
    setAiStatus(embeddings ? { embedLimitedUntil: until } : { limitedUntil: until })
    err.code = 'RATE_LIMITED'
    if (ownLimit && json?.error) err.message = json.error
    else if (google) {
      err.message = google.daily
        ? `${labelFor(provider)}'s free daily limit for this API key is used up. It resets in about ${aboutTime(secs)}.`
        : `${labelFor(provider)}'s free usage limit for this API key was reached. Try again in about ${aboutTime(secs)}.`
    }
  } else if (res.status === 501) {
    setAiStatus({ configured: false })
    err.code = 'UNAVAILABLE'
  } else if (res.status === 502 || res.status === 503 || res.status === 504) {
    // Gemini overloaded ("high demand") or the upstream call failed/timed out.
    err.code = 'BUSY'
    err.message = `${labelFor(provider)} is busy right now. Please try again in a moment.`
  }
  return err
}

// Read Google's RESOURCE_EXHAUSTED details: when it resets, whether it is the
// per-day quota, and whether it was the embeddings model. Null if not Google's.
function googleQuota(json) {
  const details = Array.isArray(json?.error?.details) ? json.error.details : null
  if (!details && json?.error?.status !== 'RESOURCE_EXHAUSTED') return null
  const retry = details?.find((d) => d?.retryDelay)?.retryDelay
  const violations = details?.flatMap((d) => d?.violations || []) || []
  return {
    retrySecs: Math.ceil(parseFloat(retry) || 0),
    daily: violations.some((v) => /PerDay/i.test(v?.quotaId || '')),
    embeddings: violations.some((v) => /embedding/i.test(v?.quotaDimensions?.model || '')),
  }
}

// "45 min" / "20 hours" for user-facing reset times.
export function aboutTime(secs) {
  const mins = Math.max(1, Math.round(secs / 60))
  if (mins < 90) return `${mins} min`
  const hours = Math.round(mins / 60)
  return `${hours} hour${hours === 1 ? '' : 's'}`
}

function networkError() {
  const err = new Error('Could not reach the AI service. Check your connection and try again.')
  err.code = 'NETWORK'
  return err
}

function timeoutError(provider) {
  const err = new Error(`${labelFor(provider)} is taking too long to respond right now. Please try again in a moment.`)
  err.code = 'TIMEOUT'
  return err
}

// Send a provider request through the proxy. `path` is 'chat' | 'embeddings';
// `body` is the exact JSON the provider API expects (model, messages, …) minus
// any auth — the server adds that. Pass `signal` (an AbortSignal) to cancel the
// request in flight. Resolves to the parsed provider JSON, or throws with a
// readable message on failure.
export async function callProvider(provider, path, body, { signal } = {}) {
  let res
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, path, body }),
      signal,
    })
  } catch (err) {
    // Surface a cancellation as-is so callers can tell it apart from a real
    // failure and stay silent about it.
    if (err?.name === 'AbortError') throw err
    throw networkError()
  }

  const text = await res.text().catch(() => '')
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* non-JSON error body — fall back to raw text below */
  }

  if (!res.ok) throw proxyError(provider, res, json, text)
  setAiStatus({ configured: true })
  return json
}

// Extract the incremental text from one parsed SSE `data:` payload.
//   Gemini: candidates[0].content.parts[*].text (streamGenerateContent?alt=sse)
// Gemini can also deliver an error object mid-stream — throw so the caller can
// surface it. Unknown/malformed shapes yield no text (never crash the stream).
function deltaFor(provider, json) {
  if (!json || typeof json !== 'object') return ''
  if (json.error) throw new Error(json.error?.message || String(json.error))
  if (provider === 'gemini') {
    const parts = json.candidates?.[0]?.content?.parts
    return Array.isArray(parts) ? parts.map((p) => p?.text || '').join('') : ''
  }
  return ''
}

// Pull the `data:` payloads out of one SSE event block (lines up to a blank line).
function dataPayloads(rawEvent) {
  const out = []
  for (const line of rawEvent.split('\n')) {
    const l = line.replace(/\r$/, '')
    if (l.startsWith('data:')) out.push(l.slice(5).replace(/^ /, ''))
  }
  return out
}

// Stream a provider chat request through the proxy. Sends `stream: true`, reads
// the Server-Sent Events, and invokes `onToken(delta)` for each chunk of text as
// it arrives. Resolves to the full accumulated text. Falls back to a one-shot
// JSON read if the server didn't actually stream. Throws (readable message, or a
// rethrown AbortError) on failure — exactly like callProvider.
//
// `firstTokenTimeoutMs`: give up (code 'TIMEOUT') if no text has arrived by
// then. Once text is flowing the timer is cleared, so long answers aren't cut.
// Cancelling the request also makes the proxy abort its upstream Gemini call.
export async function streamProvider(provider, path, body, { signal, onToken, firstTokenTimeoutMs = 0 } = {}) {
  const ac = new AbortController()
  const forwardAbort = () => ac.abort()
  if (signal?.aborted) ac.abort()
  else signal?.addEventListener?.('abort', forwardAbort, { once: true })

  let timedOut = false
  let timer =
    firstTokenTimeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          ac.abort()
        }, firstTokenTimeoutMs)
      : null
  const clearTimer = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  const tap = (delta) => {
    clearTimer()
    if (onToken) onToken(delta)
  }

  try {
    return await streamOnce(provider, path, body, ac.signal, tap)
  } catch (err) {
    if (timedOut) throw timeoutError(provider)
    throw err
  } finally {
    clearTimer()
    signal?.removeEventListener?.('abort', forwardAbort)
  }
}

async function streamOnce(provider, path, body, signal, onToken) {
  let res
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, path, body: { ...body, stream: true } }),
      signal,
    })
  } catch (err) {
    if (err?.name === 'AbortError') throw err
    throw networkError()
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let json = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      /* non-JSON error body */
    }
    throw proxyError(provider, res, json, text)
  }
  setAiStatus({ configured: true })

  // Server didn't stream (unexpected) — read it as one JSON blob and emit once.
  const ctype = res.headers.get('content-type') || ''
  if (!res.body || !ctype.includes('text/event-stream')) {
    const json = await res.json().catch(() => null)
    const parts = json?.candidates?.[0]?.content?.parts
    const full = Array.isArray(parts) ? parts.map((p) => p?.text || '').join('') : ''
    if (full && onToken) onToken(full)
    return full
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''

  const drainEvent = (rawEvent) => {
    for (const payload of dataPayloads(rawEvent)) {
      if (payload === '[DONE]') continue // OpenAI end sentinel
      let json
      try {
        json = JSON.parse(payload)
      } catch {
        continue
      }
      const delta = deltaFor(provider, json)
      if (delta) {
        full += delta
        if (onToken) onToken(delta)
      }
    }
  }

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      drainEvent(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 2)
    }
  }
  if (buffer.trim()) drainEvent(buffer) // flush any trailing event

  return full
}

// Ask the server whether Gemini has a key configured, and how much of this
// visitor's hourly budget is left. Updates the shared AI status. Best-effort:
// resolves to { gemini: false } if unreachable.
export async function fetchProviderStatus() {
  try {
    const res = await fetch(ENDPOINT, { method: 'GET' })
    if (!res.ok) return { gemini: false }
    const json = await res.json()
    const providers = json?.providers || { gemini: false }
    const limit = json?.limit
    setAiStatus({
      configured: !!providers.gemini,
      ...(limit && limit.remaining === 0 && limit.resetAt > Date.now() ? { limitedUntil: limit.resetAt } : {}),
    })
    return providers
  } catch {
    return { gemini: false }
  }
}
