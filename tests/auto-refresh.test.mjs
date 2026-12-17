// Snapshot staleness + local-skill live sync: the catalogue follows upstream
// instead of only changing when the user clicks refresh.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { __test__ } from '../lib/index.js'
import { makeLocalSkillsSource } from '../lib/core/marketplace.js'

const { autoRefreshMs, isCatalogStale, planLocalSkillSync } = __test__

test('autoRefreshMs defaults to six hours and honours the env override', t => {
  const previous = process.env.DSH_XMARKET_AUTO_REFRESH_MS
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_XMARKET_AUTO_REFRESH_MS
    else process.env.DSH_XMARKET_AUTO_REFRESH_MS = previous
  })

  delete process.env.DSH_XMARKET_AUTO_REFRESH_MS
  assert.equal(autoRefreshMs(), 6 * 60 * 60 * 1000)
  process.env.DSH_XMARKET_AUTO_REFRESH_MS = '120000'
  assert.equal(autoRefreshMs(), 120000)
  process.env.DSH_XMARKET_AUTO_REFRESH_MS = '0'
  assert.equal(autoRefreshMs(), 0)
  process.env.DSH_XMARKET_AUTO_REFRESH_MS = 'not-a-number'
  assert.equal(autoRefreshMs(), 6 * 60 * 60 * 1000)
})

test('isCatalogStale compares updatedAt against the TTL', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z')
  const fresh = { updatedAt: '2026-12-17T11:00:00.000Z' }
  const old = { updatedAt: '2026-12-17T05:00:00.000Z' }
  assert.equal(isCatalogStale(fresh, now, 6 * 60 * 60 * 1000), false)
  assert.equal(isCatalogStale(old, now, 6 * 60 * 60 * 1000), true)
  assert.equal(isCatalogStale({ updatedAt: null }, now, 6 * 60 * 60 * 1000), true)
  assert.equal(isCatalogStale({ updatedAt: 'garbage' }, now, 6 * 60 * 60 * 1000), true)
  assert.equal(isCatalogStale(old, now, 0), false)
  // Catalogs written by an older build trigger one refresh after upgrade.
  assert.equal(isCatalogStale({ ...fresh, schemaVersion: 1 }, now, 6 * 60 * 60 * 1000), true)
})

test('planLocalSkillSync picks up newly downloaded cloud skills without a manual refresh', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-sync-skills-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-sync-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })

  async function addSkill(name) {
    await mkdir(join(root, name), { recursive: true })
    await writeFile(join(root, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} skill\n---\n\nBody\n`)
  }

  await addSkill('alpha')
  const source = makeLocalSkillsSource(root, { id: 'local-skills-sync', label: 'Sync', market: 'workbuddy' })
  const settings = { sources: [source], hidden: [] }
  const catalog = {
    entries: [{ id: 'other:keep', sourceId: 'other', name: 'keep' }],
    updatedAt: '2026-01-01T00:00:00.000Z',
  }

  const first = await planLocalSkillSync(settings, catalog, dataDir)
  assert.equal(first.changed, true)
  assert.equal(first.catalog.updatedAt, catalog.updatedAt)
  assert.deepEqual(first.catalog.entries.map(entry => entry.name).sort(), ['alpha', 'keep'])
  assert.equal(first.settings.sources[0].count, 1)

  const again = await planLocalSkillSync(first.settings, first.catalog, dataDir)
  assert.equal(again.changed, false)
  assert.equal(again.sourcesChanged, false)

  // A skill downloaded later shows up on the next state read.
  await addSkill('beta')
  const third = await planLocalSkillSync(first.settings, first.catalog, dataDir)
  assert.equal(third.changed, true)
  assert.deepEqual(third.catalog.entries.map(entry => entry.name).sort(), ['alpha', 'beta', 'keep'])
  assert.equal(third.settings.sources[0].count, 2)
})
