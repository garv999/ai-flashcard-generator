// Detects decks made by the old offline topic generator (removed). When Gemini
// was unavailable it filled templates with the topic name ("French Revolution
// is a key concept; …"), which read as wrong answers. Those decks are cleaned
// up on load (see App.jsx). A deck counts only when EVERY card is one of these
// exact templates, so real or edited decks are never matched.

// Every answer template the old generator ever produced (all app versions).
// `§` stands for the topic. The deck name is ignored, since a deck may have
// been renamed after it was made.
const TEMPLATES = [
  '§ connects to neighbouring topics, often serving as a foundation or a building block.',
  '§ evolved over time, shaped by earlier ideas and the needs that motivated it.',
  '§ has trade-offs and constraints that you should weigh before applying it.',
  '§ is a key concept; in short, it refers to the core idea and the problems it helps solve.',
  '§ is best summarised as a focused idea with clear purpose and practical value.',
  '§ matters because it underpins related ideas and has practical, real-world applications.',
  '§ starts from a clear input, applies its core rules in order, and produces a predictable result.',
  '§ usually trades simplicity against flexibility; the right balance depends on scale and constraints.',
  'A common example of § appears in everyday tools and workflows that rely on it.',
  'Ask what problem § solves, how it works, and where it is most useful.',
  'At its core, § relies on a small set of rules whose interaction produces its observable behaviour.',
  'Avoid § when its overhead outweighs its benefits, or when a simpler approach covers the edge cases.',
  'Boundary conditions, unusual inputs and interactions with other systems expose the limits of §.',
  'Compared with alternatives, § is stronger in some scenarios and weaker in others; context decides.',
  'Experts still debate how far § generalises and how best to measure its real-world impact.',
  'Key benefits of § include efficiency, clarity, and broader applicability across use cases.',
  'Map the problem onto the core principles of §, test the assumptions, then adapt the details.',
  'People often oversimplify §; the reality involves more nuance and important edge cases.',
  'Start with the fundamentals of §, then practise with small, concrete examples.',
  'The main parts of § work together as a system, each handling a distinct responsibility.',
  'Think of § as a practical toolkit: a set of ideas that makes a common task simpler.',
]

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const PATTERNS = TEMPLATES.map((t) => new RegExp(`^${escape(t).replace('§', '(.+)')}$`))

function isTemplateText(text) {
  const s = String(text || '').trim()
  return !!s && PATTERNS.some((re) => re.test(s))
}

// Q&A and definition cards carry the template as the answer. Fill-in-the-blank
// cards blanked one word of it ("… the _____ it helps solve." → "problems"), or
// fell back to "<template> (fill in the key idea)".
function isTemplateCard(card) {
  const q = String(card?.question || '').trim()
  const a = String(card?.answer || '').trim()
  if (isTemplateText(a)) return true
  return q.includes('_____') && isTemplateText(q.replace('_____', a))
}

// A topic deck whose cards are all old template text.
export function isTemplateDeck(deck) {
  if (!deck || deck.source === 'pdf' || deck.source === 'text') return false
  const cards = Array.isArray(deck.cards) ? deck.cards : []
  return cards.length > 0 && cards.every(isTemplateCard)
}
