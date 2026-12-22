// System-prompt guidance: the section text steers the session model from the
// xmarket catalogue to DSH's community plugin market, and apply() wires it
// through the optional systemPrompt service.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PROMPT_SECTION_NAME,
  PROMPT_SECTION_ORDER,
  PROMPT_SECTION_TEXT,
  buildPromptSection,
} from '../lib/core/prompt.js'
import { buildToolDefinitions, renderSearchText } from '../lib/core/tools.js'
import { apply } from '../lib/index.js'

function baseCtx(extra = {}) {
  return {
    webServer: { register: () => {} },
    pluginManager: { listBundles: async () => [] },
    tools: { register: () => () => {} },
    effect: fn => { fn(); return () => {} },
    get: () => undefined,
    ...extra,
  }
}

test('prompt section orders xmarket_search before the plugin_market fallback', () => {
  const section = buildPromptSection()
  assert.equal(section.name, PROMPT_SECTION_NAME)
  assert.equal(section.order, PROMPT_SECTION_ORDER)
  assert.equal(section.text, PROMPT_SECTION_TEXT)
  assert.equal(typeof section.text, 'string')
  assert.match(section.text, /xmarket_search/)
  assert.match(section.text, /plugin_market/)
  assert.match(section.text, /list_indexes/)
  assert.match(section.text, /list_plugins/)
  assert.match(section.text, /list_versions/)
  assert.match(section.text, /xmarket_install/)
  assert.match(section.text, /enableMcp/)
  assert.match(section.text, /不包含 DSH 社区插件市场/)
  assert.ok(
    section.text.indexOf('xmarket_search') < section.text.indexOf('plugin_market'),
    'xmarket_search must be tried before the community-market fallback',
  )
  assert.ok(!section.text.includes('{{'), 'section text must not contain prompt variable syntax')
})

test('apply registers the prompt section when systemPrompt is already available', () => {
  const sections = []
  const service = { section: section => { sections.push(section); return () => {} } }
  const ctx = baseCtx({ get: name => (name === 'systemPrompt' ? service : undefined) })
  apply(ctx)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, PROMPT_SECTION_NAME)
  assert.equal(sections[0].order, PROMPT_SECTION_ORDER)
})

test('apply waits for systemPrompt through ctx.inject when it comes up later', () => {
  const sections = []
  const service = { section: section => { sections.push(section); return () => {} } }
  let injected = null
  const ctx = baseCtx({
    inject: (deps, callback) => { injected = { deps, callback } },
  })
  apply(ctx)
  assert.equal(sections.length, 0)
  assert.deepEqual(injected.deps, ['systemPrompt'])
  // The inject callback receives a scoped context, not the service itself.
  const scope = {
    get: name => (name === 'systemPrompt' ? service : undefined),
    effect: fn => { fn(); return () => {} },
  }
  injected.callback(scope)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, PROMPT_SECTION_NAME)
})

test('apply still registers tools when systemPrompt is unavailable', () => {
  const registered = []
  const ctx = baseCtx({ tools: { register: tool => { registered.push(tool); return () => {} } } })
  assert.doesNotThrow(() => apply(ctx))
  assert.deepEqual(registered.map(tool => tool.name).sort(), ['xmarket_inspect', 'xmarket_install', 'xmarket_search'])
})

test('xmarket_search description and empty result point to the community-market fallback', () => {
  const [searchTool] = buildToolDefinitions({ search: async () => ({}), inspect: async () => ({}) })
  assert.match(searchTool.description, /plugin_market/)
  assert.match(searchTool.description, /does NOT include the DSH community plugin market/i)
  const empty = renderSearchText({ total: 0, shown: 0, results: [], note: '' })
  assert.match(empty, /没有匹配的条目/)
  assert.match(empty, /plugin_market/)
})
