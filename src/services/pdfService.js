// PDF text extraction using pdf.js (pdfjs-dist).
//
// - validatePdfFile(): enforces "PDF only" + max 20 MB, with friendly errors.
// - extractPdfText(): parses the PDF in the browser and returns the text of
//   each page plus the total page count, reporting per-page progress.

// Vite resolves this to a hashed URL and bundles the worker for production.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// pdf.js is about 475 KB, so it is only downloaded when a PDF is actually read
// (or when the PDF tab is opened; see preloadPdfjs), not on page load.
let pdfjsPromise = null
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist')
      .then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = workerUrl
        return lib
      })
      .catch((err) => {
        pdfjsPromise = null // allow a retry, e.g. after a network blip
        throw err
      })
  }
  return pdfjsPromise
}

// Warm the pdf.js download early (e.g. when the PDF tab is opened). Errors are
// ignored here; extractPdfText retries and reports them.
export function preloadPdfjs() {
  loadPdfjs().catch(() => {})
}

export const MAX_PDF_BYTES = 20 * 1024 * 1024 // 20 MB

// Human-readable file size, e.g. "3.4 MB".
export function formatBytes(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / Math.pow(1024, i)
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
}

// Returns an error message string if invalid, or null if the file is OK.
export function validatePdfFile(file) {
  if (!file) return 'No file selected.'
  const isPdf =
    file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')
  if (!isPdf) return 'Only PDF files are supported. Please choose a .pdf file.'
  if (file.size > MAX_PDF_BYTES) {
    return `That file is ${formatBytes(file.size)}. The maximum size is 20 MB.`
  }
  if (file.size === 0) return 'That PDF appears to be empty.'
  return null
}

// Extracts text from every page. Returns { numPages, pages } where
// `pages[i]` is the text of page (i + 1). Calls onProgress({current,total}).
export async function extractPdfText(file, { onProgress } = {}) {
  const [pdfjsLib, data] = await Promise.all([loadPdfjs(), file.arrayBuffer()])
  const loadingTask = pdfjsLib.getDocument({ data })
  const pdf = await loadingTask.promise
  try {
    const numPages = pdf.numPages
    const pages = []
    for (let p = 1; p <= numPages; p++) {
      const page = await pdf.getPage(p)
      const content = await page.getTextContent()
      const text = content.items
        .map((item) => (typeof item.str === 'string' ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      pages.push(text)
      if (onProgress) onProgress({ current: p, total: numPages })
      // Yield to the event loop so the progress UI can paint.
      await Promise.resolve()
    }
    return { numPages, pages }
  } finally {
    // In pdfjs v6 the document proxy has no destroy(); teardown (doc + worker
    // port) is done via the loading task.
    await loadingTask.destroy()
  }
}

// Joins the text for a 1-based inclusive page range into a single string.
export function pagesToText(pages, fromPage, toPage) {
  const from = Math.max(1, fromPage)
  const to = Math.min(pages.length, toPage)
  return pages.slice(from - 1, to).join('\n\n').trim()
}
