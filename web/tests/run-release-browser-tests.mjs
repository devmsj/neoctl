// Release-only UI checks use fixture data; never call a model or mutate user sessions.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const files = [
  'control-visibility-browser.test.mjs',
  'icon-tooltip-browser.test.mjs',
  'text-context-menu-browser.test.mjs',
  'menu-style-browser.test.mjs',
  'system-notice-browser.test.mjs',
  'loading-ring-browser.test.mjs',
  'appearance-browser.test.mjs',
  'appearance-gallery-browser.test.mjs',
  'appearance-leave-browser.test.mjs',
  'window-material-browser.test.mjs',
  'window-material-layers-browser.test.mjs',
  'appearance-unified-browser.test.mjs',
  'appearance-surfaces-browser.test.mjs',
  'appearance-resources-browser.test.mjs',
  'color-picker-browser.test.mjs',
  'native-controls-browser.test.mjs',
  'attachments-browser.test.mjs',
  'chrome-theme-browser.test.mjs',
  'composer-metrics-browser.test.mjs',
  'composer-idle-browser.test.mjs',
  'composer-run-menu-browser.test.mjs',
  'sdk-browser.test.mjs',
  'desktop-composer-browser.test.mjs',
  'elapsed-clock-browser.test.mjs',
  'execution-resume-browser.test.mjs',
  'fast-mode-browser.test.mjs',
  'retry-countdown-browser.test.mjs',
  'session-settings-browser.test.mjs',
  'execution-signal-browser.test.mjs',
  'observation-idle-browser.test.mjs',
  'pinned-observation-browser.test.mjs',
  'transcript-mode-browser.test.mjs',
  'live-preview-browser.test.mjs',
  'observation-fill-browser.test.mjs',
  'image-prompt-observation-browser.test.mjs',
  'runtime-stream-render-browser.test.mjs',
  'tool-connector-browser.test.mjs',
  'user-text-format-browser.test.mjs',
  'streaming-highlight-browser.test.mjs',
  'composer-ime-browser.test.mjs',
  'small-desktop-browser.test.mjs',
  'global-settings-browser.test.mjs',
  'model-metadata-browser.test.mjs',
  'reasoning-slider-browser.test.mjs',
  'session-loading-browser.test.mjs',
  'session-pagination-browser.test.mjs',
  'session-batch-browser.test.mjs',
  'session-quick-list-browser.test.mjs',
  'new-session-draft-browser.test.mjs',
  'session-flag-filter-browser.test.mjs',
  'session-live-list-browser.test.mjs',
  'sidebar-actions-browser.test.mjs',
  'split-view-browser.test.mjs',
  'butler-browser.test.mjs',
  'butler-observation-browser.test.mjs',
  'side-columns-browser.test.mjs',
  'mobile-session-drawer-browser.test.mjs',
  'home-navigation-browser.test.mjs',
  'scrollbar-theme-browser.test.mjs',
  'session-context-menu-browser.test.mjs',
  'compaction-stream-browser.test.mjs',
  'compaction-markdown-browser.test.mjs',
  'context-chrome-browser.test.mjs',
  'workspace-layout-browser.test.mjs',
  'workspace-pages-browser.test.mjs',
  'task-chrome-browser.test.mjs',
  'right-panel-browser.test.mjs',
  'runtime-tool-list-browser.test.mjs',
].map(file => `tests/${file}`)
// RELEASE_BROWSER_SHARD=i/n runs every n-th file starting at i (1-based), so CI can split the suite across
// runners; files inside one run stay sequential (browsers and fixture servers share the machine).
const shard = /^(\d+)\/(\d+)$/.exec(process.env.RELEASE_BROWSER_SHARD || '')
const [index, count] = shard ? [Number(shard[1]), Number(shard[2])] : [1, 1]
if (index < 1 || index > count) throw new Error(`Invalid RELEASE_BROWSER_SHARD ${process.env.RELEASE_BROWSER_SHARD}`)
const selected = files.filter((_, position) => position % count === index - 1)
console.log(`[release-browser] shard ${index}/${count}: ${selected.length} of ${files.length} files`)
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...selected], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  env: process.env,
  stdio: 'inherit',
  windowsHide: true,
})
if (result.error) console.error(result.error)
process.exitCode = result.error || result.signal ? 1 : (result.status ?? 1)
