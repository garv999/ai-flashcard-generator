import { BrainIcon, TargetIcon, ClockIcon } from './Icons.jsx'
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
      <button type="button" className="dcoach" onClick={onOpenCoach}>
        <span className="dcoach-avatar" aria-hidden="true">
          <BrainIcon />
        </span>
        <span className="dcoach-copy">
          <strong>AI Coach</strong>
          <em>Always here to help you learn better.</em>
        </span>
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
