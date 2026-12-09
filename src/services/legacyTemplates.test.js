import { describe, it, expect } from 'vitest'
import { isTemplateDeck } from './legacyTemplates.js'

// Cards exactly as the old offline topic generator produced them.
const qa = [
  { question: 'What is French Revolution in simple terms?', answer: 'French Revolution is a key concept; in short, it refers to the core idea and the problems it helps solve.' },
  { question: 'What are the main components of French Revolution?', answer: 'The main parts of French Revolution work together as a system, each handling a distinct responsibility.' },
  { question: 'What trade-offs does French Revolution force you to make?', answer: 'French Revolution usually trades simplicity against flexibility; the right balance depends on scale and constraints.' },
]
const cloze = [
  { question: 'French Revolution is a key concept; in short, it refers to the core idea and the _____ it helps solve.', answer: 'problems' },
  { question: 'Ask what problem French Revolution solves, how it works, and where it is most _____.', answer: 'useful' },
]

describe('old template-deck detection', () => {
  it('flags Q&A, definition and fill-in-the-blank template decks', () => {
    expect(isTemplateDeck({ topic: 'French Revolution', source: 'topic', cards: qa })).toBe(true)
    expect(isTemplateDeck({ topic: 'French Revolution', cards: cloze })).toBe(true)
    const defs = qa.map((c, i) => ({ question: ['French Revolution', 'The core principle of French Revolution', 'A key component of French Revolution'][i], answer: c.answer }))
    expect(isTemplateDeck({ topic: 'French Revolution', source: 'topic', cards: defs })).toBe(true)
  })

  it('still flags a template deck after it was renamed', () => {
    expect(isTemplateDeck({ topic: 'My history deck', source: 'topic', cards: qa })).toBe(true)
  })

  it('never flags real, mixed, PDF, text or empty decks', () => {
    const real = [
      { question: 'When did the French Revolution begin?', answer: '1789' },
      { question: 'The fortress stormed on 14 July 1789 was the _____.', answer: 'Bastille' },
    ]
    expect(isTemplateDeck({ topic: 'French Revolution', source: 'topic', cards: real })).toBe(false)
    expect(isTemplateDeck({ topic: 'French Revolution', source: 'topic', cards: [...qa, real[0]] })).toBe(false) // edited
    expect(isTemplateDeck({ topic: 'X', source: 'pdf', cards: qa })).toBe(false)
    expect(isTemplateDeck({ topic: 'X', source: 'text', cards: qa })).toBe(false)
    expect(isTemplateDeck({ topic: 'X', source: 'topic', cards: [] })).toBe(false)
    expect(isTemplateDeck(null)).toBe(false)
  })
})
