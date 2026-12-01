// Transcript display mode (detail / brief). Device-local UI preference, scoped per isolated account.
// Never enters session state, model requests or prompt cache keys.
import { onBeforeUnmount, ref, watch } from 'vue'
import { authStorageSuffix } from './auth-state.mjs'
import { isActivityLine } from './tool-activity.mjs'

export const TRANSCRIPT_MODE_KEY = 'neoctl-web.transcript-mode.v1'
export function useTranscriptMode() {
  const key = TRANSCRIPT_MODE_KEY + authStorageSuffix()
  const read = () => { try { return localStorage.getItem(key) === 'brief' ? 'brief' : 'detail' } catch { return 'detail' } }
  const mode = ref(read())
  watch(mode, value => { try { localStorage.setItem(key, value) } catch {} })
  const storage = event => { if (event.key === key || event.key === null) mode.value = read() }
  window.addEventListener('storage', storage)
  onBeforeUnmount(() => window.removeEventListener('storage', storage))
  return mode
}

// Process = the work between two pieces of conversation. Deliverables (generated images, plugin
// resources) stay visible: they are results, not process.
export function isProcessLine(line) {
  if (!line) return false
  if (line.kind === 'thinking') return true
  if (isActivityLine(line)) return !(line.toolName === 'image_create' || line.resources?.length)
  return !!line.agentComm && !line.toolName
}

// One pass. A segment keeps its object while its members are the same line objects, so streaming
// only re-renders the segment that actually changed.
export function createProcessFolder() {
  const cache = new Map()
  return function fold(lines, { expanded, pinnedId }) {
    const out = [], hidden = new Set(), seen = new Set()
    let segment = [], held = []
    const flush = () => {
      if (!segment.length) { out.push(...held); held = []; return }
      const key = String(segment[0].id)
      seen.add(key)
      let item = cache.get(key)
      if (!item || item.lines.length !== segment.length || item.lines.some((line, i) => line !== segment[i])) {
        item = { id: `fold:${key}`, kind: 'process-fold', foldKey: key, lines: segment }
        cache.set(key, item)
      }
      out.push(item)
      if (expanded.has(key) || (pinnedId != null && segment.some(line => line.id === pinnedId))) out.push(...segment)
      else for (const line of segment) hidden.add(line.id)
      out.push(...held)
      segment = []; held = []
    }
    for (const line of lines) {
      if (isProcessLine(line)) segment.push(line)
      // An empty streaming placeholder is not conversation yet: it must not split the work around it.
      else if (segment.length && line.kind === 'assistant' && !String(line.text || '').trim()) held.push(line)
      else { flush(); out.push(line) }
    }
    flush()
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key)
    return { lines: out, hidden }
  }
}
