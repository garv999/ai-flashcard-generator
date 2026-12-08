<div align="center">

# AI Flashcards

### Learn anything, remember everything.

Turn any topic or PDF into flashcards in seconds, then let AI help you actually remember them.

**[▶ Try the live demo](https://ai-flashcard-generator-six.vercel.app/)** · no sign-up needed

[![CI](https://github.com/garv999/ai-flashcard-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/garv999/ai-flashcard-generator/actions/workflows/ci.yml)
![React](https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-5-646cff?logo=vite&logoColor=white)
![Gemini](https://img.shields.io/badge/Google-Gemini-4285F4?logo=google&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-Auth%20%2B%20Firestore-ffca28?logo=firebase&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-green)

<img src="docs/screenshots/landing%20page.png" alt="AI Flashcards landing page with a 3D iPhone showing a flashcard" width="100%" />

</div>

---

## ✨ What it does

- **📄 Topic or PDF → deck in seconds.** Type a topic, upload a PDF or paste notes. Google Gemini writes the cards, and you choose the count, the difficulty and the style (Q&A or fill-in-the-blank).
- **🤖 AI Coach.** Chat with a study coach that explains, quizzes you and gives hints. Inside a deck it answers from *your own* material and cites the page it used. It can also draw diagrams and tables.
- **🧠 Knows what you're about to forget.** A logistic-regression model runs entirely in your browser, predicts each card's forgetting risk and tells you what to review next.
- **🔁 Spaced repetition that works.** SM-2 scheduling (`Again · Hard · Good · Easy`), plus quizzes and adaptive exams that target your weakest cards.
- **📊 Progress you can see.** Streaks, accuracy, mastery levels and an activity heatmap.
- **🔍 Search by meaning.** Semantic search finds cards by what they mean, not just the words they contain.
- **☁️ No account needed.** Start instantly as a guest, with everything saved on your device. Sign in with Google or email to sync across devices.

<img src="docs/screenshots/dashboard.png" alt="Study dashboard with decks, mastery, daily goal, streak and the AI Coach" width="100%" />

---

## 🛠 Built with

| | |
|---|---|
| **Frontend** | React 18, Vite 5, plain-CSS design system, light & dark themes |
| **3D & motion** | three.js, React Three Fiber, GSAP, Lenis |
| **AI** | Google Gemini via a serverless proxy, so the API key never reaches the browser |
| **RAG** | Gemini embeddings and cosine-similarity retrieval over your PDFs |
| **ML** | Logistic regression written from scratch, running on the device |
| **Data** | Firebase Auth + Firestore, with localStorage for guests |
| **Quality** | 100+ unit tests (Vitest), with CI on every push |

---

## 🚀 Run it locally

```bash
git clone https://github.com/garv999/ai-flashcard-generator.git
cd ai-flashcard-generator
npm install
npm run dev
```

Open http://localhost:5173. No account is needed. Without an API key it runs in **preview mode**: decks from a PDF or pasted notes are built offline from your own text, and topic decks need Gemini.

**Optional setup:** copy `.env.example` to `.env`, then:

- **Real AI:** set `GEMINI_API_KEY`, without a `VITE_` prefix so it stays on the server.
- **Cloud sync:** fill in the `VITE_FIREBASE_*` values and deploy `firestore.rules`.

```bash
npm test         # run the test suite
npm run build    # production build
```

---

## 📁 Project structure

```
api/ai.js            Serverless AI proxy: holds the key, rate limits, streams answers
src/
├── components/      Dashboard, study modes, AI Coach chat, 3D hero
└── services/
    ├── srs.js       Spaced-repetition scheduling
    ├── ml/          On-device forgetting-risk model
    ├── recommend/   "What to study next" engine
    ├── tutor/       AI Coach prompts, intent and offline answers
    ├── exam/        Adaptive exam generation and grading
    └── …            RAG, embeddings, analytics, PDF parsing
```

---

<div align="center">

MIT License · Made by [Garv Agarwal](https://github.com/garv999)

If you find it useful, a ⭐ helps others discover it.

</div>
