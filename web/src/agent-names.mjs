// What the interface calls an agent. Only words shown to people: prompts and model-facing text keep their names.
import { inject, unref } from 'vue'

export const MAIN_AGENT_LABEL = Symbol('neo-main-agent-label')

/** The main agent of a butler session is the butler; elsewhere it is the main agent. */
export function mainAgentLabel(session) {
  return session?.mode === 'butler' ? '管家' : '主代理'
}

/** Inside a session view: () => the current label (reactive when read in a computed or render). */
export function useMainAgentLabel() {
  const label = inject(MAIN_AGENT_LABEL, null)
  return () => unref(label) || mainAgentLabel(null)
}
