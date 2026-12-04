// neoctl-web/sdk: Neo session views for other Vue pages.
//   import { NeoSession } from 'neoctl-web/sdk'
//   import 'neoctl-web/sdk/style.css'
//   import 'katex/dist/katex.min.css'   // math in messages
//   <NeoSession base-url="/neo" session-id="..." theme="dark" style="height: 600px" />
// A host with its own routing or auth passes a transport (createSessionTransport) and an environment.
import './styles.mjs'
export { default as NeoSession } from './NeoSession.vue'
export { default as SessionView } from '../SessionView.vue'
export { SESSION_TRANSPORT, createSessionTransport, useSessionTransport } from '../session-transport.mjs'
export { SESSION_ENVIRONMENT, createSessionEnvironment, useSessionEnvironment } from '../session-environment.mjs'
export { SESSION_HOST, createSessionHost } from '../session-host.mjs'
export { createBrowserAdapter } from '../session-client.mjs'
