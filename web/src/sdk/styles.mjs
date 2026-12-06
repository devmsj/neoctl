// The stylesheets a session view draws with, without the app shell's page layout (workspace pages,
// side columns, page modals, session manager, window material). The SDK build scopes all of them to
// .neo-sdk (scripts/postcss-neo-scope.mjs), so they never restyle the host page. Math needs the host to
// import 'katex/dist/katex.min.css' (its rules are .katex-only; library builds would inline its fonts).
import '../style.css'
import '../neo-brutalist-soft.css'
import '../chrome-theme.css'
import '../rich-text.css'
import '../task-chrome.css'
import '../context-chrome.css'
import '../compaction-markdown.css'
import '../settings-chrome.css'
import '../composer-chrome.css'
import '../composer-dialogs.css'
import '../scrollbars.css'
import '../attachments.css'
import '../select-chrome.css'
import '../form-controls.css'
import '../context-menu.css'
import '../agent-observation.css'
import '../split.css'
import './sdk.css'
