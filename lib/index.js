import { lstat, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { bundleNameForEntry, convertPlugin, inspectPlugin } from './core/convert.js'
import {
  DATA_DIR,
  DEFAULT_SOURCES,
  detectBuiltinSources,
  detectCodexSources,
  detectLocalSkillSources,
  loadSourceSafe,
  makeSource,
  marketLabel,
  materializeEntry,
  mergeSources,
  queryQoderCatalog,
  searchQoderCatalog,
  refreshSource,
} from './core/marketplace.js'
import { buildPromptSection } from './core/prompt.js'
import {
  getProgressiveBootStatus,
  initProgressiveBootState,
  isGatedEntry,
  readProgressiveBootConfigSync,
  safeEntryDisabled,
  startProgressiveBoot,
  syncBundleGates,
  writeProgressiveBootConfig,
} from './core/progressive-boot.js'
import { exists, formatError, inside, readJson, safeName, writeJson } from './core/util.js'
import {
  buildToolDefinitions,
  clampLimit,
  detailEntry,
  searchEntries,
  summarizeEntry,
} from './core/tools.js'
const STATE_FILE = join(DATA_DIR, 'sources.json')
const CATALOG_FILE = join(DATA_DIR, 'catalog.json')
const PACKAGES_DIR = join(DATA_DIR, 'packages')
const BOOT_CONFIG_FILE = join(DATA_DIR, 'progressive-boot.json')
const MAX_BODY = 1024 * 1024

// Publish shared gate state at module evaluation time so rows imported after us
// already see a live state object. Config is read synchronously from local disk.
initProgressiveBootState(readProgressiveBootConfigSync(BOOT_CONFIG_FILE).enabled)

async function loadSettings() {
  const saved = await readJson(STATE_FILE, {})
  const hidden = new Set(Array.isArray(saved.hidden) ? saved.hidden : [])
  const detected = [
    ...await detectBuiltinSources(),
    ...await detectCodexSources(),
    ...await detectLocalSkillSources(),
  ]
  const merged = mergeSources(saved.sources)
  const byId = new Map(merged.map(source => [source.id, source]))
  for (const source of detected) {
    if (!byId.has(source.id)) byId.set(source.id, source)
  }
  const sources = [...byId.values()].filter(source => !hidden.has(source.id))
  return { sources, hidden: [...hidden] }
}

async function saveSettings(settings) {
  await writeJson(STATE_FILE, {
    sources: settings.sources,
    hidden: settings.hidden ?? [],
  })
}

// Bump when the shape/contents of catalog entries change in a way that needs
// one refresh after upgrading (v2: Codex entries gained descriptions from
// plugin.json).
const CATALOG_SCHEMA_VERSION = 2

async function loadCatalog() {
  const saved = await readJson(CATALOG_FILE, {})
  return {
    entries: Array.isArray(saved.entries) ? saved.entries : [],
    updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : null,
    schemaVersion: typeof saved.schemaVersion === 'number' ? saved.schemaVersion : 0,
  }
}

async function saveCatalog(entries, updatedAt = new Date().toISOString()) {
  await writeJson(CATALOG_FILE, { entries, updatedAt, schemaVersion: CATALOG_SCHEMA_VERSION })
}

const DEFAULT_AUTO_REFRESH_MS = 6 * 60 * 60 * 1000

// How long a snapshot catalogue may age before it is refreshed again. Set
// DSH_XMARKET_AUTO_REFRESH_MS=0 to keep manual refresh only.
export function autoRefreshMs() {
  const raw = process.env.DSH_XMARKET_AUTO_REFRESH_MS
  if (raw === undefined || String(raw).trim() === '') return DEFAULT_AUTO_REFRESH_MS
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_AUTO_REFRESH_MS
}

export function isCatalogStale(catalog, now = Date.now(), ttl = autoRefreshMs()) {
  if (ttl <= 0) return false
  if (typeof catalog?.schemaVersion === 'number' && catalog.schemaVersion < CATALOG_SCHEMA_VERSION) return true
  if (typeof catalog?.updatedAt !== 'string' || catalog.updatedAt === '') return true
  const stamp = Date.parse(catalog.updatedAt)
  return !Number.isFinite(stamp) || now - stamp >= ttl
}

// Local skill folders change whenever the user downloads a cloud skill. Scanning
// them is filesystem-only and cheap, so every state read refreshes them in place
// instead of waiting for a manual catalogue refresh.
async function planLocalSkillSync(settings, catalog, dataDir = DATA_DIR) {
  const localSources = settings.sources.filter(source => source.kind === 'local-skills')
  if (localSources.length === 0) return { settings, catalog, changed: false, sourcesChanged: false }
  const results = await Promise.all(localSources.map(source => loadSourceSafe(source, dataDir)))
  const byId = new Map(results.map(result => [result.source.id, result.source]))
  const nextSources = settings.sources.map(source => byId.get(source.id) ?? source)
  const localIds = new Set(localSources.map(source => source.id))
  const previousLocal = catalog.entries.filter(entry => localIds.has(entry.sourceId))
  const nextLocal = results.flatMap(result => result.entries)
  const changed = JSON.stringify(previousLocal) !== JSON.stringify(nextLocal)
  const sourcesChanged = JSON.stringify(settings.sources) !== JSON.stringify(nextSources)
  return {
    settings: { ...settings, sources: nextSources },
    catalog: changed ? { entries: [...catalog.entries.filter(entry => !localIds.has(entry.sourceId)), ...nextLocal], updatedAt: catalog.updatedAt, schemaVersion: catalog.schemaVersion } : catalog,
    changed,
    sourcesChanged,
  }
}

async function loadSyncedState({ persist = false } = {}) {
  const settings = await loadSettings()
  const catalog = await loadCatalog()
  const synced = await planLocalSkillSync(settings, catalog)
  if (persist) {
    if (synced.sourcesChanged) await saveSettings(synced.settings)
    if (synced.changed) await saveCatalog(synced.catalog.entries, synced.catalog.updatedAt ?? new Date().toISOString())
  }
  return synced
}

// Kick off one background refresh when the snapshot is stale. The call returns
// as soon as the refresh has started; readers keep serving the old catalogue
// until the new one is written.
let backgroundRefresh = null
async function maybeAutoRefresh() {
  if (autoRefreshMs() <= 0) return false
  if (backgroundRefresh !== null) return true
  const catalog = await loadCatalog()
  if (!isCatalogStale(catalog)) return false
  backgroundRefresh = (async () => {
    try {
      const settings = await loadSettings()
      await refreshAll(settings)
    } catch {
      // A failed background refresh leaves the previous catalogue in place.
    } finally {
      backgroundRefresh = null
    }
  })()
  return true
}

function sanitizeSource(source) {
  return {
    id: source.id,
    label: source.label,
    market: source.market,
    marketLabel: marketLabel(source.market),
    kind: source.kind,
    input: source.input,
    count: source.count ?? 0,
    live: source.live === true,
    liveCounts: source.liveCounts ?? null,
    status: source.status ?? 'idle',
    error: source.error ?? '',
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

// GET routes take their arguments from the query string, so they arrive through
// the same `body` object the POST handlers already use.
function queryOf(url) {
  const text = String(url ?? '')
  const mark = text.indexOf('?')
  if (mark < 0) return {}
  const params = new URLSearchParams(text.slice(mark + 1))
  const out = {}
  for (const [key, value] of params.entries()) out[key] = value
  return out
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(text)
}

async function listInstalled(manager) {
  try {
    const bundles = await manager.listBundles()
    return Object.fromEntries(bundles
      .filter(bundle => bundle.name.startsWith('dsh-xmarket-'))
      .map(bundle => [bundle.name, bundle.version ?? '']))
  } catch {
    return {}
  }
}

function publicEntry(entry, installed) {
  const bundle = bundleNameForEntry(entry)
  return {
    ...entry,
    bundle,
    installed: Object.prototype.hasOwnProperty.call(installed, bundle),
    installedVersion: installed[bundle] ?? '',
  }
}

// skills.json embeds every skill body, so parsing it just to show names would read
// megabytes. Each registration starts with {"name": "..."} and quotes inside a body
// are escaped, so a regex over the raw text is enough.
export function skillNamesFrom(raw) {
  const names = []
  const pattern = /\{\s*"name":\s*"((?:[^"\\]|\\.)*)"/g
  let match
  while ((match = pattern.exec(String(raw))) !== null) {
    if (match[1] !== '' && !names.includes(match[1])) names.push(match[1])
    if (names.length >= 60) break
  }
  return names
}

// State is re-read after every action, and a skills.json can hold hundreds of KB of
// skill bodies. Cache the extracted names by file version so only the first read
// pays for it.
const skillNameCache = new Map()

async function skillNamesOf(dir) {
  const file = join(dir, 'skills.json')
  const info = await stat(file).catch(() => null)
  if (info === null) return []
  const key = `${file}:${info.mtimeMs}:${info.size}`
  const cached = skillNameCache.get(key)
  if (cached !== undefined) return cached
  const raw = await readFile(file, 'utf8').catch(() => '')
  const names = skillNamesFrom(raw)
  if (skillNameCache.size > 200) skillNameCache.clear()
  skillNameCache.set(key, names)
  return names
}

// What the management view needs: the generated bundles on disk joined with what
// the host actually registered. A directory can exist without being registered
// (failed install, or an uninstall that left the copy behind), and those orphans
// are invisible in the catalogue, so they get listed here too.
export async function listInstalledBundles(manager, packagesDir = PACKAGES_DIR, known = null) {
  const installed = known ?? await listInstalled(manager)
  let children = []
  try {
    children = await readdir(packagesDir, { withFileTypes: true })
  } catch {
    return []
  }
  const bundles = []
  for (const child of children) {
    if (!child.isDirectory()) continue
    const dir = join(packagesDir, child.name)
    const meta = await readJson(join(dir, 'xmarket-meta.json'), null)
    const bundle = String(meta?.packageName ?? '')
    if (meta === null || typeof meta !== 'object' || !bundle.startsWith('dsh-xmarket-')) continue
    bundles.push({
      bundle,
      name: String(meta.sourceName ?? child.name),
      market: String(meta.sourceMarket ?? ''),
      version: String(meta.version ?? installed[bundle] ?? ''),
      installedVersion: installed[bundle] ?? '',
      registered: Object.prototype.hasOwnProperty.call(installed, bundle),
      skills: Number(meta.skills ?? 0) || 0,
      commands: Number(meta.commands ?? 0) || 0,
      agents: Number(meta.agents ?? 0) || 0,
      agentPresets: Number(meta.agentPresets ?? 0) || 0,
      subagentTool: String(meta.subagentTool ?? ''),
      hooks: Number(meta.hooks ?? 0) || 0,
      mcp: Number(meta.mcp ?? 0) || 0,
      mcpEnabled: Number(meta.mcpEnabled ?? 0) || 0,
      mcpExcluded: Number(meta.mcpExcluded ?? 0) || 0,
      mcpServers: Array.isArray(meta.mcpServers)
        ? meta.mcpServers.map(server => String(server?.name ?? '')).filter(Boolean)
        : [],
      generatedAt: typeof meta.generatedAt === 'string' ? meta.generatedAt : '',
      sourceEntryId: String(meta.sourceEntryId ?? ''),
      packageDir: dir,
      skillNames: await skillNamesOf(dir),
    })
  }
  bundles.sort((a, b) => String(b.generatedAt).localeCompare(String(a.generatedAt)))
  return bundles
}

async function bundlePackageDir(bundle, packagesDir = PACKAGES_DIR) {
  let children = []
  try {
    children = await readdir(packagesDir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const child of children) {
    if (!child.isDirectory()) continue
    const dir = join(packagesDir, child.name)
    const meta = await readJson(join(dir, 'xmarket-meta.json'), null)
    if (String(meta?.packageName ?? '') === bundle) return dir
  }
  return null
}

// Only ever delete a direct child of packages/, and only when it is a real
// directory: a symlink there could otherwise point anywhere on disk.
export async function removePackageDir(dir, packagesDir = PACKAGES_DIR) {
  const root = resolve(packagesDir)
  const target = resolve(dir)
  if (target === root || !inside(root, target)) return false
  const info = await lstat(target).catch(() => null)
  if (info === null || info.isSymbolicLink() || !info.isDirectory()) return false
  await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  return true
}

async function statePayload(manager) {
  const synced = await loadSyncedState({ persist: true })
  const settings = synced.settings
  const catalog = synced.catalog
  const installed = await listInstalled(manager)
  const installedBundles = await listInstalledBundles(manager, PACKAGES_DIR, installed)
  // A live source never contributes snapshot rows. Older releases did write the
  // curated 31 into the catalog, so drop anything left behind by those builds.
  const liveIds = new Set(settings.sources.filter(source => source.kind === 'qoder-api').map(source => source.id))
  const entries = catalog.entries.filter(entry => !liveIds.has(entry.sourceId))
  const stale = isCatalogStale(catalog)
  const refreshing = stale ? await maybeAutoRefresh() : false
  return {
    ok: true,
    dataDir: DATA_DIR,
    defaults: DEFAULT_SOURCES,
    sources: settings.sources.map(sanitizeSource),
    entries: entries.map(entry => publicEntry(entry, installed)),
    installed,
    installedBundles,
    updatedAt: catalog.updatedAt,
    stale,
    refreshing,
    autoRefreshMs: autoRefreshMs(),
    progressiveBoot: {
      enabled: readProgressiveBootConfigSync(BOOT_CONFIG_FILE).enabled,
      runtime: getProgressiveBootStatus(),
    },
  }
}

async function refreshAll(settings, sourceId = null) {
  const targets = sourceId === null ? settings.sources : settings.sources.filter(source => source.id === sourceId)
  const results = await Promise.all(targets.map(source => loadSourceSafe(source, DATA_DIR)))
  const resultById = new Map(results.map(result => [result.source.id, result]))
  const nextSources = settings.sources.map(source => resultById.get(source.id)?.source ?? source)
  let entries = []
  if (sourceId === null) {
    entries = results.flatMap(result => result.entries)
  } else {
    const previous = (await loadCatalog()).entries.filter(entry => entry.sourceId !== sourceId)
    entries = [...previous, ...results.flatMap(result => result.entries)]
  }
  await saveSettings({ ...settings, sources: nextSources })
  await saveCatalog(entries)
  return { sources: nextSources, entries }
}

// A preview downloads the plugin so it can be analyzed. If the user decides not to
// install, that copy is dead weight, so allow dropping it — but only inside the two
// directories a preview can create, never the roots themselves.
const CACHE_ROOTS = [join(DATA_DIR, 'cache'), join(DATA_DIR, 'work')]

function discardable(cachePath) {
  const raw = String(cachePath ?? '').trim()
  // resolve('') silently becomes cwd; if the process happens to run inside the
  // cache tree that would turn an empty request into a destructive delete.
  if (raw === '') throw new Error('只能清理预览产生的缓存目录')
  const target = resolve(raw)
  for (const root of CACHE_ROOTS) {
    const base = resolve(root)
    if (target === base) throw new Error('不能清理缓存根目录')
    if (inside(base, target)) return target
  }
  throw new Error('只能清理预览产生的缓存目录')
}

async function findEntry(entryId) {
  const settings = await loadSettings()
  for (const source of settings.sources) {
    try {
      const { loaded, entries } = await refreshSource(source, DATA_DIR, { enrich: false })
      const entry = entries.find(item => item.id === entryId)
      if (entry !== undefined) return { source, loaded, entry }
    } catch {
      // A broken source does not prevent other sources from resolving the entry.
    }
  }
  return null
}

// Entries from a live catalogue are never stored, so the client sends back the
// entry it is looking at. Only a live source may supply one, and the download
// address still has to be an http(s) archive.
async function liveEntry(body) {
  const candidate = body?.entry
  if (candidate === null || candidate === undefined || typeof candidate !== 'object') return null
  const settings = await loadSettings()
  const source = settings.sources.find(item => item.id === String(candidate.sourceId ?? ''))
  if (source === undefined || source.kind !== 'qoder-api') return null
  const spec = candidate.sourceSpec
  if (spec === null || spec === undefined) {
    // Connectors are inline MCP-only entries: there is nothing to download.
    if (candidate.kind !== 'connector') throw new Error('该条目的来源类型不支持')
  } else if (typeof spec !== 'object' || spec.source !== 'archive'
    || !/^https?:\/\//i.test(String(spec.url ?? ''))) {
    throw new Error('该条目的来源类型不支持')
  }
  if (!String(candidate.id ?? '').startsWith(`${source.id}:`)) throw new Error('条目与来源不匹配')
  return {
    source,
    loaded: { market: 'qoder', marketplacePath: 'qoder://', marketplaceUrl: '', branch: null, repoUrl: null },
    entry: candidate,
  }
}

async function resolveTarget(body) {
  const live = await liveEntry(body)
  if (live !== null) return live
  const entryId = String(body?.entryId ?? '')
  if (entryId === '') throw new Error('缺少 entryId')
  const resolved = await findEntry(entryId)
  if (resolved === null) throw new Error('目录中找不到该插件，请先刷新来源')
  return resolved
}

async function installEntry(manager, resolved, enableHooks, enableMcp) {
  if (!resolved.entry.importable) throw new Error(resolved.entry.reason || '该插件不可导入')
  const root = await materializeEntry({ ...resolved, dataDir: DATA_DIR })
  const built = await convertPlugin({
    root,
    entry: resolved.entry,
    dataDir: DATA_DIR,
    enableHooks: enableHooks === true,
    enableMcp: enableMcp === true,
    progressiveBoot: readProgressiveBootConfigSync(BOOT_CONFIG_FILE).enabled,
  })
  const result = await manager.installBundle(built.packageDir, {
    enabled: true,
    expected: { name: built.packageName, version: built.version },
  })
  if (result.application === 'failed' || result.application === 'cancelled') {
    const reason = result.error?.code ?? result.packageResult?.kind ?? result.application
    throw new Error(`DSH 安装失败：${reason}`)
  }
  return {
    entry: resolved.entry,
    bundle: built.packageName,
    skills: built.skills,
    commands: built.commands,
    agents: built.agents,
    agentPresets: built.agentPresets,
    subagentTool: built.subagentTool,
    hooks: built.hooks,
    hooksDetected: built.analysis?.hooksDetected === true,
    mcp: built.mcp,
    mcpEnabled: built.mcpEnabled,
    application: result.application,
    nextStep: result.application === 'restart-required' ? '需要重启 DSH 后生效' : '已生效',
  }
}

function localEntry(root) {
  const name = basename(root)
  return {
    id: `local:${safeName(name)}`,
    sourceId: 'local',
    sourceLabel: '本地目录',
    market: 'unknown',
    marketLabel: '本地目录',
    name,
    displayName: name,
    description: '从本地目录导入',
    version: '',
    repoUrl: '',
    sourceSpec: null,
    components: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    mcpAvailable: false,
    onlyMcp: false,
    importable: true,
    reason: '',
  }
}

async function importLocal(manager, localPath, enableHooks, enableMcp) {
  const root = String(localPath ?? '').trim()
  if (root === '') throw new Error('本地插件目录不能为空')
  if (!await exists(root)) throw new Error(`目录不存在：${root}`)
  const entry = localEntry(root)
  const built = await convertPlugin({
    root,
    entry,
    dataDir: DATA_DIR,
    enableHooks: enableHooks === true,
    enableMcp: enableMcp === true,
    progressiveBoot: readProgressiveBootConfigSync(BOOT_CONFIG_FILE).enabled,
  })
  const result = await manager.installBundle(built.packageDir, {
    enabled: true,
    expected: { name: built.packageName, version: built.version },
  })
  if (result.application === 'failed' || result.application === 'cancelled') {
    throw new Error(`DSH 安装失败：${result.error?.code ?? result.application}`)
  }
  return {
    bundle: built.packageName,
    skills: built.skills,
    commands: built.commands,
    agents: built.agents,
    agentPresets: built.agentPresets,
    subagentTool: built.subagentTool,
    mcp: built.mcp,
    mcpEnabled: built.mcpEnabled,
    application: result.application,
  }
}

export const name = 'dsh-xmarket'
export const inject = ['webServer', 'pluginManager', 'tools']

// Model-facing catalogue search. Snapshot entries come from catalog.json; the
// live Qoder catalogue is queried upstream for every call and never cached.
async function searchCatalogForModel(manager, args) {
  const synced = await loadSyncedState({ persist: true })
  const settings = synced.settings
  const catalog = synced.catalog
  void maybeAutoRefresh()
  const installed = await listInstalled(manager)
  const liveIds = new Set(settings.sources
    .filter(source => source.kind === 'qoder-api')
    .map(source => source.id))
  const snapshot = catalog.entries.filter(entry => !liveIds.has(entry.sourceId))
  const query = String(args?.query ?? '').trim()
  const market = String(args?.market ?? '').trim().toLowerCase()
  const kind = String(args?.kind ?? '').trim().toLowerCase()
  const limit = clampLimit(args?.limit)

  const local = searchEntries(snapshot, { query, market, kind, limit })
  let liveTotal = 0
  let liveEntries = []
  let note = ''
  const liveSource = settings.sources.find(source => source.kind === 'qoder-api')
  if (liveSource !== undefined && (market === '' || market === 'qoder')) {
    const kinds = kind !== '' ? [kind] : ['plugin', 'skill', 'connector']
    try {
      const pages = await Promise.all(kinds.map(one => queryQoderCatalog({
        sourceId: liveSource.id,
        kind: one,
        page: 1,
        pageSize: Math.min(60, Math.max(limit, 10)),
        keyword: query,
        includeCategories: false,
      })))
      for (const page of pages) {
        liveTotal += page.total
        liveEntries.push(...page.entries)
      }
    } catch (error) {
      liveEntries = []
      liveTotal = 0
      note = `Qoder 在线目录不可用：${formatError(error)}`
    }
  }

  const shown = local.entries.concat(liveEntries).slice(0, limit)
  return {
    total: local.total + liveTotal,
    shown: shown.length,
    results: shown.map(entry => summarizeEntry(entry, installed)),
    note,
  }
}

// Live Qoder entries are never stored, so both inspect and install resolve an
// id of the form `<sourceId>:<kind>:<name>` against the online catalogue.
async function findLiveCatalogEntry(settings, id) {
  const mark = id.indexOf(':')
  const sourceId = mark < 0 ? id : id.slice(0, mark)
  const live = settings.sources.find(source => source.id === sourceId && source.kind === 'qoder-api')
  if (live === undefined) return null

  const rest = id.slice(sourceId.length + 1)
  const sep = rest.indexOf(':')
  const kind = sep < 0 ? 'plugin' : rest.slice(0, sep)
  const name = sep < 0 ? rest : rest.slice(sep + 1)
  if (!['plugin', 'skill', 'connector'].includes(kind)) return null

  const page = await queryQoderCatalog({
    sourceId: live.id,
    kind,
    page: 1,
    pageSize: 60,
    keyword: name,
    includeCategories: false,
  })
  return page.entries.find(entry => entry.id === id)
    ?? page.entries.find(entry => entry.name === name)
    ?? null
}

async function inspectCatalogEntry(manager, args) {
  const id = String(args?.id ?? '').trim()
  if (id === '') throw new Error('缺少 id 参数')
  const synced = await loadSyncedState({ persist: true })
  const installed = await listInstalled(manager)

  const snapshot = synced.catalog.entries.find(entry => entry.id === id)
  if (snapshot !== undefined) return detailEntry(snapshot, installed)

  const found = await findLiveCatalogEntry(synced.settings, id)
  if (found === null) throw new Error(`找不到条目：${id}`)
  return detailEntry(found, installed)
}

// Model-facing install. It goes through the same resolveTarget / liveEntry
// validation as the settings page, so the model can only install entries the
// panel itself could install. MCP and Hooks stay opt-in: a connector-only entry
// cannot be installed without enableMcp.
async function installCatalogEntry(manager, args) {
  const id = String(args?.id ?? '').trim()
  if (id === '') throw new Error('缺少 id 参数')
  const enableMcp = args?.enableMcp === true
  const enableHooks = args?.enableHooks === true
  const before = await listInstalled(manager)

  const settings = await loadSettings()
  const mark = id.indexOf(':')
  const sourceId = mark < 0 ? id : id.slice(0, mark)
  let resolved
  if (settings.sources.some(source => source.id === sourceId && source.kind === 'qoder-api')) {
    const found = await findLiveCatalogEntry(settings, id)
    if (found === null) throw new Error(`找不到条目：${id}`)
    resolved = await liveEntry({ entry: found })
  } else {
    resolved = await resolveTarget({ entryId: id })
  }

  if (!enableMcp && (resolved.entry.kind === 'connector' || resolved.entry.onlyMcp === true)) {
    throw new Error('该条目只包含 MCP，安装时需传 enableMcp: true；请先征得用户同意')
  }

  const bundle = bundleNameForEntry(resolved.entry)
  const previousVersion = before[bundle] ?? ''
  const result = await installEntry(manager, resolved, enableHooks, enableMcp)
  return {
    id: String(resolved.entry.id ?? id),
    name: String(resolved.entry.name ?? ''),
    bundle: result.bundle,
    installed: true,
    upgraded: previousVersion !== '',
    previousVersion,
    version: String(resolved.entry.version ?? ''),
    skills: Number(result.skills) || 0,
    commands: Number(result.commands) || 0,
    agents: Number(result.agents) || 0,
    agentPresets: Number(result.agentPresets) || 0,
    subagentTool: String(result.subagentTool ?? ''),
    hooks: Number(result.hooks) || 0,
    hooksDetected: result.hooksDetected === true,
    mcp: Number(result.mcp) || 0,
    mcpEnabled: Number(result.mcpEnabled) || 0,
    hooksEnabled: enableHooks && Number(result.hooks) > 0,
    application: String(result.application ?? ''),
    nextStep: String(result.nextStep ?? ''),
  }
}

export async function applyProgressiveBootPreference(body, { configFile, packagesDir, loader } = {}) {
  const enabled = body?.enabled !== false
  await writeProgressiveBootConfig(configFile, enabled)
  const shared = initProgressiveBootState(enabled)
  if (!enabled) {
    // Disabling takes effect immediately too: release anything still deferred.
    shared.done = true
    try {
      if (loader && typeof loader.entries === 'function') {
        for (const entry of loader.entries()) {
          if (!isGatedEntry(entry) || !safeEntryDisabled(entry)) continue
          shared.released.add(entry.options.id)
          if (typeof entry.refresh === 'function') await entry.refresh()
        }
      }
    } catch { /* best effort */ }
  }
  const synced = packagesDir ? await syncBundleGates(packagesDir, enabled) : { scanned: 0, updated: 0 }
  return { ok: true, enabled, synced }
}

export function apply(ctx) {
  const manager = ctx.pluginManager
  const web = ctx.webServer

  const route = (path, method, handler) => {
    web.register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        if (req.method !== method) {
          sendJson(res, 405, { ok: false, error: `只支持 ${method}` })
          return
        }
        try {
          const body = method === 'POST' ? await readBody(req) : queryOf(req.url)
          sendJson(res, 200, await handler(body))
        } catch (error) {
          sendJson(res, 400, { ok: false, error: formatError(error) })
        }
      },
    })
  }

  route('/xmarket/api/state', 'GET', async () => statePayload(manager))

  // Progressive boot toggling. Writes only our own config file and generated
  // bundle patch files — never profile package.json / cordis.patch.yml (HMR).
  const loaderService = typeof ctx.get === 'function' ? ctx.get('loader') : ctx.loader
  // Only run in a real host with a loader service; test harnesses for routes
  // pass minimal mock ctx objects and must never touch real disk bundles.
  if (loaderService && typeof loaderService.entries === 'function') {
    startProgressiveBoot(ctx, { enabled: readProgressiveBootConfigSync(BOOT_CONFIG_FILE).enabled })
    syncBundleGates(PACKAGES_DIR, readProgressiveBootConfigSync(BOOT_CONFIG_FILE).enabled).catch(() => {})
  }

  route('/xmarket/api/progressive-boot', 'POST', async body => {
    const result = await applyProgressiveBootPreference(body, {
      configFile: BOOT_CONFIG_FILE,
      packagesDir: PACKAGES_DIR,
      loader: loaderService,
    })
    return { ...result, state: await statePayload(manager) }
  })

  // One page of the live Qoder catalogue. Paging, search and category filtering
  // all happen upstream so the settings page never holds 19k rows.
  route('/xmarket/api/qoder', 'GET', async query => {
    const settings = await loadSettings()
    const live = settings.sources.find(source => source.kind === 'qoder-api')
    if (live === undefined) throw new Error('没有启用 Qoder 在线目录来源')
    const installed = await listInstalled(manager)
    if (query.kind === 'all') {
      // One keyword across every live kind, so the single search box can surface
      // online entries next to the local snapshot without opening the Qoder tab.
      const result = await searchQoderCatalog({
        sourceId: live.id,
        keyword: query.keyword,
        perKind: query.perKind,
      })
      return {
        ok: true,
        data: {
          ...result,
          sourceId: live.id,
          sourceLabel: live.label,
          groups: result.groups.map(group => ({
            ...group,
            entries: group.entries.map(entry => publicEntry(entry, installed)),
          })),
          entries: result.entries.map(entry => publicEntry(entry, installed)),
        },
      }
    }
    const result = await queryQoderCatalog({
      sourceId: live.id,
      kind: query.kind,
      page: query.page,
      pageSize: query.pageSize,
      keyword: query.keyword,
      // The settings panel no longer has a category picker; skip the category
      // counts request. The model-facing tools never used them either.
      includeCategories: false,
    })
    return {
      ok: true,
      data: {
        ...result,
        sourceId: live.id,
        sourceLabel: live.label,
        entries: result.entries.map(entry => publicEntry(entry, installed)),
      },
    }
  })

  route('/xmarket/api/refresh', 'POST', async body => {
    // If a background auto-refresh is already running, let it finish first so
    // two refreshes never write the catalogue at the same time.
    if (backgroundRefresh !== null) await backgroundRefresh
    const settings = await loadSettings()
    await refreshAll(settings, typeof body.sourceId === 'string' ? body.sourceId : null)
    return await statePayload(manager)
  })

  route('/xmarket/api/sources', 'POST', async body => {
    const settings = await loadSettings()
    const source = makeSource(body.input, {
      label: typeof body.label === 'string' ? body.label : undefined,
      market: ['claude', 'workbuddy', 'qoder', 'cursor', 'codex'].includes(body.market) ? body.market : 'auto',
    })
    const nextSources = [...settings.sources.filter(item => item.id !== source.id), source]
    const hidden = settings.hidden.filter(id => id !== source.id)
    await saveSettings({ sources: nextSources, hidden })
    await refreshAll({ sources: nextSources, hidden })
    return await statePayload(manager)
  })

  route('/xmarket/api/sources/remove', 'POST', async body => {
    const id = String(body.id ?? '')
    const settings = await loadSettings()
    const nextSources = settings.sources.filter(source => source.id !== id)
    const hidden = [...new Set([...settings.hidden, id])]
    await saveSettings({ sources: nextSources, hidden })
    const catalog = await loadCatalog()
    await saveCatalog(catalog.entries.filter(entry => entry.sourceId !== id))
    return await statePayload(manager)
  })

  route('/xmarket/api/install', 'POST', async body => {
    const resolved = await resolveTarget(body)
    const result = await installEntry(manager, resolved, body.enableHooks === true, body.enableMcp === true)
    return { ok: true, ...result, state: await statePayload(manager) }
  })

  route('/xmarket/api/import-local', 'POST', async body => {
    const result = await importLocal(manager, body.path, body.enableHooks === true, body.enableMcp === true)
    return { ok: true, ...result, state: await statePayload(manager) }
  })

  route('/xmarket/api/uninstall', 'POST', async body => {
    const bundle = String(body.bundle ?? '')
    if (!bundle.startsWith('dsh-xmarket-')) throw new Error('只能卸载由 dsh-xmarket 生成的 Bundle')
    const result = await manager.removeBundle(bundle)
    if (result.application === 'failed') throw new Error(`卸载失败：${result.error?.code ?? 'unknown'}`)
    // Unregistering does not remove the generated copy, so drop it here. A locked
    // file must not turn a successful uninstall into an error; it stays visible in
    // the management view as an orphan and can be cleaned there.
    try {
      const dir = await bundlePackageDir(bundle)
      if (dir !== null) await removePackageDir(dir)
    } catch {
      // Left for the explicit cleanup action.
    }
    return { ok: true, result, state: await statePayload(manager) }
  })

  // Removes generated copies that the host no longer knows about. Pass a bundle
  // name to clean one card, omit it to sweep every orphan. Registered bundles are
  // never touched, and removePackageDir refuses anything outside packages/.
  route('/xmarket/api/installed/clean', 'POST', async body => {
    // Do not fall back to an empty set when the host cannot be read: that would
    // make every installed bundle look like an orphan and delete live copies.
    let registered
    try {
      const bundles = await manager.listBundles()
      registered = new Set(bundles.map(bundle => bundle.name))
    } catch {
      throw new Error('无法读取已注册的 Bundle 列表，已取消清理')
    }
    const only = String(body?.bundle ?? '')
    const removed = []
    let children = []
    try {
      children = await readdir(PACKAGES_DIR, { withFileTypes: true })
    } catch {
      children = []
    }
    for (const child of children) {
      if (!child.isDirectory()) continue
      const dir = join(PACKAGES_DIR, child.name)
      const meta = await readJson(join(dir, 'xmarket-meta.json'), null)
      const bundle = String(meta?.packageName ?? '')
      if (!bundle.startsWith('dsh-xmarket-')) continue
      if (registered.has(bundle)) continue
      if (only !== '' && only !== bundle) continue
      if (await removePackageDir(dir)) removed.push(bundle)
    }
    return { ok: true, removed, state: await statePayload(manager) }
  })

  // The management view needs a catalogue entry to re-import an installed bundle.
  // Snapshot entries already travel in state, but live Qoder entries are never
  // stored, so resolve those by asking the account catalogue for the exact name.
  route('/xmarket/api/installed/lookup', 'POST', async body => {
    const wanted = new Set(Array.isArray(body?.bundles) ? body.bundles.map(String).slice(0, 40) : [])
    const settings = await loadSettings()
    const live = settings.sources.find(source => source.kind === 'qoder-api')
    if (live === undefined || wanted.size === 0) return { ok: true, entries: {} }
    const installed = await listInstalled(manager)
    const items = await listInstalledBundles(manager, PACKAGES_DIR, installed)
    const entries = {}
    for (const item of items) {
      if (!wanted.has(item.bundle)) continue
      const prefix = `${live.id}:`
      if (!item.sourceEntryId.startsWith(prefix)) continue
      const rest = item.sourceEntryId.slice(prefix.length)
      const mark = rest.indexOf(':')
      if (mark < 0) continue
      const kind = rest.slice(0, mark)
      const name = rest.slice(mark + 1)
      if (!['plugin', 'skill', 'connector'].includes(kind) || name === '') continue
      try {
        const page = await queryQoderCatalog({
          sourceId: live.id,
          kind,
          page: 1,
          pageSize: 60,
          keyword: name,
          includeCategories: false,
        })
        const match = page.entries.find(entry => entry.id === item.sourceEntryId)
          ?? page.entries.find(entry => entry.name === name)
        if (match !== undefined) entries[item.bundle] = publicEntry(match, installed)
      } catch {
        // Missing login or an upstream error only hides update actions.
      }
    }
    return { ok: true, entries }
  })

  // Dry run: download and analyze without installing, so the UI can show exactly which
  // skills would be registered and which commands an MCP server would execute.
  route('/xmarket/api/inspect', 'POST', async body => {
    const enableHooks = body.enableHooks === true
    const enableMcp = body.enableMcp === true
    if (typeof body.path === 'string' && body.path.trim() !== '') {
      const root = body.path.trim()
      if (!await exists(root)) throw new Error(`目录不存在：${root}`)
      return { ok: true, ...(await inspectPlugin({ root, entry: localEntry(root), enableHooks, enableMcp })) }
    }
    if (String(body.entryId ?? '') === '' && body.entry === undefined) throw new Error('缺少 entryId 或 path')
    const resolved = await resolveTarget(body)
    const root = await materializeEntry({ ...resolved, dataDir: DATA_DIR })
    const preview = await inspectPlugin({ root, entry: resolved.entry, enableHooks, enableMcp })
    // Hand the cache location back so the UI can offer to drop it when the user
    // previews something and then decides against installing.
    return { ok: true, ...preview, cachePath: root }
  })

  // Drops what a preview left on disk. Installed bundles are unaffected: they live in
  // packages/ as a full copy, so clearing cache only means a later preview re-downloads.
  route('/xmarket/api/discard', 'POST', async body => {
    const target = discardable(body.cachePath)
    let removed = false
    if (await exists(target)) {
      await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      removed = true
    }
    return { ok: true, removed, state: await statePayload(manager) }
  })

  route('/xmarket/api/cache/clear', 'POST', async () => {
    const cleared = []
    for (const root of CACHE_ROOTS) {
      if (!await exists(root)) continue
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
        cleared.push(basename(root))
      } catch {
        // A locked subdirectory must not fail the whole sweep.
      }
    }
    return { ok: true, cleared, state: await statePayload(manager) }
  })

  // Reports whether the MCP service is reachable from a plugin and what it currently
  // holds, so a silent registration failure can be told apart from a healthy setup.
  route('/xmarket/api/diagnose', 'GET', async () => {
    let manager
    try {
      manager = typeof ctx.get === 'function' ? ctx.get('mcpManager') : ctx.mcpManager
    } catch {
      manager = undefined
    }
    const available = manager !== undefined && manager !== null
    let servers = null
    if (available && typeof manager.list === 'function') {
      try {
        servers = await manager.list()
      } catch (error) {
        servers = { error: formatError(error) }
      }
    }
    return {
      ok: true,
      mcpManager: {
        available,
        hasRegister: available && typeof manager.register === 'function',
        hasList: available && typeof manager.list === 'function',
        hasProbe: available && typeof manager.probe === 'function',
      },
      servers,
    }
  })

  ctx.effect(() => {
    void mkdir(DATA_DIR, { recursive: true })
    return () => {}
  }, 'dsh-xmarket data directory')

  // Model-facing tools: let a conversation search the catalogue instead of the
  // user paging through thousands of rows by hand.
  if (ctx.tools !== undefined && ctx.tools !== null && typeof ctx.tools.register === 'function') {
    const definitions = buildToolDefinitions({
      search: args => searchCatalogForModel(manager, args),
      inspect: args => inspectCatalogEntry(manager, args),
      install: args => installCatalogEntry(manager, args),
    })
    for (const definition of definitions) {
      ctx.effect(() => ctx.tools.register(definition), `dsh-xmarket tool ${definition.name}`)
    }
  }

  // System-prompt guidance: xmarket_search only covers the cross-market
  // catalogue, so a miss there must fall through to DSH's own community plugin
  // market (the built-in plugin_market tool). systemPrompt is an optional
  // service, so wire it both ways: it may already be up (ctx.get) or come up
  // later (ctx.inject). Reading ctx.systemPrompt directly throws when absent.
  const attachPrompt = systemPrompt => {
    if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.section !== 'function') {
      return () => {}
    }
    return systemPrompt.section(buildPromptSection())
  }
  const directPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (directPrompt !== undefined && directPrompt !== null) {
    ctx.effect(() => attachPrompt(directPrompt), 'dsh-xmarket system prompt')
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], scope => {
      const service = typeof scope.get === 'function' ? scope.get('systemPrompt') : scope.systemPrompt
      scope.effect(() => attachPrompt(service), 'dsh-xmarket system prompt')
    })
  }
}

export const __test__ = {
  DATA_DIR,
  PACKAGES_DIR,
  CACHE_ROOTS,
  autoRefreshMs,
  discardable,
  isCatalogStale,
  planLocalSkillSync,
  installCatalogEntry,
  installEntry,
  inspectCatalogEntry,
  importLocal,
  listInstalledBundles,
  refreshAll,
  removePackageDir,
  searchCatalogForModel,
  skillNamesFrom,
  statePayload,
}
