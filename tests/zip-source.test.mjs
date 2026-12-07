import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_SOURCES,
  detectBuiltinSources,
  loadSourceSafe,
  makeSource,
  materializeEntry,
  refreshSource,
} from '../lib/core/marketplace.js'

// Build a minimal store-method zip so tests never need a real archive or network.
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
    lh.writeUInt16LE(0, 8) // store
    lh.writeUInt32LE(dataBuf.length, 18)
    lh.writeUInt32LE(dataBuf.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    locals.push(lh, nameBuf, dataBuf)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0, 10) // store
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

async function withZipServer(buffer, fn) {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/zip' })
    res.end(buffer)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${server.address().port}/market.zip`
  try {
    return await fn(url)
  } finally {
    await new Promise(done => server.close(done))
  }
}

const MARKET = JSON.stringify({
  plugins: [{ name: 'demo', source: './plugins/demo' }],
})

test('zip URL is recognized as a zip source', () => {
  const source = makeSource('https://example.test/market.zip', { market: 'workbuddy' })
  assert.equal(source.kind, 'zip')
  assert.equal(source.market, 'workbuddy')
  assert.match(source.url, /\.zip$/)
})

test('default sources cover all official WorkBuddy markets', () => {
  const ids = DEFAULT_SOURCES.map(item => item.id)
  for (const id of [
    'claude-official',
    'codebuddy-official-zip',
    'cb-teams-marketplace',
    'codebuddy-connectors',
    'workbuddy-wecom-unified',
  ]) {
    assert.ok(ids.includes(id), `缺少默认源 ${id}`)
  }
})

test('zip marketplace loads entries and materializes a plugin', async () => {
  const buffer = buildZip([
    { name: '.codebuddy-plugin/marketplace.json', data: MARKET },
    { name: 'plugins/demo/plugin.json', data: JSON.stringify({ name: 'demo' }) },
  ])
  await withZipServer(buffer, async url => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xm-zip-ok-'))
    const source = makeSource(url, { id: 'zip-demo', market: 'workbuddy' })
    const result = await loadSourceSafe(source, dataDir)
    assert.equal(result.source.status, 'ok')
    assert.equal(result.source.count, 1)
    assert.equal(result.entries[0].name, 'demo')
    const { loaded, entries } = await refreshSource(source, dataDir)
    const root = await materializeEntry({ source, loaded, entry: entries[0], dataDir })
    const pluginJson = await readFile(join(root, 'plugin.json'), 'utf8')
    assert.equal(JSON.parse(pluginJson).name, 'demo')
    await rm(dataDir, { recursive: true, force: true })
  })
})

test('zip-slip entries are rejected', async () => {
  const buffer = buildZip([
    { name: '.codebuddy-plugin/marketplace.json', data: MARKET },
    { name: '../evil.txt', data: 'oops' },
  ])
  await withZipServer(buffer, async url => {
    const dataDir = await mkdtemp(join(tmpdir(), 'xm-zip-slip-'))
    const source = makeSource(url, { id: 'zip-slip', market: 'workbuddy' })
    const result = await loadSourceSafe(source, dataDir)
    assert.equal(result.source.status, 'error')
    assert.match(result.source.error, /越界|绝对路径/)
    await rm(dataDir, { recursive: true, force: true })
  })
})

test('builtin sources are discovered from WorkBuddy state without hardcoded paths', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'xm-builtin-'))
  const builtinDir = join(dataDir, 'builtin')
  await mkdir(builtinDir, { recursive: true })
  const stateFile = join(dataDir, 'known_marketplaces.json')
  await writeFile(stateFile, JSON.stringify({
    'workbuddy-builtin': {
      type: 'directory',
      installLocation: builtinDir,
    },
  }))
  const previous = process.env.DSH_XMARKET_WORKBUDDY_MARKETPLACES
  process.env.DSH_XMARKET_WORKBUDDY_MARKETPLACES = stateFile
  try {
    const found = await detectBuiltinSources()
    assert.equal(found.length, 1)
    assert.equal(found[0].kind, 'local')
    assert.equal(found[0].dir, resolve(builtinDir))
    assert.equal(found[0].market, 'workbuddy')
  } finally {
    if (previous === undefined) delete process.env.DSH_XMARKET_WORKBUDDY_MARKETPLACES
    else process.env.DSH_XMARKET_WORKBUDDY_MARKETPLACES = previous
    await rm(dataDir, { recursive: true, force: true })
  }
})
