// The published package must contain every module its packed files import by relative path.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const webRoot = fileURLToPath(new URL('../', import.meta.url))

function packedFiles() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const output = execFileSync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: webRoot, encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'ignore'] })
  return new Set(JSON.parse(output)[0].files.map(file => file.path.replace(/\\/g, '/')))
}

test('every relative import of a packed server module is packed too', () => {
  const files = packedFiles()
  const missing = []
  for (const file of files) {
    if (!/\.(mjs|cjs|js)$/.test(file) || file.startsWith('dist/') || file.startsWith('dist-sdk/')) continue
    const source = readFileSync(path.join(webRoot, file), 'utf8')
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]))
      if (target.startsWith('..')) continue // outside the package (e.g. a monorepo sibling), resolved at runtime
      if (!files.has(target) && existsSync(path.join(webRoot, target))) missing.push(`${file} -> ${target}`)
    }
  }
  assert.deepEqual(missing, [], 'add these files to "files" in web/package.json')
})
