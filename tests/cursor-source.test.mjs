import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzePlugin, convertPlugin } from '../lib/core/convert.js'
import {
  DEFAULT_SOURCES,
  inferMarket,
  loadSourceSafe,
  makeSource,
  marketLabel,
  materializeEntry,
} from '../lib/core/marketplace.js'

test('Cursor manifests are recognized by path and labelled', () => {
  assert.equal(inferMarket('/repo/.cursor-plugin/marketplace.json'), 'cursor')
  assert.equal(inferMarket('C:\\repo\\.cursor-plugin\\plugin.json'), 'cursor')
  assert.equal(marketLabel('cursor'), 'Cursor')

  const official = DEFAULT_SOURCES.find(item => item.id === 'cursor-official')
  assert.equal(official.market, 'cursor')
  assert.equal(official.input, 'cursor/plugins')
})

test('cursor/plugins resolves to a cursor repo source', () => {
  const source = makeSource('cursor/plugins', { market: 'cursor' })
  assert.equal(source.kind, 'repo')
  assert.equal(source.market, 'cursor')
  assert.deepEqual(source.repo, { owner: 'cursor', repo: 'plugins' })
})

test('Cursor local marketplace uses bare source paths and converts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-cursor-market-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-cursor-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })

  const plugin = join(root, 'teaching')
  await mkdir(join(root, '.cursor-plugin'), { recursive: true })
  await mkdir(join(plugin, '.cursor-plugin'), { recursive: true })
  await mkdir(join(plugin, 'skills', 'create-learning-path'), { recursive: true })
  await mkdir(join(plugin, 'commands'), { recursive: true })
  await writeFile(join(root, '.cursor-plugin', 'marketplace.json'), JSON.stringify({
    name: 'cursor-plugins',
    plugins: [
      { name: 'teaching', source: 'teaching', description: 'Skill mapping and practice plans.' },
      { name: 'nested', source: 'third_party/nested', description: 'Nested source shape.' },
    ],
  }), 'utf8')
  await writeFile(join(plugin, '.cursor-plugin', 'plugin.json'), JSON.stringify({
    name: 'teaching',
    displayName: 'Teaching',
    version: '1.0.0',
    description: 'Skill mapping and practice plans.',
    skills: './skills/',
    commands: './commands/',
  }), 'utf8')
  await writeFile(join(plugin, 'skills', 'create-learning-path', 'SKILL.md'),
    '---\nname: create-learning-path\ndescription: Build a learning path\n---\n\nBody\n', 'utf8')
  await writeFile(join(plugin, 'commands', 'review.md'),
    '---\nname: review\ndescription: Review progress\n---\n\nReview the plan.\n', 'utf8')
  await writeFile(join(plugin, '.mcp.json'), JSON.stringify({
    mcpServers: { study: { command: 'npx', args: ['-y', '@cursor/study-mcp'] } },
  }), 'utf8')

  const source = makeSource(root, { id: 'cursor-local', label: 'Cursor 本地目录', market: 'cursor' })
  const loadedResult = await loadSourceSafe(source, dataDir)
  assert.equal(loadedResult.source.status, 'ok', loadedResult.source.error)
  assert.equal(loadedResult.loaded.market, 'cursor')
  assert.equal(loadedResult.loaded.marketplacePath, '.cursor-plugin/marketplace.json')
  assert.equal(loadedResult.entries.length, 2)

  const entry = loadedResult.entries.find(item => item.name === 'teaching')
  assert.equal(entry.market, 'cursor')
  assert.equal(entry.marketLabel, 'Cursor')
  assert.equal(entry.sourceSpec, 'teaching')
  // Cursor's marketplace lists only name/source/description; component counts
  // appear after analyze, so the list card shows "待解析" like other markets.
  assert.equal(entry.components.skills, 0)
  assert.equal(entry.importable, true)

  const pluginRoot = await materializeEntry({
    entry,
    source: loadedResult.source,
    loaded: loadedResult.loaded,
    dataDir,
  })
  assert.equal(pluginRoot, plugin)

  const analysis = await analyzePlugin({ root: pluginRoot, entry, enableHooks: false })
  assert.equal(analysis.skills.length, 1)
  assert.equal(analysis.commands.length, 1)
  assert.equal(analysis.mcpCount, 1)

  const built = await convertPlugin({
    root: pluginRoot,
    entry,
    dataDir,
    enableHooks: false,
    enableMcp: true,
  })
  assert.equal(built.skills, 1)
  assert.equal(built.commands, 1)
  assert.equal(built.mcp, 1)
})

test('Cursor source paths cannot escape the marketplace root', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-cursor-escape-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-cursor-escape-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })
  await mkdir(join(root, '.cursor-plugin'), { recursive: true })
  await writeFile(join(root, '.cursor-plugin', 'marketplace.json'),
    JSON.stringify({ plugins: [{ name: 'escape', source: '../outside' }] }), 'utf8')

  const source = makeSource(root, { id: 'cursor-escape', market: 'cursor' })
  const loadedResult = await loadSourceSafe(source, dataDir)
  await assert.rejects(
    materializeEntry({
      entry: loadedResult.entries[0],
      source: loadedResult.source,
      loaded: loadedResult.loaded,
      dataDir,
    }),
    /越出市场仓库/,
  )
})