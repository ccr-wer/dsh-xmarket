import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzePlugin, convertPlugin } from '../lib/core/convert.js'
import { bundleNameForEntry } from '../lib/core/convert.js'
import {
  DEFAULT_SOURCES,
  loadSourceSafe,
  makeSource,
  materializeEntry,
  mergeSources,
  queryQoderCatalog,
  refreshSource,
  searchQoderCatalog,
} from '../lib/core/marketplace.js'

// Minimal store-method zip builder so these tests never touch the network.
function buildZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const dataBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0, 8)
    lh.writeUInt32LE(dataBuf.length, 18)
    lh.writeUInt32LE(dataBuf.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    locals.push(lh, nameBuf, dataBuf)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0, 10)
    ch.writeUInt32LE(dataBuf.length, 20)
    ch.writeUInt32LE(dataBuf.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE(offset, 42)
    centrals.push(ch, nameBuf)
    offset += lh.length + nameBuf.length + dataBuf.length
  }
  const localBuf = Buffer.concat(locals)
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(localBuf.length, 16)
  return Buffer.concat([localBuf, centralBuf, eocd])
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

// Serves a marketplace manifest plus the plugin archive it points at. Routes are
// built lazily so the manifest can embed the server's own base URL.
async function withQoderServer(buildRoutes, fn) {
  let routes = {}
  const server = createServer((req, res) => {
    const body = routes[req.url]
    if (body === undefined) {
      res.writeHead(404).end('not found')
      return
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    res.end(body)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  routes = buildRoutes(base)
  try {
    return await fn(base)
  } finally {
    await new Promise(done => server.close(done))
  }
}

const SKILL = '---\nname: demo-skill\ndescription: Qoder demo skill\n---\n\nBody.\n'

test('Qoder official market is a default source', () => {
  const source = DEFAULT_SOURCES.find(item => item.id === 'qoder-official')
  assert.ok(source, '缺少 Qoder 默认源')
  assert.equal(source.market, 'qoder')
  // The full catalogue needs the account token, so the default points at the
  // account API rather than the public (curated) marketplace.json.
  assert.equal(source.input, 'qoder://plugins')
})

test('Qoder market label is exposed through makeSource', () => {
  const source = makeSource('https://qoder.com/apphub/api/v1/marketplace/marketplace.json', { market: 'qoder' })
  assert.equal(source.kind, 'url')
  assert.equal(source.market, 'qoder')
})

test('archive entries are importable and materialize into a convertible plugin', async () => {
  // Wrapped in a single top-level folder on purpose: Qoder archives vary.
  const archive = buildZip([
    { name: 'demo/.qoder-plugin/plugin.json', data: JSON.stringify({
      name: 'demo',
      version: '1.0.0',
      description: 'demo plugin',
      skills: './skills/',
      mcpServers: './mcp.json',
    }) },
    { name: 'demo/skills/demo/SKILL.md', data: SKILL },
    { name: 'demo/mcp.json', data: JSON.stringify({
      mcpServers: { demo: { command: 'npx', args: ['-y', 'demo-mcp'] } },
    }) },
    { name: 'demo/README.md', data: '# demo\n' },
  ])
  const manifestFor = base => JSON.stringify({
    name: 'qoder-plugins',
    plugins: [{
      name: 'demo',
      description: 'demo plugin',
      version: '1.0.0',
      source: { source: 'archive', url: `${base}/archive.zip`, sha256: sha256(archive) },
    }],
  })

  await withQoderServer(base => ({
    '/marketplace.json': Buffer.from(manifestFor(base)),
    '/archive.zip': archive,
  }), async root => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xm-qoder-'))
    try {
      const source = makeSource(`${root}/marketplace.json`, { id: 'qoder-demo', market: 'qoder' })
      const { loaded, entries } = await refreshSource(source, dataDir)
      assert.equal(entries.length, 1)
      assert.equal(entries[0].market, 'qoder')
      assert.equal(entries[0].importable, true)
      assert.equal(entries[0].sourceDescription, `${root}/archive.zip`)

      const pluginRoot = await materializeEntry({ source, loaded, entry: entries[0], dataDir })
      // Single top-level folder is unwrapped, so the manifest sits at the root.
      const pluginJson = JSON.parse(await readFile(join(pluginRoot, '.qoder-plugin/plugin.json'), 'utf8'))
      assert.equal(pluginJson.name, 'demo')

      const entry = { ...entries[0], sourceSpec: null }
      const analysis = await analyzePlugin({ root: pluginRoot, entry, enableHooks: false })
      assert.equal(analysis.skills.length, 1)
      assert.equal(analysis.mcpCount, 1)

      const built = await convertPlugin({ root: pluginRoot, entry, dataDir, enableHooks: false })
      assert.equal(built.skills, 1)
      assert.equal(built.mcpExcluded, 1)
      assert.equal(built.mcpEnabled, 0)
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})

test('archive with a bad sha256 is rejected', async () => {
  const archive = buildZip([
    { name: '.qoder-plugin/plugin.json', data: JSON.stringify({ name: 'demo' }) },
  ])
  await withQoderServer(base => ({
    '/marketplace.json': Buffer.from(JSON.stringify({
      plugins: [{
        name: 'demo',
        version: '1.0.0',
        source: { source: 'archive', url: `${base}/archive.zip`, sha256: 'deadbeef' },
      }],
    })),
    '/archive.zip': archive,
  }), async root => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xm-qoder-bad-'))
    try {
      const source = makeSource(`${root}/marketplace.json`, { id: 'qoder-bad', market: 'qoder' })
      const { loaded, entries } = await refreshSource(source, dataDir)
      await assert.rejects(
        () => materializeEntry({ source, loaded, entry: entries[0], dataDir }),
        /sha256/,
      )
    } finally {
      await rm(dataDir, { recursive: true, force: true })
    }
  })
})

// ---- Qoder account catalogue (paginated, token-gated) ----------------------

function qoderItem(name, version = '1.0.0') {
  return {
    plugin_name: name,
    display_name: name.toUpperCase(),
    description: `${name} demo`,
    version,
    author: { name: 'Qoder' },
    category: 'developer-tools',
    download_url: `https://cdn.test/${name}-${version}.zip`,
    extra: { package_metadata: { file_hash: 'a'.repeat(64) } },
  }
}

async function withQoderApi(handler, fn) {
  const server = createServer((req, res) => {
    const result = handler(req)
    if (result === null) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 'UNAUTHORIZED' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  const previous = process.env.DSH_XMARKET_QODER_API
  process.env.DSH_XMARKET_QODER_API = base
  try {
    return await fn(base)
  } finally {
    if (previous === undefined) delete process.env.DSH_XMARKET_QODER_API
    else process.env.DSH_XMARKET_QODER_API = previous
    await new Promise(done => server.close(done))
  }
}

test('qoder:// input becomes an account catalogue source', () => {
  const source = makeSource('qoder://plugins', { id: 'qoder-official', market: 'qoder' })
  assert.equal(source.kind, 'qoder-api')
  assert.equal(source.market, 'qoder')
})

test('a live source keeps the snapshot empty and only reports totals', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  process.env.DSH_XMARKET_QODER_TOKEN = 'test-token'
  try {
    await withQoderApi(req => {
      if (req.headers.authorization !== 'Bearer test-token') return null
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname !== '/apphub/api/v1/extensions/categories') return null
      const kind = url.searchParams.get('extension_type')
      return { [kind]: [{ code: 'Coding', display_name_i18n: { 'zh-CN': '代码开发' }, count: kind === 'skill' ? 40 : 2 }] }
    }, async () => {
      const source = makeSource('qoder://plugins', { id: 'qoder-official', market: 'qoder' })
      const result = await loadSourceSafe(source, await mkdtemp(join(tmpdir(), 'xm-qoder-live-')))
      assert.equal(result.source.status, 'ok')
      assert.equal(result.source.live, true)
      assert.equal(result.source.count, 44)
      assert.deepEqual(result.source.liveCounts, { plugin: 2, skill: 40, connector: 2 })
      // Nothing lands in the snapshot: 19k rows must never reach catalog.json.
      assert.deepEqual(result.entries, [])
    })
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
  }
})

test('the live catalogue pages, filters and maps plugins', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  process.env.DSH_XMARKET_QODER_TOKEN = 'test-token'
  try {
    let lastQuery = null
    await withQoderApi(req => {
      if (req.headers.authorization !== 'Bearer test-token') return null
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/apphub/api/v1/extensions/categories') {
        const kind = url.searchParams.get('extension_type')
        return { [kind]: [{ code: 'Coding', display_name_i18n: { 'zh-CN': '代码开发' }, count: kind === 'skill' ? 40 : 2 }] }
      }
      if (url.pathname !== '/apphub/api/v1/plugins') return null
      lastQuery = url.searchParams
      const page = Number(url.searchParams.get('pagination.current_page') ?? '1')
      return page === 1
        ? { plugins: [qoderItem('alpha'), qoderItem('beta')], pages: { current_page: 1, next_page: 2, total_size: 3 } }
        : { plugins: [qoderItem('gamma')], pages: { current_page: 2, next_page: 2, total_size: 3 } }
    }, async () => {
      const first = await queryQoderCatalog({ sourceId: 'qoder-official', kind: 'plugin', page: 1, pageSize: 2, keyword: 'demo', category: 'Coding' })
      assert.equal(first.total, 3)
      assert.equal(first.pageCount, 2)
      assert.deepEqual(first.entries.map(entry => entry.name), ['alpha', 'beta'])
      assert.equal(lastQuery.get('keyword'), 'demo')
      assert.equal(lastQuery.get('category'), 'Coding')
      assert.equal(first.categories[0].label, '代码开发')
      for (const entry of first.entries) {
        assert.equal(entry.importable, true)
        assert.equal(entry.kind, 'plugin')
        assert.equal(entry.id, 'qoder-official:plugin:' + entry.name)
        assert.equal(entry.sourceSpec.source, 'archive')
        assert.equal(entry.sourceSpec.sha256, 'a'.repeat(64))
      }

      const second = await queryQoderCatalog({ sourceId: 'qoder-official', kind: 'plugin', page: 2, pageSize: 2 })
      assert.deepEqual(second.entries.map(entry => entry.name), ['gamma'])
    })
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
  }
})

test('skills are mapped as single-skill entries with their own identity', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  process.env.DSH_XMARKET_QODER_TOKEN = 'test-token'
  try {
    await withQoderApi(req => {
      if (req.headers.authorization !== 'Bearer test-token') return null
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/apphub/api/v1/extensions/categories') {
        return { skill: [{ code: 'Design', display_name_i18n: { 'zh-CN': '设计' }, count: 3 }] }
      }
      if (url.pathname !== '/apphub/api/v1/skills') return null
      assert.equal(url.searchParams.get('category_v2'), 'Design')
      return {
        skills: [{
          skill_name: 'frontend-design',
          skill_name_cn: '前端设计',
          description: 'design demo',
          version: '1.0.0',
          author: 'Qoder',
          category_v2: 'Design',
          download_url: 'https://cdn.test/frontend-design.zip',
        }],
        pages: { current_page: 1, next_page: 1, total_size: 3 },
      }
    }, async () => {
      const result = await queryQoderCatalog({ sourceId: 'qoder-official', kind: 'skill', page: 1, category: 'Design' })
      const entry = result.entries[0]
      assert.equal(entry.name, 'frontend-design')
      assert.equal(entry.displayName, '前端设计')
      assert.equal(entry.kind, 'skill')
      assert.equal(entry.id, 'qoder-official:skill:frontend-design')
      assert.deepEqual(entry.components, { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0 })
      assert.equal(entry.sourceSpec.sha256, '')
      assert.equal(bundleNameForEntry(entry), 'dsh-xmarket-qoder-official-frontend-design-skill')
    })
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
  }
})

test('merged search asks every kind with the same keyword and combines totals', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  process.env.DSH_XMARKET_QODER_TOKEN = 'test-token'
  try {
    const seen = []
    await withQoderApi(req => {
      if (req.headers.authorization !== 'Bearer test-token') return null
      const url = new URL(req.url, 'http://127.0.0.1')
      seen.push(url.pathname + '?' + url.searchParams.toString())
      if (url.pathname === '/apphub/api/v1/plugins') {
        assert.equal(url.searchParams.get('keyword'), 'overseas')
        assert.equal(url.searchParams.get('pagination.page_size'), '4')
        return {
          plugins: [qoderItem('overseas-content-creator', '1.0.3')],
          pages: { current_page: 1, total_size: 1 },
        }
      }
      if (url.pathname === '/apphub/api/v1/skills') {
        return {
          skills: [{
            skill_name: 'overseas-skill',
            skill_name_cn: '海外技能',
            description: 'demo',
            version: '1.0.0',
            category_v2: 'Design',
            download_url: 'https://cdn.test/overseas-skill.zip',
          }],
          pages: { current_page: 1, total_size: 2 },
        }
      }
      if (url.pathname === '/apphub/api/v1/connectors') {
        return {
          connectors: [{
            connector_name: 'web-search',
            display_name: 'Web Search',
            description: 'demo',
            version: '1.0.0',
            config: { mcp_servers: { web: { url: 'https://example.test/mcp' } } },
          }],
          pages: { current_page: 1, total_size: 1 },
        }
      }
      return null
    }, async () => {
      const result = await searchQoderCatalog({ sourceId: 'qoder-official', keyword: 'overseas', perKind: 4 })
      assert.equal(result.kind, 'all')
      assert.equal(result.keyword, 'overseas')
      assert.deepEqual(result.groups.map(group => group.kind), ['plugin', 'skill', 'connector'])
      assert.deepEqual(result.groups.map(group => group.total), [1, 2, 1])
      assert.equal(result.total, 4)
      assert.deepEqual(result.entries.map(entry => entry.name), ['overseas-content-creator', 'overseas-skill', 'web-search'])
      assert.deepEqual(result.entries.map(entry => entry.kind), ['plugin', 'skill', 'connector'])
      // Same keyword reaches all three kinds; merged search never asks for categories.
      assert.equal(seen.filter(line => line.includes('keyword=overseas')).length, 3)
      assert.ok(seen.every(line => !line.includes('categories')))
    })
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
  }
})

test('merged search reports every kind as failed when no login state exists', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  const previousFiles = process.env.DSH_XMARKET_QODER_AUTH_FILES
  process.env.DSH_XMARKET_QODER_TOKEN = ''
  process.env.DSH_XMARKET_QODER_AUTH_FILES = join(tmpdir(), 'xm-qoder-no-such-auth.json')
  try {
    const result = await searchQoderCatalog({ sourceId: 'qoder-official', keyword: 'demo' })
    assert.equal(result.total, 0)
    assert.deepEqual(result.entries, [])
    assert.equal(result.groups.length, 3)
    for (const group of result.groups) {
      assert.equal(group.total, 0)
      assert.match(group.error, /未找到可用的 Qoder 登录态/)
    }
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
    if (previousFiles === undefined) delete process.env.DSH_XMARKET_QODER_AUTH_FILES
    else process.env.DSH_XMARKET_QODER_AUTH_FILES = previousFiles
  }
})

test('an unauthorized account catalogue surfaces a login error', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  process.env.DSH_XMARKET_QODER_TOKEN = 'wrong-token'
  try {
    await withQoderApi(() => null, async () => {
      const source = makeSource('qoder://plugins', { id: 'qoder-official', market: 'qoder' })
      const result = await loadSourceSafe(source, await mkdtemp(join(tmpdir(), 'xm-qoder-401-')))
      assert.equal(result.source.status, 'error')
      assert.match(result.source.error, /登录态|401/)
    })
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
  }
})

test('missing login state is reported instead of crashing', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  const previousFiles = process.env.DSH_XMARKET_QODER_AUTH_FILES
  process.env.DSH_XMARKET_QODER_TOKEN = ''
  process.env.DSH_XMARKET_QODER_AUTH_FILES = join(tmpdir(), 'xm-qoder-no-such-auth.json')
  try {
    const source = makeSource('qoder://plugins', { id: 'qoder-official', market: 'qoder' })
    const result = await loadSourceSafe(source, await mkdtemp(join(tmpdir(), 'xm-qoder-noauth-')))
    assert.equal(result.source.status, 'error')
    assert.match(result.source.error, /未找到可用的 Qoder 登录态/)
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
    if (previousFiles === undefined) delete process.env.DSH_XMARKET_QODER_AUTH_FILES
    else process.env.DSH_XMARKET_QODER_AUTH_FILES = previousFiles
  }
})

test('a saved static Qoder source is upgraded to the account catalogue', () => {
  const merged = mergeSources([{
    id: 'qoder-official',
    label: 'Qoder 官方市场',
    market: 'qoder',
    kind: 'url',
    input: 'https://qoder.com/apphub/api/v1/marketplace/marketplace.json',
  }])
  const qoder = merged.find(item => item.id === 'qoder-official')
  assert.equal(qoder.kind, 'qoder-api')
  assert.equal(qoder.input, 'qoder://plugins')
})

test('a user-customised Qoder source is left alone', () => {
  const merged = mergeSources([{
    id: 'qoder-official',
    label: '我的 Qoder',
    market: 'qoder',
    kind: 'url',
    input: 'https://example.test/my-market.json',
  }])
  const qoder = merged.find(item => item.id === 'qoder-official')
  assert.equal(qoder.kind, 'url')
  assert.equal(qoder.input, 'https://example.test/my-market.json')
})

test('connectors map to inline MCP-only entries and can be inspected', async () => {
  const previousToken = process.env.DSH_XMARKET_QODER_TOKEN
  process.env.DSH_XMARKET_QODER_TOKEN = 'test-token'
  try {
    let sawSort = null
    await withQoderApi(req => {
      if (req.headers.authorization !== 'Bearer test-token') return null
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/apphub/api/v1/extensions/categories') {
        return {
          connector: [{
            code: 'cat-1', display_name_i18n: { 'zh-CN': '代码托管' }, count: 5,
          }],
        }
      }
      if (url.pathname !== '/apphub/api/v1/connectors') return null
      sawSort = url.searchParams.get('sort_by')
      return {
        connectors: [{
          connector_name: 'github',
          connector_name_cn: 'GitHub MCP',
          description: 'GitHub MCP server',
          version: '1.0.0',
          category: 'cat-1',
          config: {
            servers: [{ name: 'GitHub', auth_type: 'oauth' }],
            mcp_servers: { GitHub: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } },
          },
        }],
        pages: { current_page: 1, next_page: 1, total_size: 5 },
      }
    }, async () => {
      const result = await queryQoderCatalog({ sourceId: 'qoder-official', kind: 'connector', page: 1 })
      assert.equal(sawSort, 'comprehensive')
      assert.equal(result.categories[0].label, '代码托管')
      const entry = result.entries[0]
      assert.equal(entry.name, 'github')
      assert.equal(entry.displayName, 'GitHub MCP')
      assert.equal(entry.kind, 'connector')
      assert.equal(entry.id, 'qoder-official:connector:github')
      assert.equal(entry.onlyMcp, true)
      assert.equal(entry.mcpAvailable, true)
      assert.equal(entry.sourceSpec, null)
      assert.match(entry.description, /OAuth/)
      assert.equal(bundleNameForEntry(entry), 'dsh-xmarket-qoder-official-github-mcp')

      const dataDir = await mkdtemp(join(tmpdir(), 'xm-qoder-mcp-'))
      try {
        const root = await materializeEntry({
          source: makeSource('qoder://plugins', { id: 'qoder-official' }),
          loaded: { market: 'qoder' },
          entry,
          dataDir,
        })
        const analysis = await analyzePlugin({ root, entry, enableHooks: false })
        assert.equal(analysis.mcpCount, 1)
        assert.equal(analysis.skills.length, 0)
      } finally {
        await rm(dataDir, { recursive: true, force: true })
      }
    })
  } finally {
    if (previousToken === undefined) delete process.env.DSH_XMARKET_QODER_TOKEN
    else process.env.DSH_XMARKET_QODER_TOKEN = previousToken
  }
})
