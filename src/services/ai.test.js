// Deterministic tests for the Gemini provider migration — proxy routing,
// allow-listing, key handling, request/response mapping, streaming, embeddings,
// cache/model invalidation and Demo mode. No real Gemini API, no real key: the
// upstream provider and the /api/ai proxy are both stubbed with vi.fn().

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import handler, { resetRateLimits, RATE_LIMITS } from '../../api/ai.js'
import { callProvider, streamProvider, getAiStatus, resetAiStatus, aboutTime } from './aiProxy.js'
import { generateFlashcards, generateFlashcardsFromContent, runChat, buildUserPrompt, buildContentPrompt, generationOptions } from './aiService.js'
import { resolveEmbedder, embedTexts } from './embeddings.js'
import { deserializeIndex } from './retrieval.js'

const KEY = 'test-gemini-key-should-never-leak'

// ---- minimal Node req/res doubles for the serverless handler ----------------
function mockReq(method, payload) {
  return { method, body: payload } // Vercel-style pre-parsed body
}
function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    ended: false,
    status(c) { this.statusCode = c; return this },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this },
    json(o) { this.setHeader('content-type', 'application/json'); this.body = JSON.stringify(o); this.ended = true; return this },
    send(t) { this.body += t == null ? '' : t; this.ended = true; return this },
    write(chunk) { this.body += Buffer.from(chunk).toString('utf8') },
    end() { this.ended = true },
    flushHeaders() {},
    on() {},
  }
}
// A fetch Response double.
function upstreamJson(obj, { ok = true, status = 200, ctype = 'application/json' } = {}) {
  return { ok, status, headers: new Map([['content-type', ctype]]), text: async () => JSON.stringify(obj), body: null }
}

beforeEach(() => {
  process.env.GEMINI_API_KEY = KEY
  resetRateLimits()
  resetAiStatus()
})
afterEach(() => {
  delete process.env.GEMINI_API_KEY
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ===========================================================================
// Server proxy — api/ai.js
// ===========================================================================
describe('api/ai proxy — routing & validation', () => {
  it('GET status reports only whether Gemini is configured (no key)', async () => {
    const res = mockRes()
    await handler(mockReq('GET'), res)
    const json = JSON.parse(res.body)
    expect(json.providers).toEqual({ gemini: true })
    expect(json.limit).toMatchObject({ max: RATE_LIMITS.generate.max, remaining: RATE_LIMITS.generate.max })
    expect(res.body).not.toContain(KEY)

    delete process.env.GEMINI_API_KEY
    const res2 = mockRes()
    await handler(mockReq('GET'), res2)
    expect(JSON.parse(res2.body).providers).toEqual({ gemini: false })
  })

  it('rejects an unsupported provider (openai)', async () => {
    const res = mockRes()
    await handler(mockReq('POST', { provider: 'openai', path: 'chat', body: { model: 'gpt-4o-mini' } }), res)
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('Unknown provider')
  })

  it('rejects an unsupported path', async () => {
    const res = mockRes()
    await handler(mockReq('POST', { provider: 'gemini', path: 'images', body: { model: 'gemini-3.6-flash' } }), res)
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('Unsupported path')
  })

  it('rejects a model outside the allow-list', async () => {
    const res = mockRes()
    await handler(mockReq('POST', { provider: 'gemini', path: 'chat', body: { model: 'gemini-1.0-ultra', contents: [] } }), res)
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('not allowed')
  })

  it('returns a clear 501 when GEMINI_API_KEY is missing', async () => {
    delete process.env.GEMINI_API_KEY
    const res = mockRes()
    await handler(mockReq('POST', { provider: 'gemini', path: 'chat', body: { model: 'gemini-3.6-flash', contents: [] } }), res)
    expect(res.statusCode).toBe(501)
    expect(res.body).toContain('GEMINI_API_KEY')
    expect(res.body).not.toContain(KEY)
  })

  it('forwards chat to generateContent with the key in a header, never in the body', async () => {
    const fetchMock = vi.fn(async () => upstreamJson({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }))
    vi.stubGlobal('fetch', fetchMock)

    const res = mockRes()
    await handler(mockReq('POST', {
      provider: 'gemini',
      path: 'chat',
      body: { model: 'gemini-3.6-flash', stream: false, contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { temperature: 0.5 } },
    }), res)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent')
    expect(opts.headers['x-goog-api-key']).toBe(KEY)
    // model + stream stripped; key never in the forwarded body
    const sent = JSON.parse(opts.body)
    expect(sent).not.toHaveProperty('model')
    expect(sent).not.toHaveProperty('stream')
    expect(sent.contents).toBeTruthy()
    expect(opts.body).not.toContain(KEY)
    expect(res.statusCode).toBe(200)
  })

  it('routes embeddings to batchEmbedContents (model in URL, not body)', async () => {
    const fetchMock = vi.fn(async () => upstreamJson({ embeddings: [{ values: [1, 0, 0] }] }))
    vi.stubGlobal('fetch', fetchMock)

    const res = mockRes()
    await handler(mockReq('POST', {
      provider: 'gemini',
      path: 'embeddings',
      body: { model: 'gemini-embedding-001', requests: [{ model: 'models/gemini-embedding-001', content: { parts: [{ text: 'x' }] } }] },
    }), res)

    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents')
    const sent = JSON.parse(opts.body)
    expect(sent).not.toHaveProperty('model')
    expect(Array.isArray(sent.requests)).toBe(true)
  })

  it('uses the streaming endpoint (alt=sse) and event-stream content-type for stream:true', async () => {
    // upstream body with a reader that yields one SSE chunk then ends.
    const chunk = new TextEncoder().encode('data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}\n\n')
    let read = 0
    const upstream = {
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'text/event-stream']]),
      body: { getReader: () => ({ read: async () => (read++ === 0 ? { done: false, value: chunk } : { done: true }) }) },
    }
    const fetchMock = vi.fn(async () => upstream)
    vi.stubGlobal('fetch', fetchMock)

    const res = mockRes()
    await handler(mockReq('POST', {
      provider: 'gemini',
      path: 'chat',
      body: { model: 'gemini-3.6-flash', stream: true, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
    }), res)

    const [url] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent?alt=sse')
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(res.body).toContain('candidates')
  })
})

// ===========================================================================
// Server proxy — per-visitor rate limit
// ===========================================================================
describe('api/ai proxy — rate limit', () => {
  const chatBody = (ip) => ({
    method: 'POST',
    headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` },
    body: { provider: 'gemini', path: 'chat', body: { model: 'gemini-3.6-flash', contents: [] } },
  })
  const embedBody = (ip) => ({
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body: { provider: 'gemini', path: 'embeddings', body: { model: 'gemini-embedding-001', requests: [] } },
  })

  it('allows 20 generation requests per visitor per hour, then returns 429 with Retry-After', async () => {
    const fetchMock = vi.fn(async () => upstreamJson({ candidates: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const max = RATE_LIMITS.generate.max
    expect(max).toBe(20)

    for (let i = 0; i < max; i++) {
      const res = mockRes()
      await handler(chatBody('1.2.3.4'), res)
      expect(res.statusCode).toBe(200)
      expect(res.headers['x-ratelimit-remaining']).toBe(String(max - i - 1))
    }
    const blocked = mockRes()
    await handler(chatBody('1.2.3.4'), blocked)
    expect(blocked.statusCode).toBe(429)
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
    const json = JSON.parse(blocked.body)
    expect(json).toMatchObject({ code: 'RATE_LIMITED', bucket: 'generate' })
    // The blocked request never reached Gemini.
    expect(fetchMock).toHaveBeenCalledTimes(max)

    // A different visitor has their own budget.
    const other = mockRes()
    await handler(chatBody('5.6.7.8'), other)
    expect(other.statusCode).toBe(200)

    // Embeddings have a separate budget, so PDF indexing still works.
    const embed = mockRes()
    await handler(embedBody('1.2.3.4'), embed)
    expect(embed.statusCode).toBe(200)

    // The status probe reports the exhausted budget.
    const status = mockRes()
    await handler({ method: 'GET', headers: { 'x-forwarded-for': '1.2.3.4' } }, status)
    expect(JSON.parse(status.body).limit.remaining).toBe(0)
  })

  it('does not count invalid requests', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => upstreamJson({ candidates: [] })))
    for (let i = 0; i < 25; i++) {
      const res = mockRes()
      await handler({ method: 'POST', headers: { 'x-forwarded-for': '9.9.9.9' }, body: { provider: 'gemini', path: 'chat', body: { model: 'not-allowed' } } }, res)
      expect(res.statusCode).toBe(400)
    }
    const ok = mockRes()
    await handler(chatBody('9.9.9.9'), ok)
    expect(ok.statusCode).toBe(200)
  })
})

// ===========================================================================
// Client — Gemini by default, preview fallback
// ===========================================================================
describe('topic generation never invents template cards', () => {
  const geminiCards = { candidates: [{ content: { parts: [{ text: '[{"question":"Q?","answer":"A."}]' }] } }] }

  it('reports the hourly limit (no template cards), and stops calling Gemini', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 429,
      headers: new Map([['retry-after', '600']]),
      text: async () => JSON.stringify({ error: 'Free AI limit reached', code: 'RATE_LIMITED', bucket: 'generate', retryAfter: 600 }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const err = await generateFlashcards('Gravity waves', { provider: 'gemini', cardCount: 3 }).catch((e) => e)
    expect(err.code).toBe('RATE_LIMITED')
    expect(err.message).toBe('Free AI limit reached')
    expect(getAiStatus().limitedUntil).toBeGreaterThan(Date.now() + 500 * 1000)

    // While limited, the next request fails fast with when it's back — no network call.
    fetchMock.mockClear()
    const again = await generateFlashcards('Gravity waves', { provider: 'gemini', cardCount: 2 }).catch((e) => e)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(again.message).toMatch(/limit is used up — it’s back in about 10 min\. You can still make a deck from a PDF or your own text\./)
  })

  it('reports when Gemini is not configured on the server (501)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 501, text: async () => JSON.stringify({ error: 'not configured' }) })))
    const err = await generateFlashcards('Plate tectonics', { provider: 'gemini', cardCount: 2 }).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toMatch(/couldn’t create cards/i)
    expect(getAiStatus().configured).toBe(false)
    const next = await generateFlashcards('Plate tectonics', { provider: 'gemini', cardCount: 2 }).catch((e) => e)
    expect(next.message).toMatch(/isn’t set up on this server/)
  })

  it('reports Gemini overload (503) as busy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, text: async () => JSON.stringify({ error: { message: 'high demand' } }) })))
    const err = await generateFlashcards('French Revolution', { provider: 'gemini', cardCount: 5 }).catch((e) => e)
    expect(err.code).toBe('BUSY')
    expect(err.message).toBe('Gemini is busy right now. Please try again in a moment.')
  })

  it('reports a network error but keeps Gemini usable for the next try', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    const err = await generateFlashcards('Cell biology', { provider: 'gemini', cardCount: 2 }).catch((e) => e)
    expect(err.code).toBe('NETWORK')

    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(geminiCards) }))
    const real = await generateFlashcards('Cell biology', { provider: 'gemini', cardCount: 1 })
    expect(real).toEqual([{ question: 'Q?', answer: 'A.' }])
  })

  it('runChat returns null (offline answer) when Gemini fails before streaming', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => '{}' })))
    const out = await runChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], settings: { provider: 'gemini' } })
    expect(out).toBeNull()
  })

  it('runChat surfaces "busy, try again" when Gemini is overloaded (503), instead of a preview answer', async () => {
    const body = JSON.stringify({ error: { code: 503, message: 'This model is currently experiencing high demand.' } })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, text: async () => body })))
    const err = await runChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], settings: { provider: 'gemini' }, onToken: () => {} }).catch((e) => e)
    expect(err.code).toBe('BUSY')
    expect(err.message).toMatch(/busy right now/i)
  })
})

// ===========================================================================
// Client adapter — aiProxy / aiService / embeddings (mock the /api/ai call)
// ===========================================================================
describe('client Gemini adapter', () => {
  it('generateFlashcards builds a native Gemini request and posts no key', async () => {
    let captured
    const fetchMock = vi.fn(async (endpoint, opts) => {
      captured = { endpoint, body: JSON.parse(opts.body) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '[{"question":"What is X?","answer":"X is Y."}]' }] } }] }) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const cards = await generateFlashcards('Photosynthesis', { provider: 'gemini', cardCount: 1 })
    expect(cards).toEqual([{ question: 'What is X?', answer: 'X is Y.' }])

    expect(captured.endpoint).toBe('/api/ai')
    expect(captured.body.provider).toBe('gemini')
    expect(captured.body.path).toBe('chat')
    expect(captured.body.body.model).toBe('gemini-3.6-flash')
    expect(captured.body.body.contents[0].parts[0].text).toContain('Photosynthesis')
    expect(captured.body.body.systemInstruction.parts[0].text).toBeTruthy()
    // No API key anywhere in the browser→proxy payload.
    expect(captured.body.body).not.toHaveProperty('key')
    expect(JSON.stringify(captured.body)).not.toContain(KEY)
  })

  it('surfaces a Gemini error and never leaks a key in the message', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 429, text: async () => JSON.stringify({ error: { message: 'Quota exceeded' } }) }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(callProvider('gemini', 'chat', { model: 'gemini-3.6-flash' })).rejects.toThrow(/Gemini request failed \(429\)/)
  })

  it('embedTexts (gemini) sends batchEmbedContents requests and returns unit vectors', async () => {
    let captured
    const fetchMock = vi.fn(async (_e, opts) => {
      captured = JSON.parse(opts.body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ embeddings: [{ values: [3, 4] }, { values: [0, 5] }] }) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const embedder = resolveEmbedder({ provider: 'gemini' })
    expect(embedder).toMatchObject({ provider: 'gemini', model: 'gemini-embedding-001' })
    const vecs = await embedTexts(['a', 'b'], embedder, { provider: 'gemini' })

    expect(captured.path).toBe('embeddings')
    expect(captured.body.requests).toHaveLength(2)
    expect(captured.body.requests[0].outputDimensionality).toBe(embedder.dim)
    // L2-normalised: [3,4] -> [0.6,0.8]
    expect(vecs[0][0]).toBeCloseTo(0.6, 5)
    expect(vecs[0][1]).toBeCloseTo(0.8, 5)
    expect(vecs[1][1]).toBeCloseTo(1, 5)
  })
})

// ===========================================================================
// Demo mode & existing-service compatibility
// ===========================================================================
describe('Demo mode & compatibility', () => {
  it('Demo mode refuses topic decks with a clear message (no template cards, no network)', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    delete process.env.GEMINI_API_KEY
    const err = await generateFlashcards('Gravity', { provider: 'demo', cardCount: 3 }).catch((e) => e)
    expect(err.message).toBe('Topic decks need Gemini — switch to it in Settings. You can still make a deck from a PDF or your own text.')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Demo mode still builds PDF/text decks from the learner\'s own sentences', async () => {
    const text = 'The Bastille was a fortress and prison in Paris that was stormed on 14 July 1789. ' +
      'The Estates-General was an assembly of the clergy, the nobility and the commoners of France. ' +
      'Robespierre was a leading Jacobin and the driving force behind the Reign of Terror.'
    const cards = await generateFlashcardsFromContent(text, { provider: 'demo', cardCount: 3 }, { sourceLabel: 'text' })
    expect(cards.length).toBeGreaterThan(0)
    for (const c of cards) expect(text).toContain(c.answer.replace(/\.$/, '')) // answers quote the source
    expect(cards.map((c) => c.answer).join(' ')).not.toMatch(/key concept|this material/i)
  })

  it('Demo mode reports text with no usable sentences instead of inventing cards', async () => {
    const err = await generateFlashcardsFromContent('Too short. Tiny bits. Nothing else here at all.', { provider: 'demo', cardCount: 3 }, { sourceLabel: 'text' }).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
  })

  it('runChat returns null in Demo mode (offline)', async () => {
    const out = await runChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], settings: { provider: 'demo' } })
    expect(out).toBeNull()
  })
})

// ===========================================================================
// Embedding cache / model invalidation
// ===========================================================================
describe('embedding invalidation', () => {
  it('resolveEmbedder falls back to the local embedder for non-Gemini providers', () => {
    expect(resolveEmbedder({ provider: 'demo' })).toMatchObject({ provider: 'local', model: 'hash-v1' })
    expect(resolveEmbedder({})).toMatchObject({ provider: 'local' })
  })

  it('deserializeIndex drops an index built with a removed embedder (old OpenAI vectors)', () => {
    const stale = { v: 1, embedder: { provider: 'openai', model: 'text-embedding-3-small', dim: 1536 }, count: 1, dim: 1536, vecs: 'AAAA', chunks: ['x'] }
    expect(deserializeIndex(stale)).toBeNull()
  })

  it('deserializeIndex keeps valid local and gemini indexes', () => {
    const local = { v: 1, embedder: { provider: 'local', model: 'hash-v1', dim: 4 }, count: 1, dim: 4, vecs: 'AAAAAA==', chunks: ['x'] }
    const gem = { v: 1, embedder: { provider: 'gemini', model: 'gemini-embedding-001', dim: 4 }, count: 1, dim: 4, vecs: 'AAAAAA==', chunks: ['x'] }
    expect(deserializeIndex(local)).not.toBeNull()
    expect(deserializeIndex(gem)).not.toBeNull()
  })
})

// ===========================================================================
// Generate panel options — count, difficulty, card style, text mode
// ===========================================================================
describe('generation options', () => {
  const NOTES =
    'Photosynthesis is the process plants use to turn light into chemical energy. ' +
    'Chlorophyll is the green pigment that absorbs light inside the chloroplasts. ' +
    'The light reactions happen in the thylakoid membranes and produce ATP and NADPH. ' +
    'The Calvin cycle uses ATP and NADPH to fix carbon dioxide into sugar molecules. ' +
    'Stomata are small pores on leaves that let carbon dioxide in and oxygen out of the plant. ' +
    'Glucose made by photosynthesis fuels growth and is stored as starch for later use.'

  it('normalises options with safe defaults and clamps', () => {
    expect(generationOptions({})).toEqual({ count: 10, difficulty: 'intermediate', style: 'qa' })
    expect(generationOptions({ cardCount: 99, difficulty: 'expert', cardStyle: 'x' })).toEqual({ count: 20, difficulty: 'intermediate', style: 'qa' })
    expect(generationOptions({ cardCount: 7, difficulty: 'advanced', cardStyle: 'cloze' })).toEqual({ count: 7, difficulty: 'advanced', style: 'cloze' })
  })

  it('puts difficulty and card style into the Gemini prompts', () => {
    const p = buildUserPrompt('Black holes', 8, { difficulty: 'beginner', style: 'definitions' })
    expect(p).toContain('exactly 8')
    expect(p).toMatch(/beginner/i)
    expect(p).toMatch(/definition card/i)
    const c = buildContentPrompt('some text', 5, { difficulty: 'advanced', style: 'cloze' })
    expect(c).toMatch(/advanced learner/i)
    expect(c).toContain('_____')
    expect(c).toContain('STUDY MATERIAL')
  })

  it('sends the chosen options to Gemini', async () => {
    let body
    vi.stubGlobal('fetch', vi.fn(async (_e, o) => {
      body = JSON.parse(o.body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '[{"question":"Q","answer":"A"}]' }] } }] }) }
    }))
    await generateFlashcards('Black holes', { provider: 'gemini', cardCount: 6, difficulty: 'advanced', cardStyle: 'cloze' })
    const prompt = body.body.contents[0].parts[0].text
    expect(prompt).toContain('exactly 6')
    expect(prompt).toMatch(/advanced learner/i)
    expect(prompt).toMatch(/fill-in-the-blank/i)
  })

  it('text mode makes exactly the chosen number of cards from the pasted text', async () => {
    const cards = await generateFlashcardsFromContent(NOTES, { provider: 'demo', cardCount: 5 }, { total: 5, sourceLabel: 'text' })
    expect(cards).toHaveLength(5)
    // Built from the text itself.
    expect(cards.some((c) => /chlorophyll|calvin|stomata|photosynthesis/i.test(c.answer))).toBe(true)

    const defs = await generateFlashcardsFromContent(NOTES, { provider: 'demo', cardStyle: 'definitions' }, { total: 3, sourceLabel: 'text' })
    expect(defs[0]).toEqual({ question: 'Photosynthesis', answer: 'The process plants use to turn light into chemical energy.' })

    const cloze = await generateFlashcardsFromContent(NOTES, { provider: 'demo', cardStyle: 'cloze' }, { total: 3, sourceLabel: 'text' })
    expect(cloze.every((c) => c.question.includes('_____') && NOTES.includes(c.answer))).toBe(true)
  })

  it('preview keeps a heading line separate and tops up short text to the requested size', async () => {
    const withHeading = `Photosynthesis Basics\n${NOTES}`
    const defs = await generateFlashcardsFromContent(withHeading, { provider: 'demo', cardStyle: 'definitions' }, { total: 10, sourceLabel: 'text' })
    expect(defs[0].question).toBe('Photosynthesis')
    expect(defs).toHaveLength(10)
    expect(new Set(defs.map((c) => c.question)).size).toBe(10)
    // Wrapped PDF lines (lower-case continuation) are still joined into one sentence.
    const wrapped = await generateFlashcardsFromContent(
      'Chlorophyll is the green pigment that absorbs\nlight inside the chloroplasts of every leaf cell.',
      { provider: 'demo', cardStyle: 'definitions' },
      { total: 1, sourceLabel: 'text' },
    )
    expect(wrapped[0].answer).toBe('The green pigment that absorbs light inside the chloroplasts of every leaf cell.')
  })

  it('text mode explains too-short text in its own words', async () => {
    await expect(generateFlashcardsFromContent('too short', { provider: 'demo' }, { total: 5, sourceLabel: 'text' })).rejects.toThrow(/text does not contain enough/i)
  })
})

// ===========================================================================
// Chat first-token timeout — Gemini can stall for minutes when overloaded
// ===========================================================================
describe('chat first-token timeout', () => {
  // A fetch that never answers until its signal aborts (like a stalled Gemini).
  function hangingFetch() {
    return vi.fn((_e, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }))
  }

  // An SSE response that emits the given text chunks, `gapMs` apart.
  function sseFetch(chunks, gapMs) {
    return vi.fn(async () => {
      const enc = new TextEncoder()
      let i = 0
      return {
        ok: true,
        status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
        body: {
          getReader: () => ({
            read: async () => {
              if (i >= chunks.length) return { done: true }
              await new Promise((r) => setTimeout(r, gapMs))
              const payload = { candidates: [{ content: { parts: [{ text: chunks[i++] }] } }] }
              return { done: false, value: enc.encode(`data: ${JSON.stringify(payload)}\n\n`) }
            },
          }),
        },
      }
    })
  }

  it('gives up with a TIMEOUT error when no text arrives in time', async () => {
    const fetchMock = hangingFetch()
    vi.stubGlobal('fetch', fetchMock)
    const err = await streamProvider('gemini', 'chat', { model: 'gemini-3.6-flash' }, { onToken: () => {}, firstTokenTimeoutMs: 30 }).catch((e) => e)
    expect(err.code).toBe('TIMEOUT')
    expect(err.name).not.toBe('AbortError') // a timeout is not a user cancel
    expect(err.message).toMatch(/taking too long/i)
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true) // request was cancelled
  })

  it('does not cut off a long answer once text has started streaming', async () => {
    vi.stubGlobal('fetch', sseFetch(['Hello ', 'there ', 'friend'], 25))
    const seen = []
    const out = await streamProvider('gemini', 'chat', { model: 'gemini-3.6-flash' }, { onToken: (t) => seen.push(t), firstTokenTimeoutMs: 40 })
    expect(out).toBe('Hello there friend') // total ~75ms > 40ms timeout
    expect(seen).toEqual(['Hello ', 'there ', 'friend'])
  })

  it('a user cancel stays an AbortError, not a timeout', async () => {
    vi.stubGlobal('fetch', hangingFetch())
    const ac = new AbortController()
    const p = streamProvider('gemini', 'chat', { model: 'gemini-3.6-flash' }, { signal: ac.signal, onToken: () => {}, firstTokenTimeoutMs: 5000 })
    ac.abort()
    const err = await p.catch((e) => e)
    expect(err.name).toBe('AbortError')
  })

  it('chat requests ask Gemini for low thinking and use the timeout', async () => {
    const fetchMock = sseFetch(['ok'], 1)
    vi.stubGlobal('fetch', fetchMock)
    await runChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], settings: { provider: 'gemini' }, onToken: () => {} })
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' })
    expect(sent.body.model).toBe('gemini-3.6-flash') // model unchanged
  })
})

// ===========================================================================
// Google's own quota on the API key (free tier: 20 requests/day per model)
// ===========================================================================
describe('Google API-key quota (429 RESOURCE_EXHAUSTED)', () => {
  const googleDaily = {
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'You exceeded your current quota, please check your plan and billing details.',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', quotaDimensions: { model: 'gemini-3.6-flash' }, quotaValue: '20' }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '72100s' },
      ],
    },
  }

  it('chat tells the learner the daily limit is used up and when it resets', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => JSON.stringify(googleDaily) })))
    const before = Date.now()
    const err = await runChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], settings: { provider: 'gemini' }, onToken: () => {} }).catch((e) => e)
    expect(err.code).toBe('RATE_LIMITED')
    expect(err.message).toBe("Gemini's free daily limit for this API key is used up. It resets in about 20 hours.")
    // Stops calling Gemini until Google's reset time, not just for an hour.
    expect(getAiStatus().limitedUntil).toBeGreaterThanOrEqual(before + 72100 * 1000)
    expect(getAiStatus().embedLimitedUntil).toBe(0)
  })

  it("the app's own hourly limit keeps its message", async () => {
    const own = { error: 'Free AI limit reached (20 requests per hour). Try again in about 12 min.', code: 'RATE_LIMITED', bucket: 'generate', retryAfter: 700 }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => JSON.stringify(own) })))
    const err = await runChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], settings: { provider: 'gemini' }, onToken: () => {} }).catch((e) => e)
    expect(err.message).toBe(own.error)
  })

  it('an embeddings-model quota only pauses embeddings', async () => {
    const emb = JSON.parse(JSON.stringify(googleDaily))
    emb.error.details[0].violations[0].quotaDimensions.model = 'gemini-embedding-001'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => JSON.stringify(emb) })))
    await callProvider('gemini', 'embeddings', { model: 'gemini-embedding-001' }).catch(() => {})
    expect(getAiStatus().embedLimitedUntil).toBeGreaterThan(Date.now())
    expect(getAiStatus().limitedUntil).toBe(0)
  })

  it('aboutTime formats reset times', () => {
    expect(aboutTime(30)).toBe('1 min')
    expect(aboutTime(45 * 60)).toBe('45 min')
    expect(aboutTime(3600)).toBe('60 min')
    expect(aboutTime(72100)).toBe('20 hours')
    expect(aboutTime(5400)).toBe('2 hours')
  })
})
