import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SERVICES, chooseImageService, chooseSearchPrimary, chooseSearchServices, findService, imageServiceForModel, searchConnectionService, serviceCatalog, withServices } from '../src/capability-services.mjs'

const catalog = DEFAULT_SERVICES

test('legacy compositions read the same as on the server', () => {
  assert.deepEqual(withServices({ image: { model: 'gpt-image-2' }, search: { model: 'gpt-4.1-mini', exa: true } }).search.services, ['openai', 'exa'])
  assert.equal(withServices({ image: { model: 'gpt-image-2' }, search: {} }).image.service, 'openai-images')
  const off = withServices({ image: { model: '' }, search: { model: '', exa: false } })
  assert.deepEqual([off.image.service, off.search.services, 'exa' in off.search], ['', [], false])
  const current = { image: { service: '', model: '' }, search: { services: ['exa'], model: '' } }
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

test('search keeps a primary and an optional fallback; the model goes with the service that uses it', () => {
  const search = { services: ['openai', 'exa'], model: 'gpt-4.1-mini' }
  assert.deepEqual(chooseSearchServices(catalog, search, 'exa', 'openai'), { services: ['exa', 'openai'], model: 'gpt-4.1-mini' })
  assert.deepEqual(chooseSearchServices(catalog, search, 'exa', ''), { services: ['exa'], model: '' })
  assert.deepEqual(chooseSearchServices(catalog, search, 'openai', 'openai'), { services: ['openai'], model: 'gpt-4.1-mini' }, 'no duplicate')
  assert.deepEqual(chooseSearchServices(catalog, search, '', 'exa'), { services: [], model: '' }, 'no fallback without a primary')
  assert.equal(searchConnectionService(catalog, { services: ['exa', 'openai'] })?.id, 'openai')
})

test('making the fallback the primary swaps the two', () => {
  const search = { services: ['openai', 'exa'], model: 'gpt-4.1-mini' }
  assert.deepEqual(chooseSearchPrimary(catalog, search, 'exa'), { services: ['exa', 'openai'], model: 'gpt-4.1-mini' })
  assert.deepEqual(chooseSearchPrimary(catalog, { services: ['exa'], model: '' }, 'openai'), { services: ['openai'], model: '' })
  assert.deepEqual(chooseSearchPrimary(catalog, search, ''), { services: [], model: '' })
})
