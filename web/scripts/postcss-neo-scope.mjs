// Scopes the app's global stylesheet to one element so a session view can live inside another page
// without restyling it. The scope element stands in for the document: :root, html and body map to it
// (variables, theme and desktop attributes are set on it), every other selector becomes its descendant.
// body classes that dialogs toggle (scroll locks) stay on body, ahead of the scope.
const SKIP_AT_RULES = new Set(['keyframes', '-webkit-keyframes', 'font-face', 'property', 'counter-style'])

/** Leading compound of a selector (up to the first combinator outside parentheses). */
function splitLeading(selector) {
  let depth = 0, quote = ''
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (quote) { if (ch === quote && selector[i - 1] !== '\\') quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0 && /[\s>+~]/.test(ch)) return [selector.slice(0, i), selector.slice(i)]
  }
  return [selector, '']
}

export function scopeSelector(selector, scope) {
  const s = selector.trim()
  if (!s) return s
  if (s.startsWith(scope)) return s
  // Vue scoped styles: :global(x) keeps only x, so the scope goes inside it.
  const global = /^:global\((.*)\)$/s.exec(s)
  if (global) return `:global(${scopeSelector(global[1], scope)})`
  const [lead, rest] = splitLeading(s)
  // :root / html: the scope itself, keeping attribute and pseudo qualifiers.
  const root = /^(?::root|html)((?:\[[^\]]*\]|:not\([^)]*\)|:where\([^)]*\)|:is\([^)]*\))*)$/.exec(lead)
  if (root) {
    const tail = rest.trim()
    // `:root body ...` / `html body ...`: body is the scope as well.
    const body = /^body((?:[.#:[][^\s>+~]*)?)(.*)$/s.exec(tail)
    if (body && !body[1]) return `${scope}${root[1]}${body[2]}`
    return `${scope}${root[1]}${rest}`
  }
  if (lead === 'body') return `${scope}${rest}`
  // body.some-lock ...: the class lives on the real body; the rule applies within the scope.
  if (/^body[.#:[]/.test(lead)) return rest.trim() ? `${lead} ${scope} ${rest.trim()}` : `${lead} ${scope}`
  return `${scope} ${s}`
}

export default function neoScope({ scope = '.neo-sdk' } = {}) {
  return {
    postcssPlugin: 'neo-scope',
    Rule(rule) {
      if (rule.__neoScoped) return
      for (let parent = rule.parent; parent; parent = parent.parent) {
        if (parent.type === 'atrule' && SKIP_AT_RULES.has(parent.name.toLowerCase())) return
      }
      rule.selectors = rule.selectors.map(selector => scopeSelector(selector, scope))
      rule.__neoScoped = true
    },
  }
}
neoScope.postcss = true
