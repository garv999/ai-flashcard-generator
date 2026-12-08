import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import MessageContent, { renderInline } from './MessageContent.jsx'

const html = (text) => renderToStaticMarkup(createElement(MessageContent, { text }))

describe('chat message formatting', () => {
  it('renders **bold**, *italic* and `code` instead of showing the symbols', () => {
    const out = html('**Bias** is *simple* and `fit()` overfits.')
    expect(out).toContain('<strong>Bias</strong>')
    expect(out).toContain('<em>simple</em>')
    expect(out).toContain('<code class="chat-inline-code">fit()</code>')
    expect(out).not.toContain('**')
  })

  it('formats table cells too', () => {
    const out = html('| Feature | Mitosis |\n| --- | --- |\n| **Purpose** | Growth |')
    expect(out).toContain('<td><strong>Purpose</strong></td>')
  })

  it('turns headings into bold lines', () => {
    expect(html('## Key idea\nText')).toContain('<strong>Key idea</strong>')
  })

  it('leaves ordinary text alone (snake_case, maths, lone asterisks)', () => {
    expect(renderInline('use my_var_name here')).toBe('use my_var_name here')
    expect(renderInline('2 * 3 * 4 = 24')).toBe('2 * 3 * 4 = 24')
    expect(renderInline('plain answer')).toBe('plain answer')
  })

  it('never injects HTML from the model', () => {
    const out = html('**<img src=x onerror=alert(1)>**')
    expect(out).not.toContain('<img')
    expect(out).toContain('&lt;img')
  })
})
