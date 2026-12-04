<script setup>
// One section per file. Its header sticks to the top of the viewport while the rows scroll under it and is
// pushed away by the next file, so the file being shown is always visible without repeating it per line.
import { computed } from 'vue'
import { searchHighlighter, splitPath } from '../file-observation.mjs'
const props = defineProps({ view: { type: Object, required: true }, input: { type: Object, default: () => ({}) } })

const highlight = computed(() => props.view.mode === 'matches' ? searchHighlighter(props.view.query, props.input || {}) : null)
const parts = text => highlight.value ? highlight.value(text) : [{ text }]

const sections = computed(() => {
  const view = props.view
  if (view.mode === 'matches') {
    return view.files.map((file, index) => ({ key: `${index}:${file.path}`, name: file.name, dir: file.dir, rows: file.rows, hits: file.rows.filter(row => row.kind === 'match').length }))
  }
  const { name, dir } = splitPath(view.path)
  const range = view.range && view.range.total !== undefined ? `${view.range.start}–${view.range.end} / ${view.range.total}` : ''
  return [{ key: view.path || view.mode, name, dir, range, rows: view.rows || [], entries: view.entries, counts: view.counts, created: view.created === true || undefined, times: view.replacements > 1 ? view.replacements : undefined, more: view.more }]
})
const gutter = computed(() => {
  let max = 0
  for (const section of sections.value) for (const row of section.rows || []) if (typeof row.n === 'number' && row.n > max) max = row.n
  return `${Math.max(2, String(max).length)}ch`
})
const marker = row => typeof row.n === 'number' ? row.n : row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''
// Keep the nearest folders; the full path stays available as a tooltip.
function shortDir(dir) {
  const separator = dir.includes('\\') ? '\\' : '/'
  const segments = dir.split(/[\\/]/).filter(Boolean)
  return segments.length > 3 ? `…${separator}${segments.slice(-3).join(separator)}` : dir
}
</script>

<template>
  <div class="fo" :class="['fo-' + view.mode, { 'is-draft': view.draft, 'is-pending': view.pending }]" :style="{ '--fo-gutter': gutter }">
    <div v-if="view.mode === 'matches' && view.query" class="fo-query">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>
      <code>{{ view.query }}</code>
      <span v-if="view.count !== undefined" class="fo-count">{{ view.count }}{{ view.truncated ? '+' : '' }}</span>
    </div>
    <section v-for="section in sections" :key="section.key" class="fo-section">
      <header v-if="section.name" class="fo-head">
        <svg v-if="view.mode === 'entries'" class="fo-icon is-dir" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5h7l2 2h9v12H3z"/></svg>
        <svg v-else class="fo-icon" :class="{ 'is-new': section.created }" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h4"/><path v-if="section.created" d="M12 11v6M9 14h6"/></svg>
        <strong class="fo-name">{{ section.name }}</strong>
        <span v-if="section.dir" class="fo-dir" :data-tooltip="section.dir">{{ shortDir(section.dir) }}</span>
        <span v-if="section.range" class="fo-meta">{{ section.range }}</span>
        <span v-else-if="section.hits" class="fo-meta">{{ section.hits }}</span>
        <span v-else-if="section.times" class="fo-meta">×{{ section.times }}</span>
        <span v-else-if="section.counts" class="fo-meta fo-counts">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5h7l2 2h9v12H3z"/></svg>{{ section.counts.dirs }}
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h4"/></svg>{{ section.counts.files }}
        </span>
      </header>
      <p v-if="view.error" class="fo-error">{{ view.error }}</p>
      <div v-if="section.entries" class="fo-tree">
        <div v-for="(entry, index) in section.entries" :key="index" class="fo-entry" :class="'is-' + entry.type" :style="{ paddingLeft: entry.depth * 14 + 'px' }">
          <svg v-if="entry.type === 'directory'" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5h7l2 2h9v12H3z"/></svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h4"/></svg>
          <span>{{ entry.name }}</span>
          <small v-if="entry.size">{{ entry.size }}</small>
        </div>
      </div>
      <div v-else class="fo-rows">
        <template v-for="(row, index) in section.rows" :key="index">
          <div v-if="row.kind === 'gap'" class="fo-gap" aria-hidden="true"></div>
          <div v-else class="fo-row" :class="row.kind && 'is-' + row.kind">
            <span class="fo-n">{{ marker(row) }}</span>
            <span class="fo-t"><template v-for="(part, partIndex) in parts(row.text)" :key="partIndex"><mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
          </div>
        </template>
        <div v-if="section.more" class="fo-more">+{{ section.more }}</div>
      </div>
    </section>
    <div v-if="view.pending && !view.draft" class="command-running" aria-hidden="true"></div>
  </div>
</template>

<style>
.fo{--fo-bg:var(--bg);--fo-muted:color-mix(in srgb,currentColor 48%,transparent);font:inherit;min-width:0}
.fo svg{width:13px;height:13px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.fo-query{display:flex;align-items:center;gap:6px;min-height:20px;color:var(--fo-muted)}
.fo-query code{font:inherit;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.fo-count,.fo-meta{font-variant-numeric:tabular-nums;color:var(--fo-muted);white-space:nowrap}
.fo-section{position:relative}
.fo-section+.fo-section{margin-top:4px}
.fo-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;min-width:0;height:20px;background:var(--fo-bg);font-family:var(--appearance-ui-font,inherit);font-size:calc(11px * var(--appearance-ui-scale,1))}
.fo-icon{color:var(--history-icon,var(--purple))}
.fo-icon.is-dir{color:var(--purple)}
.fo-icon.is-new{color:var(--green)}
.fo-name{font-weight:600;color:var(--text);white-space:nowrap}
.fo-dir{min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fo-muted)}
.fo-head .fo-meta{flex-shrink:0;margin-left:4px}
.fo-counts{display:inline-flex;align-items:center;gap:3px}
.fo-counts svg{width:11px;height:11px;margin-left:5px}
.fo-error{margin:0;color:var(--red);overflow-wrap:anywhere}
.fo-row{display:grid;grid-template-columns:calc(var(--fo-gutter) + 6px) minmax(0,1fr);min-height:18px}
.fo-n{padding-right:6px;text-align:right;font-variant-numeric:tabular-nums;color:var(--fo-muted);opacity:.75;user-select:none}
.fo-t{white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.fo-row.is-context .fo-t,.fo-row.is-same .fo-t{opacity:.55}
.fo-row.is-match .fo-n{color:var(--purple);opacity:1}
.fo-t mark{color:inherit;background:color-mix(in srgb,var(--purple) 26%,transparent);border-radius:2px;box-shadow:0 0 0 1px color-mix(in srgb,var(--purple) 26%,transparent)}
.fo-row.is-add{background:color-mix(in srgb,var(--green) 8%,transparent)}
.fo-row.is-add .fo-n{color:var(--green);opacity:1}
.fo-row.is-del{background:color-mix(in srgb,var(--red) 7%,transparent)}
.fo-row.is-del .fo-n{color:var(--red);opacity:1}
.fo-row.is-del .fo-t{text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--red) 45%,transparent)}
.fo-write .fo-row.is-add{background:none;box-shadow:inset 2px 0 0 color-mix(in srgb,var(--green) 55%,transparent)}
.fo.is-draft .fo-rows{opacity:.75}
.fo-gap{height:7px;margin:2px 0 2px calc(var(--fo-gutter) + 6px);border-top:1px dashed color-mix(in srgb,currentColor 16%,transparent);transform:translateY(5px)}
.fo-more{padding-left:calc(var(--fo-gutter) + 6px);color:var(--fo-muted)}
.fo-tree{display:grid}
.fo-entry{display:flex;align-items:center;gap:6px;min-height:20px;min-width:0}
.fo-entry span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fo-entry.is-directory svg{color:var(--purple)}
.fo-entry.is-file svg{color:var(--fo-muted)}
.fo-entry small{flex-shrink:0;margin-left:4px;font:inherit;color:var(--fo-muted);font-variant-numeric:tabular-nums}
</style>
