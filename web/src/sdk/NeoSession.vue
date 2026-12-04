<script setup>
// One Neo session view for another page. The host passes how to reach the runtime (transport), what of
// the page the view may use (environment) and how it shows messages and confirmations (host); anything
// left out falls back to a plain browser page on the same origin. Several instances can share a page:
// each keeps its own state, stream and dialogs, which open inside its own element.
import { computed, provide, ref } from 'vue'
import SessionView from '../SessionView.vue'
import { SESSION_TRANSPORT, createSessionTransport } from '../session-transport.mjs'
import { SESSION_ENVIRONMENT, createSessionEnvironment } from '../session-environment.mjs'
import { SESSION_HOST, createSessionHost } from '../session-host.mjs'

const props = defineProps({
  /** createSessionTransport(...) result; or give baseUrl for a same-origin runtime mounted under a path. */
  transport: { type: Object, default: undefined },
  /** Prefix of the runtime's /api and /events routes, e.g. '/neo'. Ignored when transport is given. */
  baseUrl: { type: String, default: '' },
  environment: { type: Object, default: undefined },
  /** Members of createSessionHost (notify, requestConfirmation, showChat, ...); theme follows the prop. */
  host: { type: Object, default: undefined },
  /** Session to open; '' starts on the runtime's current or a new session. */
  sessionId: { type: String, default: '' },
  /** Subagent task id to observe; '' is the main agent. */
  observe: { type: String, default: '' },
  theme: { type: String, default: 'light', validator: value => value === 'light' || value === 'dark' },
  visible: { type: Boolean, default: true },
})

const layerId = `neo-sdk-layer-${Math.random().toString(36).slice(2, 10)}`

function prefixed(base) {
  const prefix = `/${String(base || '').split('/').filter(Boolean).join('/')}`
  if (prefix === '/') return value => value
  return value => {
    const raw = String(value ?? '')
    return /^\/(api|events|vendor)(\/|\?|$)/.test(raw) ? prefix + raw : value
  }
}

provide(SESSION_TRANSPORT, props.transport ?? createSessionTransport({ resolve: prefixed(props.baseUrl) }))
provide(SESSION_ENVIRONMENT, props.environment ?? createSessionEnvironment({ storageScope: `.${layerId}` }))
const theme = computed(() => props.theme)
provide(SESSION_HOST, createSessionHost({ ...(props.host || {}), theme }))

const view = ref(null)
// Non-primary views have no document listeners. Delegate only events inside this mount, including
// its teleported dialogs, just as the app does for a secondary split panel.
function handleClick(event) {
  if (event.target.closest?.('.neo-sdk') !== event.currentTarget) return
  view.value?.handleDocumentImageClick(event)
  if (!event.defaultPrevented) void view.value?.handleDocumentResourceClick(event)
}
function handleKey(event) {
  if (!event.defaultPrevented && event.target.closest?.('.neo-sdk') === event.currentTarget) view.value?.handleGlobalKeydown(event)
}
defineExpose({ view })
</script>

<template>
  <div class="neo-sdk" :data-theme="theme" :data-desktop="String(environment?.desktop?.available() ?? false)" @click="handleClick" @keydown="handleKey">
    <div class="session-embed neo-sdk-body">
      <SessionView
        ref="view"
        embedded
        :primary="false"
        :persist-binding="false"
        :session-id="sessionId"
        :observe="observe"
        :visible="visible"
        :teleport-to="`#${layerId}`"
      />
    </div>
    <div :id="layerId" class="neo-sdk-layer"></div>
  </div>
</template>
