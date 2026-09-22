# AI Flashcard Generator

**Turn any topic or PDF into a study deck — then let AI help you actually remember it.**

Generate flashcards with Google Gemini, drill them with spaced repetition, and let
an on-device ML model predict what you're about to forget and tell you what to
review next. Start instantly in the browser, no account required.

### ▶ [**Live Demo**](https://ai-flashcard-generator-six.vercel.app/)

![React](https://img.shields.io/badge/React-18-61dafb?logo=react&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-5-646cff?logo=vite&logoColor=white)
![Gemini](https://img.shields.io/badge/Google-Gemini-4285F4?logo=google&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-Auth%20%2B%20Firestore-ffca28?logo=firebase&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-green)

![AI Flashcard Generator landing page with 3D study dashboard](docs/screenshots/landing.png)

![Study Analytics dashboard showing reviews, accuracy, streak, mastery distribution, and activity heatmap](docs/screenshots/analytics.png)

---

## Highlights

- **Gemini-powered generation** — turn a topic or an uploaded PDF (text extracted in-browser) into a full deck of flashcards in seconds.
- **RAG study tutor** — a per-deck AI coach that answers from *your own* PDFs and cites the exact page and section it used.
- **On-device forgetting model** — a from-scratch logistic-regression model predicts each card's forgetting risk and ranks what to study next; your review data never leaves the browser.
- **Spaced repetition + adaptive exams** — SM-2 scheduling (`Again / Hard / Good / Easy`) plus exams that target your weakest cards.
- **Analytics** — streaks, retention, mastery, and an activity heatmap.
- **Cloud sync** — sign in with Google or email to sync decks and progress via Firebase / Firestore.

---

## Tech Stack

React 18 · Vite 5 · Firebase (Auth + Firestore) · Google Gemini via a serverless proxy that keeps the API key server-side · RAG with Gemini embeddings and cosine-similarity retrieval · client-side ML (logistic regression) · pdf.js · Mermaid · React Three Fiber · plain-CSS design system

---

## Getting Started

```bash
npm install
npm run dev
```

Opens in Demo mode (http://localhost:5173) — no key or account needed.

- **Real AI (optional):** copy `.env.example` → `.env`, set `GEMINI_API_KEY` (no `VITE_` prefix), then pick Gemini in Settings. Requests are proxied through `api/ai.js`, so the key never reaches the browser.
- **Cloud sync (optional):** set `VITE_FIREBASE_*` in `.env` and deploy `firestore.rules`.

---

## Project Structure

```
src/
├── App.jsx          # State + orchestration
├── components/       # Study, quiz, tutor chat, dashboards, hero
├── services/         # SRS, quiz, analytics, RAG, ML, recommender, AI
api/ai.js             # Serverless AI proxy (keeps keys server-side)
```

---

## License

MIT — see [LICENSE](LICENSE).
