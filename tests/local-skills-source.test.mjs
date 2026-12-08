import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LOCAL_SKILL_CANDIDATES,
  detectLocalSkillSources,
  loadSourceSafe,
  makeLocalSkillsSource,
  materializeEntry,
  sourceKindLabel,
} from '../lib/core/marketplace.js'
import { inspectPlugin } from '../lib/core/convert.js'

async function skillDir(root, name, body = {}) {
  const dir = join(root, name)
  await mkdir(dir, { recursive: true })
  const frontmatter = [
    '---',
    `name: ${body.name ?? name}`,
    body.description ? `description: ${body.description}` : '',
    body.version ? `version: ${body.version}` : '',
    '---',
  ].filter(Boolean).join('\n')
  await writeFile(join(dir, 'SKILL.md'), `${frontmatter}\n\nSkill body for ${name}.\n`)
  return dir
}

test('local-skills source is labeled distinctly', () => {
  assert.equal(sourceKindLabel('local-skills'), '本地技能')
})

test('makeLocalSkillsSource resolves the directory and rejects empty input', () => {
  const src = makeLocalSkillsSource('/tmp/skills', { id: 'test', label: 'Test' })
  assert.equal(src.kind, 'local-skills')
  assert.equal(src.id, 'test')
  assert.equal(src.label, 'Test')
  assert.throws(() => makeLocalSkillsSource(''), /不能为空/)
})

test('local-skills source scans skill folders and synthesizes entries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-ls-scan-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-ls-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })
  await skillDir(root, 'alpha', { name: 'alpha-skill', description: 'First skill', version: '1.2.0' })
  await skillDir(root, 'beta')
  // Noise that must be ignored
  await mkdir(join(root, '.hidden'))
  await writeFile(join(root, 'README.md'), '# not a skill')
  await mkdir(join(root, '__MACOSX'))

  const src = makeLocalSkillsSource(root, { id: 'scan-test', label: 'Scan test' })
  const result = await loadSourceSafe(src, dataDir)
  assert.equal(result.source.status, 'ok')
  assert.equal(result.source.count, 2)
  const names = result.entries.map(e => e.name).sort()
  assert.deepEqual(names, ['alpha-skill', 'beta'])
  const alpha = result.entries.find(e => e.name === 'alpha-skill')
  assert.equal(alpha.description, 'First skill')
  assert.equal(alpha.version, '1.2.0')
  assert.equal(alpha.importable, true)
})

test('local-dir entry materializes to the original folder and previews', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-ls-mat-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-ls-matdata-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })
  const dir = await skillDir(root, 'demo', { name: 'demo', description: 'A demo' })
  await mkdir(join(dir, 'scripts'))
  await writeFile(join(dir, 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n')

  const src = makeLocalSkillsSource(root, { id: 'mat-test', label: 'Mat test' })
  const { loaded, entries } = await loadSourceSafe(src, dataDir)
  const entry = entries[0]
  const materialized = await materializeEntry({ entry, source: src, loaded, dataDir })
  assert.equal(materialized, dir)
  const preview = await inspectPlugin({ root: materialized, entry })
  assert.equal(preview.layout, 'standalone-skill')
  assert.equal(preview.skills.length, 1)
})

test('local-dir entry refuses paths outside the source root', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-ls-inside-'))
  const outside = await mkdtemp(join(tmpdir(), 'xm-ls-outside-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-ls-insidedata-'))
  t.after(async () => {
    for (const d of [root, outside, dataDir]) await rm(d, { recursive: true, force: true })
  })
  await skillDir(root, 'ok')
  const src = makeLocalSkillsSource(root, { id: 'inside-test', label: 'Inside' })
  const evil = {
    id: 'inside-test:evil',
    sourceId: 'inside-test',
    name: 'evil',
    sourceSpec: { source: 'local-dir', path: outside },
  }
  await assert.rejects(
    () => materializeEntry({ entry: evil, source: src, loaded: {}, dataDir }),
    /越出来源范围/,
  )
})

test('detectLocalSkillSources extends standard candidates via env and skips empty dirs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-ls-detect-'))
  const empty = await mkdtemp(join(tmpdir(), 'xm-ls-empty-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-ls-detectdata-'))
  t.after(async () => {
    for (const d of [root, empty, dataDir]) await rm(d, { recursive: true, force: true })
  })
  await skillDir(root, 'found')
  const previous = process.env.DSH_XMARKET_LOCAL_SKILL_DIRS
  process.env.DSH_XMARKET_LOCAL_SKILL_DIRS = `${empty};${root}`
  try {
    const found = await detectLocalSkillSources()
    // The custom dir with a skill is included, the empty one is skipped.
    const custom = found.find(s => s.dir === root)
    assert.ok(custom, 'custom dir should be detected')
    assert.equal(custom.kind, 'local-skills')
    assert.equal(found.some(s => s.dir === empty), false, 'empty dir should be skipped')
    // Standard candidates remain — env extends rather than replaces.
    assert.ok(found.length >= 1)
    const result = await loadSourceSafe(custom, dataDir)
    assert.equal(result.source.count, 1)
    assert.equal(result.entries[0].name, 'found')
  } finally {
    if (previous === undefined) delete process.env.DSH_XMARKET_LOCAL_SKILL_DIRS
    else process.env.DSH_XMARKET_LOCAL_SKILL_DIRS = previous
  }
})

test('standard candidates cover both WorkBuddy editions and Claude', () => {
  const dirs = LOCAL_SKILL_CANDIDATES.map(item => item.dir)
  assert.ok(dirs.includes('.workbuddy-ai/skills'), 'international edition')
  assert.ok(dirs.includes('.workbuddy/skills'), 'mainland edition')
  assert.ok(dirs.includes('.claude/skills'), 'Claude Code')
})

test('local skill source ids are unique across similar paths', async t => {
  const a = await mkdtemp(join(tmpdir(), 'xm-ls-workbuddy-ai-'))
  const b = await mkdtemp(join(tmpdir(), 'xm-ls-workbuddy-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-ls-unique-'))
  t.after(async () => {
    for (const d of [a, b, dataDir]) await rm(d, { recursive: true, force: true })
  })
  await skillDir(a, 'skill-a')
  await skillDir(b, 'skill-b')
  const previous = process.env.DSH_XMARKET_LOCAL_SKILL_DIRS
  process.env.DSH_XMARKET_LOCAL_SKILL_DIRS = `${a};${b}`
  try {
    const found = await detectLocalSkillSources()
    const ids = found.map(s => s.id)
    assert.equal(new Set(ids).size, ids.length, 'ids must be unique')
    assert.ok(found.some(s => s.dir === a) && found.some(s => s.dir === b))
  } finally {
    if (previous === undefined) delete process.env.DSH_XMARKET_LOCAL_SKILL_DIRS
    else process.env.DSH_XMARKET_LOCAL_SKILL_DIRS = previous
  }
})
