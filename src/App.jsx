import { useCallback, useState, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import Header from './components/Header.jsx'
import Ambient from './components/Ambient.jsx'
import CinematicHero from './components/CinematicHero.jsx'
import GeneratePanel from './components/TopicForm.jsx'
import DashboardNav from './components/DashboardNav.jsx'
import DashboardHome from './components/DashboardHome.jsx'
import DashboardAside from './components/DashboardAside.jsx'
import StudyView from './components/StudyView.jsx'
import SettingsModal from './components/SettingsModal.jsx'
import AuthModal from './components/AuthModal.jsx'
import AnalyticsModal from './components/AnalyticsModal.jsx'
import LearningIntelligenceModal from './components/LearningIntelligenceModal.jsx'
import ChatAssistant from './components/ChatAssistant.jsx'
import { AlertIcon, LogInIcon, CloseIcon } from './components/Icons.jsx'
import { generateFlashcards, generateFlashcardsFromContent } from './services/aiService.js'
import { fetchProviderStatus, getAiStatus, subscribeAiStatus } from './services/aiProxy.js'
import { schedule } from './services/srs.js'
import { isTemplateDeck } from './services/legacyTemplates.js'
import { recordReviewEvent } from './services/ml/index.js'
import {
  recordReviewEvaluation,
  attributeRecommendationOutcome,
} from './services/ml/evaluation/index.js'
import { foldQuizResult } from './services/quiz.js'
import { foldExamResult } from './services/exam/index.js'
import {
  loadLocalChats,
  loadAllChats,
  clearLocalChats,
  migrateLocalChats,
  deleteLocalChat,
  deleteChat,
} from './services/chat.js'
import { recordReview, loadLocalStats, saveLocalStats } from './services/analytics.js'
import {
  createAndSaveIndex,
  deleteIndex,
  migrateLocalIndexes,
  clearLocalIndexes,
} from './services/retrieval.js'
import { useAuth } from './hooks/useAuth.js'
import useBackgroundParallax from './hooks/useBackgroundParallax.js'
import useSmoothScroll from './hooks/useSmoothScroll.js'
import {
  subscribeToDecks,
  saveDeck,
  deleteDeck,
  migrateLocalDecks,
} from './services/decks.js'
import {
  loadSets,
  saveSets,
  clearSets,
  loadSettings,
  saveSettings,
  makeId,
} from './utils/storage.js'

function LoadingState({ label = 'Generating your flashcards…' }) {
  return (
    <div className="loading-state" aria-busy="true" aria-live="polite">
      <div className="loading-head">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-pill" />
      </div>
      <div className="skeleton skeleton-card">
        <div className="spinner" />
        <p className="loading-label">{label}</p>
      </div>
    </div>
  )
}

// Live view of the shared AI status (Gemini configured? visitor over the hourly
// limit?). Re-renders when the limit window ends so Gemini comes back by itself.
function useAiStatus() {
  const status = useSyncExternalStore(subscribeAiStatus, getAiStatus)
  const [, setTick] = useState(0)
  useEffect(() => {
    fetchProviderStatus() // learn whether Gemini is configured + remaining budget
  }, [])
  useEffect(() => {
    const wait = status.limitedUntil - Date.now()
    if (wait <= 0) return undefined
    const t = setTimeout(() => setTick((n) => n + 1), Math.min(wait + 500, 2 ** 31 - 1))
    return () => clearTimeout(t)
  }, [status.limitedUntil])
  return status
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export default function App() {
  const { user, authReady, logout } = useAuth()
  useBackgroundParallax()
  const { scrollTo } = useSmoothScroll()

  const [sets, setSets] = useState([])
  const [settings, setSettings] = useState(loadSettings)
  const [activeId, setActiveId] = useState(null)
  const [loading, setLoading] = useState(false) // card generation in-flight
  const [genProgress, setGenProgress] = useState('') // progress label during generation
  const [decksLoading, setDecksLoading] = useState(false) // cloud decks loading
  const [error, setError] = useState('')
  const [retryTopic, setRetryTopic] = useState('') // topic to retry after a failed generation
  const [showSettings, setShowSettings] = useState(false)
  const [showAuth, setShowAuth] = useState(false)
  const [showAnalytics, setShowAnalytics] = useState(false)
  const [showIntelligence, setShowIntelligence] = useState(false)
  const [showCoach, setShowCoach] = useState(false) // general AI Coach chat
  // Stable, so the chat's Escape/focus effect doesn't re-run on every render.
  const closeCoach = useCallback(() => setShowCoach(false), [])
  const [insightChats, setInsightChats] = useState({}) // conversations for AI-interaction analysis
  const [authBusy, setAuthBusy] = useState(false) // logout in-flight
  const [stats, setStats] = useState(loadLocalStats) // study analytics (device-local)
  const [cloudWarning, setCloudWarning] = useState(false) // cloud sync degraded
  const [coachNav, setCoachNav] = useState(null) // study-coach navigation request
  const [query, setQuery] = useState('') // dashboard search (decks / topics / cards)
  const [searchMode, setSearchMode] = useState('keyword') // 'keyword' | 'semantic'

  // Settings stay device-local (provider choice + card count; never a key).
  useEffect(() => saveSettings(settings), [settings])

  // Which AI actually runs: Gemini when selected and usable, else the offline
  // preview. `previewReason` says why we're in preview (null when on Gemini).
  const aiStatus = useAiStatus()
  const [aiNotice, setAiNotice] = useState(null) // one-off fallback notice
  const limited = aiStatus.limitedUntil > Date.now()
  const previewReason =
    settings.provider === 'demo'
      ? 'chosen'
      : aiStatus.configured === false
        ? 'unconfigured'
        : limited
          ? 'limited'
          : null
  const aiSettings = useMemo(
    () => ({ ...settings, provider: previewReason ? 'demo' : 'gemini', previewReason }),
    [settings, previewReason],
  )
  const limitResetText = limited ? timeOf(aiStatus.limitedUntil) : ''

  // Study analytics are kept on this device.
  useEffect(() => {
    saveLocalStats(stats)
  }, [stats])

  // Load decks from the right source based on auth state.
  useEffect(() => {
    if (!authReady) return

    // --- Demo mode: localStorage ---
    if (!user) {
      const local = loadSets()
      setSets(local)
      setActiveId(local[0]?.id ?? null)
      setDecksLoading(false)
      return
    }

    // --- Signed in: migrate once, then subscribe to Firestore (realtime) ---
    let cancelled = false
    let unsubscribe = () => {}
    setDecksLoading(true)

    ;(async () => {
      try {
        const local = loadSets()
        if (local.length) {
          await migrateLocalDecks(user.uid, local)
          clearSets() // migrated data lives in Firestore now
        }
        const localChats = loadLocalChats()
        if (Object.keys(localChats).length) {
          await migrateLocalChats(user.uid, localChats)
          clearLocalChats() // conversations now live in Firestore
        }
        const migratedIndexes = await migrateLocalIndexes(user.uid)
        if (migratedIndexes) clearLocalIndexes() // retrieval indexes now in Firestore
      } catch (err) {
        console.error('[Flashcards] Deck migration failed:', err)
      }
      if (cancelled) return

      unsubscribe = subscribeToDecks(
        user.uid,
        (decks) => {
          setSets(decks)
          setDecksLoading(false)
          // Keep the current selection if it still exists, else pick the first.
          setActiveId((cur) =>
            cur && decks.some((d) => d.id === cur) ? cur : decks[0]?.id ?? null,
          )
        },
        () => setDecksLoading(false),
      )
    })()

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [user, authReady])

  // Demo-mode persistence: mirror decks to localStorage while logged out.
  useEffect(() => {
    if (authReady && !user) saveSets(sets)
  }, [sets, user, authReady])

  const activeSet = sets.find((s) => s.id === activeId) ?? null

  // Persist a freshly-generated deck. The deck is shown immediately either way,
  // so a backend hiccup (e.g. a cloud permission error) never loses the user's
  // work — signed-in users just get a soft "saved on this device" notice.
  async function persistNewDeck(newSet) {
    setSets((prev) => (prev.some((d) => d.id === newSet.id) ? prev : [newSet, ...prev]))
    setActiveId(newSet.id)
    if (user) {
      try {
        await saveDeck(user.uid, newSet) // realtime listener reconciles on success
      } catch (err) {
        console.error('[Flashcards] Cloud save failed; deck kept on this device:', err)
        setCloudWarning(true)
      }
    }
  }

  async function handleGenerate(topic) {
    setLoading(true)
    setError('')
    setRetryTopic('')
    setAiNotice(null)
    try {
      const cards = await generateFlashcards(topic, aiSettings)
      await persistNewDeck({
        id: makeId(),
        topic,
        cards,
        createdAt: new Date().toISOString(),
        source: 'topic',
      })
      return true
    } catch (err) {
      setError(err.message || 'Something went wrong while generating cards.')
      // Offer a one-tap retry unless Gemini can't be used at all right now.
      if (aiSettings.provider === 'gemini') setRetryTopic(topic)
      return false
    } finally {
      setLoading(false)
    }
  }

  // Build a retrieval (RAG) index from a deck's source text so the AI can use
  // the whole document, not just the generated cards. Best-effort: a failure
  // here never blocks deck creation.
  async function indexDeckSource(newDeck, text, pages, label = 'Indexing document for AI…') {
    try {
      setGenProgress(label)
      const marker = await createAndSaveIndex({ deckId: newDeck.id, text, pages, settings: aiSettings, user })
      if (marker) {
        const withRag = { ...newDeck, rag: marker }
        setSets((prev) => prev.map((d) => (d.id === newDeck.id ? withRag : d)))
        if (user) await saveDeck(user.uid, withRag).catch(() => {})
      }
    } catch (err) {
      console.warn('[Flashcards] Could not build retrieval index:', err?.message || err)
    }
  }

  // Generate a deck from pasted text (notes, an article, a transcript). The
  // whole deck holds the chosen number of cards. Returns true on success.
  async function handleGenerateText(text, title) {
    setLoading(true)
    setError('')
    setRetryTopic('')
    setGenProgress('')
    setAiNotice(null)
    try {
      const cards = await generateFlashcardsFromContent(text, aiSettings, {
        total: Number(aiSettings.cardCount) || 10,
        sourceLabel: 'text',
        onFallback: setAiNotice,
        onProgress: ({ current, total }) =>
          setGenProgress(total > 1 ? `Generating cards… section ${current} of ${total}` : 'Generating cards…'),
      })
      if (!cards.length) throw new Error('No cards were generated from this text.')
      const newDeck = {
        id: makeId(),
        topic: title,
        cards,
        createdAt: new Date().toISOString(),
        source: 'text',
      }
      await persistNewDeck(newDeck)
      await indexDeckSource(newDeck, text, undefined, 'Indexing your notes for AI…')
      return true
    } catch (err) {
      setError(err.message || 'Something went wrong while generating from your text.')
      return false
    } finally {
      setLoading(false)
      setGenProgress('')
    }
  }

  // Generate a deck from extracted PDF content. Returns true on success so the
  // PdfUpload panel can reset itself.
  async function handleGeneratePdf(content, meta) {
    setLoading(true)
    setError('')
    setRetryTopic('')
    setGenProgress('')
    setAiNotice(null)
    try {
      const cards = await generateFlashcardsFromContent(content, aiSettings, {
        onFallback: setAiNotice,
        onProgress: ({ current, total }) =>
          setGenProgress(
            total > 1 ? `Generating cards… section ${current} of ${total}` : 'Generating cards…',
          ),
      })
      if (!cards.length) throw new Error('No cards were generated from this PDF.')
      const title = meta.filename.replace(/\.pdf$/i, '')
      const deckId = makeId()
      const newDeck = {
        id: deckId,
        topic: title,
        cards,
        createdAt: new Date().toISOString(),
        source: 'pdf',
        filename: meta.filename,
        pageCount: meta.pageCount,
        uploadDate: meta.uploadDate,
        ...(meta.pageRange ? { pageRange: meta.pageRange } : {}),
      }
      await persistNewDeck(newDeck)
      await indexDeckSource(newDeck, content, meta.pages)
      return true
    } catch (err) {
      setError(err.message || 'Something went wrong while generating from the PDF.')
      return false
    } finally {
      setLoading(false)
      setGenProgress('')
    }
  }

  // One-time cleanup: remove decks made by the old offline topic generator
  // (template cards like "X is a key concept…"), for guests and signed-in users.
  const cleanedRef = useRef(new Set())
  const [removedTemplates, setRemovedTemplates] = useState(0)
  useEffect(() => {
    if (decksLoading) return
    const junk = sets.filter((d) => isTemplateDeck(d) && !cleanedRef.current.has(d.id))
    if (!junk.length) return
    const ids = new Set(junk.map((d) => d.id))
    ids.forEach((id) => cleanedRef.current.add(id))
    for (const id of ids) {
      if (user) {
        deleteDeck(user.uid, id).catch((err) => console.error('[Flashcards] Template cleanup failed:', err))
        deleteChat(user.uid, id).catch(() => {})
      } else {
        deleteLocalChat(id)
      }
      deleteIndex({ deckId: id, user: user || null }).catch(() => {})
    }
    if (!user) {
      // Signed in, the realtime listener drops them; locally we do it here.
      const remaining = sets.filter((d) => !ids.has(d.id))
      setSets(remaining)
      setActiveId((cur) => (cur && !ids.has(cur) ? cur : remaining[0]?.id ?? null))
    }
    setRemovedTemplates((n) => n + ids.size)
  }, [sets, decksLoading, user])

  async function handleDelete(id) {
    if (user) {
      try {
        await deleteDeck(user.uid, id)
        // The realtime listener recomputes `sets` and `activeId`.
        deleteChat(user.uid, id).catch(() => {}) // best-effort chat cleanup
        deleteIndex({ deckId: id, user }).catch(() => {}) // best-effort index cleanup
      } catch (err) {
        console.error('[Flashcards] Failed to delete deck:', err)
        setError('Could not delete that deck. Please try again.')
      }
    } else {
      deleteLocalChat(id) // drop the deck's conversation too
      deleteIndex({ deckId: id, user: null }).catch(() => {}) // and its retrieval index
      setSets((prev) => {
        const remaining = prev.filter((s) => s.id !== id)
        if (id === activeId) setActiveId(remaining[0]?.id ?? null)
        return remaining
      })
    }
  }

  // Rename / pin / archive a deck. Same persistence path as reviews: optimistic
  // local update, plus a Firestore write for signed-in users.
  async function handleUpdateDeck(deckId, patch) {
    const deck = sets.find((d) => d.id === deckId)
    if (!deck) return
    const updatedDeck = { ...deck, ...patch }
    for (const k of Object.keys(patch)) if (patch[k] === false || patch[k] == null) delete updatedDeck[k]
    setSets((prev) => prev.map((d) => (d.id === deckId ? updatedDeck : d)))
    if (user) {
      try {
        await saveDeck(user.uid, updatedDeck)
      } catch (err) {
        console.error('[Flashcards] Failed to update deck:', err)
        setCloudWarning(true)
      }
    }
  }

  // Record a spaced-repetition rating for one card and persist the new schedule.
  // Updates local state optimistically; signed-in users also write to Firestore.
  async function handleRateCard(deckId, cardIndex, rating) {
    const now = Date.now()
    const deck = sets.find((d) => d.id === deckId)
    if (!deck || !deck.cards[cardIndex]) return
    // Log this review for the ML layer. Order matters and is deliberate:
    //  1. Evaluate the model's STANDING prediction against this outcome, using a
    //     model trained only on PRIOR reviews (prequential, leakage-free), before
    //     the new training event is added.
    //  2. Attribute the review to any pending recommendation (observed outcome).
    //  3. Log the labeled training example for the forgetting model.
    // Features come from the card's state BEFORE scheduling; the label is the
    // rating (Again ⇒ forgotten). Device-local, best-effort: a failure here can
    // never affect the review itself.
    try {
      recordReviewEvaluation({ deckId, cardIndex, card: deck.cards[cardIndex], rating, now })
      attributeRecommendationOutcome({ deckId, cardIndex, rating, now })
      recordReviewEvent({ deckId, cardIndex, card: deck.cards[cardIndex], rating, now })
    } catch (err) {
      console.warn('[Flashcards] ML review-log skipped:', err?.message || err)
    }
    const cards = deck.cards.map((c, i) =>
      i === cardIndex ? { ...c, srs: schedule(c, rating, now) } : c,
    )
    // lastStudiedAt feeds the dashboard's "Recent" filter.
    const updatedDeck = { ...deck, cards, lastStudiedAt: new Date(now).toISOString() }
    setSets((prev) => prev.map((d) => (d.id === deckId ? updatedDeck : d)))
    // Log the review for study analytics (streaks, retention, activity).
    setStats((prev) => recordReview(prev, rating, now))
    if (user) {
      try {
        await saveDeck(user.uid, updatedDeck)
      } catch (err) {
        console.error('[Flashcards] Failed to save review progress:', err)
        setCloudWarning(true)
      }
    }
  }

  // Persist a finished quiz attempt onto its deck (best score + last attempt).
  // Rides the same deck-persistence path as reviews: optimistic local update,
  // plus a Firestore write for signed-in users.
  async function handleSaveQuizResult(deckId, attempt) {
    const deck = sets.find((d) => d.id === deckId)
    if (!deck) return
    const quiz = foldQuizResult(deck.quiz, attempt)
    const updatedDeck = { ...deck, quiz }
    setSets((prev) => prev.map((d) => (d.id === deckId ? updatedDeck : d)))
    if (user) {
      try {
        await saveDeck(user.uid, updatedDeck)
      } catch (err) {
        console.error('[Flashcards] Failed to save quiz result:', err)
        setCloudWarning(true)
      }
    }
  }

  // Persist a finished practice-exam attempt onto its deck (best + last). Rides
  // the same deck-persistence path as quizzes; kept separate from SRS and the
  // ML/evaluation logs by design (an exam never reschedules or trains).
  async function handleSaveExamResult(deckId, attempt) {
    const deck = sets.find((d) => d.id === deckId)
    if (!deck) return
    const exam = foldExamResult(deck.exam, attempt)
    const updatedDeck = { ...deck, exam }
    setSets((prev) => prev.map((d) => (d.id === deckId ? updatedDeck : d)))
    if (user) {
      try {
        await saveDeck(user.uid, updatedDeck)
      } catch (err) {
        console.error('[Flashcards] Failed to save exam result:', err)
        setCloudWarning(true)
      }
    }
  }

  // Persist (or clear) a deck's study-plan config. Only the lightweight config
  // rides on the deck; the day-by-day schedule is derived live from card state.
  // Passing `config = null` removes the plan. Same persistence path as reviews.
  async function handleSavePlan(deckId, config) {
    const deck = sets.find((d) => d.id === deckId)
    if (!deck) return
    const updatedDeck = { ...deck }
    if (config) updatedDeck.plan = config
    else delete updatedDeck.plan
    setSets((prev) => prev.map((d) => (d.id === deckId ? updatedDeck : d)))
    if (user) {
      try {
        await saveDeck(user.uid, updatedDeck)
      } catch (err) {
        console.error('[Flashcards] Failed to save study plan:', err)
        setCloudWarning(true)
      }
    }
  }

  // Act on a study-coach recommendation: focus the target deck and ask
  // StudyView to switch to the recommended mode (review / quiz / plan / browse).
  // The nonce lets the same recommendation fire more than once.
  function handleCoachAction(deckId, mode) {
    if (!deckId) return
    setActiveId(deckId)
    setCoachNav((prev) => ({ deckId, mode, n: (prev?.n || 0) + 1 }))
  }

  // Open the Learning Intelligence dashboard. Conversations power the AI-
  // interaction analysis: loaded from localStorage (Demo) or Firestore (signed
  // in). The dashboard renders immediately; chat data fills in when it arrives.
  function openIntelligence() {
    setInsightChats(user ? {} : loadLocalChats())
    setShowIntelligence(true)
    if (user) loadAllChats(user.uid).then(setInsightChats).catch(() => {})
  }

  // Navigate from the dashboard to a deck's study mode (reuses the coach path).
  function handleInsightNavigate(deckId, mode) {
    handleCoachAction(deckId, mode)
    setShowIntelligence(false)
  }

  // Act on a "recommended flashcards" suggestion: close the dashboard and
  // generate a focused deck on that topic via the existing generation flow.
  function handleInsightGenerate(topic) {
    setShowIntelligence(false)
    handleGenerate(topic)
  }

  async function handleLogout() {
    setAuthBusy(true)
    try {
      await logout()
    } catch (err) {
      console.error('[Flashcards] Logout failed:', err)
    } finally {
      setAuthBusy(false)
    }
  }

  // Wait for Firebase to resolve the initial auth state before rendering the app.
  if (!authReady) {
    return (
      <div className="app auth-boot" aria-busy="true" aria-live="polite">
        <Ambient />
        <div className="spinner" />
      </div>
    )
  }

  return (
    <>
      <CinematicHero onGetStarted={() => scrollTo('#workspace')} onNavigate={scrollTo} />
      <div className="app" id="workspace">
      <Ambient />
      <Header
        provider={aiSettings.provider}
        query={query}
        onSearch={setQuery}
        searchMode={searchMode}
        onSearchMode={setSearchMode}
        onOpenSettings={() => setShowSettings(true)}
        onOpenIntelligence={openIntelligence}
        user={user}
        onSignIn={() => setShowAuth(true)}
        onLogout={handleLogout}
        authBusy={authBusy}
      />

      <main className="main">
        <DashboardNav
          user={user}
          onNavigate={(id) =>
            document.getElementById(id === 'top' ? 'workspace' : id)?.scrollIntoView({ block: 'start' })
          }
          onOpenAnalytics={() => setShowAnalytics(true)}
          onOpenCoach={() => setShowCoach(true)}
          onOpenSettings={() => setShowSettings(true)}
        />

        <div className="content">
          <DashboardHome
            sets={sets}
            stats={stats}
            activeId={activeId}
            user={user}
            query={query}
            searchMode={searchMode}
            settings={aiSettings}
            onSelect={setActiveId}
            onDelete={handleDelete}
            onUpdateDeck={handleUpdateDeck}
            onNewDeck={() => document.getElementById('generate')?.scrollIntoView({ block: 'start' })}
          />

          <div id="generate" />

          <GeneratePanel
            settings={settings}
            onSettingsChange={(patch) => setSettings((s) => ({ ...s, ...patch }))}
            onGenerateTopic={handleGenerate}
            onGeneratePdf={handleGeneratePdf}
            onGenerateText={handleGenerateText}
            loading={loading}
            provider={aiSettings.provider}
            previewReason={previewReason}
            limitResetText={limitResetText}
            onConnectGemini={() => setShowSettings(true)}
          />

          {aiNotice && (
            <div className="banner warn" role="status">
              <AlertIcon />
              <span>
                {aiNotice === 'rate_limited'
                  ? `Free AI limit reached, so these are preview cards. Real AI cards are back${
                      limitResetText ? ` at ${limitResetText}` : ' within the hour'
                    }.`
                  : 'Gemini didn’t respond, so these are preview cards. Try again in a moment.'}
              </span>
              <button
                type="button"
                className="banner-dismiss"
                onClick={() => setAiNotice(null)}
                aria-label="Dismiss"
              >
                <CloseIcon />
              </button>
            </div>
          )}

          {!user && (
            <div className="banner demo-hint" role="note">
              <span className="demo-hint-text">
                <span>
                  <strong>Demo mode.</strong> Decks are saved only in this browser.
                </span>
              </span>
              <button className="demo-hint-btn" onClick={() => setShowAuth(true)}>
                <LogInIcon style={{ width: 15, height: 15, verticalAlign: '-3px', marginRight: 6 }} />
                Sign in to sync
              </button>
            </div>
          )}

          {removedTemplates > 0 && (
            <div className="banner warn" role="status">
              <AlertIcon />
              <span>
                Removed {removedTemplates === 1 ? 'a deck' : `${removedTemplates} decks`} of placeholder
                cards that were made while Gemini was unavailable. Generate {removedTemplates === 1 ? 'it' : 'them'}{' '}
                again for real AI cards.
              </span>
              <button
                type="button"
                className="banner-dismiss"
                onClick={() => setRemovedTemplates(0)}
                aria-label="Dismiss"
              >
                <CloseIcon />
              </button>
            </div>
          )}

          {cloudWarning && (
            <div className="banner warn" role="status">
              <AlertIcon />
              <span>
                Cloud sync is unavailable right now — your decks and progress are being saved on
                this device.
              </span>
              <button
                type="button"
                className="banner-dismiss"
                onClick={() => setCloudWarning(false)}
                aria-label="Dismiss"
              >
                <CloseIcon />
              </button>
            </div>
          )}

          {error && (
            <div className="banner error" role="alert">
              <AlertIcon />
              <span>{error}</span>
              {retryTopic && !loading && (
                <button type="button" className="banner-action" onClick={() => handleGenerate(retryTopic)}>
                  Try again
                </button>
              )}
            </div>
          )}

          <div id="study" />

          {loading ? (
            <LoadingState label={genProgress || undefined} />
          ) : decksLoading ? (
            <LoadingState label="Loading your decks…" />
          ) : (
            <StudyView
              set={activeSet}
              sets={sets}
              stats={stats}
              onRate={handleRateCard}
              onSaveQuizResult={handleSaveQuizResult}
              onSaveExamResult={handleSaveExamResult}
              onSavePlan={handleSavePlan}
              onCoachAction={handleCoachAction}
              coachNav={coachNav}
              user={user}
              settings={aiSettings}
            />
          )}
        </div>

        <DashboardAside sets={sets} stats={stats} onOpenCoach={() => setShowCoach(true)} />
      </main>

      {showSettings && (
        <SettingsModal
          settings={settings}
          onSave={setSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showAuth && <AuthModal onClose={() => setShowAuth(false)} />}

      {showAnalytics && (
        <AnalyticsModal
          sets={sets}
          stats={stats}
          onClose={() => setShowAnalytics(false)}
          onStudyDeck={(deckId) => {
            setShowAnalytics(false)
            handleCoachAction(deckId, 'review')
          }}
        />
      )}

      {/* The general AI Coach: a chat that isn't tied to one deck. Its
          suggestions can jump straight into a deck's study mode. */}
      <ChatAssistant
        deck={null}
        sets={sets}
        stats={stats}
        user={user}
        settings={aiSettings}
        open={showCoach}
        onClose={closeCoach}
        onCoachAction={handleCoachAction}
      />

      {showIntelligence && (
        <LearningIntelligenceModal
          sets={sets}
          stats={stats}
          chats={insightChats}
          onNavigate={handleInsightNavigate}
          onGenerate={handleInsightGenerate}
          onClose={() => setShowIntelligence(false)}
        />
      )}

      <footer className="footer">
        {user
          ? `Signed in as ${user.displayName || user.email} · Decks synced to the cloud`
          : 'Flashcards saved locally in your browser'}
      </footer>
      </div>
    </>
  )
}
