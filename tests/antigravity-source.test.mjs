// Antigravity (Google, 反重力) plugin marketplaces: the gstatic catalogs use
// { type: 'archive', url, sha256 } sources and plugins keep MCP servers in
// mcp_config.json with serverUrl for remote endpoints.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { analyzePlugin, convertPlugin } from '../lib/core/convert.js'
import {
  DEFAULT_SOURCES,
  LOCAL_SKILL_CANDIDATES,
  loadSourceSafe,
  makeSource,
  marketLabel,
  materializeEntry,
} from '../lib/core/marketplace.js'

function buildZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const dataBuf = Buffer.from(data, 'utf8')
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

test('Antigravity sources are registered with the gstatic catalog URLs', () => {
  assert.equal(marketLabel('antigravity'), 'Antigravity')
  const official = DEFAULT_SOURCES.find(item => item.id === 'antigravity-official')
  const partners = DEFAULT_SOURCES.find(item => item.id === 'antigravity-partners')
  assert.equal(official.market, 'antigravity')
  assert.equal(official.input, 'https://www.gstatic.com/antigravity/plugins/marketplace.json')
  assert.equal(partners.market, 'antigravity')
  assert.equal(partners.input, 'https://www.gstatic.com/antigravity/plugins-partners/marketplace.json')
  assert.ok(LOCAL_SKILL_CANDIDATES.some(item => item.dir === '.gemini/config/skills' && item.market === 'antigravity'))
})

test('Antigravity catalog entries convert archive sources and mcp_config.json', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-antigravity-data-'))
  t.after(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })

  const zip = buildZip([
    {
      name: 'plugin.json',
      data: JSON.stringify({
        name: 'alpha',
        displayName: 'Alpha Plugin',
        version: '1.2.3',
        description: 'Antigravity demo plugin',
        author: { name: 'Demo Team' },
        license: 'Apache-2.0',
      }),
    },
    {
      name: 'skills/alpha-skill/SKILL.md',
      data: '---\nname: alpha-skill\ndescription: Do alpha things\n---\n\nBody\n',
    },
    {
      name: 'mcp_config.json',
      data: JSON.stringify({
        mcpServers: {
          local_tool: { command: 'npx', args: ['-y', 'local-mcp'] },
          remote_tool: { serverUrl: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } },
        },
      }),
    },
  ])
  const sha256 = createHash('sha256').update(zip).digest('hex')

  const server = createServer((req, res) => {
    if (req.url === '/marketplace.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        name: 'antigravity-plugins-official',
        description: 'Antigravity plugins marketplace catalog.',
        plugins: [{
          name: 'alpha',
          displayName: 'Alpha Plugin',
          version: '1.2.3',
          description: 'Antigravity demo plugin',
          author: { name: 'Demo Team' },
          license: 'Apache-2.0',
          source: { type: 'archive', url: `http://127.0.0.1:${server.address().port}/alpha.zip`, sha256 },
        }],
      }))
      return
    }
    if (req.url === '/alpha.zip') {
      res.writeHead(200, { 'content-type': 'application/zip' })
      res.end(zip)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(async () => {
    await new Promise(done => server.close(done))
  })

  const catalogUrl = `http://127.0.0.1:${server.address().port}/marketplace.json`
  const source = makeSource(catalogUrl, { id: 'antigravity-official', label: 'Antigravity 官方插件市场', market: 'antigravity' })
  assert.equal(source.kind, 'url')
  assert.equal(source.market, 'antigravity')

  const loadedResult = await loadSourceSafe(source, dataDir)
  assert.equal(loadedResult.source.status, 'ok', loadedResult.source.error)
  assert.equal(loadedResult.entries.length, 1)
  const entry = loadedResult.entries[0]
  assert.equal(entry.id, 'antigravity-official:alpha')
  assert.equal(entry.market, 'antigravity')
  assert.equal(entry.marketLabel, 'Antigravity')
  assert.equal(entry.displayName, 'Alpha Plugin')
  assert.equal(entry.version, '1.2.3')
  assert.equal(entry.author, 'Demo Team')
  assert.equal(entry.license, 'Apache-2.0')
  // { type: 'archive' } is normalized to the internal { source: 'archive' } shape.
  assert.equal(entry.sourceSpec.source, 'archive')
  assert.equal(entry.sourceSpec.sha256, sha256)
  assert.equal(entry.importable, true)

  const pluginRoot = await materializeEntry({
    entry,
    source: loadedResult.source,
    loaded: loadedResult.loaded,
    dataDir,
  })
  const analysis = await analyzePlugin({ root: pluginRoot, entry, enableHooks: false })
  assert.equal(analysis.skills.length, 1)
  assert.equal(analysis.mcpCount, 2)
  assert.ok(analysis.mcpOrigins.includes('mcp_config.json'))

  const built = await convertPlugin({ root: pluginRoot, entry, dataDir, enableHooks: false, enableMcp: true })
  assert.equal(built.skills, 1)
  assert.equal(built.mcp, 2)
  assert.equal(built.mcpEnabled, 2)
  const servers = JSON.parse(await readFile(join(built.packageDir, 'mcp.json'), 'utf8'))
  const remote = servers.find(item => item.entry.url !== undefined)
  assert.equal(remote.entry.url, 'https://mcp.example.com/mcp')
  assert.equal(remote.entry.headers.Authorization, 'Bearer x')
  const local = servers.find(item => item.entry.command !== undefined)
  assert.equal(local.entry.command, 'npx')
})

test('Antigravity archive sha256 mismatch is rejected', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-antigravity-sha-'))
  t.after(async () => {
    await rm(dataDir, { recursive: true, force: true })
  })
  const zip = buildZip([{ name: 'plugin.json', data: JSON.stringify({ name: 'beta' }) }])
  const server = createServer((req, res) => {
    if (req.url === '/beta.zip') {
      res.writeHead(200, { 'content-type': 'application/zip' })
      res.end(zip)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(async () => {
    await new Promise(done => server.close(done))
  })
  const entry = {
    id: 'antigravity-official:beta',
    sourceId: 'antigravity-official',
    name: 'beta',
    market: 'antigravity',
    sourceSpec: {
      source: 'archive',
      url: `http://127.0.0.1:${server.address().port}/beta.zip`,
      sha256: '0'.repeat(64),
    },
  }
  await assert.rejects(
    materializeEntry({ entry, source: { id: 'antigravity-official', kind: 'url' }, loaded: {}, dataDir }),
    /sha256 校验失败/,
  )
})
