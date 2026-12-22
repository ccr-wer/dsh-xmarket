// Model-facing catalogue tools: pure matching helpers, tool definition shape and
// the registration hook the host calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildToolDefinitions,
  clampLimit,
  detailEntry,
  entryKind,
  renderInspectText,
  renderInstallText,
  renderSearchText,
  searchEntries,
  summarizeEntry,
} from '../lib/core/tools.js'
import { apply, inject } from '../lib/index.js'

const ENTRIES = [
  {
    id: 'claude-official:amd-skills',
    sourceId: 'claude-official',
    sourceLabel: 'Claude 官方目录',
    market: 'claude',
    marketLabel: 'Claude Code',
    name: 'amd-skills',
    displayName: 'AMD Skills',
    description: 'AMD related skills for GPU workloads',
    version: '1.2.0',
    components: { skills: 5, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    reason: '',
  },
  {
    id: 'cursor-official:teaching',
    sourceId: 'cursor-official',
    sourceLabel: 'Cursor 官方目录',
    market: 'cursor',
    marketLabel: 'Cursor',
    name: 'teaching',
    displayName: 'Teaching',
    description: 'Explain code to a class',
    version: '',
    components: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    reason: '',
  },
  {
    id: 'qoder-official:skill:websearch',
    sourceId: 'qoder-official',
    sourceLabel: 'Qoder 官方市场（账号目录）',
    market: 'qoder',
    marketLabel: 'Qoder',
    name: 'websearch',
    kind: 'skill',
    description: 'Search the web',
    version: '1.0.0',
    components: { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    reason: '',
  },
  {
    id: 'qoder-official:connector:notion',
    sourceId: 'qoder-official',
    sourceLabel: 'Qoder 官方市场（账号目录）',
    market: 'qoder',
    marketLabel: 'Qoder',
    name: 'notion',
    kind: 'connector',
    description: 'Notion MCP connector',
    version: '2.0.0',
    components: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1 },
    importable: true,
    reason: '',
  },
  {
    id: 'local-skills-x:only-mcp',
    sourceId: 'local-skills-x',
    market: 'unknown',
    marketLabel: '未知来源',
    name: 'only-mcp',
    description: 'A snapshot entry that is MCP only',
    onlyMcp: true,
    components: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1 },
    importable: true,
    reason: '',
  },
]

test('searchEntries matches name and description case-insensitively', () => {
  const byName = searchEntries(ENTRIES, { query: 'AMD' })
  assert.deepEqual(byName.entries.map(entry => entry.name), ['amd-skills'])
  const byDescription = searchEntries(ENTRIES, { query: 'gpu' })
  assert.deepEqual(byDescription.entries.map(entry => entry.name), ['amd-skills'])
  const none = searchEntries(ENTRIES, { query: 'nothing-here' })
  assert.equal(none.total, 0)
  assert.equal(none.entries.length, 0)
})

test('searchEntries filters by market and kind', () => {
  assert.deepEqual(
    searchEntries(ENTRIES, { market: 'cursor' }).entries.map(entry => entry.name),
    ['teaching'],
  )
  assert.deepEqual(
    searchEntries(ENTRIES, { kind: 'skill' }).entries.map(entry => entry.name),
    ['websearch'],
  )
  assert.deepEqual(
    searchEntries(ENTRIES, { kind: 'connector' }).entries.map(entry => entry.name),
    ['notion', 'only-mcp'],
  )
  assert.deepEqual(
    searchEntries(ENTRIES, { market: 'qoder', kind: 'connector' }).entries.map(entry => entry.name),
    ['notion'],
  )
})

test('searchEntries applies a bounded limit', () => {
  const limited = searchEntries(ENTRIES, { limit: 2 })
  assert.equal(limited.total, 5)
  assert.equal(limited.entries.length, 2)
  assert.equal(clampLimit(0), 1)
  assert.equal(clampLimit(999), 30)
  assert.equal(clampLimit(undefined), 10)
})

test('entryKind derives kind for snapshot rows and keeps live kinds', () => {
  assert.equal(entryKind(ENTRIES[0]), 'plugin')
  assert.equal(entryKind(ENTRIES[2]), 'skill')
  assert.equal(entryKind(ENTRIES[3]), 'connector')
  assert.equal(entryKind(ENTRIES[4]), 'connector')
})

test('summarizeEntry marks installed bundles and truncates long descriptions', () => {
  const installed = { 'dsh-xmarket-claude-official-amd-skills': '1.2.0' }
  const summary = summarizeEntry(ENTRIES[0], installed)
  assert.equal(summary.installed, true)
  assert.equal(summary.importable, true)
  assert.equal(summary.kind, 'plugin')
  assert.equal(summarizeEntry(ENTRIES[1], installed).installed, false)

  const long = { ...ENTRIES[0], description: 'x'.repeat(400) }
  assert.ok(summarizeEntry(long, {}).description.length <= 180)
})

test('detailEntry reports components and install state', () => {
  const detail = detailEntry(ENTRIES[0], { 'dsh-xmarket-claude-official-amd-skills': '1.2.0' })
  assert.equal(detail.components.skills, 5)
  assert.equal(detail.components.mcp, 0)
  assert.equal(detail.installed, true)
  assert.equal(detail.bundle, 'dsh-xmarket-claude-official-amd-skills')
  assert.equal(detail.marketLabel, 'Claude Code')
})

test('tool definitions expose handlers and render text blocks', async () => {
  const calls = []
  const handlers = {
    search: async args => {
      calls.push(['search', args])
      return { total: 1, shown: 1, results: [summarizeEntry(ENTRIES[0], {})], note: '' }
    },
    inspect: async args => {
      calls.push(['inspect', args])
      return detailEntry(ENTRIES[0], {})
    },
    install: async args => {
      calls.push(['install', args])
      return {
        id: ENTRIES[0].id, name: ENTRIES[0].name, bundle: 'dsh-xmarket-claude-official-amd-skills',
        installed: true, upgraded: false, previousVersion: '', version: '1.2.0',
        skills: 5, commands: 0, agents: 0, hooks: 0, hooksDetected: false, mcp: 0, mcpEnabled: 0,
        hooksEnabled: false, application: 'reload-required', nextStep: '已生效',
      }
    },
  }
  const [searchTool, inspectTool, installTool] = buildToolDefinitions(handlers)
  assert.equal(searchTool.name, 'xmarket_search')
  assert.equal(inspectTool.name, 'xmarket_inspect')
  assert.equal(installTool.name, 'xmarket_install')
  assert.equal(typeof searchTool.output.render, 'function')
  assert.equal(typeof searchTool.output.schema, 'object')

  const value = await searchTool.execute({ query: 'amd', market: 'claude', limit: 5 })
  assert.deepEqual(calls[0], ['search', { query: 'amd', market: 'claude', limit: 5 }])
  const blocks = searchTool.output.render({}, value)
  assert.equal(blocks[0].type, 'text')
  assert.match(blocks[0].text, /amd-skills/)
  assert.match(blocks[0].text, /id: claude-official:amd-skills/)

  const detail = await inspectTool.execute({ id: 'claude-official:amd-skills' })
  assert.deepEqual(calls[1], ['inspect', { id: 'claude-official:amd-skills' }])
  const inspectBlocks = inspectTool.output.render({}, detail)
  assert.match(inspectBlocks[0].text, /skills 5/)
  assert.match(inspectBlocks[0].text, /未安装/)

  const installed = await installTool.execute({ id: 'claude-official:amd-skills', enableMcp: true })
  assert.deepEqual(calls[2], ['install', { id: 'claude-official:amd-skills', enableMcp: true }])
  const installBlocks = installTool.output.render({}, installed)
  assert.match(installBlocks[0].text, /amd-skills 已安装为 dsh-xmarket-claude-official-amd-skills/)
  assert.match(installBlocks[0].text, /skills 5/)
  assert.match(installBlocks[0].text, /跨市场插件/)
})

test('tool parameter and output schemas stay inside the DSH keyword subset', () => {
  const allowed = new Set([
    'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items',
    'enum', 'const', 'description', 'title', 'default', 'examples',
  ])
  const [searchTool, inspectTool, installTool] = buildToolDefinitions({
    search: async () => ({}), inspect: async () => ({}), install: async () => ({}),
  })
  for (const tool of [searchTool, inspectTool, installTool]) {
    const visit = (node, path) => {
      assert.equal(typeof node, 'object', `${path} must be an object`)
      for (const key of Object.keys(node)) {
        assert.ok(allowed.has(key), `${path}.${key} is outside the supported subset`)
      }
      for (const [name, child] of Object.entries(node.properties ?? {})) visit(child, `${path}.properties.${name}`)
      if (node.items !== undefined) visit(node.items, `${path}.items`)
    }
    visit(tool.parameters, `${tool.name}.parameters`)
    visit(tool.output.schema, `${tool.name}.output.schema`)
  }
  assert.ok(searchTool.parameters.properties.market.enum.includes('qoder'))
  assert.deepEqual(inspectTool.parameters.required, ['id'])
  assert.deepEqual(installTool.parameters.required, ['id'])
  assert.equal(installTool.parameters.properties.enableMcp.default, false)
  assert.equal(installTool.parameters.properties.enableHooks.default, false)
})

test('renderInstallText reports upgrade, MCP/hook opt-in and restart hints', () => {
  const base = {
    id: 'qoder-official:plugin:alpha', name: 'alpha', bundle: 'dsh-xmarket-qoder-official-alpha',
    installed: true, upgraded: true, previousVersion: '1.0.0', version: '1.1.0',
    skills: 1, commands: 0, agents: 0, hooks: 0, hooksDetected: true, mcp: 2, mcpEnabled: 0,
    hooksEnabled: false, application: 'restart-required', nextStep: '需要重启 DSH 后生效',
  }
  const text = renderInstallText(base)
  assert.match(text, /此前已装 1\.0\.0，已覆盖升级/)
  assert.match(text, /检测到 2 个 MCP server 但未启用/)
  assert.match(text, /检测到 Hooks 但未启用/)
  assert.match(text, /需要重启 DSH 后生效/)
  const enabled = renderInstallText({ ...base, upgraded: false, previousVersion: '', mcpEnabled: 2, hooks: 1, hooksDetected: true, hooksEnabled: true, nextStep: '已生效' })
  assert.match(enabled, /MCP：已启用 2 个 server/)
  assert.ok(!enabled.includes('未启用'))
  assert.match(enabled, /已生效/)
})

test('renderSearchText handles empty results and notes', () => {
  const empty = renderSearchText({ total: 0, shown: 0, results: [], note: 'Qoder 在线目录不可用' })
  assert.match(empty, /没有匹配的条目/)
  assert.match(empty, /Qoder 在线目录不可用/)
  const detail = renderInspectText(detailEntry(ENTRIES[2], {}))
  assert.match(detail, /Qoder \/ skill/)
  assert.match(detail, /mcp 0/)
})

test('apply registers both tools when the host exposes a tool registry', () => {
  assert.ok(inject.includes('tools'))
  const registered = []
  const ctx = {
    webServer: { register: () => {} },
    pluginManager: { listBundles: async () => [] },
    tools: { register: tool => { registered.push(tool); return () => {} } },
    effect: (fn) => { fn(); return () => {} },
    get: () => undefined,
  }
  apply(ctx)
  assert.deepEqual(registered.map(tool => tool.name).sort(), ['xmarket_inspect', 'xmarket_install', 'xmarket_search'])
  for (const tool of registered) {
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
  }
})
