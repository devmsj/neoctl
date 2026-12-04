// What a session view may use of the page around it besides the runtime transport: where it keeps its
// tab binding, who is looking (isolation, an administrator viewing another owner), and the desktop shell
// (external links, revealing local resources, files dropped from the OS). A host provides one environment;
// without a host the view runs as a plain browser page: per-tab storage, no isolation, no desktop.
import { inject } from 'vue'

export const SESSION_ENVIRONMENT = Symbol('neo-session-environment')

function browserStorage() {
  const store = () => { try { return globalThis.sessionStorage } catch { return undefined } }
  return {
    get: key => store()?.getItem(key) ?? null,
    set: (key, value) => { try { store()?.setItem(key, value) } catch {} },
    remove: key => { try { store()?.removeItem(key) } catch {} },
  }
}

/**
 * @param {object} [options]
 * @param {{ get(key): string|null, set(key, value), remove(key) }} [options.storage] per-tab storage for the view binding
 * @param {string | (() => string)} [options.storageScope] suffix that keeps bindings of different users apart
 * @param {object} [options.access] isolated(), adminViewing(), ownerUsername(), selectOwner(name)
 * @param {object} [options.desktop] available(), openExternal(href), revealResource(href, { fetch }), connectFileDrops(options)
 */
export function createSessionEnvironment({ storage, storageScope = '', access = {}, desktop = {} } = {}) {
  const scope = typeof storageScope === 'function' ? storageScope : () => storageScope
  return {
    storage: storage ?? browserStorage(),
    storageKey: name => `neoctl-web.${name}${scope()}`,
    access: {
      isolated: () => false,
      adminViewing: () => false,
      ownerUsername: () => '',
      selectOwner: () => {},
      ...access,
    },
    desktop: {
      available: () => false,
      openExternal: async () => false,
      revealResource: async () => false,
      connectFileDrops: () => () => {},
      ...desktop,
    },
  }
}

const browserEnvironment = createSessionEnvironment()
export function useSessionEnvironment() {
  return inject(SESSION_ENVIRONMENT, null) ?? browserEnvironment
}
