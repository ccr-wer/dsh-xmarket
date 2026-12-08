import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectLayout, PRIVATE_META_FILES } from '../lib/core/layout.js'
import { analyzePlugin, convertPlugin, inspectPlugin } from '../lib/core/convert.js'
import { parseFrontmatter } from '../lib/core/util.js'

function entryFor(root, name) {
  return {
    id: `local:${name}`,
    sourceId: 'local',
    sourceLabel: '本地技能',
    market: 'unknown',
    marketLabel: '本地目录',
    name,
    displayName: name,
    description: '',
    version: '1.0.0',
    repoUrl: '',
    sourceSpec: root,
  }
}

test('block scalar frontmatter is parsed into a description', () => {
  const text = `---\nname: demo\ndescription: |\n  First line\n  Second line\n---\n\nBody here.\n`
  const { data, body } = parseFrontmatter(text)
  assert.equal(data.name, 'demo')
  assert.equal(data.description, 'First line\nSecond line')
  assert.equal(body, 'Body here.')
})

test('folded scalar frontmatter joins lines with spaces', () => {
  const { data } = parseFrontmatter('---\ndescription: >\n  one\n  two\n---\n')
  assert.equal(data.description, 'one two')
})

test('layout detects a plugin package before a root SKILL.md', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-layout-plugin-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.codebuddy-plugin'))
  await writeFile(join(root, '.codebuddy-plugin', 'plugin.json'), JSON.stringify({ name: 'real-plugin' }))
  await writeFile(join(root, 'SKILL.md'), '---\nname: standalone\n---\nbody\n')
  const layout = await detectLayout(root)
  assert.equal(layout.kind, 'plugin')
  assert.equal(layout.manifestRel, '.codebuddy-plugin/plugin.json')
  assert.equal(layout.synthetic, null)
})

test('layout detects a standalone skill with synthetic manifest', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-layout-skill-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'SKILL.md'), '---\nname: my-skill\ndescription: |\n  Does a thing\n  across lines\n---\n\nUse it.\n')
  const layout = await detectLayout(root)
  assert.equal(layout.kind, 'standalone-skill')
  assert.equal(layout.synthetic.name, 'my-skill')
  assert.deepEqual(layout.synthetic.skills, ['.'])

  const entry = entryFor(root, 'folder-name')
  const a = await analyzePlugin({ root, entry })
  assert.equal(a.skills.length, 1)
  assert.equal(a.skills[0].name, 'my-skill')
  assert.equal(a.skills[0].resourcePath, '.')
  assert.equal(a.skills[0].description, 'Does a thing\nacross lines')
})

test('layout detects a bare skills container', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-layout-dir-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'skills', 'demo'), { recursive: true })
  await writeFile(join(root, 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\nbody\n')
  const layout = await detectLayout(root)
  assert.equal(layout.kind, 'skills-dir')
  const a = await analyzePlugin({ root, entry: entryFor(root, 'container') })
  assert.equal(a.skills.length, 1)
})

test('layout reports unknown for an empty directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-layout-empty-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal((await detectLayout(root)).kind, 'unknown')
})

test('private WorkBuddy metadata is excluded from converted bundle', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-layout-private-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-layout-out-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })
  await writeFile(join(root, 'SKILL.md'), '---\nname: clean-skill\ndescription: demo\n---\n\nBody\n')
  await mkdir(join(root, 'scripts'))
  await writeFile(join(root, 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n')
  await writeFile(join(root, '_skillhub_meta.json'), JSON.stringify({
    iconLocalPath: 'C:\\Users\\demo\\.workbuddy-ai\\skills\\clean-skill\\_icon.png',
    skillId: 'skill_123',
  }))
  await writeFile(join(root, '_user_meta.json'), JSON.stringify({ source: 'marketplace' }))
  await mkdir(join(root, '__MACOSX'))
  await writeFile(join(root, '__MACOSX', '._junk'), 'junk')

  const entry = entryFor(root, 'clean-skill')
  const built = await convertPlugin({ root, entry, dataDir })
  const regs = JSON.parse(await readFile(join(built.packageDir, 'skills.json'), 'utf8'))
  assert.equal(regs.length, 1)
  assert.equal(regs[0].resourcePath, '.')
  const files = await readFile(join(built.packageDir, 'content', 'scripts', 'run.sh'), 'utf8')
  assert.match(files, /echo hi/)
  for (const hidden of PRIVATE_META_FILES) {
    let leaked = false
    try {
      await readFile(join(built.packageDir, 'content', hidden))
      leaked = true
    } catch {}
    assert.equal(leaked, false, `${hidden} should not be copied`)
  }
})

test('inspect previews a standalone skill without writing a package', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-layout-preview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'SKILL.md'), '---\nname: peek\ndescription: preview me\n---\n\nBody\n')
  const preview = await inspectPlugin({ root, entry: entryFor(root, 'peek') })
  assert.equal(preview.skills.length, 1)
  assert.equal(preview.skills[0].name, 'peek')
})
