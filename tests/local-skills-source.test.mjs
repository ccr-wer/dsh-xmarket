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

test('local-skills scan handles wrapped, nested, JSON-frontmatter and meta-backed skills', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-ls-shapes-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-ls-shapes-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })

  // Zip that extracted with one extra wrapper directory.
  await mkdir(join(root, 'wrapped', 'inner'), { recursive: true })
  await writeFile(join(root, 'wrapped', 'inner', 'SKILL.md'),
    '---\nname: wrapped-skill\ndescription: Inside a wrapper\n---\n\nBody\n')

  // A collection folder holding a skills/ container.
  await mkdir(join(root, 'container', 'skills', 'nested'), { recursive: true })
  await writeFile(join(root, 'container', 'skills', 'nested', 'SKILL.md'),
    '---\nname: nested-skill\ndescription: Nested under skills\n---\n\nBody\n')

  // JSON frontmatter (Sclaw style).
  await mkdir(join(root, 'json-skill'), { recursive: true })
  await writeFile(join(root, 'json-skill', 'SKILL.md'),
    '---\n{"name":"json-skill","description":"JSON description","version":"2.0.0"}\n---\n\nBody\n')

  // Bare "key": value JSON lines without braces (Sclaw style).
  await mkdir(join(root, 'quoted-lines'), { recursive: true })
  await writeFile(join(root, 'quoted-lines', 'SKILL.md'),
    '---\n"name": "quoted-lines"\n"description": "Quoted line description"\n"skill_type": "operator"\n---\n\nBody\n')

  // WorkBuddy cloud skill without a frontmatter description.
  await mkdir(join(root, 'meta-skill'), { recursive: true })
  await writeFile(join(root, 'meta-skill', 'SKILL.md'), '---\nname: meta-skill\n---\n\nBody\n')
  await writeFile(join(root, 'meta-skill', '_skillhub_meta.json'), JSON.stringify({
    name: 'Meta Skill', description_zh: '来自技能市场元数据', version: '3.0.0',
  }))

  // Two folders declaring the same frontmatter name must not collide.
  await skillDir(root, 'dup-one', { name: 'shared-name' })
  await skillDir(root, 'dup-two', { name: 'shared-name' })

  const src = makeLocalSkillsSource(root, { id: 'shapes-test', label: 'Shapes' })
  const result = await loadSourceSafe(src, dataDir)
  assert.equal(result.source.status, 'ok', result.source.error)
  const byName = new Map(result.entries.map(entry => [entry.name, entry]))

  const wrapped = byName.get('wrapped-skill')
  assert.ok(wrapped, result.entries.map(e => e.name).join(','))
  assert.equal(wrapped.sourceSpec.path, join(root, 'wrapped', 'inner'))
  assert.equal(wrapped.description, 'Inside a wrapper')

  const nested = byName.get('nested-skill')
  assert.ok(nested)
  assert.equal(nested.sourceSpec.path, join(root, 'container', 'skills', 'nested'))

  const json = byName.get('json-skill')
  assert.ok(json)
  assert.equal(json.description, 'JSON description')
  assert.equal(json.version, '2.0.0')

  const quoted = byName.get('quoted-lines')
  assert.ok(quoted)
  assert.equal(quoted.description, 'Quoted line description')

  const meta = byName.get('meta-skill')
  assert.ok(meta)
  assert.equal(meta.description, '来自技能市场元数据')
  assert.equal(meta.version, '3.0.0')

  assert.ok(byName.has('shared-name'))
  assert.ok(byName.has('dup-two'))
  assert.equal(result.entries.filter(entry => entry.name === 'shared-name').length, 1)
})
