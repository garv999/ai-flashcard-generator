import { useEffect, useRef, useState } from 'react'
import {
  ArchiveIcon,
  CardsIcon,
  DownloadIcon,
  LayersIcon,
  MoreIcon,
  PencilIcon,
  PinIcon,
  SparklesIcon,
  TrashIcon,
} from './Icons.jsx'
import { deckDueCount } from '../services/srs.js'
import { dashboardTrends, totals } from '../services/analytics.js'
import { deckActivity, deckFileName, deckToCsv, filterDecks } from '../utils/storage.js'
import useSemanticSearch from '../hooks/useSemanticSearch.js'

// Sparkline of real values (oldest → newest; null = no data that day). Draws
// nothing — just keeps the card's height — when there's no data at all.
function Spark({ values, tone = 'accent', label }) {
  const n = values.length
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => v != null)
  if (!pts.length) return <span className="dstat-spark dstat-spark-empty" aria-hidden="true" />
  const max = Math.max(...pts.map(([, v]) => v))
  const x = (i) => (n > 1 ? (i / (n - 1)) * 96 : 48)
  const y = (v) => 24 - (max > 0 ? v / max : 0) * 20
  const d = pts.map(([i, v], k) => `${k === 0 ? 'M' : 'L'} ${x(i)} ${y(v)}`).join(' ')
  return (
    <svg className={`dstat-spark tone-${tone}`} viewBox="0 0 96 26" preserveAspectRatio="none" role="img" aria-label={label}>
      <title>{label}</title>
      {pts.length > 1 ? (
        <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      ) : (
        <circle cx={x(pts[0][0])} cy={y(pts[0][1])} r="2.5" fill="currentColor" />
      )}
    </svg>
  )
}

// A deck's colour tile cycles through the palette so the grid reads like the
// reference, keyed off the deck's position (stable per list order).
const TILE_TONES = ['indigo', 'green', 'amber', 'blue']

function downloadDeck(set) {
  const blob = new Blob([deckToCsv(set)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = deckFileName(set, 'csv')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function DeckCard({ set, index, isActive, onSelect, onDelete, onUpdate }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(set.topic || '')
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const inputRef = useRef(null)

  const total = set.cards?.length || 0
  const due = deckDueCount(set, Date.now())
  // Progress = share of the deck that is NOT currently due for review.
  const pct = total ? Math.round(((total - due) / total) * 100) : 0

  // Close the menu on outside click / Escape; focus its first item on open.
  useEffect(() => {
    if (!menuOpen) return undefined
    menuRef.current?.querySelector('[role="menuitem"]')?.focus()
    const onDown = (e) => {
      if (!rootRef.current?.contains(e.target)) setMenuOpen(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setMenuOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  useEffect(() => {
    if (renaming) inputRef.current?.select()
  }, [renaming])

  // Arrow keys move between menu items.
  function onMenuKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(menuRef.current?.querySelectorAll('[role="menuitem"]') || [])]
    const i = items.indexOf(document.activeElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length
    items[next]?.focus()
  }

  function act(fn) {
    setMenuOpen(false)
    fn()
  }

  function startRename() {
    setName(set.topic || '')
    setRenaming(true)
  }

  function finishRename(save) {
    const next = name.trim().slice(0, 120)
    if (save && next && next !== set.topic) onUpdate(set.id, { topic: next })
    setRenaming(false)
  }

  function confirmDelete() {
    if (window.confirm(`Delete "${set.topic}"? This can't be undone.`)) onDelete(set.id)
  }

  const tile = (
    <span className={`ddeck-tile tone-${TILE_TONES[index % TILE_TONES.length]}`} aria-hidden="true">
      <CardsIcon />
    </span>
  )
  const meta = (
    <>
      <span className="ddeck-sub">
        {total} card{total === 1 ? '' : 's'}
        {set.source === 'pdf' && <span className="ddeck-badge">PDF</span>}
        {set.source === 'text' && <span className="ddeck-badge">NOTES</span>}
        {set.archived && <span className="ddeck-badge muted">Archived</span>}
      </span>
      <span className="ddeck-track">
        <span className="ddeck-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="ddeck-pct">{pct}%</span>
    </>
  )

  return (
    <article ref={rootRef} className={`ddeck${isActive ? ' active' : ''}${menuOpen ? ' menu-open' : ''}`}>
      {renaming ? (
        <div className="ddeck-hit">
          {tile}
          <form
            className="ddeck-rename"
            onSubmit={(e) => {
              e.preventDefault()
              finishRename(true)
            }}
          >
            <input
              ref={inputRef}
              value={name}
              maxLength={120}
              aria-label="Deck name"
              onChange={(e) => setName(e.target.value)}
              onBlur={() => finishRename(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  finishRename(false)
                }
              }}
            />
          </form>
          {meta}
        </div>
      ) : (
        <button type="button" className="ddeck-hit" onClick={() => onSelect(set.id)} aria-current={isActive ? 'true' : undefined}>
          {tile}
          <span className="ddeck-title" title={set.topic}>
            {set.pinned && <PinIcon className="ddeck-pin" aria-label="Pinned" />}
            {set.topic}
          </span>
          {meta}
        </button>
      )}

      <button
        ref={triggerRef}
        type="button"
        className="ddeck-menu"
        aria-label={`Deck options: ${set.topic}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="Deck options"
        onClick={() => setMenuOpen((o) => !o)}
      >
        <MoreIcon />
      </button>

      {menuOpen && (
        <div ref={menuRef} className="ddeck-pop" role="menu" aria-label={`Options for ${set.topic}`} onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" onClick={() => act(startRename)}>
            <PencilIcon /> Rename
          </button>
          <button type="button" role="menuitem" onClick={() => act(() => onUpdate(set.id, { pinned: !set.pinned }))}>
            <PinIcon /> {set.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button type="button" role="menuitem" onClick={() => act(() => onUpdate(set.id, { archived: !set.archived }))}>
            <ArchiveIcon /> {set.archived ? 'Unarchive' : 'Archive'}
          </button>
          <button type="button" role="menuitem" onClick={() => act(() => downloadDeck(set))}>
            <DownloadIcon /> Export CSV
          </button>
          <span className="ddeck-pop-sep" role="separator" />
          <button type="button" role="menuitem" className="danger" onClick={() => act(confirmDelete)}>
            <TrashIcon /> Delete
          </button>
        </div>
      )}
    </article>
  )
}

const FILTERS = ['All', 'Pinned', 'Recent', 'Archived']
const FILTER_EMPTY = {
  All: 'All your decks are archived — open the Archived filter to see them.',
  Pinned: 'No pinned decks yet. Use a deck’s ⋮ menu to pin it here.',
  Recent: 'Nothing created or studied in the last 7 days.',
  Archived: 'No archived decks.',
}

export default function DashboardHome({
  sets,
  stats,
  activeId,
  user,
  query = '',
  searchMode = 'keyword',
  settings,
  onSelect,
  onDelete,
  onUpdateDeck,
  onNewDeck,
}) {
  const [filter, setFilter] = useState('All')

  // Semantic ranking runs only in semantic mode (async; keyword stays instant).
  const { matchIds, loading: semLoading, failed: semFailed } = useSemanticSearch(
    query,
    searchMode === 'semantic',
    sets,
    settings,
  )

  // Stats reflect the WHOLE library, not the current search.
  const deckCount = sets.length
  const cardCount = sets.reduce((n, s) => n + (s.cards?.length || 0), 0)
  const due = sets.reduce((n, s) => n + deckDueCount(s, Date.now()), 0)
  const mastery = cardCount ? Math.round(((cardCount - due) / cardCount) * 100) : 0
  const reviews = totals(stats).reviews
  const trend = dashboardTrends(sets, stats, Date.now())
  const hasReviews = trend.reviews.some((r) => r > 0)
  const returning = sets.length > 0

  const first = (user?.displayName || '').split(' ')[0]

  const q = query.trim().toLowerCase()

  // Keyword search: a deck matches when the query appears in its topic OR in any
  // of its flashcards' question/answer text. Case-insensitive.
  const keywordSets = q
    ? sets.filter(
        (s) =>
          s.topic?.toLowerCase().includes(q) ||
          (s.cards || []).some(
            (c) => c.question?.toLowerCase().includes(q) || c.answer?.toLowerCase().includes(q),
          ),
      )
    : sets

  // Semantic search: order decks by vector-similarity ranking (matchIds). Falls
  // back to keyword when embeddings failed or the pass hasn't resolved yet.
  const semanticActive = searchMode === 'semantic' && !!q && !semFailed
  let visibleSets = keywordSets
  if (semanticActive && matchIds) {
    const byId = new Map(sets.map((s) => [s.id, s]))
    visibleSets = matchIds.map((id) => byId.get(id)).filter(Boolean)
  }

  // Continue Studying: the two most recently touched (non-archived) matches.
  const recent = [...filterDecks(visibleSets, 'All')].sort((a, b) => deckActivity(b) - deckActivity(a)).slice(0, 2)
  // The deck grid: search results, then the selected filter chip.
  const searched = visibleSets
  visibleSets = filterDecks(searched, filter)

  return (
    <>
      <header className="dhead">
        <h1>
          {returning ? 'Welcome back' : 'Welcome'}
          {first ? `, ${first}` : ''} <span aria-hidden="true">👋</span>
        </h1>
        <p>
          {returning
            ? 'Let’s continue your learning journey.'
            : 'Generate your first deck from a topic or a PDF to get started.'}
        </p>
      </header>

      <section className="dstats" aria-label="Library at a glance">
        <article className="dstat">
          <strong>{deckCount}</strong>
          <span>Decks</span>
          <Spark values={deckCount ? trend.decks : []} label="Decks over the last 7 days" />
        </article>
        <article className="dstat">
          <strong>{cardCount.toLocaleString()}</strong>
          <span>Flashcards</span>
          <Spark values={deckCount ? trend.cards : []} tone="violet" label="Flashcards over the last 7 days" />
        </article>
        <article className="dstat">
          <strong>{mastery}%</strong>
          <span>Avg. Mastery</span>
          <Spark values={trend.recall} tone="blue" label="Recall rate per day, last 7 days" />
        </article>
        <article className="dstat">
          <strong>{reviews.toLocaleString()}</strong>
          <span>Reviews</span>
          <Spark values={hasReviews ? trend.reviews : []} tone="amber" label="Reviews per day, last 7 days" />
        </article>
      </section>

      {recent.length > 0 && (
        <section className="dsection" aria-label="Continue studying">
          <div className="dsection-head">
            <h2>Continue Studying</h2>
          </div>
          <div className="dcontinue">
            {recent.map((set, i) => {
              const total = set.cards?.length || 0
              const d = deckDueCount(set, Date.now())
              const pct = total ? Math.round(((total - d) / total) * 100) : 0
              return (
                <button key={set.id} type="button" className="dcont" onClick={() => onSelect(set.id)}>
                  <span className={`ddeck-tile tone-${TILE_TONES[i % TILE_TONES.length]}`} aria-hidden="true">
                    <LayersIcon />
                  </span>
                  <span className="dcont-copy">
                    <strong title={set.topic}>{set.topic}</strong>
                    <em>
                      {total} card{total === 1 ? '' : 's'}
                    </em>
                    <span className="ddeck-track">
                      <span className="ddeck-fill" style={{ width: `${pct}%` }} />
                    </span>
                  </span>
                  <span className="dcont-pct">{pct}%</span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      <section className="dsection" id="decks" aria-label="Your decks">
        <div className="dsection-head">
          <h2>
            Your Decks
            {semanticActive && (
              <span className="dsearch-tag" aria-live="polite">
                {semLoading ? 'searching by meaning…' : 'semantic results'}
              </span>
            )}
          </h2>
          <button type="button" className="dnew" onClick={onNewDeck}>
            <SparklesIcon />
            New Deck
          </button>
        </div>

        <div className="dchips" role="group" aria-label="Filter decks">
          {FILTERS.map((c) => (
            <button
              key={c}
              type="button"
              className={`dchip${filter === c ? ' active' : ''}`}
              onClick={() => setFilter(c)}
              aria-pressed={filter === c}
            >
              {c}
            </button>
          ))}
        </div>

        {sets.length === 0 ? (
          <p className="dempty">No decks yet — generate one below to get started.</p>
        ) : q && searched.length === 0 ? (
          <p className="dempty">No decks, topics or cards match &ldquo;{query.trim()}&rdquo;.</p>
        ) : visibleSets.length === 0 ? (
          <p className="dempty">
            {q ? `No ${filter.toLowerCase()} decks match “${query.trim()}”.` : FILTER_EMPTY[filter]}
          </p>
        ) : (
          <div className="ddeck-grid">
            {visibleSets.map((set, i) => (
              <DeckCard
                key={set.id}
                set={set}
                index={i}
                isActive={set.id === activeId}
                onSelect={onSelect}
                onDelete={onDelete}
                onUpdate={onUpdateDeck}
              />
            ))}
          </div>
        )}
      </section>
    </>
  )
}
