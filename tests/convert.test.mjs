import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { analyzePlugin, bundleNameForEntry, convertPlugin, inspectPlugin } from '../lib/core/convert.js'
import { makeSource, normalizeEntry } from '../lib/core/marketplace.js'
import { readJson } from '../lib/core/util.js'

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function entryFor(name, sourceId = 'test-source') {
  return {
    id: `${sourceId}:${name}`,
    sourceId,
    sourceLabel: 'Test',
    market: 'claude',
    marketLabel: 'Claude Code',
    name,
    displayName: name,
    description: 'test',
    version: '1.0.0',
    repoUrl: '',
    sourceSpec: null,
    components: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    mcpAvailable: false,
    onlyMcp: false,
    importable: true,
    reason: '',
  }
}

test('Claude fixture keeps skills, commands and hooks opt-in', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(here, 'fixtures/claude-demo')
    const analysis = await analyzePlugin({ root, entry: entryFor('claude-demo'), enableHooks: false })
    assert.equal(analysis.skills.length, 1)
    assert.equal(analysis.commands.length, 1)
    assert.equal(analysis.hooksDetected, true)
    assert.equal(analysis.hooks.data, null)

    const built = await convertPlugin({ root, entry: entryFor('claude-demo'), dataDir, enableHooks: false })
    assert.equal(built.skills, 1)
    assert.equal(built.commands, 1)
    assert.equal(built.hooks, 0)
    const skills = await readJson(join(built.packageDir, 'skills.json'))
    assert.deepEqual(skills.map(item => item.name).sort(), ['release-check', 'test-source-demo-claude-plugin-summarize'].sort())
    const patch = await readFile(join(built.packageDir, 'cordis.patch.yml'), 'utf8')
    assert.match(patch, /dsh-xmarket-test-source-demo-claude-plugin/)
    assert.doesNotMatch(patch, /hooks-claude-code/)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('WorkBuddy fixture imports MCP only when opted in', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(here, 'fixtures/workbuddy-demo')
    const entry = entryFor('workbuddy-demo', 'wb')
    entry.market = 'workbuddy'
    const analysis = await analyzePlugin({ root, entry, enableHooks: true })
    assert.equal(analysis.skills.length, 1)
    assert.equal(analysis.commands.length, 1)
    assert.equal(analysis.mcpCount, 2)

    const off = await convertPlugin({ root, entry, dataDir, enableHooks: true })
    assert.equal(off.mcpExcluded, 2)
    assert.equal(off.mcpEnabled, 0)
    assert.doesNotMatch(await readFile(join(off.packageDir, 'index.js'), 'utf8'), /mcpManager/)

    const on = await convertPlugin({ root, entry, dataDir, enableHooks: true, enableMcp: true })
    assert.equal(on.mcpEnabled, 2)
    assert.equal(on.mcpExcluded, 0)
    assert.equal(on.hooks, 1)

    const servers = await readJson(join(on.packageDir, 'mcp.json'))
    const stdio = servers.find(item => item.name.includes('demo-stdio'))
    assert.ok(stdio)
    assert.equal(stdio.entry.command, 'node')
    assert.equal(stdio.entry.url, undefined)
    assert.ok(stdio.entry.args[0].includes('content'))
    assert.equal(stdio.entry.env.DEMO_TOKEN, 'placeholder')
    const remote = servers.find(item => item.name.includes('demo-remote'))
    assert.equal(remote.entry.url, 'https://example.test/mcp')
    assert.equal(remote.entry.command, undefined)

    const index = await readFile(join(on.packageDir, 'index.js'), 'utf8')
    assert.match(index, /resolveMcpManager/)
    assert.match(index, /ctx\.effect/)
    assert.match(index, /manager\.register/)

    const meta = await readJson(join(on.packageDir, 'xmarket-meta.json'))
    assert.equal(meta.mcpEnabled, 2)
    assert.deepEqual(meta.mcpServers.map(item => item.transport).sort(), ['remote', 'stdio'])
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('marketplace entry normalization keeps MCP-only entries importable', () => {
  const source = makeSource('anthropics/claude-plugins-official', { market: 'claude' })
  const loaded = {
    market: 'claude',
    marketplacePath: '.claude-plugin/marketplace.json',
    marketplaceUrl: 'https://example.test/marketplace.json',
    branch: 'main',
    repoUrl: 'https://github.com/anthropics/claude-plugins-official',
  }
  const mcpOnly = normalizeEntry({ name: 'only-mcp', description: 'x', mcpServers: { a: {} } }, source, loaded)
  assert.equal(mcpOnly.onlyMcp, true)
  assert.equal(mcpOnly.mcpAvailable, true)
  assert.equal(mcpOnly.importable, true)
  const mixed = normalizeEntry({ name: 'mixed', description: 'x', skills: ['./skills'], mcpServers: { a: {} } }, source, loaded)
  assert.equal(mixed.onlyMcp, false)
  assert.equal(mixed.importable, true)
  assert.equal(mixed.mcpAvailable, true)
})

test('bundle name is stable and scoped to the source', () => {
  const entry = entryFor('My Plugin', 'claude-official')
  assert.equal(bundleNameForEntry(entry), 'dsh-xmarket-claude-official-my-plugin')
})

test('inspectPlugin previews the outcome without writing a package', async () => {
  const root = join(here, 'fixtures/workbuddy-demo')
  const entry = entryFor('workbuddy-demo', 'wb')
  entry.market = 'workbuddy'
  const preview = await inspectPlugin({ root, entry, enableHooks: false, enableMcp: true })
  assert.equal(preview.skills.length, 1)
  assert.equal(preview.commands.length, 1)
  assert.equal(preview.hooks.detected, true)
  assert.equal(preview.hooks.enabled, false)
  assert.equal(preview.mcp.enabled, true)

  const stdio = preview.mcp.servers.find(server => server.transport === 'stdio')
  assert.equal(stdio.command, 'node')
  assert.deepEqual(stdio.envKeys, ['DEMO_TOKEN'])
  const remote = preview.mcp.servers.find(server => server.transport === 'remote')
  assert.equal(remote.url, 'https://example.test/mcp')

  assert.ok(preview.warnings.some(warning => warning.includes('OAuth')))
  assert.ok(preview.warnings.some(warning => warning.includes('宿主机')))
  // 这个 fixture 没有 agents，所以不该出现 Agents 警告
  assert.deepEqual(preview.agents, [])
  assert.ok(!preview.warnings.some(warning => warning.includes('子代理')))

  // Hooks 未启用时也要能看到会执行什么，否则用户无从判断该不该勾
  assert.ok(preview.hooks.events.some(item => item.event === 'PreToolUse'))
  assert.equal(preview.hooks.commands.length, 1)
  assert.ok(preview.hooks.commands[0].command.includes('workbuddy-check'))
  assert.ok(preview.warnings.some(warning => warning.includes('Hooks 默认不启用')))

  const off = await inspectPlugin({ root, entry, enableHooks: false, enableMcp: false })
  assert.equal(off.mcp.enabled, false)
})

test('long plugin names still yield a legal MCP server name', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(here, 'fixtures/workbuddy-demo')
    const entry = entryFor('adobe-for-creativity', 'claude-official')
    const built = await convertPlugin({ root, entry, dataDir, enableMcp: true })
    const servers = await readJson(join(built.packageDir, 'mcp.json'))
    assert.equal(servers.length, 2)
    for (const server of servers) {
      assert.ok(server.name.length <= 32, `超长: ${server.name} (${server.name.length})`)
      assert.match(server.name, /^[A-Za-z0-9_-]{1,32}$/)
    }
    // 可读部分应该是 server 原名，而不是被插件 slug 挤掉
    assert.ok(servers.some(server => server.name.includes('demo-stdio')), servers.map(s => s.name).join(', '))
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('plugin manifest with root SKILL.md converts that skill', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(dataDir, 'src')
    await mkdir(join(root, '.codebuddy-plugin'), { recursive: true })
    await writeFile(join(root, '.codebuddy-plugin', 'plugin.json'), JSON.stringify({
      name: 'root-skill-demo',
      version: '1.2.0',
      description: 'single skill plugin',
    }))
    await writeFile(join(root, 'SKILL.md'), [
      '---',
      'name: root-skill-demo',
      'description: A plugin whose only skill sits at the package root.',
      '---',
      '',
      '# Root Skill',
      '',
      'Use this skill.',
    ].join('\n'))

    const entry = entryFor('root-skill-demo', 'codebuddy')
    const analysis = await analyzePlugin({ root, entry })
    assert.equal(analysis.skills.length, 1)
    assert.equal(analysis.skills[0].origin, 'SKILL.md')
    assert.equal(analysis.skills[0].resourcePath, '.')

    const preview = await inspectPlugin({ root, entry })
    assert.equal(preview.skills.length, 1)
    assert.ok(!preview.warnings.some(warning => warning.includes('Agents')))

    const built = await convertPlugin({ root, entry, dataDir: join(dataDir, 'data') })
    assert.equal(built.skills, 1)
    const skills = await readJson(join(built.packageDir, 'skills.json'))
    assert.equal(skills.length, 1)
    assert.equal(skills[0].name, 'root-skill-demo')
    assert.equal(skills[0].resourcePath, '.')
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('top-level <name>/SKILL.md collections are discovered', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(dataDir, 'src')
    await mkdir(join(root, '.codebuddy-plugin'), { recursive: true })
    await mkdir(join(root, 'alpha'), { recursive: true })
    await mkdir(join(root, 'beta'), { recursive: true })
    await writeFile(join(root, '.codebuddy-plugin', 'plugin.json'), JSON.stringify({ name: 'collection-demo' }))
    await writeFile(join(root, 'README.md'), '# not a skill')
    await writeFile(join(root, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill.\n---\n\nAlpha body.')
    await writeFile(join(root, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta skill.\n---\n\nBeta body.')

    const entry = entryFor('collection-demo', 'codebuddy')
    const built = await convertPlugin({ root, entry, dataDir: join(dataDir, 'data') })
    assert.equal(built.skills, 2)
    const skills = await readJson(join(built.packageDir, 'skills.json'))
    assert.deepEqual(skills.map(item => item.name).sort(), ['alpha', 'beta'])
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('agents are registered as skills and names stay unique', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(dataDir, 'src')
    await mkdir(join(root, '.codebuddy-plugin'), { recursive: true })
    await mkdir(join(root, 'skills', 'reviewer'), { recursive: true })
    await mkdir(join(root, 'agents'), { recursive: true })
    await writeFile(join(root, '.codebuddy-plugin', 'plugin.json'), JSON.stringify({
      name: 'agents-demo',
      version: '1.0.0',
      description: 'agents only plugin',
    }))
    await writeFile(join(root, 'skills', 'reviewer', 'SKILL.md'), [
      '---',
      'name: reviewer',
      'description: Existing skill with the same name as an agent.',
      '---',
      '',
      'Skill body.',
    ].join('\n'))
    await writeFile(join(root, 'agents', 'reviewer.md'), [
      '---',
      'name: reviewer',
      'description: Reviews pull requests.',
      '---',
      '',
      'You are a careful reviewer.',
    ].join('\n'))
    await writeFile(join(root, 'agents', 'writer.md'), [
      '---',
      'name: writer',
      'description: Writes documentation.',
      '---',
      '',
      'You are a technical writer.',
    ].join('\n'))

    const entry = entryFor('agents-demo', 'codebuddy')
    const preview = await inspectPlugin({ root, entry })
    assert.equal(preview.agents.length, 2)
    assert.ok(preview.warnings.some(warning => warning.includes('将作为技能注册')))

    const built = await convertPlugin({ root, entry, dataDir: join(dataDir, 'data') })
    assert.equal(built.skills, 1)
    assert.equal(built.agents, 2)
    assert.equal(built.agentSkills, 2)
    const skills = await readJson(join(built.packageDir, 'skills.json'))
    assert.deepEqual(skills.map(item => item.name).sort(), ['reviewer', 'reviewer-2', 'writer'])
    const writer = skills.find(item => item.name === 'writer')
    assert.equal(writer.description, 'Writes documentation.')
    assert.match(writer.content, /You are a technical writer\./)
    assert.equal(writer.resourcePath, 'agents')
    assert.equal(writer.source, 'custom')
    assert.equal(writer.provider, 'xmarket')
    assert.match(await readFile(join(built.packageDir, 'README.md'), 'utf8'), /已作为技能注册/)
    const meta = await readJson(join(built.packageDir, 'xmarket-meta.json'))
    assert.equal(meta.agents, 2)
    assert.equal(meta.agentSkills, 2)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('empty plugin reports a component error without blaming agents', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(dataDir, 'src')
    await mkdir(join(root, '.codebuddy-plugin'), { recursive: true })
    await writeFile(join(root, '.codebuddy-plugin', 'plugin.json'), JSON.stringify({ name: 'empty-demo' }))
    const entry = entryFor('empty-demo', 'codebuddy')
    await assert.rejects(
      () => convertPlugin({ root, entry, dataDir: join(dataDir, 'data') }),
      error => /没有可转换的/.test(error.message) && !/Agents 暂不/.test(error.message),
    )
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('MCP registration outcome is recorded instead of swallowed', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-xmarket-'))
  try {
    const root = join(here, 'fixtures/workbuddy-demo')
    const entry = entryFor('workbuddy-demo', 'wb')
    entry.market = 'workbuddy'
    const built = await convertPlugin({ root, entry, dataDir, enableMcp: true })
    const mod = await import(pathToFileURL(join(built.packageDir, 'index.js')).href)
    mod.apply({
      skills: { register: () => () => {} },
      get: () => ({ register: () => { throw new Error('server name must match /^[A-Za-z0-9_-]{1,32}$/') } }),
      effect: () => {},
    })
    const status = await readJson(join(built.packageDir, 'mcp-status.json'))
    assert.equal(status.managerFound, true)
    assert.equal(status.registered.length, 0)
    assert.equal(status.failed.length, 2)
    assert.match(status.failed[0].error, /server name must match/)

    const rebuilt = await convertPlugin({ root, entry, dataDir, enableMcp: true })
    const mod2 = await import(pathToFileURL(join(rebuilt.packageDir, 'index.js')).href + '?missing=1')
    mod2.apply({ skills: { register: () => () => {} }, get: () => undefined, effect: () => {} })
    const missing = await readJson(join(rebuilt.packageDir, 'mcp-status.json'))
    assert.equal(missing.managerFound, false)
    assert.deepEqual(missing.registered, [])
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
