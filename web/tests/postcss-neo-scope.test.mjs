import test from 'node:test'
import assert from 'node:assert/strict'
import { scopeSelector } from '../scripts/postcss-neo-scope.mjs'

const S = '.neo-sdk'
test('the scope stands in for the document root', () => {
  assert.equal(scopeSelector(':root', S), '.neo-sdk')
  assert.equal(scopeSelector('html', S), '.neo-sdk')
  assert.equal(scopeSelector('body', S), '.neo-sdk')
  assert.equal(scopeSelector(":root[data-theme='dark'] .composer", S), ".neo-sdk[data-theme='dark'] .composer")
  assert.equal(scopeSelector(":root:not([data-theme='dark']) .x", S), ".neo-sdk:not([data-theme='dark']) .x")
  assert.equal(scopeSelector(':root body .x', S), '.neo-sdk .x')
  assert.equal(scopeSelector('html body', S), '.neo-sdk')
})

test('everything else becomes a descendant; body locks stay on the real body', () => {
  assert.equal(scopeSelector('.composer textarea', S), '.neo-sdk .composer textarea')
  assert.equal(scopeSelector('*', S), '.neo-sdk *')
  assert.equal(scopeSelector(':where(*)::-webkit-scrollbar', S), '.neo-sdk :where(*)::-webkit-scrollbar')
  assert.equal(scopeSelector('button:is(.a, .b) > span', S), '.neo-sdk button:is(.a, .b) > span')
  assert.equal(scopeSelector('body.tool-detail-open', S), 'body.tool-detail-open .neo-sdk')
  assert.equal(scopeSelector('body.cwd-picker-lock .chat', S), 'body.cwd-picker-lock .neo-sdk .chat')
  assert.equal(scopeSelector('.neo-sdk .x', S), '.neo-sdk .x', 'already scoped')
})

test('Vue :global() keeps the scope inside it', () => {
  assert.equal(scopeSelector(":global(:root[data-theme='dark'] .clock)", S), ":global(.neo-sdk[data-theme='dark'] .clock)")
  assert.equal(scopeSelector(':global(.menu)', S), ':global(.neo-sdk .menu)')
})
