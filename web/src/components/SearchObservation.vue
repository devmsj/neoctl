<script setup>
// The query sticks to the top like a file header; each source below shows its title, where it lives and what it
// says. The live preview keeps snippets to two lines; an expanded view shows them in full with working links.
defineProps({ view: { type: Object, required: true }, clamp: { type: Boolean, default: true } })
</script>

<template>
  <div class="so" :class="{ 'is-clamped': clamp, 'is-draft': view.draft }">
    <header class="so-head">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>
      <strong class="so-query">{{ view.query }}</strong>
      <span v-if="view.results.length" class="so-count">{{ view.results.length }}{{ view.truncated ? '+' : '' }}</span>
    </header>
    <div v-if="view.pending && !view.draft" class="command-running" aria-hidden="true"></div>
    <p v-if="view.error" class="so-error">{{ view.error }}</p>
    <p v-if="view.summary" class="so-summary">{{ view.summary }}</p>
    <ol v-if="view.results.length" class="so-results">
      <li v-for="(item, index) in view.results" :key="index" class="so-item">
        <a class="so-title" :href="clamp ? undefined : item.url" target="_blank" rel="noopener noreferrer" :data-tooltip="item.url">{{ item.title }}</a>
        <div class="so-where"><span class="so-host">{{ item.host }}</span><span v-if="item.path" class="so-path">/{{ item.path }}</span><span v-if="item.published" class="so-date">{{ item.published }}</span></div>
        <p v-if="item.snippet" class="so-snippet">{{ item.snippet }}</p>
      </li>
    </ol>
  </div>
</template>

<style>
.so{min-width:0;font-family:var(--appearance-ui-font,inherit);font-size:calc(12px * var(--appearance-ui-scale,1));line-height:18px}
.so svg{width:13px;height:13px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.so-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:6px;min-width:0;min-height:20px;background:var(--bg);color:var(--purple)}
.so-head::after{content:'';position:absolute;left:0;right:0;top:100%;height:6px;background:linear-gradient(var(--bg),transparent);pointer-events:none}
.so-query{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--text)}
.so-count{flex-shrink:0;font-variant-numeric:tabular-nums;color:color-mix(in srgb,var(--text) 45%,transparent)}
.so-results{list-style:none;margin:4px 0 0;padding:0 0 0 19px}
.so-item+.so-item{margin-top:8px}
.so-title{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--text);text-decoration:none}
a.so-title[href]:hover{color:var(--purple);text-decoration:underline;text-underline-offset:2px}
.so-where{display:flex;gap:1ch;min-width:0;white-space:nowrap;font-size:.92em;color:color-mix(in srgb,var(--text) 55%,transparent)}
.so-host{flex-shrink:0;color:color-mix(in srgb,var(--green) 70%,var(--text))}
.so-path{min-width:0;overflow:hidden;text-overflow:ellipsis;margin-left:-1ch}
.so-date{flex-shrink:0;font-variant-numeric:tabular-nums}
.so-snippet{margin:1px 0 0;color:color-mix(in srgb,var(--text) 72%,transparent);overflow-wrap:anywhere}
.so.is-clamped .so-snippet{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.so-summary{margin:4px 0 0 19px;white-space:pre-wrap;overflow-wrap:anywhere;color:color-mix(in srgb,var(--text) 80%,transparent)}
.so-error{margin:4px 0 0 19px;color:var(--red);overflow-wrap:anywhere}
.so.is-draft .so-head{opacity:.75}
.so .command-running{margin-left:19px}
</style>
