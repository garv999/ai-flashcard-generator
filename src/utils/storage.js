// Lightweight wrappers around localStorage for persisting flashcard sets
// and user settings. All data stays in the browser — no backend required.

const SETS_KEY = 'aifc.sets'
const SETTINGS_KEY = 'aifc.settings'
const THEME_KEY = 'aifc.theme'

const DEFAULT_SETTINGS = {
  // Real AI by default. The app still falls back to the offline preview ('demo')
  // when Gemini isn't configured on the server or the visitor hits the limit.
  provider: 'gemini', // 'gemini' | 'demo'
  cardCount: 10, // cards per deck (per section for PDFs), 5-20
  difficulty: 'intermediate', // 'beginner' | 'intermediate' | 'advanced'
  cardStyle: 'qa', // 'qa' | 'definitions' | 'cloze' (fill-in-the-blank)
}

function safeParse(raw, fallback) {
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

export function loadSets() {
  // Guarantee an array even if aifc.sets was manually edited / corrupted to a
  // valid-but-non-array value (e.g. {} or null) — the app maps/filters over it.
  const parsed = safeParse(localStorage.getItem(SETS_KEY), [])
  return Array.isArray(parsed) ? parsed : []
}

export function saveSets(sets) {
  localStorage.setItem(SETS_KEY, JSON.stringify(sets))
}

// Remove locally-stored decks (used after migrating Demo data to Firestore).
export function clearSets() {
  localStorage.removeItem(SETS_KEY)
}

export function loadSettings() {
  // Strip any legacy apiKey that older builds may have persisted — provider keys
  // now live server-side and must never be kept in the browser.
  const { apiKey, ...saved } = safeParse(localStorage.getItem(SETTINGS_KEY), {})
  // Older builds saved the old default ('demo') for every visitor. Only keep a
  // saved provider the visitor actually picked in Settings (providerChosen).
  if (!saved.providerChosen) delete saved.provider
  return { ...DEFAULT_SETTINGS, ...saved }
}

export function saveSettings(settings) {
  // Never persist an API key, even if one is somehow present on the object.
  const { apiKey, ...safe } = settings || {}
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(safe))
}

// ---- Deck organisation (pin / archive / recent) ----
export const RECENT_DAYS = 7

// When a deck was last touched: studied or created, whichever is later (ms).
export function deckActivity(deck) {
  const t = Math.max(Date.parse(deck?.lastStudiedAt) || 0, Date.parse(deck?.createdAt) || 0)
  return t
}

// Filter the deck list for a dashboard chip.
//   All      : every deck that isn't archived, pinned first
//   Pinned   : pinned (not archived)
//   Recent   : created or studied in the last 7 days, most recent first
//   Archived : archived decks
export function filterDecks(decks, filter = 'All', now = Date.now()) {
  const list = (Array.isArray(decks) ? decks : []).map((d, i) => ({ d, i }))
  const stable = (a, b) => a.i - b.i
  let out
  if (filter === 'Archived') {
    out = list.filter(({ d }) => d.archived).sort(stable)
  } else if (filter === 'Pinned') {
    out = list.filter(({ d }) => d.pinned && !d.archived).sort(stable)
  } else if (filter === 'Recent') {
    const since = now - RECENT_DAYS * 24 * 60 * 60 * 1000
    out = list
      .filter(({ d }) => !d.archived && deckActivity(d) >= since)
      .sort((a, b) => deckActivity(b.d) - deckActivity(a.d) || stable(a, b))
  } else {
    out = list.filter(({ d }) => !d.archived).sort((a, b) => (b.d.pinned ? 1 : 0) - (a.d.pinned ? 1 : 0) || stable(a, b))
  }
  return out.map(({ d }) => d)
}

// A deck as CSV (question,answer) — imports straight into Anki, Quizlet or a
// spreadsheet. Fields are quoted and inner quotes doubled (RFC 4180).
export function deckToCsv(deck) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const rows = (deck?.cards || []).map((c) => `${q(c.question)},${q(c.answer)}`)
  return ['"question","answer"', ...rows].join('\r\n') + '\r\n'
}

// Safe file name from a deck title.
export function deckFileName(deck, ext = 'csv') {
  const base = String(deck?.topic || 'deck')
    .replace(/[^\w\s-]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60)
  return `${base || 'deck'}.${ext}`
}

// Simple unique id without external dependencies.
export function makeId() {
  return 'id-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

// ---- Theme (light / dark) ----
// index.html applies the saved theme (or the device setting) before first paint;
// these helpers read and switch it afterwards.
export function getTheme() {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

export function setTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light'
  document.documentElement.setAttribute('data-theme', t)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0e0e10' : '#f5f5f7')
  try {
    localStorage.setItem(THEME_KEY, t)
  } catch {
    /* storage unavailable (private mode / quota) — the choice lasts this visit */
  }
  return t
}

export function toggleTheme() {
  return setTheme(getTheme() === 'dark' ? 'light' : 'dark')
}
