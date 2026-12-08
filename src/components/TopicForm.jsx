import { useCallback, useId, useRef, useState } from 'react'
import { ChevronRightIcon, FileTextIcon, LayersIcon, PencilIcon, SparklesIcon } from './Icons.jsx'
import PdfUpload from './PdfUpload.jsx'
import { MAX_CARDS, MIN_CARDS } from '../services/aiService.js'
import { preloadPdfjs } from '../services/pdfService.js'

// The "Generate deck" panel: one place to create a deck from a topic, a PDF or
// pasted text, with shared options (card count, difficulty, card style) and a
// single Generate button that says which mode will run (Gemini or Preview).

const MIN_TOPIC = 10
const MIN_TEXT = 100
const MAX_TEXT = 30000

const TABS = [
  { id: 'topic', label: 'From topic', Icon: SparklesIcon },
  { id: 'pdf', label: 'From PDF', Icon: FileTextIcon },
  { id: 'text', label: 'From text', Icon: PencilIcon },
]
const DIFFICULTY_OPTS = [
  { id: 'beginner', label: 'Beginner' },
  { id: 'intermediate', label: 'Intermediate' },
  { id: 'advanced', label: 'Advanced' },
]
const STYLE_OPTS = [
  { id: 'qa', label: 'Q&A' },
  { id: 'definitions', label: 'Definitions' },
  { id: 'cloze', label: 'Fill-in-the-blank' },
]
const labelOf = (opts, id) => opts.find((o) => o.id === id)?.label || opts[0].label

// A deck title from pasted text: its first line, trimmed to a sensible length.
export function titleFromText(text) {
  const first = (text || '').trim().split(/\n/)[0].replace(/\s+/g, ' ').trim()
  if (!first) return 'My notes'
  if (first.length <= 60) return first.replace(/[.:;,]$/, '')
  return `${first.slice(0, 57).replace(/\s+\S*$/, '')}…`
}

// Segmented radio group (Difficulty / Card style).
function Segmented({ label, options, value, onChange, disabled }) {
  const id = useId()
  return (
    <div className="gen-opt">
      <span className="gen-opt-label" id={id}>
        {label}
      </span>
      <div className="gen-seg" role="radiogroup" aria-labelledby={id}>
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={value === o.id}
            className={value === o.id ? 'on' : ''}
            onClick={() => onChange(o.id)}
            disabled={disabled}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export default function GeneratePanel({
  settings,
  onSettingsChange,
  onGenerateTopic,
  onGeneratePdf,
  onGenerateText,
  loading,
  provider = 'demo',
  previewReason = null, // 'chosen' | 'unconfigured' | 'limited' | null
  limitResetText = '',
  onConnectGemini,
}) {
  const [tab, setTab] = useState('topic')
  const [topic, setTopic] = useState('')
  const [text, setText] = useState('')
  const [textTitle, setTextTitle] = useState('')
  const [error, setError] = useState('')
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [pdfState, setPdfState] = useState({ ready: false, busy: false, hasFile: false })
  const pdfRef = useRef(null)
  const tabRefs = useRef({})
  const baseId = useId()

  const isLive = provider === 'gemini'
  const count = Math.min(Math.max(Number(settings?.cardCount) || 10, MIN_CARDS), MAX_CARDS)
  const difficulty = settings?.difficulty || 'intermediate'
  const style = settings?.cardStyle || 'qa'

  const onPdfState = useCallback((st) => setPdfState(st), [])

  const topicLen = topic.trim().length
  const textLen = text.trim().length
  const ready =
    tab === 'topic' ? topicLen >= MIN_TOPIC : tab === 'pdf' ? pdfState.ready : textLen >= MIN_TEXT

  // Status line under the input for the active tab.
  const cardsWord = `${count} ${style === 'cloze' ? 'fill-in-the-blank' : style === 'definitions' ? 'definition' : ''} card${count === 1 ? '' : 's'}`.replace(/\s+/g, ' ')
  let hint
  if (tab === 'topic') {
    hint =
      topicLen < MIN_TOPIC
        ? `Enter ${MIN_TOPIC - topicLen} more character${MIN_TOPIC - topicLen === 1 ? '' : 's'}…`
        : `Ready — ${cardsWord} will be generated.`
  } else if (tab === 'pdf') {
    hint = !pdfState.hasFile
      ? 'Choose a PDF to continue.'
      : pdfState.busy
        ? 'Reading the PDF…'
        : `Ready — up to ${cardsWord} per section of the PDF.`
  } else {
    hint =
      textLen < MIN_TEXT
        ? `Paste at least ${MIN_TEXT} characters (${textLen.toLocaleString()} so far)…`
        : `Ready — ${cardsWord} from your text.`
  }

  function selectTab(id) {
    setTab(id)
    setError('')
    // Start fetching the PDF reader as soon as the PDF tab opens.
    if (id === 'pdf') preloadPdfjs()
  }

  // Arrow keys move between tabs (WAI-ARIA tabs pattern).
  function onTabKey(e) {
    const i = TABS.findIndex((t) => t.id === tab)
    let next = null
    if (e.key === 'ArrowRight') next = TABS[(i + 1) % TABS.length]
    if (e.key === 'ArrowLeft') next = TABS[(i - 1 + TABS.length) % TABS.length]
    if (e.key === 'Home') next = TABS[0]
    if (e.key === 'End') next = TABS[TABS.length - 1]
    if (!next) return
    e.preventDefault()
    selectTab(next.id)
    tabRefs.current[next.id]?.focus()
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (loading) return
    setError('')
    if (tab === 'topic') {
      if (topicLen < MIN_TOPIC) return setError(`Please enter at least ${MIN_TOPIC} characters.`)
      await onGenerateTopic(topic.trim())
    } else if (tab === 'pdf') {
      const req = pdfRef.current?.prepare()
      if (!req) return
      const ok = await onGeneratePdf(req.content, req.meta)
      if (ok) pdfRef.current?.reset()
    } else {
      if (textLen < MIN_TEXT) return setError(`Please paste at least ${MIN_TEXT} characters of text.`)
      const ok = await onGenerateText(text.trim(), textTitle.trim() || titleFromText(text))
      if (ok) {
        setText('')
        setTextTitle('')
      }
    }
  }

  const optionsId = `${baseId}-options`

  return (
    <form className="gen-panel" onSubmit={handleSubmit} aria-labelledby={`${baseId}-title`}>
      <div className="gen-head">
        <h2 id={`${baseId}-title`}>
          <LayersIcon aria-hidden="true" />
          Generate a deck
        </h2>
        <span className={`gen-mode${isLive ? ' live' : ''}`} title={isLive ? 'Real AI cards' : 'Built offline on your device'}>
          <span className="gen-mode-dot" aria-hidden="true" />
          {isLive ? 'Gemini' : 'Preview'}
        </span>
      </div>

      <div className="gen-tabs" role="tablist" aria-label="Generate from" onKeyDown={onTabKey}>
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            ref={(el) => (tabRefs.current[id] = el)}
            type="button"
            role="tab"
            id={`${baseId}-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`${baseId}-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            className={tab === id ? 'on' : ''}
            onClick={() => selectTab(id)}
            disabled={loading}
          >
            <Icon aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {/* All three panels stay mounted (hidden when inactive) so a chosen PDF or
          pasted text survives switching tabs. */}
      <div
        role="tabpanel"
        id={`${baseId}-panel-topic`}
        aria-labelledby={`${baseId}-tab-topic`}
        hidden={tab !== 'topic'}
        className="gen-body"
      >
        <label htmlFor={`${baseId}-topic`} className="gen-label">
          What do you want to study?
        </label>
        <input
          id={`${baseId}-topic`}
          className="gen-input"
          type="text"
          placeholder="e.g. The French Revolution, React Hooks, Photosynthesis…"
          value={topic}
          onChange={(e) => {
            setTopic(e.target.value)
            if (error) setError('')
          }}
          disabled={loading}
          autoComplete="off"
          aria-invalid={!!error && tab === 'topic'}
          aria-describedby={`${baseId}-status`}
        />
      </div>

      <div
        role="tabpanel"
        id={`${baseId}-panel-pdf`}
        aria-labelledby={`${baseId}-tab-pdf`}
        hidden={tab !== 'pdf'}
        className="gen-body"
      >
        <PdfUpload ref={pdfRef} loading={loading} onStateChange={onPdfState} />
      </div>

      <div
        role="tabpanel"
        id={`${baseId}-panel-text`}
        aria-labelledby={`${baseId}-tab-text`}
        hidden={tab !== 'text'}
        className="gen-body"
      >
        <label htmlFor={`${baseId}-text`} className="gen-label">
          Paste your notes, an article or a transcript
        </label>
        <textarea
          id={`${baseId}-text`}
          className="gen-input gen-textarea"
          placeholder="Paste the text you want to turn into flashcards…"
          value={text}
          maxLength={MAX_TEXT}
          rows={7}
          onChange={(e) => {
            setText(e.target.value)
            if (error) setError('')
          }}
          disabled={loading}
          aria-invalid={!!error && tab === 'text'}
          aria-describedby={`${baseId}-status`}
        />
        <div className="gen-text-row">
          <input
            className="gen-input gen-title-input"
            type="text"
            placeholder={text.trim() ? `Deck title (optional) — “${titleFromText(text)}”` : 'Deck title (optional)'}
            value={textTitle}
            maxLength={120}
            onChange={(e) => setTextTitle(e.target.value)}
            disabled={loading}
            aria-label="Deck title (optional)"
          />
          <span className="gen-count" aria-hidden="true">
            {text.length.toLocaleString()} / {MAX_TEXT.toLocaleString()}
          </span>
        </div>
      </div>

      <div className={`gen-options${optionsOpen ? ' open' : ''}`}>
        <button
          type="button"
          className="gen-options-toggle"
          aria-expanded={optionsOpen}
          aria-controls={optionsId}
          onClick={() => setOptionsOpen((o) => !o)}
        >
          <span>Options</span>
          <span className="gen-options-sum">
            {count} cards · {labelOf(DIFFICULTY_OPTS, difficulty)} · {labelOf(STYLE_OPTS, style)}
          </span>
          <ChevronRightIcon className="gen-options-chev" aria-hidden="true" />
        </button>
        {optionsOpen && (
          <div className="gen-options-body" id={optionsId}>
            <div className="gen-opt">
              <label className="gen-opt-label" htmlFor={`${baseId}-count`}>
                Number of cards{tab === 'pdf' ? ' (per section)' : ''}
              </label>
              <div className="range-row gen-range">
                <input
                  id={`${baseId}-count`}
                  type="range"
                  min={MIN_CARDS}
                  max={MAX_CARDS}
                  value={count}
                  style={{ '--range-pct': `${Math.round(((count - MIN_CARDS) / (MAX_CARDS - MIN_CARDS)) * 100)}%` }}
                  onChange={(e) => onSettingsChange({ cardCount: Number(e.target.value) })}
                  disabled={loading}
                />
                <span className="range-value" aria-live="polite">
                  {count}
                </span>
              </div>
            </div>
            <Segmented
              label="Difficulty"
              options={DIFFICULTY_OPTS}
              value={difficulty}
              onChange={(v) => onSettingsChange({ difficulty: v })}
              disabled={loading}
            />
            <Segmented
              label="Card style"
              options={STYLE_OPTS}
              value={style}
              onChange={(v) => onSettingsChange({ cardStyle: v })}
              disabled={loading}
            />
          </div>
        )}
      </div>

      <div className="gen-foot">
        <span
          id={`${baseId}-status`}
          className={error ? 'error-text' : ready ? 'hint ok' : 'hint'}
          role="status"
          aria-live="polite"
        >
          {error || hint}
        </span>
        <button type="submit" className="btn-primary gen-submit" disabled={loading || !ready}>
          {loading ? (
            <>
              <span className="spinner spinner-sm" aria-hidden="true" />
              Generating…
            </>
          ) : (
            <>
              <SparklesIcon />
              {isLive || tab === 'topic' ? 'Generate with Gemini' : 'Generate preview deck'}
            </>
          )}
        </button>
      </div>

      {!isLive && (
        <p className="topic-preview-note" role="note">
          {previewReason === 'limited' ? (
            <>
              <strong>Free AI limit reached</strong> — topic decks are back
              {limitResetText ? ` at ${limitResetText}` : ' when the limit resets'}. PDF and text
              decks are still built offline from your own material.
            </>
          ) : previewReason === 'unconfigured' ? (
            <>
              <strong>AI generation isn&rsquo;t available right now.</strong> Topic decks need
              Gemini; PDF and text decks are built offline from your own material.
            </>
          ) : (
            <>
              <strong>Preview mode</strong> — PDF and text decks are built offline from your own
              material; topic decks need Gemini.{' '}
              <button type="button" className="topic-preview-link" onClick={onConnectGemini}>
                Switch to Gemini
              </button>
            </>
          )}
        </p>
      )}
    </form>
  )
}
