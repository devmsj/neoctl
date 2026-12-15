// Choosing a folder: the system dialog in the desktop shell (its runtime is always on this machine), the app's own
// folder picker (fallback) on the web, where the runtime's disk is not the browser's.
import { isDesktop } from './local-resources.mjs'

/**
 * @param {object} [options]
 * @param {string} [options.title] dialog title
 * @param {string} [options.defaultPath] folder shown first
 * @param {(options: { title: string, defaultPath: string }) => Promise<string|null>|string|null} [options.fallback] web picker
 * @returns {Promise<string|null>} the absolute path, or null when cancelled
 */
export async function pickDirectory({ title = '', defaultPath = '', fallback, scope = globalThis.window } = {}) {
  if (isDesktop(scope)) {
    try {
      const picked = await scope.__TAURI__.core.invoke('plugin:local-resources|pick_directory', { title: title || null, defaultPath: defaultPath || null })
      return typeof picked === 'string' && picked.trim() ? picked : null
    } catch (error) {
      // An older desktop shell running a newer web build has no pick_directory command: use the in-app picker.
      if (!fallback || !isMissingCommand(error)) throw error
    }
  }
  const picked = fallback ? await fallback({ title, defaultPath }) : null
  return typeof picked === 'string' && picked.trim() ? picked.trim() : null
}

function isMissingCommand(error) {
  const text = String(error?.message ?? error ?? '')
  return /pick_directory/.test(text) && /not allowed|not found|unknown/i.test(text)
}
