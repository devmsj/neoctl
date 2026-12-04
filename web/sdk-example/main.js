// Example host: two Neo sessions side by side in a page with its own styling, built against the
// library output (dist-sdk), as an external app would use it.
import { createApp, h, ref } from 'vue'
import { NeoSession } from '../dist-sdk/neo-session.js'
import '../dist-sdk/style.css'

const params = new URLSearchParams(location.search)
const base = params.get('base') || ''
const sessions = (params.get('sessions') || 'session-a,session-b').split(',')

createApp({
  setup() {
    const theme = ref(params.get('theme') === 'dark' ? 'dark' : 'light')
    const notices = ref([])
    const host = { notify: message => { notices.value = [...notices.value, message] } }
    return () => [
      h('header', [
        h('strong', 'Host page'),
        h('button', { type: 'button', class: 'host-theme', onClick: () => { theme.value = theme.value === 'dark' ? 'light' : 'dark' } }, theme.value),
        h('span', { class: 'host-notices' }, notices.value.join(' / ')),
      ]),
      h('main', sessions.map(sessionId => h('section', { class: 'pane', 'data-session': sessionId }, [
        h(NeoSession, { baseUrl: base, sessionId, theme: theme.value, host }),
      ]))),
    ]
  },
}).mount('#app')
