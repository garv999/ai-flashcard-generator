import { describe, it, expect } from 'vitest'
import { loadSets, saveSets, loadSettings, filterDecks, deckToCsv, deckFileName } from './storage.js'
import { dashboardTrends } from '../services/analytics.js'

describe('utils/storage — defensive persistence boundaries', () => {
  it('loadSets returns [] when nothing is stored', () => {
    expect(loadSets()).toEqual([])
  })

  it('loadSets round-trips a real array', () => {
    saveSets([{ id: 'a', topic: 'T', cards: [] }])
    expect(loadSets()).toEqual([{ id: 'a', topic: 'T', cards: [] }])
  })

  it('loadSets never returns a non-array from corrupted/edited storage', () => {
    // valid JSON but not an array (e.g. manually edited) -> must fall back to []
    localStorage.setItem('aifc.sets', '{}')
    expect(Array.isArray(loadSets())).toBe(true)
    expect(loadSets()).toEqual([])
    localStorage.setItem('aifc.sets', 'null')
    expect(loadSets()).toEqual([])
    localStorage.setItem('aifc.sets', '42')
    expect(loadSets()).toEqual([])
    // invalid JSON
    localStorage.setItem('aifc.sets', 'not json {')
    expect(loadSets()).toEqual([])
  })

  it('loadSettings merges defaults and strips any persisted apiKey', () => {
    localStorage.setItem('aifc.settings', JSON.stringify({ cardCount: 15, apiKey: 'secret' }))
    const s = loadSettings()
    expect(s.provider).toBe('gemini') // default preserved (real AI by default)
    expect(s.cardCount).toBe(15) // override applied
    expect(s.apiKey).toBeUndefined() // key never surfaced
  })

  it('loadSettings moves the old auto-saved demo default to Gemini, but keeps an explicit choice', () => {
    localStorage.setItem('aifc.settings', JSON.stringify({ provider: 'demo', cardCount: 10 }))
    expect(loadSettings().provider).toBe('gemini')
    localStorage.setItem('aifc.settings', JSON.stringify({ provider: 'demo', providerChosen: true }))
    expect(loadSettings().provider).toBe('demo')
  })
})

describe('deck organisation — filters, export, trends', () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = new Date(2026, 11, 8, 12).getTime()
  const iso = (ms) => new Date(ms).toISOString()
  const decks = [
    { id: 'old', topic: 'Old', cards: [{}, {}], createdAt: iso(now - 30 * DAY) },
    { id: 'pin', topic: 'Pinned', cards: [{}], createdAt: iso(now - 20 * DAY), pinned: true },
    { id: 'arc', topic: 'Archived', cards: [{}], createdAt: iso(now - 1 * DAY), archived: true },
    { id: 'new', topic: 'New', cards: [{}, {}, {}], createdAt: iso(now - 2 * DAY) },
    { id: 'studied', topic: 'Studied', cards: [{}], createdAt: iso(now - 40 * DAY), lastStudiedAt: iso(now - 1 * DAY) },
  ]
  const ids = (list) => list.map((d) => d.id)

  it('All hides archived decks and puts pinned first', () => {
    expect(ids(filterDecks(decks, 'All', now))).toEqual(['pin', 'old', 'new', 'studied'])
  })
  it('Pinned shows only pinned, non-archived decks', () => {
    expect(ids(filterDecks(decks, 'Pinned', now))).toEqual(['pin'])
    expect(filterDecks([{ id: 'x', pinned: true, archived: true }], 'Pinned', now)).toEqual([])
  })
  it('Recent shows decks created or studied in the last 7 days, newest activity first', () => {
    expect(ids(filterDecks(decks, 'Recent', now))).toEqual(['studied', 'new'])
  })
  it('Archived shows only archived decks', () => {
    expect(ids(filterDecks(decks, 'Archived', now))).toEqual(['arc'])
  })
  it('exports a deck as quoted CSV with a safe file name', () => {
    const csv = deckToCsv({ cards: [{ question: 'What is "X"?', answer: 'A, B' }] })
    expect(csv).toBe('"question","answer"\r\n"What is ""X""?","A, B"\r\n')
    expect(deckFileName({ topic: 'React: Hooks / State!' })).toBe('React-Hooks-State.csv')
  })
  it('dashboardTrends uses real data: library growth, reviews and recall per day', () => {
    const today = new Date(now)
    const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const stats = { days: { [key(today)]: { r: 4, a: 1, h: 0, g: 2, e: 1 } } }
    const t = dashboardTrends(decks, stats, now)
    expect(t.decks).toHaveLength(7)
    expect(t.decks[0]).toBe(3) // old, pin, studied existed a week ago
    expect(t.decks[6]).toBe(5) // + new + arc
    expect(t.cards[6]).toBe(8)
    expect(t.reviews).toEqual([0, 0, 0, 0, 0, 0, 4])
    expect(t.recall.slice(0, 6).every((v) => v === null)).toBe(true)
    expect(t.recall[6]).toBe(0.75)
    // Empty library, no reviews → nothing to draw.
    const empty = dashboardTrends([], { days: {} }, now)
    expect(empty.reviews.every((r) => r === 0)).toBe(true)
    expect(empty.recall.every((v) => v === null)).toBe(true)
  })
})
