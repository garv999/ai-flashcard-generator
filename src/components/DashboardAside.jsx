import { useId } from 'react'
import { TargetIcon, ClockIcon } from './Icons.jsx'
import { deckDueCount } from '../services/srs.js'
import { dayKey, reviewsOn, currentStreak, activitySeries } from '../services/analytics.js'

// Turn a series of per-day counts into a sparkline path across the 96×26 viewBox.
// Normalised to the busiest day; an all-zero series draws a flat line along the
// baseline (an honest "no activity yet" rather than an invented trend).
function sparkPath(values) {
  const w = 96
  const h = 26
  const pad = 3
  const max = Math.max(1, ...values)
  const n = values.length
  const step = n > 1 ? (w - pad * 2) / (n - 1) : 0
  return values
    .map((v, i) => {
      const x = pad + i * step
      const y = h - pad - (v / max) * (h - pad * 2)
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(' ')
}

// The AI Coach mascot — a champagne-gold robot with a satin finish. Pure SVG (no
// image file): sharp at any size, instant to load. It floats, blinks and its chest
// light pulses (all motion is CSS and switches off under prefers-reduced-motion).
const GOLD = { hi: '#fbf1d6', mid: '#d9bd84', lo: '#8c6c3c', deep: '#5a4426', eye: '#fff6e0' }

export function CoachRobot({ className = 'dcoach-bot' }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const id = (n) => `${uid}-${n}`
  const url = (n) => `url(#${id(n)})`
  return (
    <svg className={className} viewBox="0 0 200 220" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id('metal')} x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0" stopColor={GOLD.hi} />
          <stop offset="0.45" stopColor={GOLD.mid} />
          <stop offset="0.85" stopColor={GOLD.lo} />
          <stop offset="1" stopColor={GOLD.deep} />
        </linearGradient>
        <linearGradient id={id('metalDark')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={GOLD.mid} />
          <stop offset="0.6" stopColor={GOLD.lo} />
          <stop offset="1" stopColor={GOLD.deep} />
        </linearGradient>
        <linearGradient id={id('rim')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={GOLD.hi} stopOpacity="0.9" />
          <stop offset="1" stopColor={GOLD.deep} stopOpacity="0.9" />
        </linearGradient>
        <linearGradient id={id('glass')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1d1d23" />
          <stop offset="1" stopColor="#060607" />
        </linearGradient>
        <radialGradient id={id('glow')} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor={GOLD.eye} />
          <stop offset="0.55" stopColor={GOLD.eye} stopOpacity="0.55" />
          <stop offset="1" stopColor={GOLD.eye} stopOpacity="0" />
        </radialGradient>
        <filter id={id('blur')} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3.2" />
        </filter>
        {/* Satin finish: a faint grain blended into the metal. */}
        <filter id={id('satin')} x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.6" numOctaves="1" seed="2" result="n" />
          <feColorMatrix in="n" type="saturate" values="0" result="g" />
          <feBlend in="SourceGraphic" in2="g" mode="soft-light" result="b" />
          <feComposite in="b" in2="SourceGraphic" operator="arithmetic" k2="0.25" k3="0.75" result="m" />
          <feComposite in="m" in2="SourceAlpha" operator="in" />
        </filter>
      </defs>

      {/* antenna */}
      <rect x="97.5" y="18" width="5" height="22" rx="2.5" fill={url('metalDark')} />
      <circle className="dcoach-pulse" cx="100" cy="15" r="9" fill={url('glow')} filter={url('blur')} />
      <circle cx="100" cy="15" r="5.5" fill={url('metal')} />
      <circle cx="98" cy="13" r="1.8" fill="#fff" opacity="0.8" />

      {/* metal body (satin) */}
      <g filter={url('satin')}>
        <rect x="28" y="150" width="22" height="64" rx="11" fill={url('metalDark')} />
        <rect x="150" y="150" width="22" height="64" rx="11" fill={url('metalDark')} />
        <rect x="50" y="138" width="100" height="96" rx="32" fill={url('metal')} />
        <rect x="84" y="124" width="32" height="18" rx="6" fill={url('metalDark')} />
        <rect x="26" y="66" width="18" height="42" rx="9" fill={url('metalDark')} />
        <rect x="156" y="66" width="18" height="42" rx="9" fill={url('metalDark')} />
        <rect x="38" y="36" width="124" height="96" rx="36" fill={url('metal')} />
      </g>
      <rect x="38.75" y="36.75" width="122.5" height="94.5" rx="35.5" fill="none" stroke={url('rim')} strokeWidth="1.5" opacity="0.7" />

      {/* visor */}
      <rect x="54" y="56" width="92" height="56" rx="26" fill={url('glass')} />
      <rect x="54" y="56" width="92" height="56" rx="26" fill="none" stroke={GOLD.deep} strokeWidth="2" />
      <path d="M66 64 Q100 56 134 64" fill="none" stroke="#fff" strokeOpacity="0.13" strokeWidth="5" strokeLinecap="round" />

      {/* eyes — they blink */}
      <g className="dcoach-eye">
        <ellipse cx="81" cy="84" rx="13" ry="15" fill={url('glow')} filter={url('blur')} />
        <ellipse cx="81" cy="84" rx="7.5" ry="9.5" fill={GOLD.eye} />
      </g>
      <g className="dcoach-eye">
        <ellipse cx="119" cy="84" rx="13" ry="15" fill={url('glow')} filter={url('blur')} />
        <ellipse cx="119" cy="84" rx="7.5" ry="9.5" fill={GOLD.eye} />
      </g>
      <path d="M92 101 Q100 106 108 101" fill="none" stroke={GOLD.eye} strokeOpacity="0.55" strokeWidth="2.4" strokeLinecap="round" />

      {/* ear lights */}
      <circle cx="35" cy="87" r="3" fill={GOLD.eye} opacity="0.8" />
      <circle cx="165" cy="87" r="3" fill={GOLD.eye} opacity="0.8" />

      {/* chest light */}
      <circle cx="100" cy="176" r="15" fill={url('glass')} stroke={GOLD.deep} strokeWidth="2" />
      <circle className="dcoach-pulse" cx="100" cy="176" r="12" fill={url('glow')} filter={url('blur')} />
      <circle className="dcoach-pulse" cx="100" cy="176" r="5" fill={GOLD.eye} />

      {/* highlights */}
      <ellipse cx="72" cy="48" rx="22" ry="7" fill="#fff" opacity="0.28" transform="rotate(-12 72 48)" />
      <ellipse cx="76" cy="150" rx="14" ry="4.5" fill="#fff" opacity="0.18" transform="rotate(-10 76 150)" />
    </svg>
  )
}

// Right-hand utility column from the reference: AI Coach, Today's Goal and
// Study Time. Every figure is derived from the app's real data (SRS scheduling
// + the same device-local analytics the Analytics modal reads), so a fresh user
// with no activity sees honest zeros rather than placeholder numbers.
export default function DashboardAside({ sets, stats, onOpenCoach }) {
  const now = Date.now()

  // Today's Goal = clear the cards SRS scheduled for today. `done` is what you
  // actually reviewed today; `due` is what's still waiting. The goal stays stable
  // through the day (each review moves a card from due → done). Fresh user: 0 / 0.
  const done = reviewsOn(stats, dayKey(now))
  const due = sets.reduce((n, s) => n + deckDueCount(s, now), 0)
  const goal = done + due
  const pct = goal ? Math.round((done / goal) * 100) : 0

  // Real consecutive-day streak (same calc the Analytics modal uses).
  const streak = currentStreak(stats, now)

  // Real last-7-days review activity for the sparkline.
  const series = activitySeries(stats, 7, now)
  const spark = sparkPath(series.map((d) => d.r || 0))

  return (
    <aside className="daside" aria-label="Study overview">
      <button type="button" className="dcoach" onClick={onOpenCoach} aria-label="Open AI Coach — always here to help you learn better">
        <span className="dcoach-copy">
          <strong>AI Coach</strong>
          <em>Always here to help you learn better.</em>
        </span>
        <CoachRobot />
      </button>

      <article className="dpanel">
        <span className="dpanel-head">
          <TargetIcon />
          <strong>Today&rsquo;s Goal</strong>
        </span>
        <span className="dpanel-value">
          {done} / {goal} cards
        </span>
        <span className="ddeck-track">
          <span className="ddeck-fill" style={{ width: `${pct}%` }} />
        </span>
        <span className="dpanel-meta">{goal ? `${pct}%` : 'No cards due'}</span>
      </article>

      <article className="dpanel">
        <span className="dpanel-head">
          <ClockIcon />
          <strong>Study Time</strong>
        </span>
        {/* Per-session duration isn't tracked, so there's no honest time to show
            — leave it empty rather than invent one. The streak + activity below
            are real. */}
        <span className="dpanel-value">&mdash;</span>
        <span className={`dpanel-meta${streak > 0 ? ' dpanel-up' : ''}`}>
          {streak > 0 ? `${streak}-day streak` : 'No streak yet'}
        </span>
        <svg className="dstat-spark tone-blue" viewBox="0 0 96 26" preserveAspectRatio="none">
          <path
            d={spark}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </article>
    </aside>
  )
}
