import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzePlugin, convertPlugin } from '../lib/core/convert.js'
import {
  DEFAULT_SOURCES,
  detectCodexSources,
  inferMarket,
  loadSourceSafe,
  makeSource,
  marketLabel,
  materializeEntry,
} from '../lib/core/marketplace.js'

test('Codex manifests are recognized by path and labelled', () => {
  assert.equal(inferMarket('/repo/.agents/plugins/marketplace.json'), 'codex')
  assert.equal(inferMarket('C:\\repo\\.codex-plugin\\plugin.json'), 'codex')
  assert.equal(marketLabel('codex'), 'Codex')

  const official = DEFAULT_SOURCES.find(item => item.id === 'codex-official')
  assert.equal(official.market, 'codex')
  assert.equal(official.input, 'openai/plugins')
})

test('openai/plugins resolves to a codex repo source', () => {
  const source = makeSource('openai/plugins', { market: 'codex' })
  assert.equal(source.kind, 'repo')
  assert.equal(source.market, 'codex')
  assert.deepEqual(source.repo, { owner: 'openai', repo: 'plugins' })
})

test('Codex local marketplace uses .agents/plugins and converts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-codex-market-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-codex-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })

  const plugin = join(root, 'plugins', 'alpha')
  await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
  await mkdir(join(plugin, '.codex-plugin'), { recursive: true })
  await mkdir(join(plugin, 'skills', 'hello'), { recursive: true })
  await mkdir(join(plugin, 'hooks'), { recursive: true })
  await writeFile(join(root, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({
    name: 'local-codex',
    interface: { displayName: 'Local Codex' },
    plugins: [
      {
        name: 'alpha',
        source: { source: 'local', path: './plugins/alpha' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
        interface: { displayName: 'Alpha Plugin' },
      },
      {
        name: 'remote-helper',
        source: {
          source: 'git-subdir',
          url: 'https://github.com/example/codex-plugins.git',
          path: './plugins/remote-helper',
          ref: 'main',
        },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Developer Tools',
      },
      { name: 'bare-path', source: './plugins/alpha' },
    ],
  }), 'utf8')
  await writeFile(join(plugin, '.codex-plugin', 'plugin.json'), JSON.stringify({
    name: 'alpha',
    version: '1.2.3',
    description: 'Codex sample plugin.',
    author: { name: 'Example Team' },
    license: 'MIT',
    skills: './skills/',
    mcpServers: './.mcp.json',
  }), 'utf8')
  await writeFile(join(plugin, 'skills', 'hello', 'SKILL.md'),
    '---\nname: hello\ndescription: Say hello\n---\n\nGreet the user.\n', 'utf8')
  // Codex accepts a wrapped { mcp_servers } object as well as a direct map.
  await writeFile(join(plugin, '.mcp.json'), JSON.stringify({
    mcp_servers: { demo: { command: 'npx', args: ['-y', '@demo/codex-mcp'] } },
  }), 'utf8')
  await writeFile(join(plugin, 'hooks', 'hooks.json'), JSON.stringify({
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: 'python3 ${PLUGIN_ROOT}/hooks/session_start.py' }] }],
    },
  }), 'utf8')

  const source = makeSource(root, { id: 'codex-local', label: 'Codex 本地目录', market: 'codex' })
  const loadedResult = await loadSourceSafe(source, dataDir)
  assert.equal(loadedResult.source.status, 'ok', loadedResult.source.error)
  assert.equal(loadedResult.loaded.market, 'codex')
  assert.equal(loadedResult.loaded.marketplacePath, '.agents/plugins/marketplace.json')
  assert.equal(loadedResult.entries.length, 3)

  const entry = loadedResult.entries.find(item => item.name === 'alpha')
  assert.equal(entry.market, 'codex')
  assert.equal(entry.marketLabel, 'Codex')
  assert.equal(entry.displayName, 'Alpha Plugin')
  // Marketplace entries carry no description; it is filled from plugin.json.
  assert.equal(entry.description, 'Codex sample plugin.')
  assert.equal(entry.version, '1.2.3')
  assert.equal(entry.author, 'Example Team')
  assert.equal(entry.license, 'MIT')
  assert.equal(entry.sourceDescription, '本地插件：./plugins/alpha')
  assert.deepEqual(entry.sourceSpec, { source: 'local', path: './plugins/alpha' })
  assert.equal(entry.importable, true)

  const remote = loadedResult.entries.find(item => item.name === 'remote-helper')
  assert.equal(remote.importable, true)
  assert.equal(remote.sourceDescription, 'https://github.com/example/codex-plugins.git#./plugins/remote-helper')

  const bare = loadedResult.entries.find(item => item.name === 'bare-path')
  assert.equal(bare.sourceSpec, './plugins/alpha')

  const pluginRoot = await materializeEntry({
    entry,
    source: loadedResult.source,
    loaded: loadedResult.loaded,
    dataDir,
  })
  assert.equal(pluginRoot, plugin)

  const analysis = await analyzePlugin({ root: pluginRoot, entry, enableHooks: true })
  assert.equal(analysis.manifestPath, '.codex-plugin/plugin.json')
  assert.equal(analysis.skills.length, 1)
  assert.equal(analysis.mcpCount, 1)

  const built = await convertPlugin({
    root: pluginRoot,
    entry,
    dataDir,
    enableHooks: true,
    enableMcp: true,
  })
  assert.equal(built.version, '1.2.3')
  assert.equal(built.skills, 1)
  assert.equal(built.mcp, 1)
  assert.equal(built.hooks, 1)

  const mcpText = await readFile(join(dataDir, 'packages', 'codex-local-alpha', 'mcp.json'), 'utf8')
  assert.equal(JSON.parse(mcpText)[0].entry.command, 'npx')
  const hooksText = await readFile(join(dataDir, 'packages', 'codex-local-alpha', 'content', 'hooks', 'hooks.json'), 'utf8')
  assert.ok(!hooksText.includes('${PLUGIN_ROOT}'), hooksText)
  assert.ok(hooksText.includes('session_start.py'), hooksText)
})

test('Codex local source paths cannot escape the marketplace root', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-codex-escape-'))
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-codex-escape-data-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  })
  await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
  await writeFile(join(root, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({
    plugins: [{ name: 'escape', source: { source: 'local', path: '../outside' } }],
  }), 'utf8')

  const source = makeSource(root, { id: 'codex-escape', market: 'codex' })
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

test('detectCodexSources picks up the personal marketplace at .agents/plugins', async t => {
  const root = await mkdtemp(join(tmpdir(), 'xm-codex-home-'))
  const previous = process.env.DSH_XMARKET_CODEX_ROOT
  process.env.DSH_XMARKET_CODEX_ROOT = root
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_XMARKET_CODEX_ROOT
    else process.env.DSH_XMARKET_CODEX_ROOT = previous
    await rm(root, { recursive: true, force: true })
  })

  assert.deepEqual(await detectCodexSources(), [])

  await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
  await writeFile(join(root, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({
    name: 'personal',
    plugins: [{ name: 'mine', source: { source: 'local', path: './.codex/plugins/mine' } }],
  }), 'utf8')

  const found = await detectCodexSources()
  assert.equal(found.length, 1)
  assert.equal(found[0].id, 'codex-personal')
  assert.equal(found[0].market, 'codex')
  assert.equal(found[0].kind, 'local')
  assert.equal(found[0].dir, root)
})
