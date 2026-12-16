#!/usr/bin/env node
// Parallel runner for the web browser tests (tests/*-browser.test.mjs).
// Each file runs in its own `node --test` child process (cwd web/) with output captured per file.
//
//   node tests/run-browser-tests.mjs [filter...] [--jobs N|-j N] [--timeout S] [--build] [--list] [--verbose]
//
//   filter      substring(s) of file names to run (default: all)
//   --jobs N    parallel instances (env NEO_TEST_JOBS; default see defaultJobs()); --jobs 1 = serial
//   --timeout S per-file timeout in seconds (default 300)
//   --build     run `npm run build` first (browser tests read web/dist)
//   --list      print the files that would run and exit
//   --verbose   print captured output of every file, not only failing ones
//
// Files are scheduled longest-first using durations from the previous run
// (node_modules/.cache/browser-test-times.json, git-ignored); unknown files go first.
// Children get NEO_TEST_WORKER=<slot> and, if unset, PLAYWRIGHT_CORE_PATH pointing at the
// desktop ui-test playwright-core install. Exit code 1 if any file fails or times out.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Files that are too load/timing-sensitive to share the machine; they run one by one after the pool.
export const SERIAL_FILES = {}

const webRoot = fileURLToPath(new URL('../', import.meta.url))
const testsDir = join(webRoot, 'tests')
const timesFile = join(webRoot, 'node_modules', '.cache', 'browser-test-times.json')
const playwrightCore = resolve(webRoot, '../desktop/.cache/ui-test/node_modules/playwright-core')

// The suite is CPU-bound (each instance = node + a headless Edge, ~0.7 GB): on 12 threads, 6 jobs ran at
// ~80% CPU, 8 at ~90% for 8% less wall time, and 10 saturated the CPU and made timing tests flaky.
// So: half the hardware threads, at most 8, and at most one job per GB of free memory beyond 4 GB.
export function defaultJobs(threads = os.availableParallelism(), freeBytes = os.freemem()) {
  return Math.max(1, Math.min(8, Math.floor(threads / 2), Math.floor(freeBytes / 1024 ** 3 - 4)))
}

function parseArgs(argv) {
  const opts = { filters: [], jobs: process.env.NEO_TEST_JOBS ? Number(process.env.NEO_TEST_JOBS) : undefined, timeout: 300, build: false, list: false, verbose: false }
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith('--') ? argv[i].split(/=(.*)/s) : [argv[i]]
    const value = () => inline ?? argv[++i]
    if (flag === '--jobs' || flag === '-j') opts.jobs = Number(value())
    else if (flag === '--timeout') opts.timeout = Number(value())
    else if (flag === '--build') opts.build = true
    else if (flag === '--list') opts.list = true
    else if (flag === '--verbose' || flag === '-v') opts.verbose = true
    else if (flag.startsWith('-')) throw new Error(`Unknown option ${flag}`)
    else opts.filters.push(flag)
  }
  if (opts.jobs === undefined) opts.jobs = defaultJobs()
  if (!Number.isInteger(opts.jobs) || opts.jobs < 1) throw new Error('--jobs must be a positive integer')
  if (!(opts.timeout > 0)) throw new Error('--timeout must be a positive number of seconds')
  return opts
}

function readTimes() {
  try { return JSON.parse(readFileSync(timesFile, 'utf8')) } catch { return {} }
}

const running = new Set()
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
}

function runFile(file, worker, timeoutMs) {
  return new Promise((done) => {
    const started = Date.now()
    const env = { ...process.env, NEO_TEST_WORKER: String(worker) }
    if (!env.PLAYWRIGHT_CORE_PATH && existsSync(playwrightCore)) env.PLAYWRIGHT_CORE_PATH = playwrightCore
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', `tests/${file}`], {
      cwd: webRoot, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true
    })
    running.add(child)
    let output = ''
    let timedOut = false
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => { output += d })
    const timer = setTimeout(() => { timedOut = true; killTree(child) }, timeoutMs)
    const finish = (code, error) => {
      clearTimeout(timer)
      running.delete(child)
      if (error) output += `\n${error.stack || error}`
      const count = (name) => Number(output.match(new RegExp(`^# ${name} (\\d+)`, 'm'))?.[1] ?? 0)
      // A file-level failure (uncaught error outside test()) is named after the file; show its error instead.
      const topError = output.match(/^# +(.*\b(?:\w*Error|Timeout)\b.*)$/m)?.[1].trim()
      const notOk = [...new Set([...output.matchAll(/^\s*not ok \d+ - (.*)$/gm)]
        .map((m) => m[1].trim()).map((name) => (name.includes(file) && topError) || name))]
      done({ file, ms: Date.now() - started, ok: code === 0 && !timedOut, timedOut, code, pass: count('pass'), fail: count('fail'), notOk, output })
    }
    child.on('error', (error) => finish(-1, error))
    child.on('close', (code) => finish(code))
  })
}

async function runPool(files, jobs, timeoutMs, onResult) {
  const queue = [...files]
  const results = []
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async (_, worker) => {
    while (queue.length) {
      const result = await runFile(queue.shift(), worker, timeoutMs)
      results.push(result)
      onResult(result)
    }
  }))
  return results
}

function truncate(text, head = 40, tail = 160) {
  const lines = text.trimEnd().split(/\r?\n/)
  if (lines.length <= head + tail + 10) return lines.join('\n')
  return [...lines.slice(0, head), `... (${lines.length - head - tail} lines omitted) ...`, ...lines.slice(-tail)].join('\n')
}

const secs = (ms) => `${(ms / 1000).toFixed(1)}s`

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const times = readTimes()
  const files = readdirSync(testsDir)
    .filter((name) => name.endsWith('-browser.test.mjs'))
    .filter((name) => !opts.filters.length || opts.filters.some((f) => name.includes(f)))
    .sort((a, b) => (times[b] ?? Infinity) - (times[a] ?? Infinity) || a.localeCompare(b))
  const pooled = files.filter((f) => !(f in SERIAL_FILES))
  const serial = files.filter((f) => f in SERIAL_FILES)

  if (opts.list) {
    for (const f of pooled) console.log(f)
    for (const f of serial) console.log(`${f}  (alone: ${SERIAL_FILES[f]})`)
    return
  }
  if (!files.length) throw new Error(`No browser tests match: ${opts.filters.join(' ')}`)
  if (opts.build) {
    console.log('> npm run build')
    const built = spawnSync('npm run build', { cwd: webRoot, stdio: 'inherit', shell: true })
    if (built.status !== 0) { console.error('Build failed'); process.exit(1) }
  } else if (!existsSync(join(webRoot, 'dist', 'index.html'))) {
    console.warn('WARNING: web/dist/index.html is missing; run with --build (browser tests read web/dist)')
  }

  const kill = () => { for (const child of running) killTree(child); process.exit(130) }
  process.on('SIGINT', kill)
  process.on('SIGTERM', kill)

  console.log(`Running ${files.length} browser test file(s) with ${opts.jobs} job(s)${serial.length ? `, ${serial.length} alone afterwards` : ''}`)
  const width = Math.max(...files.map((f) => f.length))
  let finished = 0
  const report = (r) => {
    finished++
    const status = r.ok ? 'PASS' : 'FAIL'
    const extra = r.timedOut ? '  TIMEOUT' : (!r.ok && !r.fail ? `  exit=${r.code}` : '')
    console.log(`${status} ${r.file.padEnd(width)}  ${secs(r.ms).padStart(6)}  pass=${r.pass} fail=${r.fail}${extra}  [${finished}/${files.length}]`)
    if (opts.verbose) console.log(truncate(r.output, Infinity, 0) + '\n')
  }
  const started = Date.now()
  const timeoutMs = opts.timeout * 1000
  const results = [
    ...await runPool(pooled, opts.jobs, timeoutMs, report),
    ...await runPool(serial, 1, timeoutMs, report)
  ]
  const wall = Date.now() - started

  for (const r of results) times[r.file] = Math.round(r.ms)
  mkdirSync(dirname(timesFile), { recursive: true })
  writeFileSync(timesFile, JSON.stringify(times, null, 2) + '\n')

  const failed = results.filter((r) => !r.ok).sort((a, b) => a.file.localeCompare(b.file))
  const sum = results.reduce((total, r) => total + r.ms, 0)
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed; wall ${secs(wall)}, sum of file times ${secs(sum)} (${(sum / wall).toFixed(1)}x), jobs ${opts.jobs}`)
  if (failed.length) {
    console.log('Failing files:')
    for (const r of failed) console.log(`  ${r.file}${r.timedOut ? ' (timeout)' : ''}${r.notOk.length ? ` - ${r.notOk.slice(0, 3).join(' | ')}` : ''}`)
    if (!opts.verbose) for (const r of failed) console.log(`\n===== ${r.file} =====\n${truncate(r.output)}`)
  }
  process.exitCode = failed.length ? 1 : 0
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
if (samePath(resolve(process.argv[1] || ''), fileURLToPath(import.meta.url))) {
  main().catch((error) => { console.error(error.message || error); process.exit(1) })
}
