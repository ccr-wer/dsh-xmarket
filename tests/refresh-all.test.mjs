import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const execFileAsync = promisify(execFile)
import { pathToFileURL } from 'node:url'
import test from 'node:test'

// Regression: refreshAll used to call targets.map(loadSourceSafe), which passed
// the array index as dataDir. ZIP sources then crashed with a path-type error.
// Exercise the real refreshAll in an isolated process with an isolated HOME.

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

test('refreshAll loads zip sources without leaking array index as dataDir', async () => {
  const zip = buildZip([
    { name: '.codebuddy-plugin/marketplace.json', data: JSON.stringify({ plugins: [{ name: 'demo' }] }) },
  ])
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/zip' })
    res.end(zip)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const url = `http://127.0.0.1:${server.address().port}/market.zip`

  const home = await mkdtemp(join(tmpdir(), 'xm-refresh-'))
  try {
    const source = { id: 'zip-demo', kind: 'zip', label: 'demo', market: 'workbuddy', input: url, url }
    await writeFile(join(home, 'sources.json'), JSON.stringify({ sources: [source], hidden: [] }))
    const moduleUrl = pathToFileURL(join(process.cwd(), 'lib/index.js')).href
    const script = `
      import { __test__ } from ${JSON.stringify(moduleUrl)}
      const r = await __test__.refreshAll({ sources: [{
        id: 'zip-demo', kind: 'zip', label: 'demo', market: 'workbuddy', input: ${JSON.stringify(url)}, url: ${JSON.stringify(url)},
      }], hidden: [] })
      const s = r.sources[0]
      console.log(JSON.stringify({ count: s.count, status: s.status, error: s.error }))
    `
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: { ...process.env, DSH_XMARKET_HOME: home },
    })
    const result = JSON.parse(stdout.trim())
    assert.equal(result.status, 'ok')
    assert.equal(result.count, 1)
    assert.equal(result.error, '')
  } finally {
    await new Promise(done => server.close(done))
    await rm(home, { recursive: true, force: true })
  }
})
