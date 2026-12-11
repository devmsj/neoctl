import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SERVICES, chooseImageService, chooseSearchService, findService, imageServiceForModel, searchConnectionService, serviceCatalog, withServices } from '../src/capability-services.mjs'

const catalog = DEFAULT_SERVICES

test('legacy compositions read the same as on the server', () => {
  assert.equal(withServices({ image: { model: 'gpt-image-2' }, search: { model: 'gpt-4.1-mini', exa: true } }).search.service, 'openai')
  assert.equal(withServices({ image: {}, search: { model: '', exa: true } }).search.service, 'exa')
  assert.equal(withServices({ image: { model: 'gpt-image-2' }, search: {} }).image.service, 'openai-images')
  const off = withServices({ image: { model: '' }, search: { model: '', exa: false } })
  assert.deepEqual([off.image.service, off.search.service, 'exa' in off.search], ['', '', false])
  const listed = withServices({ image: {}, search: { services: ['exa', 'openai'], model: 'gpt-4.1-mini' } })
  assert.deepEqual([listed.search.service, listed.search.model, 'services' in listed.search], ['exa', '', false], 'an ordered list keeps its first service')
  const current = { image: { service: '', model: '' }, search: { service: 'exa', model: '' } }
  assert.deepEqual(withServices(current), current, 'current compositions are unchanged')
})

test('a published catalog wins; the built-in copy is only a fallback', () => {
  const published = { image: [], search: [{ id: 'x', label: 'X' }] }
  assert.equal(serviceCatalog(published), published)
  assert.equal(serviceCatalog(undefined), DEFAULT_SERVICES)
  assert.equal(imageServiceForModel(catalog, 'gpt-image-2')?.id, 'openai-images')
  assert.equal(imageServiceForModel(catalog, 'gpt-6.1-sol'), undefined)
})

test('choosing an image service keeps an accepted model, otherwise takes an available default; off clears it', () => {
  const service = findService(catalog, 'image', 'openai-images')
  assert.deepEqual(chooseImageService({ service: '', model: '' }, service, ['gpt-image-2', 'gpt-image-2.5-sunburst']), { service: 'openai-images', model: 'gpt-image-2.5-sunburst' })
  assert.deepEqual(chooseImageService({ service: '', model: '' }, service, ['gpt-image-2']), { service: 'openai-images', model: 'gpt-image-2' })
  assert.deepEqual(chooseImageService({ service: 'openai-images', model: 'gpt-image-2.5-flare' }, service, []), { service: 'openai-images', model: 'gpt-image-2.5-flare' })
  assert.deepEqual(chooseImageService({ service: 'openai-images', model: 'gpt-image-2' }, undefined, []), { service: '', model: '' })
})

test('search uses one service; the model stays only with the service that uses it', () => {
  const search = { service: 'openai', model: 'gpt-4.1-mini' }
  assert.deepEqual(chooseSearchService(catalog, search, 'exa'), { service: 'exa', model: '' })
  assert.deepEqual(chooseSearchService(catalog, search, 'openai'), search)
  assert.deepEqual(chooseSearchService(catalog, search, 'claude'), { service: 'claude', model: '' }, 'an OpenAI model does not carry over to Claude')
  assert.equal(searchConnectionService(catalog, { service: 'claude' })?.protocol, 'anthropic')
  assert.deepEqual(chooseSearchService(catalog, search, ''), { service: '', model: '' })
  assert.equal(searchConnectionService(catalog, { service: 'openai' })?.id, 'openai')
  assert.equal(searchConnectionService(catalog, { service: 'exa' }), undefined)
})
