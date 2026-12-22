// xmarket_install: model-facing install path. Runs the real install in an
// isolated data directory with a local-skills source, so validation, conversion
// and the manager.installBundle hand-off are all exercised without network.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const execFileAsync = promisify(execFile)

// Hide the shipped remote sources and point HOME at the temp directory, so the
// install never touches the network or the real machine's detected sources.
const DEFAULT_IDS = [
  'claude-official', 'workbuddy-community', 'codebuddy-official-zip',
  'cb-teams-marketplace', 'codebuddy-connectors', 'workbuddy-wecom-unified',
]
function childEnv(home) {
  return { ...process.env, DSH_XMARKET_HOME: home, HOME: home, USERPROFILE: home }
}

test('installCatalogEntry installs a catalogue entry and reports upgrades', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xm-install-tool-'))
  try {
    const home = join(root, 'home')
    const skillDir = join(root, 'skills', 'demo-skill')
    await mkdir(home, { recursive: true })
    await mkdir(skillDir, { recursive: true })
    await writeFile(join(skillDir, 'SKILL.md'), [
      '---',
      'name: demo-skill',
      'description: A demo skill for the install tool test',
      '---',
      '',
      '# Demo',
      '',
      'Body text.',
      '',
    ].join('\n'))
    const source = {
      id: 'local-skills-demo',
      kind: 'local-skills',
      label: 'Demo Skills',
      market: 'workbuddy',
      input: join(root, 'skills'),
      dir: join(root, 'skills'),
    }
    await writeFile(join(home, 'sources.json'), JSON.stringify({ sources: [source], hidden: DEFAULT_IDS }))

    const moduleUrl = pathToFileURL(join(process.cwd(), 'lib/index.js')).href
    const script = `
      import { __test__ } from ${JSON.stringify(moduleUrl)}
      const installed = new Map()
      const manager = {
        listBundles: async () => [...installed.entries()].map(([name, version]) => ({ name, version })),
        installBundle: async (dir, options) => {
          installed.set(options.expected.name, options.expected.version)
          return { application: 'reload-required' }
        },
      }
      const first = await __test__.installCatalogEntry(manager, { id: 'local-skills-demo:demo-skill' })
      const second = await __test__.installCatalogEntry(manager, { id: 'local-skills-demo:demo-skill' })
      console.log(JSON.stringify({ first, second }))
    `
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: childEnv(home),
    })
    const { first, second } = JSON.parse(stdout.trim())
    assert.equal(first.id, 'local-skills-demo:demo-skill')
    assert.equal(first.name, 'demo-skill')
    assert.ok(first.bundle.startsWith('dsh-xmarket-'))
    assert.equal(first.installed, true)
    assert.equal(first.upgraded, false)
    assert.equal(first.previousVersion, '')
    assert.equal(first.skills, 1)
    assert.equal(first.mcp, 0)
    assert.equal(first.mcpEnabled, 0)
    assert.equal(first.hooksEnabled, false)
    assert.equal(typeof first.application, 'string')
    assert.equal(typeof first.nextStep, 'string')
    assert.equal(second.upgraded, true)
    assert.notEqual(second.previousVersion, '')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('installCatalogEntry rejects an unknown entry id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xm-install-tool-'))
  try {
    const home = join(root, 'home')
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'sources.json'), JSON.stringify({ sources: [], hidden: DEFAULT_IDS }))
    const moduleUrl = pathToFileURL(join(process.cwd(), 'lib/index.js')).href
    const script = `
      import { __test__ } from ${JSON.stringify(moduleUrl)}
      const manager = { listBundles: async () => [], installBundle: async () => { throw new Error('must not be called') } }
      let message = ''
      try {
        await __test__.installCatalogEntry(manager, { id: 'nope:missing' })
      } catch (error) {
        message = error.message
      }
      console.log(JSON.stringify({ message }))
    `
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: childEnv(home),
    })
    const { message } = JSON.parse(stdout.trim())
    assert.match(message, /找不到/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
