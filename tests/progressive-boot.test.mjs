import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { convertPlugin } from '../lib/core/convert.js'
import { applyProgressiveBootPreference } from '../lib/index.js'
import {
  BOOT_GLOBAL_NAME,
  GATE_MARKER,
  addGatesToPatchText,
  gateExpression,
  getProgressiveBootStatus,
  initProgressiveBootState,
  isGatedEntry,
  planDeferredBundles,
  readProgressiveBootConfigSync,
  removeGatesFromPatchText,
  startProgressiveBoot,
  syncBundleGates,
  writeProgressiveBootConfig,
} from '../lib/core/progressive-boot.js'

const BOOT_KEY = Symbol.for(BOOT_GLOBAL_NAME)

// Same evaluation contract as @deepseek-ai/cordis-plugin-loader evaluate().
const evaluate = new Function('ctx', 'expr', 'with (ctx) { return eval(expr) }')

function cleanGlobal(t) {
  t.after(() => { delete globalThis[BOOT_KEY] })
  delete globalThis[BOOT_KEY]
}

function makeEntry(id, name, store, onRefresh) {
  const entry = {
    options: { id, name, disabled: { __jsExpr: gateExpression(id) } },
    fiber: undefined,
    refreshCalls: 0,
    get disabled() {
      return evaluate({ loader: { store } }, this.options.disabled.__jsExpr)
    },
    async refresh() {
      this.refreshCalls += 1
      if (this.fiber || this.disabled) return
      this.fiber = { state: 2 }
      if (onRefresh) onRefresh(this)
    },
  }
  return entry
}

function makeFakeHarness(entries) {
  const store = Object.create(null)
  for (const e of entries) store[e.options.id] = e
  const loader = {
    store,
    entries: () => entries[Symbol.iterator](),
    async await() {},
  }
  const listeners = new Map()
  const disposers = []
  const ctx = {
    loader,
    get(name) {
      if (name === 'loader') return loader
      if (name === 'webServer') return { getOrigin: () => 'http://127.0.0.1:1' }
      return undefined
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => {
        const list = listeners.get(event) ?? []
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    effect(fn) { const d = fn(); disposers.push(d); return d },
    logger: { info() {}, warn() {} },
  }
  return { ctx, loader, store, entries, listeners, disposers }
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('gate expression defers only while xmarket is active and row not released', t => {
  cleanGlobal(t)
  t.mock.method(performance, 'now', () => 1000)
  const mainRow = { options: { id: 'dsh-xmarket' }, disabled: false }
  // Simulate DSH layout: root store only has 'include'; plugin rows are in entries().
  const loader = { store: { include: {} }, entries: () => [mainRow][Symbol.iterator]() }
  const evalCtx = { loader }
  const expr = gateExpression('xmarket-demo')
  const run = () => evaluate(evalCtx, expr)

  // Before xmarket module evaluated (s undefined): deferred while within 15s grace.
  assert.equal(run(), true)
  // Fail-open when xmarket never initializes within the grace window.
  t.mock.method(performance, 'now', () => 20000)
  assert.equal(run(), false)
  t.mock.method(performance, 'now', () => 1000)

  // Xmarket row disabled by user -> fail open immediately.
  mainRow.disabled = true
  assert.equal(run(), false)
  mainRow.disabled = false

  // Shared state lifecycle (s defined -> pure O(1), no loader lookup needed).
  const state = initProgressiveBootState(true)
  assert.equal(run(), true)
  state.released.add('xmarket-demo')
  assert.equal(run(), false)
  state.released.delete('xmarket-demo')
  state.done = true
  assert.equal(run(), false)
  state.done = false
  state.enabled = false
  assert.equal(run(), false)
  state.enabled = true

  // Once s exists, lifecycle cleanup is responsible for fail-open even if main row left.
  loader.entries = () => [][Symbol.iterator]()
  assert.equal(run(), true)
  state.enabled = false
  assert.equal(run(), false)
})

test('planDeferredBundles groups whole bundles and orders small ones first', t => {
  cleanGlobal(t)
  const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
  const a1 = makeEntry('xmarket-a', 'dsh-xmarket-a', null)
  const ab1 = makeEntry('xmarket-a-b', 'dsh-xmarket-a-b', null)
  const ab2 = makeEntry('xmarket-a-b-preset-p1', '@deepseek-ai/dsh-agent-preset', null)
  const abHooks = makeEntry('xmarket-a-b-hooks', '@deepseek-ai/dsh-hooks-claude-code', null)
  const big1 = makeEntry('xmarket-big', 'dsh-xmarket-big', null)
  const bigP1 = makeEntry('xmarket-big-preset-x', '@deepseek-ai/dsh-agent-preset', null)
  const bigP2 = makeEntry('xmarket-big-preset-y', '@deepseek-ai/dsh-agent-preset', null)
  const bigDeleg = makeEntry('xmarket-big-delegation', '@deepseek-ai/dsh-tool-subagent', null)
  const required = { ...makeEntry('webserver', 'dsh-xmarket-webserver', null), options: { id: 'webserver', name: 'dsh-xmarket-webserver', disabled: { __jsExpr: gateExpression('webserver') } } }

  const state = initProgressiveBootState(true)
  const entries = [main, a1, ab1, ab2, abHooks, big1, bigP1, bigP2, bigDeleg, required]
  // store for evaluation
  const store = { 'dsh-xmarket': main }
  for (const e of entries) {
    Object.defineProperty(e, 'disabled', { get() { return evaluate({ loader: { store } }, e.options.disabled?.__jsExpr ?? 'false') } })
  }
  // Release xmarket-big-preset-x alone (partially released bundle still only
  // releases its not-yet-released rows in its bundle group).
  state.released.add('xmarket-big-preset-x')

  const groups = planDeferredBundles(entries)
  const bigGroup = groups.find(g => g.id === 'xmarket-big')
  const abGroup = groups.find(g => g.id === 'xmarket-a-b')
  assert.ok(abGroup, 'longest root prefix xmarket-a-b matched')
  assert.deepEqual(abGroup.entries.map(e => e.options.id).sort(), ['xmarket-a-b', 'xmarket-a-b-hooks', 'xmarket-a-b-preset-p1'])
  assert.ok(bigGroup)
  assert.deepEqual(bigGroup.entries.map(e => e.options.id).sort(), ['xmarket-big', 'xmarket-big-delegation', 'xmarket-big-preset-y'])
  assert.ok(!groups.some(g => g.entries.some(e => e.options.id === 'dsh-xmarket' || e.options.id === 'webserver')))
  // Small groups (1 row) sort before multi-row groups.
  assert.equal(groups[0].entries.length, 1)
  assert.equal(groups[groups.length - 1].id, 'xmarket-big')
  assert.ok(GATE_MARKER.length > 0)
  assert.ok(isGatedEntry(ab2))
})

test('on-disk gate migration is idempotent and round-trips byte-identically', async t => {
  cleanGlobal(t)
  const tmp = await mkdtemp(join(tmpdir(), 'xm-pb-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))

  const skillRoot = join(tmp, 'src')
  await mkdir(join(skillRoot, 'skills', 'demo'), { recursive: true })
  await writeFile(join(skillRoot, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo skill.\n---\n\nUse it.\n')
  await writeFile(join(skillRoot, 'plugin.json'), JSON.stringify({ name: 'demo-plugin', version: '1.0.0' }))
  await mkdir(join(skillRoot, 'agents'), { recursive: true })
  await writeFile(join(skillRoot, 'agents', 'helper.md'), '---\nname: helper\ndescription: Helper agent\n---\n\nHelp.\n')

  const entry = { id: 't:demo', name: 'demo-plugin', market: 'claude', version: '1.0.0' }
  const ungated = await convertPlugin({ root: skillRoot, entry, dataDir: join(tmp, 'ungated'), progressiveBoot: false })
  const gated = await convertPlugin({ root: skillRoot, entry, dataDir: join(tmp, 'gated'), progressiveBoot: true })

  const plainText = await readFile(join(ungated.packageDir, 'cordis.patch.yml'), 'utf8')
  const gatedText = await readFile(join(gated.packageDir, 'cordis.patch.yml'), 'utf8')

  const plainMeta = JSON.parse(await readFile(join(ungated.packageDir, 'xmarket-meta.json'), 'utf8'))
  const gatedMeta = JSON.parse(await readFile(join(gated.packageDir, 'xmarket-meta.json'), 'utf8'))
  assert.equal(plainMeta.progressiveBoot, false)
  assert.equal(gatedMeta.progressiveBoot, true)
  assert.ok(!plainText.includes(GATE_MARKER))
  assert.ok(gatedText.includes(GATE_MARKER))
  assert.equal(gatedText, addGatesToPatchText(plainText).text)

  const added = addGatesToPatchText(plainText)
  assert.equal(added.changed, true)
  assert.equal(added.rows, 3) // main + delegation + 1 preset
  assert.equal(addGatesToPatchText(added.text).changed, false)
  assert.equal(removeGatesFromPatchText(added.text).text, plainText)

  const crlf = plainText.replaceAll('\n', '\r\n')
  const crlfAdded = addGatesToPatchText(crlf)
  assert.equal(crlfAdded.changed, true)
  assert.equal(removeGatesFromPatchText(crlfAdded.text).text, crlf)

  // Non-bundle override patch file is left untouched.
  const overrideDoc = '- id: foo\n  disabled: true\n'
  assert.equal(addGatesToPatchText(overrideDoc).changed, false)

  // Directory-level sync writes atomically and honors enabled flag.
  const packagesDir = join(tmp, 'pkgs')
  await mkdir(join(packagesDir, 'demo-plugin'), { recursive: true })
  await writeFile(join(packagesDir, 'demo-plugin', 'cordis.patch.yml'), plainText)
  assert.deepEqual(await syncBundleGates(packagesDir, true), { scanned: 1, updated: 1 })
  assert.equal(await readFile(join(packagesDir, 'demo-plugin', 'cordis.patch.yml'), 'utf8'), added.text)
  assert.deepEqual(await syncBundleGates(packagesDir, true), { scanned: 1, updated: 0 })
  assert.deepEqual(await syncBundleGates(packagesDir, false), { scanned: 1, updated: 1 })
  assert.equal(await readFile(join(packagesDir, 'demo-plugin', 'cordis.patch.yml'), 'utf8'), plainText)

  const cfgPath = join(tmp, 'boot.json')
  assert.deepEqual(readProgressiveBootConfigSync(cfgPath), { enabled: true })
  await writeProgressiveBootConfig(cfgPath, false)
  assert.deepEqual(readProgressiveBootConfigSync(cfgPath), { enabled: false })
})

test('startProgressiveBoot releases batches after readiness and marks state done', async t => {
  cleanGlobal(t)
  const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
  const b1 = makeEntry('xmarket-b1', 'dsh-xmarket-b1', null)
  const b2 = makeEntry('xmarket-b2', 'dsh-xmarket-b2', null)
  const b2p = makeEntry('xmarket-b2-preset-p', '@deepseek-ai/dsh-agent-preset', null)
  const entries = [main, b1, b2, b2p]
  const { ctx, store } = makeFakeHarness(entries)
  store['dsh-xmarket'] = main
  for (const e of [b1, b2, b2p]) {
    Object.defineProperty(e, 'disabled', { get() { return evaluate({ loader: { store } }, e.options.disabled.__jsExpr) } })
  }

  startProgressiveBoot(ctx, { enabled: true, phaseSize: 1, idleMs: 0, sleep: async () => {} })
  await waitFor(() => getProgressiveBootStatus().done === true)

  assert.equal(b1.disabled, false)
  assert.equal(b2.disabled, false)
  assert.equal(b2p.disabled, false)
  assert.equal(b1.refreshCalls, 1)
  assert.equal(b2.refreshCalls, 1)
  assert.equal(b2p.refreshCalls, 1)
  const { stats } = getProgressiveBootStatus()
  assert.equal(stats.deferredBundles, 2)
  assert.equal(stats.batches, 2)
  assert.equal(stats.budgetExceeded, false)
  assert.equal(stats.failedImports, 0)
})

test('startProgressiveBoot enabled:false, budget exhaustion, and early dispose all fail open', async t => {
  cleanGlobal(t)
  // 1) enabled:false never defers.
  {
    const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
    const b1 = makeEntry('xmarket-off', 'dsh-xmarket-off', null)
    const entries = [main, b1]
    const { ctx, store } = makeFakeHarness(entries)
    store['dsh-xmarket'] = main
    Object.defineProperty(b1, 'disabled', { get() { return evaluate({ loader: { store } }, b1.options.disabled.__jsExpr) } })
    // Simulate pre-existing deferral at first tick before module state set:
    // state starts enabled via initProgressiveBootState in harness caller below.
    initProgressiveBootState(true)
    assert.equal(b1.disabled, true)
    startProgressiveBoot(ctx, { enabled: false })
    await waitFor(() => getProgressiveBootStatus().done === true)
    assert.equal(b1.disabled, false)
    assert.equal(b1.refreshCalls, 1)
  }

  // 2) Budget exhaustion releases remaining bundles immediately.
  {
    delete globalThis[BOOT_KEY]
    let clock = 10000
    t.mock.method(Date, 'now', () => clock)
    const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
    const b1 = makeEntry('xmarket-t1', 'dsh-xmarket-t1', null)
    const b2 = makeEntry('xmarket-t2', 'dsh-xmarket-t2', null)
    const b3 = makeEntry('xmarket-t3', 'dsh-xmarket-t3', null)
    const entries = [main, b1, b2, b3]
    const { ctx, store } = makeFakeHarness(entries)
    store['dsh-xmarket'] = main
    for (const e of [b1, b2, b3]) Object.defineProperty(e, 'disabled', { get() { return evaluate({ loader: { store } }, e.options.disabled.__jsExpr) } })
    initProgressiveBootState(true)
    startProgressiveBoot(ctx, {
      enabled: true, phaseSize: 1, budgetMs: 150, idleMs: 10,
      sleep: async () => { clock += 200 },
    })
    await waitFor(() => getProgressiveBootStatus().done === true)
    assert.equal(getProgressiveBootStatus().stats.budgetExceeded, true)
    assert.equal(b1.disabled, false)
    assert.equal(b2.disabled, false)
    assert.equal(b3.disabled, false)
  }

  // 3) Early disposer (xmarket unloaded mid-boot) fails open and releases rows.
  {
    delete globalThis[BOOT_KEY]
    t.mock.method(Date, 'now', () => 10000)
    const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
    const b1 = makeEntry('xmarket-c1', 'dsh-xmarket-c1', null)
    const entries = [main, b1]
    const { ctx, store, disposers } = makeFakeHarness(entries)
    store['dsh-xmarket'] = main
    Object.defineProperty(b1, 'disabled', { get() { return evaluate({ loader: { store } }, b1.options.disabled.__jsExpr) } })
    initProgressiveBootState(true)
    const cleanup = startProgressiveBoot(ctx, { enabled: true, idleMs: 5000, sleep: () => new Promise(r => setTimeout(r, 50)) })
    assert.equal(b1.disabled, true)
    cleanup()
    for (const d of disposers) if (typeof d === 'function') d()
    await waitFor(() => b1.disabled === false)
    assert.equal(b1.disabled, false)
  }
})

test('applyProgressiveBootPreference writes only given paths and releases rows on disable', async t => {
  cleanGlobal(t)
  const tmp = await mkdtemp(join(tmpdir(), 'xm-pref-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const pkgDir = join(tmp, 'packages', 'demo-plugin')
  await mkdir(pkgDir, { recursive: true })
  const plainText = ['- insert:', '    - id: xmarket-demo', '      name: "dsh-xmarket-demo"', ''].join('\n')
  await writeFile(join(pkgDir, 'cordis.patch.yml'), plainText)

  const cfgFile = join(tmp, 'boot.json')
  const r1 = await applyProgressiveBootPreference({ enabled: false }, { configFile: cfgFile, packagesDir: join(tmp, 'packages') })
  assert.equal(r1.ok, true)
  assert.equal(r1.enabled, false)
  assert.equal(r1.synced.updated, 0)
  assert.equal(readProgressiveBootConfigSync(cfgFile).enabled, false)

  await applyProgressiveBootPreference({ enabled: true }, { configFile: cfgFile, packagesDir: join(tmp, 'packages') })
  const written = await readFile(join(pkgDir, 'cordis.patch.yml'), 'utf8')
  assert.ok(written.includes(GATE_MARKER))
  assert.equal(readProgressiveBootConfigSync(cfgFile).enabled, true)

  // Disabling with a loader releases any still-deferred entry immediately.
  const store = { 'dsh-xmarket': { disabled: false } }
  const e = makeEntry('xmarket-live', 'dsh-xmarket-live', store)
  e.options.disabled = { __jsExpr: gateExpression('xmarket-live') }
  const deferred = {
    options: { id: 'xmarket-live', name: 'dsh-xmarket-live', disabled: { __jsExpr: gateExpression('xmarket-live') } },
    get disabled() { return evaluate({ loader: { store } }, this.options.disabled.__jsExpr) },
    refreshed: 0,
    async refresh() { this.refreshed += 1 },
  }
  const loader = { entries: () => [deferred][Symbol.iterator]() }
  // state.enabled=false in shared global makes deferred.disabled false immediately.
  const r2 = await applyProgressiveBootPreference({ enabled: false }, { configFile: cfgFile, packagesDir: join(tmp, 'packages'), loader })
  assert.equal(r2.ok, true)
  assert.equal(deferred.disabled, false)
  assert.equal(deferred.refreshed, 0) // refresh skipped because already enabled
  void e
})

test('startProgressiveBoot waits for appReady and never dumps leftovers after budget', async t => {
  cleanGlobal(t)
  // 1) appReady gates release even though loader.await() resolves immediately.
  {
    const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
    const b1 = makeEntry('xmarket-w1', 'dsh-xmarket-w1', null)
    const entries = [main, b1]
    const { ctx, store } = makeFakeHarness(entries)
    store['dsh-xmarket'] = main
    Object.defineProperty(b1, 'disabled', { get() { return evaluate({ loader: { store } }, b1.options.disabled.__jsExpr) } })
    let readyListener = null
    let unsubscribed = false
    ctx.get = name => {
      if (name === 'loader') return ctx.loader
      if (name === 'appReady') {
        return {
          onReady(fn) {
            readyListener = fn
            return () => { unsubscribed = true }
          },
        }
      }
      return undefined
    }
    startProgressiveBoot(ctx, { enabled: true, idleMs: 0 })
    // Give the macrotask starter and microtasks time to run.
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(b1.disabled, true)
    assert.equal(b1.refreshCalls, 0)
    assert.ok(readyListener)
    readyListener()
    await waitFor(() => getProgressiveBootStatus().done === true)
    assert.equal(b1.disabled, false)
    assert.equal(b1.refreshCalls, 1)
    assert.equal(unsubscribed, true)
  }

  // 2) Budget exceeded keeps batching in small batches (never one big burst).
  cleanGlobal(t)
  {
    const main = { options: { id: 'dsh-xmarket', name: 'dsh-xmarket' }, disabled: false }
    const rows = []
    for (let i = 0; i < 6; i += 1) rows.push(makeEntry(`xmarket-s${i}`, `dsh-xmarket-s${i}`, null))
    const entries = [main, ...rows]
    const { ctx, store } = makeFakeHarness(entries)
    store['dsh-xmarket'] = main
    for (const e of rows) Object.defineProperty(e, 'disabled', { get() { return evaluate({ loader: { store } }, e.options.disabled.__jsExpr) } })
    let clock = 0
    const realNow = Date.now
    Date.now = () => clock
    t.after(() => { Date.now = realNow })
    const sleepDurations = []
    startProgressiveBoot(ctx, {
      enabled: true,
      maxBundlesPerBatch: 1,
      maxRowsPerBatch: 1,
      budgetMs: 100,
      idleMs: 10,
      slowIdleMs: 50,
      sleep: async ms => { sleepDurations.push(ms); clock += 80 },
    })
    // Advance virtual clock so budget is exceeded even before run's macrotask.
    clock = 0
    await waitFor(() => getProgressiveBootStatus().done === true)
    const stats = getProgressiveBootStatus().stats
    assert.equal(stats.budgetExceeded, true)
    assert.equal(stats.releasedBundles, 6)
    assert.equal(stats.batches, 6)
    assert.ok(stats.timings.every(batch => batch.bundles <= 1 && batch.rows <= 1))
    assert.ok(sleepDurations.includes(50))
    for (const e of rows) assert.equal(e.disabled, false)
  }
})
