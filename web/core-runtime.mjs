import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const webRoot = path.dirname(fileURLToPath(import.meta.url));
const source = resolveCoreSource();
const localEngineRoot = path.resolve(process.env.NEO_LOCAL_ENGINE_ROOT || path.join(webRoot, '..', 'engine'));
const coreSpecifier = source === 'local'
  ? pathToFileURL(path.join(localEngineRoot, 'dist', 'index.js')).href
  : 'neoctl';
const webSpecifier = source === 'local'
  ? pathToFileURL(path.join(localEngineRoot, 'dist', 'web', 'index.js')).href
  : 'neoctl/web/index.js';

const [coreModule, webModule] = await Promise.all([
  importCore(coreSpecifier),
  importCore(webSpecifier),
]);

export const locateSessionRoot = coreModule.locateSessionRoot;
export const QueryEngine = coreModule.QueryEngine;
export const paginateSessions = coreModule.paginateSessions;
export const sessionPageOptions = coreModule.sessionPageOptions;
export const loadNeoPlugins = coreModule.loadNeoPlugins;
export const WebRepl = webModule.WebRepl;
export const WebRuntimeRouter = webModule.WebRuntimeRouter;
// This capability belongs to the Web renderer, not to the CLI or a tool.
const visualMarkdown = {
  name: 'Inline visuals', source: 'runtime', cacheStable: true,
  content: 'Inline visuals are preferred when they clarify an explanation. Top-level `neo` fences render offline HTML/SVG fragments progressively; scripts run after closure. `neo left` and `neo right` wrap text. Neo favors open layouts, subtle dividers and one accent. Typography and controls are themed; CSS variables: --accent, --accent-soft, --text, --muted, --line, --bg.',
};
export function createWebRuntime(options = {}) {
  return webModule.createWebRuntime({ ...options, externalPromptSections: [...(options.externalPromptSections ?? []), visualMarkdown] });
}
export const runWebServer = webModule.runWebServer;
export const handleWebRequest = webModule.handleWebRequest;
export const validateImageBytes = webModule.validateImageBytes;
export const coreRuntimeInfo = Object.freeze({
  source,
  version: await readCoreVersion(),
  location: source === 'local' ? localEngineRoot : 'neoctl',
});

function resolveCoreSource() {
  const argumentIndex = process.argv.indexOf('--core');
  const argument = argumentIndex >= 0 ? process.argv[argumentIndex + 1] : undefined;
  const value = String(argument || process.env.NEO_CORE_SOURCE || 'package').trim().toLowerCase();
  if (value === 'local' || value === 'package') return value;
  throw new Error(`Invalid Core source: ${value}. Use local or package.`);
}

async function importCore(specifier) {
  try {
    return await import(specifier);
  } catch (error) {
    if (source !== 'local') throw error;
    throw new Error('Local Engine is not built. Run npm --prefix ../engine run build first.', { cause: error });
  }
}

async function readCoreVersion() {
  const packageFile = source === 'local'
    ? path.join(localEngineRoot, 'package.json')
    : createRequire(import.meta.url).resolve('neoctl/package.json');
  const value = JSON.parse(await readFile(packageFile, 'utf8'));
  return String(value.version || 'unknown');
}
