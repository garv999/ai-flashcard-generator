import { lazy, Suspense, useEffect, useRef } from 'react'
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import ErrorBoundary from './ErrorBoundary.jsx'
import { ThemeToggle } from './Header.jsx'
import { SparklesIcon, PlayIcon, LogoMark } from './Icons.jsx'

const REPO_URL = 'https://github.com/garv999/ai-flashcard-generator'

gsap.registerPlugin(ScrollTrigger)

// The 3D phone (three.js, about 1 MB of JS, plus the model) lives in its own
// chunk, fetched after the page has painted, so the headline and buttons never
// wait for WebGL. If the chunk fails to load, the ErrorBoundary hides the phone.
const Iphone3D = lazy(() => import('./Iphone3D.jsx'))

// Landing hero, staged like a product studio shot: a centred headline + CTA, and
// a real 3D phone floating above a softly lit floor that turns as the page
// scrolls. GSAP/ScrollTrigger publishes scroll progress (0..1) to the 3D scene
// and fades the overlay out at the end.
export default function CinematicHero({ onGetStarted, onNavigate }) {
  const go = (target) => (onNavigate ? onNavigate(target) : onGetStarted?.())
  const wrapRef = useRef(null)
  const progressRef = useRef(0)
  const reduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  useEffect(() => {
    if (reduced) return
    const gsapCtx = gsap.context(() => {
      // Feed raw scroll progress (0..1) to the 3D scene every frame.
      ScrollTrigger.create({
        trigger: wrapRef.current,
        start: 'top top',
        end: 'bottom bottom',
        onUpdate: (self) => {
          progressRef.current = self.progress
        },
      })

      // The scroll cue clears out first.
      gsap.to('.cine-scroll-hint', {
        opacity: 0,
        ease: 'none',
        scrollTrigger: { trigger: wrapRef.current, start: '8% top', end: '20% top', scrub: true },
      })

      // Headline drifts up and softens — it hands off before the phone does.
      gsap.to('.cine-text', {
        opacity: 0,
        y: -80,
        filter: 'blur(6px)',
        ease: 'none',
        scrollTrigger: { trigger: wrapRef.current, start: '44% top', end: '68% top', scrub: true },
      })

      // The phone keeps rotating, then docks: scales down, drifts aside and
      // fades — guiding the eye down into the workspace rising underneath.
      gsap.to('.cine-phone', {
        scale: 0.72,
        xPercent: 15,
        yPercent: -5,
        opacity: 0,
        ease: 'none',
        transformOrigin: '72% 46%',
        scrollTrigger: { trigger: wrapRef.current, start: '60% top', end: '88% top', scrub: true },
      })

      // A matching-grey veil fades in over the hero as the workspace overlaps
      // it, so the scene recedes into depth. (A CSS `filter` on the canvas's
      // ancestor breaks WebGL compositing, so we cross-fade a veil instead.)
      gsap.to('.cine-recede', {
        opacity: 0.82,
        ease: 'none',
        scrollTrigger: { trigger: wrapRef.current, start: '62% top', end: '98% top', scrub: true },
      })
    }, wrapRef)

    return () => gsapCtx.revert()
  }, [reduced])

  return (
    <section ref={wrapRef} className="cine" aria-label="Introduction">
      <div className="cine-stage">
        <header className="cine-nav">
          <span className="cine-nav-brand">
            <span className="cine-nav-mark">
              <LogoMark />
            </span>
            <span className="cine-nav-name">AI Flashcards</span>
          </span>
          {/* Only links that lead somewhere real: sections of the workspace below
              and the source code. */}
          <nav className="cine-nav-links" aria-label="Primary">
            <button type="button" onClick={() => go('#workspace')}>
              Features
            </button>
            <button type="button" onClick={() => go('#generate')}>
              Create a deck
            </button>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
          </nav>
          <div className="cine-nav-actions">
            <ThemeToggle className="cine-theme-toggle" />
            <button type="button" className="cine-nav-cta" onClick={onGetStarted}>
              Get started
            </button>
          </div>
        </header>

        <div className="cine-overlay">
          <div className="cine-text">
            <p className="cine-eyebrow" data-hero-in>
              AI study workspace
            </p>
            <h1 className="cine-title" data-hero-in>
              Learn <em>anything,</em>
              <br />
              remember <em>everything.</em>
            </h1>
            <p className="cine-sub" data-hero-in>
              Turn any topic or PDF into flashcards, quizzes and a review plan that adapts to
              what you&rsquo;re about to forget.
            </p>
            <div className="cine-actions" data-hero-in>
              <button type="button" className="cine-cta" onClick={() => go('#generate')}>
                <SparklesIcon />
                Create your deck
              </button>
              <button type="button" className="cine-cta-ghost" onClick={onGetStarted}>
                <PlayIcon />
                Explore features
              </button>
            </div>
          </div>

          <div className="cine-visual" data-hero-in aria-hidden="true">
            {/* Studio floor: a pool of light (dark theme) or soft shadow (light
                theme), a faint turntable ring, and a tight contact shadow under
                the floating phone. Painted behind the transparent WebGL canvas. */}
            <span className="cine-floor" />
            <span className="cine-ring" />
            <span className="cine-contact" />
            <div className="cine-phone">
              {/* If WebGL can't initialise (blocked/unsupported GPU) the 3D scene
                  throws. Scope it so only the phone drops out — the headline, CTA
                  and the rest of the app keep working. */}
              <ErrorBoundary fallback={null}>
                <Suspense fallback={null}>
                  <Iphone3D progressRef={progressRef} reduced={reduced} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </div>
        </div>

        <button
          type="button"
          className="cine-scroll-hint"
          onClick={onGetStarted}
          aria-label="Scroll to the workspace"
        >
          <span className="cine-scroll-mouse" aria-hidden="true">
            <span className="cine-scroll-wheel" />
          </span>
          <span>Scroll</span>
        </button>

        <div className="cine-recede" aria-hidden="true" />
      </div>
    </section>
  )
}
