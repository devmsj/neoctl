// Optional services behind image generation and web search, as the settings page sees them. The server publishes
// the catalog (engine services/catalog.ts) with the model settings; this copy is only the fallback for a server
// that predates it.
export const DEFAULT_SERVICES = Object.freeze({
  image: [{ id: 'openai-images', label: 'OpenAI Images', protocol: 'openai', models: ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2'], defaultModel: 'gpt-image-2.5-sunburst' }],
  search: [{ id: 'openai', label: 'OpenAI', protocol: 'openai' }, { id: 'claude', label: 'Claude', protocol: 'anthropic' }, { id: 'deepseek', label: 'DeepSeek', usesConnection: true }, { id: 'exa', label: 'Exa' }],
})

export function serviceCatalog(published) {
  return published?.image && published?.search ? published : DEFAULT_SERVICES
}

export const findService = (catalog, capability, id) => (catalog[capability] || []).find(s => s.id === id)

/** Every model some image service accepts. */
export const imageServiceModels = catalog => [...new Set(catalog.image.flatMap(s => s.models || []))]

/** The image service accepting a model, if any. */
export const imageServiceForModel = (catalog, model) => catalog.image.find(s => (s.models || []).includes(String(model ?? '').trim()))

/** The search service when it calls through a connection and owns search.model. */
export const searchConnectionService = (catalog, search) => {
  const s = findService(catalog, 'search', search?.service)
  return s?.protocol ? s : undefined
}

/**
 * Same meaning as the engine's migration: an image model meant OpenAI Images; a search model meant OpenAI search,
 * otherwise the Exa switch meant Exa; an ordered search list keeps its first entry.
 */
export function withServices(composition, catalog = DEFAULT_SERVICES) {
  const c = JSON.parse(JSON.stringify(composition || {}))
  c.image = { ...c.image }
  c.search = { ...c.search }
  if (typeof c.image.service !== 'string') c.image.service = String(c.image.model || '').trim() ? 'openai-images' : ''
  if (typeof c.search.service !== 'string') {
    c.search.service = Array.isArray(c.search.services) ? c.search.services[0] || '' : String(c.search.model || '').trim() ? 'openai' : c.search.exa !== false ? 'exa' : ''
    if (!searchConnectionService(catalog, c.search)) c.search.model = ''
  }
  delete c.search.services
  delete c.search.exa
  return c
}

/**
 * Choosing a service: keep the model when the new service accepts it, otherwise take the service default if
 * it is available (else the first available model); off clears the model.
 */
export function chooseImageService(image, service, available) {
  const next = { ...image, service: service?.id || '' }
  if (!service) return { ...next, model: '' }
  const accepted = service.models || []
  if (accepted.includes(image.model)) return next
  return { ...next, model: available.includes(service.defaultModel) ? service.defaultModel : available[0] || service.defaultModel || '' }
}

/** One search service; the model stays only when the new service calls through the same protocol. */
export function chooseSearchService(catalog, search, id) {
  const next = { ...search, service: id || '' }
  const before = searchConnectionService(catalog, search), after = searchConnectionService(catalog, next)
  return after && after.protocol === before?.protocol ? next : { ...next, model: '' }
}
