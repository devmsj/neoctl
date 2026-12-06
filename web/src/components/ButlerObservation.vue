<script setup>
defineProps({ view: { type: Object, required: true } })
</script>

<template>
  <div class="butler-observation">
    <ul v-if="view.rows.length">
      <li v-for="(row, i) in view.rows" :key="i">
        <span v-if="row.meta" class="bo-meta">{{ row.meta }}</span>
        <strong>{{ row.title }}</strong>
        <span v-if="row.status" class="bo-status">{{ row.status }}</span>
        <span v-if="row.detail" class="bo-detail">{{ row.detail }}</span>
      </li>
    </ul>
    <p v-if="view.footer">{{ view.footer }}</p>
  </div>
</template>

<style scoped>
.butler-observation { font: calc(12px * var(--appearance-ui-scale, 1))/1.6 var(--appearance-ui-font, sans-serif); overflow-wrap: anywhere }
.butler-observation ul { margin: 0; padding: 0; list-style: none }
.butler-observation li { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 8px; padding: 2px 0 }
.butler-observation li + li { border-top: 1px solid color-mix(in srgb, currentColor 12%, transparent) }
.bo-meta, .bo-detail, .butler-observation p { color: var(--muted) }
.bo-meta { font-variant-numeric: tabular-nums }
.bo-status { color: var(--purple); white-space: nowrap }
.butler-observation p { margin: 2px 0 }
</style>
