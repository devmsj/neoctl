// Color theme of the page: shared by the app shell and the workbench.
import { authStorageSuffix } from './auth-state.mjs'

export function themeStorageKey() {
  return 'neoctl-web.theme' + authStorageSuffix()
}

export function resolveInitialTheme() {
  try {
    const saved = localStorage.getItem(themeStorageKey())
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Fall through to the operating-system preference when storage is unavailable.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyTheme(value) {
  document.documentElement.dataset.theme = value
  document.documentElement.style.colorScheme = value
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', value === 'dark' ? '#0c0c0f' : '#ffffff')
  // The desktop adapter observes the theme and synchronizes both native surfaces.
  try {
    localStorage.setItem(themeStorageKey(), value)
  } catch {
    // Theme switching still works for the current page when storage is unavailable.
  }
}
