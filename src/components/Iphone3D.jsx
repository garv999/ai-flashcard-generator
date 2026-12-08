import { useCallback, useMemo, useRef, useState, useEffect, Suspense } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { useGLTF, Environment, Lightformer } from '@react-three/drei'
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing'
import * as THREE from 'three'

const MODEL_URL = '/iphone.glb'

// The model is compressed (KHR_mesh_quantization + WebP textures), both decoded
// natively by GLTFLoader, so no Draco/Meshopt decoder is fetched from a CDN.
useGLTF.preload(MODEL_URL, false, false)

// ---- Tunables ----
const MODEL_ROT = [0, Math.PI, 0] // bring the screen to the front at rest
const SCREEN_MATERIAL = 'qfUvsPEhJGFIbDJ_001' // the emissive display mesh's material
const FIT_HEIGHT = 2.95 // target on-screen height in world units
const PHONE_Y = -0.1 // float the phone just above the studio floor
const PHONE_X = 0 // centred under the headline

const lerp = THREE.MathUtils.lerp

// ---------------------------------------------------------------------------
// Theme — follow <html data-theme> so the phone's screen and lighting match the
// page (light / dark) and update live when the visitor toggles it.
// ---------------------------------------------------------------------------
const readTheme = () =>
  typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark'
    ? 'dark'
    : 'light'

function useHtmlTheme() {
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(readTheme()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])
  return theme
}

// ---------------------------------------------------------------------------
// Screen texture — the phone shows a real study card from the app: the
// question first, then the answer as the page scrolls. No invented metrics.
// ---------------------------------------------------------------------------
const SCREEN_COLORS = {
  dark: {
    bg: '#0f0f11',
    card: '#1b1b1f',
    cardBorder: 'rgba(255,255,255,0.08)',
    text: '#f2f2f3',
    text2: 'rgba(242,242,243,0.55)',
    track: 'rgba(255,255,255,0.1)',
    accent: '#8e91f2',
    btnBorder: 'rgba(255,255,255,0.16)',
    rate: ['#f2707f', '#f0a94a', '#f2f2f3', '#3ecf8e'],
  },
  light: {
    bg: '#f5f5f7',
    card: '#ffffff',
    cardBorder: 'rgba(0,0,0,0.08)',
    text: '#111113',
    text2: 'rgba(17,17,19,0.55)',
    track: 'rgba(0,0,0,0.08)',
    accent: '#5b5fd6',
    btnBorder: 'rgba(0,0,0,0.14)',
    rate: ['#d33a52', '#b45309', '#111113', '#15803d'],
  },
}

function drawScreen(x, w, h, screen, theme) {
  const c = SCREEN_COLORS[theme] || SCREEN_COLORS.light
  const answer = screen === 'answer'
  const rr = (a, b, ww, hh, r) => {
    x.beginPath()
    x.roundRect(a, b, ww, hh, r)
  }
  x.clearRect(0, 0, w, h)
  x.fillStyle = c.bg
  x.fillRect(0, 0, w, h)

  // camera cut-out
  x.fillStyle = '#000'
  rr(w / 2 - 70, 34, 140, 40, 20)
  x.fill()

  // header: deck name + position
  x.textBaseline = 'middle'
  x.fillStyle = c.text
  x.font = '600 25px Inter, system-ui, sans-serif'
  x.fillText('Cognitive Psychology', 34, 128)
  x.fillStyle = c.text2
  x.font = '500 20px Inter, system-ui, sans-serif'
  x.textAlign = 'right'
  x.fillText(answer ? '4 / 12' : '3 / 12', w - 34, 128)
  x.textAlign = 'left'

  // progress
  const cx = 34
  const cw = w - 68
  x.fillStyle = c.track
  rr(cx, 160, cw, 8, 4)
  x.fill()
  x.fillStyle = c.accent
  rr(cx, 160, cw * (answer ? 0.33 : 0.25), 8, 4)
  x.fill()

  // card
  const cy = 206
  const ch = 560
  x.fillStyle = c.card
  rr(cx, cy, cw, ch, 28)
  x.fill()
  x.strokeStyle = c.cardBorder
  x.lineWidth = 2
  rr(cx, cy, cw, ch, 28)
  x.stroke()

  x.textAlign = 'center'
  x.fillStyle = answer ? c.accent : c.text2
  x.font = '600 17px Inter, system-ui, sans-serif'
  x.fillText(answer ? 'A N S W E R' : 'Q U E S T I O N', w / 2, cy + 48)
  x.fillStyle = c.text
  if (answer) {
    x.font = '500 29px Inter, system-ui, sans-serif'
    ;['Reviewing material at', 'increasing intervals, so', 'it moves into long-term', 'memory.'].forEach(
      (ln, i) => x.fillText(ln, w / 2, cy + 200 + i * 44),
    )
  } else {
    x.font = '600 40px Inter, system-ui, sans-serif'
    ;['What is spaced', 'repetition?'].forEach((ln, i) => x.fillText(ln, w / 2, cy + ch / 2 - 24 + i * 52))
  }
  x.fillStyle = c.text2
  x.font = '500 20px Inter, system-ui, sans-serif'
  x.fillText(answer ? 'How well did you remember?' : 'Tap to show the answer', w / 2, cy + ch - 46)

  // rating buttons: outlined, colour only in the label
  const labels = ['Again', 'Hard', 'Good', 'Easy']
  const by = cy + ch + 28
  const gap = 14
  const bw = (cw - gap * 3) / 4
  const bh = 74
  labels.forEach((lab, i) => {
    const bx = cx + i * (bw + gap)
    x.strokeStyle = c.btnBorder
    x.lineWidth = 2
    rr(bx, by, bw, bh, 18)
    x.stroke()
    x.fillStyle = c.rate[i]
    x.font = '700 21px Inter, system-ui, sans-serif'
    x.fillText(lab, bx + bw / 2, by + bh / 2 + 1)
  })
  x.textAlign = 'left'

  // home indicator
  x.fillStyle = c.text2
  rr(w / 2 - 70, h - 34, 140, 8, 4)
  x.fill()
}

function useScreenTexture(theme) {
  const tx = useMemo(() => {
    const w = 460
    const h = 1000
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.flipY = false // match glTF UV convention
    tex.anisotropy = 8
    const state = { screen: 'question', theme: readTheme() }
    const paint = () => {
      drawScreen(ctx, w, h, state.screen, state.theme)
      tex.needsUpdate = true
    }
    paint()
    // Repaint once Inter has loaded so the screen text uses the right font.
    document.fonts?.ready.then(paint)
    const set = (screen) => {
      state.screen = screen
      paint()
    }
    const setTheme = (t) => {
      state.theme = t
      paint()
    }
    return { tex, set, setTheme, w, h }
  }, [])
  useEffect(() => tx.setTheme(theme), [tx, theme])
  return tx
}

// ---------------------------------------------------------------------------
// Model + overlay screen
// ---------------------------------------------------------------------------
function PhoneModel({ screenTex, onReady }) {
  const { scene } = useGLTF(MODEL_URL, false, false)

  const { obj, fit } = useMemo(() => {
    const clone = scene.clone(true)
    clone.traverse((o) => {
      if (!o.isMesh || !o.material) return
      o.castShadow = true
      o.receiveShadow = true
      const mat = o.material
      // Turn the phone's real display mesh into our live app screen.
      if (mat.name === SCREEN_MATERIAL) {
        // The original screen texture is an atlas, so re-project clean planar
        // UVs onto the flat display so our app UI maps edge-to-edge.
        const geo = o.geometry.clone()
        geo.computeBoundingBox()
        const bb = geo.boundingBox
        const size = new THREE.Vector3()
        bb.getSize(size)
        const comp = ['x', 'y', 'z']
        const dims = [size.x, size.y, size.z]
        const thin = dims.indexOf(Math.min(...dims))
        const rest = [0, 1, 2].filter((a) => a !== thin)
        const aV = dims[rest[0]] >= dims[rest[1]] ? rest[0] : rest[1] // long axis → V
        const aU = aV === rest[0] ? rest[1] : rest[0]
        const pos = geo.attributes.position
        const uv = new Float32Array(pos.count * 2)
        for (let i = 0; i < pos.count; i++) {
          const P = [pos.getX(i), pos.getY(i), pos.getZ(i)]
          const u = (P[aU] - bb.min[comp[aU]]) / (dims[aU] || 1)
          const v = (P[aV] - bb.min[comp[aV]]) / (dims[aV] || 1)
          uv[i * 2] = u
          uv[i * 2 + 1] = 1 - v
        }
        geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
        o.geometry = geo
        o.material = new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false })
        o.renderOrder = 2
      } else {
        mat.envMapIntensity = 1.5
      }
    })
    const box = new THREE.Box3().setFromObject(clone)
    const size = new THREE.Vector3()
    const center = new THREE.Vector3()
    box.getSize(size)
    box.getCenter(center)
    const scale = FIT_HEIGHT / (size.y || 1)
    return { obj: clone, fit: { scale, center, size } }
  }, [scene, screenTex])

  // Tell the canvas the phone is in place so it can fade in instead of popping.
  useEffect(() => {
    onReady?.()
  }, [onReady])

  return (
    <group scale={fit.scale} rotation={MODEL_ROT}>
      <group position={[-fit.center.x, -fit.center.y, -fit.center.z]}>
        <primitive object={obj} />
      </group>
    </group>
  )
}

// ---------------------------------------------------------------------------
// Rig — idle float + rotate, mouse parallax, scroll-driven angle/zoom
// ---------------------------------------------------------------------------
function Rig({ progressRef, reduced, screen, onReady }) {
  const group = useRef()
  const screen0 = screen

  // Scroll keyframes. The workspace starts sliding over the hero at progress
  // 0.5 (hero is 260vh, workspace overlaps by 80vh), so the phone makes exactly
  // one full turn (360°) by 0.45 — 3/4 front → side → back → front again — and
  // then holds while the workspace covers it.
  const STOPS = [0, 0.22, 0.45, 1]
  const RY = [-0.5, 2.6, -0.5 + Math.PI * 2, -0.5 + Math.PI * 2]
  const RX = [0.12, -0.05, 0.1, 0.1]
  const SCL = [1, 1.02, 1.0, 1.0]

  const kf = (arr, p) => {
    const q = Math.max(0, Math.min(1, p))
    let i = 0
    while (i < STOPS.length - 2 && q > STOPS[i + 1]) i++
    const t = (q - STOPS[i]) / (STOPS[i + 1] - STOPS[i])
    // Smoothstep inside each segment so the turn eases rather than snapping.
    const e = Math.min(1, Math.max(0, t))
    return lerp(arr[i], arr[i + 1], e * e * (3 - 2 * e))
  }

  useFrame((state, delta) => {
    if (!group.current) return
    const g = group.current
    const p = reduced ? 0.08 : progressRef.current || 0
    const t = state.clock.elapsedTime
    const mx = reduced ? 0 : state.pointer.x
    const my = reduced ? 0 : state.pointer.y

    const ty = kf(RY, p) + (reduced ? 0 : mx * 0.28 + Math.sin(t * 0.35) * 0.05)
    const tx = kf(RX, p) + (reduced ? 0 : -my * 0.16 + Math.sin(t * 0.5) * 0.03)
    const ts = kf(SCL, p)

    if (reduced) {
      g.rotation.set(tx, ty, 0)
      g.scale.setScalar(ts)
      g.position.y = PHONE_Y
      g.position.x = PHONE_X
      return
    }
    // Frame-rate independent easing: the same feel at 60 Hz and 120 Hz.
    const k = 1 - Math.pow(1 - 0.1, Math.min(delta, 0.1) * 60)
    g.rotation.y += (ty - g.rotation.y) * k
    g.rotation.x += (tx - g.rotation.x) * k
    g.scale.setScalar(g.scale.x + (ts - g.scale.x) * k)
    // Gentle idle float above the floor (the CSS contact shadow breathes with it).
    g.position.y = PHONE_Y + Math.sin(t * 0.6) * 0.06
    // Centred, with a gentle mouse-parallax drift.
    g.position.x += (PHONE_X + mx * 0.15 - g.position.x) * (k * 0.6)
  })

  return (
    <group ref={group}>
      <Suspense fallback={null}>
        <PhoneModel screenTex={screen0} onReady={onReady} />
      </Suspense>
    </group>
  )
}

export default function Iphone3D({ progressRef, reduced = false }) {
  const theme = useHtmlTheme()
  const { tex, set } = useScreenTexture(theme)
  const stageRef = useRef('question')
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768
  const [paused, setPaused] = useState(false)
  const [ready, setReady] = useState(false)
  const markReady = useCallback(() => setReady(true), [])
  const canvasElRef = useRef(null)

  // Swap the on-screen app view as you scroll through the hero.
  useEffect(() => {
    if (reduced) return
    let raf
    const tick = () => {
      const p = progressRef.current || 0
      // Swap while the screen faces away (back to the viewer ≈ 0.26), so the
      // answer is revealed as the phone comes round — no visible jump.
      const next = p < 0.26 ? 'question' : 'answer'
      if (next !== stageRef.current) {
        stageRef.current = next
        set(next)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [progressRef, reduced, set])

  // Pause rendering when the hero is scrolled out of view (perf).
  useEffect(() => {
    const el = canvasElRef.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setPaused(!e.isIntersecting), {
      threshold: 0,
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  // Bloom suits the dark studio; on the light theme it would haze the white screen.
  const usePost = !isMobile && !reduced && theme === 'dark'

  return (
    <Canvas
      className={`phone3d-canvas${ready ? ' is-ready' : ''}`}
      dpr={isMobile ? [1, 1.5] : [1, 2]}
      shadows
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      camera={{ position: [0, 0, 8.55], fov: 30 }}
      frameloop={reduced || paused ? 'demand' : 'always'}
      onCreated={({ gl }) => {
        canvasElRef.current = gl.domElement
      }}
    >
      <ambientLight intensity={theme === 'dark' ? 0.35 : 0.55} />
      <directionalLight
        position={[4, 6, 5]}
        intensity={1.6}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0002}
      />
      <directionalLight position={[-5, 3, -4]} intensity={theme === 'dark' ? 1.4 : 0.6} color="#ffffff" />
      <spotLight position={[0, 3, 6]} angle={0.5} penumbra={1} intensity={0.6} />

      <Rig progressRef={progressRef} reduced={reduced} screen={tex} onReady={markReady} />

      {/* No ContactShadows: it renders a square shadow plane, which read as a flat
          grey rectangle under the device on the light hero. The phone now floats,
          with a soft radial shadow + ambient glow supplied by .cine-visual. */}

      <Environment resolution={256}>
        <Lightformer intensity={2.6} position={[0, 3, 6]} scale={[9, 9, 1]} color="#ffffff" />
        <Lightformer intensity={1.3} position={[-6, 1, 3]} scale={[5, 6, 1]} color="#ffffff" />
        <Lightformer intensity={1.1} position={[6, -1, 3]} scale={[5, 6, 1]} color="#f2f2f3" />
        <Lightformer intensity={0.8} position={[0, -4, 2]} scale={[8, 4, 1]} color="#8a8d95" />
      </Environment>

      {usePost && (
        <EffectComposer disableNormalPass>
          <Bloom luminanceThreshold={0.7} luminanceSmoothing={0.3} intensity={0.5} mipmapBlur />
          <Vignette eskil={false} offset={0.25} darkness={0.6} />
        </EffectComposer>
      )}
    </Canvas>
  )
}
