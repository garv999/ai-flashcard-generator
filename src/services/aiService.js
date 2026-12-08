// AI service layer.
//
// generateFlashcards() returns an array of { question, answer } objects.
// It supports two modes, chosen via the `provider` setting:
//   - 'gemini' : Google Gemini (gemini-3.6-flash) via generateContent. Default.
//   - 'demo'   : a built-in mock generator. No API key, works offline.
//
// Gemini is used whenever it's usable: the server has a key and the visitor is
// within the hourly limit (see geminiUsable in aiProxy.js). If it isn't — or a
// Gemini call fails — the app falls back to the offline preview generator, so
// a visitor always gets cards.
//
// The Gemini path goes through our own server-side proxy (`/api/ai`, see
// src/services/aiProxy.js + api/ai.js): the browser sends only the request body,
// and the key is injected server-side from GEMINI_API_KEY. No provider key is
// ever present in the client bundle, localStorage, or outbound browser requests.

import { callProvider, streamProvider, geminiUsable } from './aiProxy.js'
import { retrieveForDeck } from './retrieval.js'
import { coachContextText, coachReply, isCoachingQuestion } from './coach.js'
import { maybeVisual } from './diagrams.js'

const SYSTEM_PROMPT =
  'You are a helpful study assistant that writes concise, accurate flashcards.'

// ---------------------------------------------------------------------------
// Generation options — card count, difficulty and card style
// ---------------------------------------------------------------------------
export const DIFFICULTIES = ['beginner', 'intermediate', 'advanced']
export const CARD_STYLES = ['qa', 'definitions', 'cloze']
export const MIN_CARDS = 5
export const MAX_CARDS = 20

const DIFFICULTY_GUIDE = {
  beginner:
    'Pitch every card at a beginner: plain language, core definitions and basic facts; explain any jargon.',
  intermediate:
    'Pitch the cards at an intermediate learner: mix core facts with how/why questions and links between ideas.',
  advanced:
    'Pitch the cards at an advanced learner: focus on mechanisms, nuance, trade-offs, edge cases and application; skip trivial definitions.',
}

const STYLE_GUIDE = {
  qa: 'Each card is a clear question ("question") with a concise answer of 1-3 sentences ("answer").',
  definitions:
    'Each card is a definition card: "question" is a single key term or concept name (no question mark) and "answer" is its precise definition in 1-2 sentences.',
  cloze:
    'Each card is fill-in-the-blank: "question" is one factual sentence with exactly one key term replaced by "_____", and "answer" is only the missing term (1-4 words).',
}

// Normalise the generation options from settings (safe defaults, clamped).
export function generationOptions(settings) {
  const count = Math.min(Math.max(Number(settings?.cardCount) || 10, 1), MAX_CARDS)
  const difficulty = DIFFICULTIES.includes(settings?.difficulty) ? settings.difficulty : 'intermediate'
  const style = CARD_STYLES.includes(settings?.cardStyle) ? settings.cardStyle : 'qa'
  return { count, difficulty, style }
}

function formatRules({ difficulty = 'intermediate', style = 'qa' } = {}) {
  return (
    `${DIFFICULTY_GUIDE[difficulty] || DIFFICULTY_GUIDE.intermediate}\n` +
    `${STYLE_GUIDE[style] || STYLE_GUIDE.qa}\n` +
    `Return ONLY a JSON array, with no markdown fences or commentary. ` +
    `Each element must be an object with exactly two string fields: "question" and "answer".`
  )
}

export function buildUserPrompt(topic, count, opts = {}) {
  return `Create exactly ${count} study flashcards about the topic: "${topic}".\n${formatRules(opts)}`
}

// Prompt for generating cards from a passage of source material (a PDF or
// pasted notes).
export function buildContentPrompt(content, count, opts = {}) {
  return (
    `Using ONLY the study material below, create up to ${count} flashcards that ` +
    `capture its most important facts, definitions, and concepts.\n${formatRules(opts)}\n\n` +
    `STUDY MATERIAL:\n"""\n${content}\n"""`
  )
}

// Chunk sizing for large documents (keeps each request well under token limits).
const CHUNK_SIZE = 6000 // characters per chunk
const MAX_CHUNKS = 20 // safety cap on API calls for very large PDFs

// Split text into token-safe chunks, preferring paragraph boundaries.
function chunkText(text, size = CHUNK_SIZE, maxChunks = MAX_CHUNKS) {
  const clean = (text || '').trim()
  if (!clean) return []

  const paragraphs = clean.split(/\n{2,}/)
  const chunks = []
  let current = ''

  const pushCurrent = () => {
    if (current.trim()) chunks.push(current.trim())
    current = ''
  }

  for (const para of paragraphs) {
    if (para.length > size) {
      // Hard-split an oversized paragraph.
      pushCurrent()
      for (let i = 0; i < para.length; i += size) {
        chunks.push(para.slice(i, i + size).trim())
      }
      continue
    }
    if ((current + '\n\n' + para).length > size) pushCurrent()
    current = current ? `${current}\n\n${para}` : para
  }
  pushCurrent()

  return chunks.filter(Boolean).slice(0, maxChunks)
}

// Pull a JSON array out of a model response that may contain prose or code
// fences around it.
function extractCards(text) {
  if (!text) throw new Error('Empty response from the AI provider.')
  let cleaned = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()

  let data
  try {
    data = JSON.parse(cleaned)
  } catch {
    const match = cleaned.match(/\[[\s\S]*\]/)
    if (!match) throw new Error('Could not parse flashcards from the AI response.')
    data = JSON.parse(match[0])
  }

  if (!Array.isArray(data)) throw new Error('AI response was not a list of cards.')

  return data
    .filter((c) => c && c.question && c.answer)
    .map((c) => ({ question: String(c.question), answer: String(c.answer) }))
}

// ---------------------------------------------------------------------------
// Demo / mock generator
// ---------------------------------------------------------------------------
// Preview cards for a topic, shaped by difficulty and card style.
function mockGenerate(topic, count, { difficulty = 'intermediate', style = 'qa' } = {}) {
  const t = topic.trim()
  const T = cap(t)
  const level = {
    beginner: [
      { q: `What is ${t} in simple terms?`, a: `${T} is a key concept; in short, it refers to the core idea and the problems it helps solve.` },
      { q: `Why is ${t} important?`, a: `${T} matters because it underpins related ideas and has practical, real-world applications.` },
      { q: `Give a real-world example of ${t}.`, a: `A common example of ${t} appears in everyday tools and workflows that rely on it.` },
      { q: `What are the benefits of ${t}?`, a: `Key benefits of ${t} include efficiency, clarity, and broader applicability across use cases.` },
      { q: `What is a good first step to learn ${t}?`, a: `Start with the fundamentals of ${t}, then practise with small, concrete examples.` },
      { q: `How would you summarise ${t} in one sentence?`, a: `${T} is best summarised as a focused idea with clear purpose and practical value.` },
      { q: `What everyday words describe ${t}?`, a: `Think of ${t} as a practical toolkit: a set of ideas that makes a common task simpler.` },
    ],
    intermediate: [
      { q: `What are the main components of ${t}?`, a: `The main parts of ${t} work together as a system, each handling a distinct responsibility.` },
      { q: `How does ${t} relate to other concepts?`, a: `${T} connects to neighbouring topics, often serving as a foundation or a building block.` },
      { q: `What is a common misconception about ${t}?`, a: `People often oversimplify ${t}; the reality involves more nuance and important edge cases.` },
      { q: `What are the limitations of ${t}?`, a: `${T} has trade-offs and constraints that you should weigh before applying it.` },
      { q: `What is the history or origin of ${t}?`, a: `${T} evolved over time, shaped by earlier ideas and the needs that motivated it.` },
      { q: `What questions should you ask about ${t}?`, a: `Ask what problem ${t} solves, how it works, and where it is most useful.` },
      { q: `How does ${t} work step by step?`, a: `${T} starts from a clear input, applies its core rules in order, and produces a predictable result.` },
    ],
    advanced: [
      { q: `What trade-offs does ${t} force you to make?`, a: `${T} usually trades simplicity against flexibility; the right balance depends on scale and constraints.` },
      { q: `When should you avoid using ${t}?`, a: `Avoid ${t} when its overhead outweighs its benefits, or when a simpler approach covers the edge cases.` },
      { q: `Which edge cases break a naive understanding of ${t}?`, a: `Boundary conditions, unusual inputs and interactions with other systems expose the limits of ${t}.` },
      { q: `How would you explain the mechanism behind ${t} to an expert?`, a: `At its core, ${t} relies on a small set of rules whose interaction produces its observable behaviour.` },
      { q: `How does ${t} compare with its main alternatives?`, a: `Compared with alternatives, ${t} is stronger in some scenarios and weaker in others; context decides.` },
      { q: `What open problems or debates surround ${t}?`, a: `Experts still debate how far ${t} generalises and how best to measure its real-world impact.` },
      { q: `How would you apply ${t} to a new, unfamiliar problem?`, a: `Map the problem onto the core principles of ${t}, test the assumptions, then adapt the details.` },
    ],
  }
  // The chosen level first, then the others, so any count up to 20 is covered.
  const order = [difficulty, ...DIFFICULTIES.filter((d) => d !== difficulty)]
  const pool = order.flatMap((d) => level[d] || [])
  const picks = pool.slice(0, count)

  if (style === 'definitions') {
    const terms = [t, `the core principle of ${t}`, `a key component of ${t}`, `a common use of ${t}`, `a limitation of ${t}`]
    return picks.map((p, i) => ({
      question: cap(i < terms.length ? terms[i] : `${t} — concept ${i + 1}`),
      answer: p.a,
    }))
  }
  if (style === 'cloze') return picks.map((p) => toCloze(p.a, t))
  return picks.map(({ q, a }) => ({ question: q, answer: a }))
}

function cap(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s
}

// Turn a sentence into a fill-in-the-blank card: blank out its longest word that
// isn't part of the topic itself.
function toCloze(sentence, avoid = '') {
  const avoidSet = new Set(String(avoid).toLowerCase().match(/[a-z0-9]+/g) || [])
  const words = sentence.match(/[A-Za-z][A-Za-z-]{3,}/g) || []
  const target = words
    .filter((w) => !avoidSet.has(w.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0]
  if (!target) return { question: `${sentence} (fill in the key idea)`, answer: sentence }
  return { question: sentence.replace(target, '_____'), answer: target }
}

// Split source text into sentences. A short line with no end punctuation that
// is followed by a capitalised line is a heading, not part of the next sentence
// (wrapped PDF lines continue in lower case, so they're still joined).
function splitSentences(content) {
  const lines = String(content || '').split(/\n/)
  let text = ''
  lines.forEach((raw, i) => {
    const line = raw.trim()
    if (!line) {
      text += '\n'
      return
    }
    const next = (lines[i + 1] || '').trim()
    const heading = line.length <= 60 && !/[.!?:;,]$/.test(line) && /^[A-Z0-9]/.test(next)
    text += heading ? `${line}\n` : `${line} `
  })
  return text
    .split(/\n+/)
    .flatMap((para) => para.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
}

// Content-aware preview generator: builds believable cards from extracted text
// by pulling out meaningful sentences. No API key required.
function mockGenerateFromContent(content, count, { difficulty = 'intermediate', style = 'qa' } = {}) {
  let sentences = splitSentences(content).filter((s) => s.length >= 40 && s.length <= 320)

  if (!sentences.length) {
    return mockGenerate('this material', count, { difficulty, style })
  }

  // Beginners get the shorter, simpler sentences; advanced the denser ones.
  if (difficulty !== 'intermediate') {
    const keep = Math.max(count, Math.ceil(sentences.length * 0.6))
    const byLen = [...sentences].sort((a, b) => (difficulty === 'beginner' ? a.length - b.length : b.length - a.length))
    const chosen = new Set(byLen.slice(0, keep))
    sentences = sentences.filter((s) => chosen.has(s)) // keep document order
  }

  // Spread picks across the whole passage rather than just the start.
  const step = Math.max(1, Math.floor(sentences.length / count))
  const cards = []
  for (let i = 0; i < sentences.length && cards.length < count; i += step) {
    const sentence = sentences[i].endsWith('.') ? sentences[i] : `${sentences[i]}.`
    if (style === 'cloze') {
      cards.push(toCloze(sentence))
      continue
    }
    if (style === 'definitions') {
      const m = sentence.match(/^(.{3,60}?)\s+(?:is|are|refers to|means|describes)\s+(.+)$/i)
      if (m) {
        cards.push({ question: cap(m[1].replace(/^(the|a|an)\s+/i, '').trim()), answer: cap(m[2]) })
        continue
      }
    }
    const topicWords = sentence.split(' ').slice(0, 6).join(' ').replace(/[",]$/, '')
    cards.push({
      question:
        style === 'definitions'
          ? `Explain: “${topicWords}…”`
          : `According to the material, what is noted about “${topicWords}…”?`,
      answer: sentence,
    })
  }

  // Short text: top up with a second card type per sentence (a fill-in-the-blank
  // for Q&A/definition decks, a recall question for fill-in-the-blank decks) so
  // the deck still reaches the requested size where the text allows.
  const seen = new Set(cards.map((c) => c.question))
  for (let i = 0; i < sentences.length && cards.length < count; i++) {
    const sentence = sentences[i].endsWith('.') ? sentences[i] : `${sentences[i]}.`
    const extra =
      style === 'cloze'
        ? {
            question: `According to the material, what is noted about “${sentence.split(' ').slice(0, 6).join(' ').replace(/[",]$/, '')}…”?`,
            answer: sentence,
          }
        : toCloze(sentence)
    if (!seen.has(extra.question)) {
      seen.add(extra.question)
      cards.push(extra)
    }
  }
  return cards
}

// An AbortError-shaped error so callers can detect a cancelled request the same
// way `fetch` reports one.
function abortError() {
  const e = new Error('Request cancelled.')
  e.name = 'AbortError'
  return e
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError()
}

// Simulate network latency so the demo loading state is visible. Rejects early
// if `signal` aborts, so Demo-mode answers cancel like real requests do.
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(abortError())
      },
      { once: true },
    )
  })
}

// Reveal a finished Demo answer incrementally so it "streams" like a live
// provider. Emits small word-groups over roughly 700ms total, honouring aborts.
async function streamOut(text, onToken, signal) {
  if (!onToken) return text
  const groups = (text.match(/\S+\s*/g) || [text]).reduce((acc, w, i) => {
    if (i % 2 === 0) acc.push(w)
    else acc[acc.length - 1] += w
    return acc
  }, [])
  const per = Math.min(40, Math.max(10, Math.floor(700 / Math.max(groups.length, 1))))
  for (const g of groups) {
    throwIfAborted(signal)
    onToken(g)
    await delay(per, signal)
  }
  return text
}

// ---------------------------------------------------------------------------
// Google Gemini adapter
//
// Maps the app's provider-neutral request concepts onto Gemini's REST shape:
//   system prompt  -> systemInstruction.parts[].text
//   messages       -> contents[].{ role: 'user' | 'model', parts: [{ text }] }
//   temperature    -> generationConfig.temperature
//   token limit    -> generationConfig.maxOutputTokens
// The model name goes in the URL server-side; the client only names it so the
// proxy can validate it against ALLOWED_MODELS.
// ---------------------------------------------------------------------------
const GEMINI_MODEL = 'gemini-3.6-flash'

// Pull the text out of a Gemini generateContent response (parts may be split).
function geminiText(json) {
  const parts = json?.candidates?.[0]?.content?.parts
  return Array.isArray(parts) ? parts.map((p) => p?.text || '').join('') : ''
}

// Map app messages ({ role: 'user' | 'assistant', content }) to Gemini contents.
// Gemini uses 'model' for the assistant role and requires the first turn to be
// from the user, so we drop any leading non-user turns (mirrors the old
// Anthropic requirement).
function toGeminiContents(msgs) {
  const contents = (msgs || []).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: String(m.content ?? '') }],
  }))
  while (contents.length && contents[0].role !== 'user') contents.shift()
  return contents
}

async function geminiGenerate(userPrompt, maxTokens = 4096) {
  const json = await callProvider('gemini', 'chat', {
    model: GEMINI_MODEL,
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: { temperature: 0.7, maxOutputTokens: maxTokens },
  })
  return extractCards(geminiText(json))
}

// ---------------------------------------------------------------------------
// Provider resolution + fallback
// ---------------------------------------------------------------------------

// The provider to actually use for this call: Gemini when it's selected and
// usable right now, otherwise the offline preview ('demo').
export function liveProvider(settings) {
  return settings?.provider === 'gemini' && geminiUsable() ? 'gemini' : 'demo'
}

// A Gemini failure falls back to the preview generator — except a deliberate
// cancel, which must stay a cancel.
function shouldFallBack(err) {
  return err?.name !== 'AbortError'
}

function fallbackReason(err) {
  return err?.code === 'RATE_LIMITED' ? 'rate_limited' : 'unavailable'
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------
// `onFallback(reason)` is called when Gemini was wanted but preview cards were
// returned instead ('rate_limited' | 'unavailable').
export async function generateFlashcards(topic, settings, { onFallback } = {}) {
  const opts = generationOptions(settings)
  const { count } = opts
  const provider = liveProvider(settings)

  if (provider === 'gemini') {
    try {
      return (await geminiGenerate(buildUserPrompt(topic, count, opts))).slice(0, count)
    } catch (err) {
      if (!shouldFallBack(err)) throw err
      console.warn('[AI] Gemini failed; using preview cards instead:', err?.message || err)
      onFallback?.(fallbackReason(err))
    }
  }

  // Preview (offline) mode
  await delay(900)
  return mockGenerate(topic, count, opts)
}

// ---------------------------------------------------------------------------
// Study Assistant (chat)
//
// answerAssistant() replies to a student's question about the currently selected
// deck / PDF. For PDF-sourced decks the source of truth is the document itself,
// reached through the shared RAG layer — the most relevant passages when a query
// matches, otherwise a bounded overview of the document lead — with the deck's
// flashcards as supplementary context. Topic decks (no index) use the flashcards
// alone. It supports follow-ups via the conversation history and can explain,
// simplify, give examples, compare concepts and build mnemonics — all driven by
// the prompt. Returns a plain-text answer string.
// ---------------------------------------------------------------------------
const MAX_HISTORY = 12 // prior turns sent for context (token safety)
const MAX_CONTEXT_CARDS = 40 // cards included as source material

// System prompt for the assistant. When `hasDoc` is true the answer is grounded
// primarily in retrieved passages from the FULL document (RAG), with the
// flashcards as supplementary context; otherwise the flashcards are the primary
// source (topic decks, or a PDF whose index isn't available).
function buildAssistantSystem(deck, hasDoc, hasCoach) {
  const topic = deck?.topic || 'the selected deck'
  const kind = deck?.source === 'pdf' ? 'uploaded PDF' : deck?.source === 'text' ? 'study notes' : 'study deck'
  const sourceGuidance = hasDoc
    ? `Answer primarily from the SOURCE EXCERPTS below — the most relevant passages retrieved from the full ${kind} for this question. ` +
      `Treat them as your source of truth, and use the FLASHCARDS only as supplementary context. `
    : `Use the provided FLASHCARDS below as your primary source of truth about what the student is studying. `
  const coachRole = hasCoach
    ? `You are also this student's personal study coach. When they ask what to study next, where they're weak, ` +
      `how much to study today, whether they're ready for an exam or interview, or how to plan their time, use the ` +
      `STUDENT PROGRESS SNAPSHOT to give specific, prioritized, actionable guidance grounded in their real data. `
    : ''
  return (
    `You are an AI study assistant helping a student learn from their ${kind} titled "${topic}". ` +
    sourceGuidance +
    coachRole +
    `You can answer questions, explain concepts, simplify topics for a beginner, generate concrete examples, ` +
    `compare and contrast concepts, and create memorable mnemonics. ` +
    `Be clear, accurate and concise — a few short paragraphs at most, in plain text (no markdown headings). ` +
    // Visual learning support.
    `When a concept is clearer shown visually, include ONE structured visual: a Mermaid diagram inside a ` +
    '```mermaid fenced code block' +
    ` — a flowchart ("graph TD") for a process or algorithm, a tree ("graph TD") for a hierarchy or classification, ` +
    `a "timeline" for a sequence of events — or a Markdown table for a comparison. Use valid Mermaid syntax and keep ` +
    `labels short. Keep simple factual questions as plain text; never force a diagram where prose is clearer. ` +
    `If a question goes beyond this material, answer from general knowledge and briefly note that it's outside the ${kind}.`
  )
}

// Build the text used to RETRIEVE document chunks. A substantive question
// retrieves fine on its own, but a bare follow-up ("explain that", "why?",
// "give an example") carries no topical keywords — so only for short questions
// do we prepend the most recent user turn to anchor retrieval on the ongoing
// subject. This keeps standalone questions from being diluted by prior topics.
function buildRetrievalQuery(question, history) {
  const contentTokens = (question.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 2)
  if (contentTokens.length >= 5) return question
  const lastUser = (history || [])
    .filter((m) => m?.role === 'user' && m.text)
    .slice(-1)
    .map((m) => String(m.text))
  return [...lastUser, question].join('\n')
}

function deckContext(deck, max = MAX_CONTEXT_CARDS) {
  const cards = (deck?.cards || []).slice(0, max)
  if (!cards.length) return 'No flashcards are available for this deck yet.'
  return cards.map((c, i) => `${i + 1}. Q: ${c.question}\n   A: ${c.answer}`).join('\n')
}

// Chat replies use a low thinking level (fewer billed thinking tokens for short
// study answers). Measured: it does not shorten Gemini's wait before the first
// token, which is dominated by upstream load. Card generation (geminiGenerate)
// keeps the default level, since accuracy matters more there.
const CHAT_THINKING = { thinkingLevel: 'low' }

// Give up on a chat reply if Gemini hasn't started answering by then (it can
// stall for minutes when overloaded) and tell the learner to retry.
export const CHAT_FIRST_TOKEN_TIMEOUT_MS = 45000

// Gemini overloaded, too slow, or out of quota: tell the learner (with when to
// retry) rather than quietly swapping in an offline preview answer. Once a
// limit is hit, later messages go to the preview tutor until it resets.
function tellLearner(err) {
  return err?.code === 'BUSY' || err?.code === 'TIMEOUT' || err?.code === 'RATE_LIMITED'
}

async function geminiChat(system, msgs, { signal, onToken } = {}) {
  const body = {
    model: GEMINI_MODEL,
    systemInstruction: { parts: [{ text: system }] },
    contents: toGeminiContents(msgs),
    generationConfig: { temperature: 0.5, maxOutputTokens: 2048, thinkingConfig: CHAT_THINKING },
  }
  if (onToken) {
    const text = await streamProvider('gemini', 'chat', body, {
      signal,
      onToken,
      firstTokenTimeoutMs: CHAT_FIRST_TOKEN_TIMEOUT_MS,
    })
    if (!text.trim()) throw new Error('Empty response from Gemini.')
    return text.trim()
  }
  const json = await callProvider('gemini', 'chat', body, { signal })
  const text = geminiText(json).trim()
  if (!text) throw new Error('Empty response from Gemini.')
  return text
}

// ---- Demo assistant: a context-aware, offline mock (no API key) ----
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'is', 'and', 'or', 'for', 'on', 'what', 'why', 'how',
  'are', 'was', 'were', 'that', 'this', 'it', 'as', 'be', 'with', 'about', 'explain', 'simple',
  'simply', 'simplify', 'example', 'compare', 'mnemonic', 'give', 'me', 'create', 'difference',
  'between', 'vs', 'can', 'you', 'please', 'from', 'deck', 'concept', 'concepts', 'key', 'main',
])

function tokenize(s) {
  return (s || '').toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => w.length > 2 && !STOP_WORDS.has(w)) || []
}

function rankCards(question, deck, n = 3) {
  const words = tokenize(question)
  const cards = deck?.cards || []
  const scored = cards
    .map((c) => {
      const hay = tokenize(`${c.question} ${c.answer}`)
      const score = words.reduce((acc, w) => acc + (hay.includes(w) ? 1 : 0), 0)
      return { c, score }
    })
    .sort((a, b) => b.score - a.score)
  const hits = scored.filter((s) => s.score > 0).map((s) => s.c)
  return (hits.length ? hits : cards).slice(0, n)
}

function keyTerm(card) {
  return tokenize(card?.question)[0] || tokenize(card?.answer)[0] || ''
}

function firstSentence(text) {
  return ((text || '').split(/(?<=[.!?])\s+/)[0] || text || '').trim()
}

// Two sentences of the most relevant passage, tidied for display.
function excerptSummary(results, max = 2) {
  const text = results?.[0]?.chunk?.text || ''
  const sentences = text.split(/(?<=[.!?])\s+/).slice(0, max).join(' ').trim()
  return sentences || text.slice(0, 320).trim()
}

// Offline demo answer that draws on retrieved DOCUMENT passages (RAG) when an
// index is available, so Demo mode genuinely "reads the PDF". `results` is the
// output of the retrieval layer; falls back to card-based answers when empty.
function mockAnswerFromContext(question, topic, results) {
  const q = question.toLowerCase()
  const primary = excerptSummary(results, 3)
  if (/mnemonic|memor|remember/.test(q)) {
    const words = tokenize(primary).slice(0, 4)
    const letters = words.map((w) => w[0].toUpperCase()).join('')
    return (
      `Here's a mnemonic drawn from the document on “${topic}”:\n\n` +
      `${letters || 'KEY'} — ${words.join(', ') || 'the core ideas'}.\n\n` +
      `Anchor it to this passage: “${excerptSummary(results, 1)}”`
    )
  }
  if (/(simpl|eli5|beginner|plain|easy|basic)/.test(q)) {
    return `In simple terms, from the document:\n\n${excerptSummary(results, 1)}\n\nMore fully — ${primary}`
  }
  if (/(compare|contrast|differ|versus|\bvs\b)/.test(q) && results.length >= 2) {
    return (
      `Comparing what the document says:\n\n` +
      `• ${excerptSummary([results[0]], 1)}\n` +
      `• ${excerptSummary([results[1]], 1)}`
    )
  }
  if (/(example|instance|real.?world|use case|use-case)/.test(q)) {
    return `Here's a relevant passage from the document:\n\n${primary}\n\nThat's the idea in the source material — picture it applied to a concrete case.`
  }
  // explain / default — quote the top passage, plus a second only when it's
  // nearly as relevant (avoids padding the answer with an off-topic excerpt when
  // just one chunk truly matches).
  const topScore = results[0]?.score || 0
  const strong = results.filter((r) => (r.score || 0) >= topScore * 0.6).slice(0, 2)
  const body = (strong.length ? strong : results.slice(0, 1))
    .map((r) => `• ${excerptSummary([r], 2)}`)
    .join('\n')
  return (
    `Based on the most relevant parts of the document on “${topic}”:\n\n${body}\n\n` +
    `Want me to simplify this, give an example, or turn it into a mnemonic?`
  )
}

function mockAnswer(question, deck, results = null) {
  const topic = deck?.topic || 'this deck'
  const cards = deck?.cards || []
  // Prefer retrieved document passages when the deck has a searchable index.
  if (results && results.length) {
    return mockAnswerFromContext(question, topic, results)
  }
  if (!cards.length) {
    return `I don't have any cards for “${topic}” yet, so there's nothing to draw on. Generate a few flashcards first and I can explain, simplify or quiz you on them.`
  }
  const q = question.toLowerCase()
  const picks = rankCards(question, deck, 3)
  const top = picks[0]

  if (/mnemonic|memor|remember/.test(q)) {
    const terms = [...new Set(picks.map(keyTerm).filter(Boolean))].slice(0, 4)
    const letters = terms.map((t) => t[0].toUpperCase()).join('')
    return (
      `Here's a mnemonic for “${topic}”:\n\n` +
      `${letters || 'KEY'} — ${terms.join(', ') || 'the core ideas'}.\n\n` +
      `Link each letter to its idea: ${terms.map((t) => `${t[0].toUpperCase()} = ${t}`).join('; ')}. ` +
      `Picture them together in one vivid scene to make it stick.`
    )
  }
  if (/(compare|contrast|differ|versus|\bvs\b)/.test(q) && picks.length >= 2) {
    return (
      `Comparing two ideas from “${topic}”:\n\n` +
      `• ${picks[0].question} — ${picks[0].answer}\n` +
      `• ${picks[1].question} — ${picks[1].answer}\n\n` +
      `The first centres on ${keyTerm(picks[0]) || 'one idea'}, while the second is about ${keyTerm(picks[1]) || 'another'}.`
    )
  }
  if (/(example|instance|real.?world|use case|use-case)/.test(q)) {
    return (
      `Here's an example tied to “${keyTerm(top) || topic}”:\n\n` +
      `${top.answer}\n\n` +
      `In practice, picture a situation where ${keyTerm(top) || 'this concept'} is doing the work — that's the idea applied.`
    )
  }
  if (/(simpl|eli5|beginner|plain|easy|basic)/.test(q)) {
    return `In simple terms: ${firstSentence(top.answer)}\n\nFrom your deck — ${top.question} ${top.answer}`
  }
  // explain / default
  const body = picks.slice(0, 2).map((c) => `• ${c.question} ${c.answer}`).join('\n')
  return (
    `Here's what your “${topic}” deck covers on that:\n\n${body}\n\n` +
    `Want me to simplify it, give an example, or turn it into a mnemonic? Just ask.`
  )
}

// Answer a study-assistant question about a deck / PDF.
//   { question, deck, history: Message[], settings, user } -> Promise<string>
// `history` is the prior conversation (user/assistant turns) for follow-up
// context. When the deck has a retrieval index (built from an uploaded PDF), the
// shared RAG layer selects the most relevant document passages and grounds the
// answer in them — otherwise it falls back to the deck's flashcards as before.
// Build the citation list for an answer. Document-grounded answers cite the
// pages/sections of the retrieved passages; topic decks cite the flashcards the
// answer drew on. Returns { kind: 'document' | 'flashcards', items } or null.
function buildSources(retrieved, question, deck) {
  if (retrieved?.mode === 'passages' && retrieved.results?.length) {
    const seen = new Set()
    const items = []
    for (const r of retrieved.results) {
      const page = r.chunk?.page ?? null
      const section = r.chunk?.section ?? null
      const key = page != null ? `p${page}${section ? '/' + section : ''}` : `x${items.length}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push({
        page,
        section,
        snippet: (r.chunk?.text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        score: Math.round((r.score || 0) * 100) / 100,
      })
    }
    return { kind: 'document', items }
  }
  if (retrieved?.mode === 'overview') {
    return { kind: 'document', items: [{ label: 'Document overview (lead pages)' }] }
  }
  const cards = rankCards(question, deck, 3)
  if (cards.length) return { kind: 'flashcards', items: cards.map((c) => ({ label: c.question })) }
  return null
}

// Returns { text, sources, grounded }. `grounded` is true when the answer was
// built from the uploaded document's retrieved passages/overview; `sources`
// lists page/section citations (document) or referenced flashcards (topic deck).
export async function answerAssistant({ question, deck, history = [], settings, user, coach, signal, onToken }) {
  const q = String(question || '').trim()
  if (!q) throw new Error('Ask a question to get started.')
  const provider = liveProvider(settings)

  // 1. Retrieve the most relevant passages from the FULL document via the shared
  //    RAG layer. The query is enriched with recent context so follow-up
  //    questions still retrieve well. Best-effort — null when the deck has no
  //    index (topic decks) or retrieval isn't possible, in which case the
  //    assistant falls back to the flashcards exactly as before.
  const retrievalQuery = buildRetrievalQuery(q, history)
  const retrieved = await retrieveForDeck({ deck, user, query: retrievalQuery, settings, topK: 5, signal })
  throwIfAborted(signal) // don't fire the (costly) answer request after cancel

  // 2. Map prior turns to provider roles for conversation history / follow-ups,
  //    bounded for token safety.
  const prior = (history || [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.text)
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: String(m.text) }))
  const msgs = [...prior, { role: 'user', content: q }]

  // 3. Assemble the system prompt: the coaching snapshot (progress-aware
  //    guidance), then the retrieved document passages (primary source of truth
  //    for content questions), then the deck's flashcards as supplementary
  //    context. Any provider can now both coach and answer from the document.
  const coachBlock = coach
    ? `STUDENT PROGRESS SNAPSHOT:\n${coachContextText(coach)}\n\n`
    : ''
  const sourceHeading =
    retrieved?.mode === 'overview'
      ? 'SOURCE TEXT (excerpt from the start of the full document):'
      : 'SOURCE EXCERPTS (most relevant passages from the full document):'
  const sourceBlock = retrieved ? `${sourceHeading}\n${retrieved.text}\n\n` : ''
  const system = `${buildAssistantSystem(deck, !!retrieved, !!coach)}\n\n${coachBlock}${sourceBlock}FLASHCARDS:\n${deckContext(deck)}`

  // Citations are known from retrieval, independent of the LLM call below.
  const sources = buildSources(retrieved, q, deck)
  const grounded = !!retrieved // answer is grounded in the uploaded document

  let text = null
  if (provider === 'gemini') {
    // If Gemini fails before any text has streamed, answer offline instead.
    let streamed = false
    const tap = onToken
      ? (t) => {
          streamed = true
          onToken(t)
        }
      : undefined
    try {
      text = await geminiChat(system, msgs, { signal, onToken: tap })
    } catch (err) {
      if (!shouldFallBack(err) || streamed || tellLearner(err)) throw err
      console.warn('[AI] Gemini failed; answering offline instead:', err?.message || err)
    }
  }
  if (text === null) {
    // Demo mode — offline. Coaching questions are answered from the progress
    // briefing; questions that call for a visual get a generated diagram / table;
    // everything else falls back to retrieved passages / flashcards. The finished
    // answer is then revealed incrementally so Demo streams like a live provider.
    await delay(300, signal)
    const answer = demoAnswer(q, deck, coach, retrieved)
    text = await streamOut(answer, onToken, signal)
  }
  return { text, sources, grounded }
}

// ---------------------------------------------------------------------------
// Reusable seams for the Adaptive Tutor (src/services/tutor/*).
//
// These expose the exact provider/streaming/citation primitives answerAssistant
// uses, so the tutor orchestrator can reuse them rather than duplicate the AI
// provider abstraction or the RAG citation logic. Purely additive — nothing
// here changes existing behavior.
// ---------------------------------------------------------------------------

// Run one chat completion against the configured provider. Returns the answer
// text (streamed through onToken when given), or null in Demo mode — the caller
// then supplies its own deterministic offline answer. Mirrors the provider
// dispatch inside answerAssistant, including Anthropic's user-first requirement.
export async function runChat({ system, messages, settings, signal, onToken } = {}) {
  if (liveProvider(settings) !== 'gemini') return null // offline — caller answers itself
  let streamed = false
  try {
    return await geminiChat(system, messages, {
      signal,
      onToken: onToken
        ? (t) => {
            streamed = true
            onToken(t)
          }
        : undefined,
    })
  } catch (err) {
    // Nothing shown yet → let the caller give its offline answer instead.
    if (!shouldFallBack(err) || streamed || tellLearner(err)) throw err
    console.warn('[AI] Gemini failed; answering offline instead:', err?.message || err)
    return null
  }
}

// Exposed so the tutor reuses identical citation, retrieval-query and streaming
// behavior (and the same abort semantics) as the classic assistant.
export {
  buildSources,
  buildRetrievalQuery,
  rankCards,
  streamOut as streamText,
  delay as demoDelay,
  throwIfAborted,
}

// Compose the full Demo-mode answer (offline). Split out so it can be streamed.
function demoAnswer(q, deck, coach, retrieved) {
  if (coach && isCoachingQuestion(q)) return coachReply(q, coach)
  // Visuals are built from targeted passages only; the document-lead overview is
  // fed to the text mock so Demo mode still "reads the PDF" when retrieval misses.
  const visual = maybeVisual({ question: q, deck, results: retrieved?.results })
  if (visual) return visual
  const demoResults = retrieved?.results?.length
    ? retrieved.results
    : retrieved?.text
      ? [{ chunk: { text: retrieved.text }, score: 0.05 }]
      : null
  return mockAnswer(q, deck, demoResults)
}

// ---------------------------------------------------------------------------
// Quiz distractors (optional AI enrichment)
//
// Quiz mode normally draws wrong answers from OTHER cards in the deck. On a
// small deck that pool is thin, so the choices are few and often obviously
// wrong. generateQuizDistractors() asks the provider for plausible-but-wrong
// answers written against each specific card; quiz.js tops up anything missing
// from the card-based pool, so this is purely additive.
//
// Everything here is best-effort: Demo mode (no key), a provider error, an
// unparseable reply or an abort all resolve to null and the quiz builds exactly
// as it did before. Results are cached per deck content, so restarting or
// retrying a quiz never re-requests.
// ---------------------------------------------------------------------------
const DISTRACTORS_PER_CARD = 3
const MAX_DISTRACTOR_CARDS = 20 // bound the request; small decks are far under this

// deck fingerprint -> Promise<{ [cardIndex]: string[] } | null>. The in-flight
// promise is cached (not just the result) so a re-render mid-request reuses it
// instead of firing a second one.
const distractorCache = new Map()

// djb2 — a cheap content hash so edited cards invalidate the cache naturally.
function hashString(str) {
  let h = 5381
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function distractorCacheKey(deck, provider) {
  const cards = (deck?.cards || []).slice(0, MAX_DISTRACTOR_CARDS)
  const body = cards.map((c) => `${c?.question}»${c?.answer}`).join('|')
  return `${provider}:${deck?.id || 'anon'}:${cards.length}:${hashString(body)}`
}

const DISTRACTOR_SYSTEM =
  'You write multiple-choice quiz distractors. For each flashcard you are given, ' +
  `produce exactly ${DISTRACTORS_PER_CARD} INCORRECT answers that a student might ` +
  'plausibly choose. Rules: every distractor must be clearly wrong but believable ' +
  'for the topic; match the correct answer in length, tone and format; never ' +
  'paraphrase or restate the correct answer; never use "none/all of the above". ' +
  'Reply with JSON only — an array of {"i": <card index>, "distractors": ["…","…","…"]} ' +
  'and nothing else.'

function buildDistractorPrompt(deck, cards) {
  const list = cards
    .map((c, i) => `${i}. Q: ${c.question}\n   CORRECT: ${c.answer}`)
    .join('\n')
  return `Topic: ${deck?.topic || 'general study'}\n\nFlashcards:\n${list}\n\nReturn one entry per card index above.`
}

// Parse the model's reply into `{ [cardIndex]: string[] }`, dropping anything
// malformed or accidentally equal to the correct answer.
function parseDistractors(text, cards) {
  if (!text) return null
  const cleaned = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  let data
  try {
    data = JSON.parse(cleaned)
  } catch {
    const match = cleaned.match(/\[[\s\S]*\]/)
    if (!match) return null
    try {
      data = JSON.parse(match[0])
    } catch {
      return null
    }
  }
  if (!Array.isArray(data)) return null

  const out = {}
  for (const entry of data) {
    const i = Number(entry?.i)
    const card = cards[i]
    if (!card || !Array.isArray(entry?.distractors)) continue
    const correct = String(card.answer ?? '').trim().toLowerCase()
    const seen = new Set([correct])
    const list = []
    for (const raw of entry.distractors) {
      const s = String(raw ?? '').trim()
      const key = s.toLowerCase()
      if (!s || seen.has(key)) continue
      seen.add(key)
      list.push(s)
    }
    if (list.length) out[i] = list
  }
  return Object.keys(out).length ? out : null
}

// Ask the configured provider for distractors for `deck`. Resolves to
// `{ [cardIndex]: string[] }`, or null when unavailable for any reason — the
// caller treats null as "use the card-based pool", i.e. the original behaviour.
export async function generateQuizDistractors({ deck, settings, signal } = {}) {
  const provider = liveProvider(settings)
  const cards = (deck?.cards || []).slice(0, MAX_DISTRACTOR_CARDS)
  // Demo mode has no provider to ask, so there is nothing to enrich with.
  if (provider !== 'gemini') return null
  if (!cards.length) return null

  const key = distractorCacheKey(deck, provider)
  const cached = distractorCache.get(key)
  if (cached) return cached

  const prompt = buildDistractorPrompt(deck, cards)
  // Note: no `signal` on the request itself — an abort would otherwise poison
  // the shared cache entry for every later caller. The component ignores a late
  // result instead; the request is small and completes on its own.
  const pending = (async () => {
    const text = await geminiChat(DISTRACTOR_SYSTEM, [{ role: 'user', content: prompt }])
    return parseDistractors(text, cards)
  })().catch(() => {
    // Failed lookups aren't cached — a later attempt may succeed.
    distractorCache.delete(key)
    return null
  })

  distractorCache.set(key, pending)
  const result = await pending
  throwIfAborted(signal)
  return result
}

// Generate flashcards from a block of source content (e.g. extracted PDF text).
// Large content is chunked to stay under token limits, and the cards from every
// chunk are merged (and de-duplicated) into a single list.
// onProgress({ current, total }) reports which chunk is being processed.
// `total` (pasted text) caps the whole deck at that many cards, spread across
// sections; without it (PDFs) each section yields up to `cardCount` cards.
// `sourceLabel` names the source in error messages ('PDF' | 'text').
export async function generateFlashcardsFromContent(
  content,
  settings,
  { onProgress, onFallback, total, sourceLabel = 'PDF' } = {},
) {
  const opts = generationOptions(settings)
  let provider = liveProvider(settings)
  const what = sourceLabel === 'PDF' ? 'The PDF did not' : 'The text does not'

  if ((content || '').trim().length < 30) {
    throw new Error(`${what} contain enough readable text to generate flashcards.`)
  }

  const chunks = chunkText(content)
  const perChunk = total ? Math.max(3, Math.ceil(total / chunks.length)) : opts.count
  const merged = []
  const seen = new Set()

  for (let i = 0; i < chunks.length; i++) {
    if (onProgress) onProgress({ current: i + 1, total: chunks.length })

    let cards = null
    if (provider === 'gemini') {
      try {
        cards = await geminiGenerate(buildContentPrompt(chunks[i], perChunk, opts))
      } catch (err) {
        if (!shouldFallBack(err)) throw err
        // Keep the Gemini cards made so far; build the rest offline.
        console.warn('[AI] Gemini failed; building the remaining sections offline:', err?.message || err)
        onFallback?.(fallbackReason(err))
        provider = 'demo'
      }
    }
    if (!cards) {
      await delay(500)
      cards = mockGenerateFromContent(chunks[i], perChunk, opts)
    }

    for (const card of cards) {
      const key = card.question.trim().toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(card)
      }
    }
  }

  if (!merged.length) {
    throw new Error(
      sourceLabel === 'PDF'
        ? 'No cards could be generated from this PDF. Try a different file or page range.'
        : 'No cards could be generated from this text. Try pasting a longer passage.',
    )
  }
  return total ? merged.slice(0, total) : merged
}
