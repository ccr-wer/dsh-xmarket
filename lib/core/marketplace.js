import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'
import {
  asArray,
  ensureDir,
  exists,
  formatError,
  inside,
  normalizeRelativePath,
  parseFrontmatter,
  readJson,
  safeName,
  toPosix,
  writeJson,
} from './util.js'

const execFileAsync = promisify(execFile)

const CLAUDE_PATHS = ['.claude-plugin/marketplace.json', 'marketplace.json']
const WORKBUDDY_PATHS = ['.codebuddy-plugin/marketplace.json', '.workbuddy-plugin/marketplace.json', 'marketplace.json']
const QODER_PATHS = ['.qoder-plugin/marketplace.json', 'marketplace.json']
const CURSOR_PATHS = ['.cursor-plugin/marketplace.json', 'marketplace.json']
const CODEX_PATHS = ['.agents/plugins/marketplace.json']

// Markets whose manifests are trusted to carry a "market" label. Anything else
// stays 'auto' so a user-added source is sniffed from its manifest instead.
const KNOWN_MARKETS = new Set(['claude', 'workbuddy', 'qoder', 'cursor', 'codex', 'antigravity'])

// Inputs shipped by earlier releases that have since been replaced. A saved
// source whose input matches one of these is upgraded to the current default.
const SUPERSEDED_INPUTS = new Map([
  ['qoder-official', ['https://qoder.com/apphub/api/v1/marketplace/marketplace.json']],
])

export const DATA_DIR = process.env.DSH_XMARKET_HOME
  ?? process.env.DSH_PLUGIN_BRIDGE_HOME
  ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'xmarket')

export const DEFAULT_SOURCES = [
  {
    id: 'claude-official',
    label: 'Claude 官方目录',
    market: 'claude',
    input: 'anthropics/claude-plugins-official',
  },
  {
    id: 'workbuddy-community',
    label: 'CodeBuddy 官方目录（GitHub 镜像）',
    market: 'workbuddy',
    input: 'masx200/codebuddy-plugins-official',
  },
  {
    id: 'codebuddy-official-zip',
    label: 'CodeBuddy 官方市场',
    market: 'workbuddy',
    input: 'https://download.codebuddy.cn/plugin-marketplace/codebuddy-plugins-official-4b0e84ee-8c54-42d6-8e66-8d41060750a7.zip',
  },
  {
    id: 'cb-teams-marketplace',
    label: 'CodeBuddy 团队市场',
    market: 'workbuddy',
    input: 'https://download.codebuddy.cn/plugin-marketplace/cb_teams_marketplace-de338e37-a9f8-420c-b110-650e8a928873.zip',
  },
  {
    id: 'codebuddy-connectors',
    label: 'CodeBuddy 连接器市场',
    market: 'workbuddy',
    input: 'https://download.codebuddy.ai/connector-agent-plugins/connector-plugins.zip',
  },
  {
    id: 'workbuddy-wecom-unified',
    label: 'WorkBuddy 企微能力市场',
    market: 'workbuddy',
    input: 'https://static.workbuddy.cn/wecom-skills/wecom-unified.zip',
  },
  {
    id: 'qoder-official',
    label: 'Qoder 官方市场（账号目录）',
    market: 'qoder',
    input: 'qoder://plugins',
  },
  {
    id: 'cursor-official',
    label: 'Cursor 官方目录',
    market: 'cursor',
    input: 'cursor/plugins',
  },
  {
    id: 'codex-official',
    label: 'Codex 官方目录',
    market: 'codex',
    input: 'openai/plugins',
  },
  {
    id: 'antigravity-official',
    label: 'Antigravity 官方插件市场',
    market: 'antigravity',
    input: 'https://www.gstatic.com/antigravity/plugins/marketplace.json',
  },
  {
    id: 'antigravity-partners',
    label: 'Antigravity 合作伙伴市场',
    market: 'antigravity',
    input: 'https://www.gstatic.com/antigravity/plugins-partners/marketplace.json',
  },
]

const cloneCache = new Map()

export function inferMarket(path) {
  const value = toPosix(path)
  if (value.includes('.codebuddy-plugin') || value.includes('.workbuddy-plugin')) return 'workbuddy'
  if (value.includes('.claude-plugin')) return 'claude'
  if (value.includes('.qoder-plugin')) return 'qoder'
  if (value.includes('.cursor-plugin')) return 'cursor'
  if (value.includes('.codex-plugin') || value.includes('.agents/plugins/')) return 'codex'
  if (value.includes('antigravity-plugins') || value.includes('.gemini/config/plugins')) return 'antigravity'
  return 'unknown'
}

export function marketLabel(market) {
  if (market === 'claude') return 'Claude Code'
  if (market === 'workbuddy') return 'WorkBuddy'
  if (market === 'qoder') return 'Qoder'
  if (market === 'cursor') return 'Cursor'
  if (market === 'codex') return 'Codex'
  if (market === 'antigravity') return 'Antigravity'
  return '未知来源'
}

export function sourceKindLabel(kind) {
  if (kind === 'local') return '本地目录'
  if (kind === 'local-skills') return '本地技能'
  if (kind === 'url') return '远程清单'
  if (kind === 'qoder-api') return 'Qoder 账号目录'
  return 'GitHub'
}

// A local-skills source is a directory whose immediate children are individual
// skill folders (each with SKILL.md at its root), e.g. WorkBuddy's installed
// skills dir. Unlike a marketplace there is no manifest to download — we scan
// the directory at runtime and synthesize entries from each SKILL.md.
export function makeLocalSkillsSource(dir, options = {}) {
  const value = String(dir ?? '').trim()
  if (value === '') throw new Error('本地技能目录不能为空')
  return {
    id: options.id ?? `local-skills-${safeName(value).slice(0, 24)}`,
    label: options.label ?? basename(value),
    market: options.market ?? 'workbuddy',
    kind: 'local-skills',
    input: value,
    dir: resolve(value),
  }
}

function githubRepo(input) {
  const value = String(input ?? '').trim()
  const short = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(value)
  if (short !== null) return { owner: short[1], repo: short[2].replace(/\.git$/, '') }
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/.*)?$/.exec(value)
  if (url !== null) return { owner: url[1], repo: url[2].replace(/\.git$/, '') }
  return null
}

// ---- ZIP marketplace sources ------------------------------------------------
// WorkBuddy/CB ship built-in markets as plain zip archives. Node has no built-in
// unzip, and adding a native dependency is a liability on Windows (DSH holds file
// locks), so parse the central directory and inflate entries with node:zlib.
// Only store (0) and deflate (8) are handled — those are what the official
// archives use. Every path is validated before writing to stop zip-slip.

const ZIP_LOCAL = 0x04034b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_EOCD = 0x06054b50

function zipCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 66000)
  let eocd = -1
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('ZIP 缺少结束记录')
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = []
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_CENTRAL) {
      throw new Error('ZIP 中央目录损坏')
    }
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset })
    offset += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

async function extractZip(buffer, target) {
  const entries = zipCentralDirectory(buffer)
  await mkdir(target, { recursive: true })
  let written = 0
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue
    // Reject absolute paths and Windows drive letters before normalization strips them.
    if (entry.name.startsWith('/') || /^[A-Za-z]:/.test(entry.name)) {
      throw new Error(`ZIP 含绝对路径条目：${entry.name}`)
    }
    const rel = normalizeRelativePath(entry.name)
    if (rel === '') continue
    const dest = join(target, rel)
    if (!inside(target, dest)) throw new Error(`ZIP 条目越界：${entry.name}`)
    const lo = entry.localOffset
    if (lo + 30 > buffer.length || buffer.readUInt32LE(lo) !== ZIP_LOCAL) {
      throw new Error(`ZIP 局部头损坏：${entry.name}`)
    }
    const nameLen = buffer.readUInt16LE(lo + 26)
    const extraLen = buffer.readUInt16LE(lo + 28)
    const start = lo + 30 + nameLen + extraLen
    const raw = buffer.subarray(start, start + entry.compressedSize)
    let data
    if (entry.method === 0) data = raw
    else if (entry.method === 8) data = inflateRawSync(raw)
    else throw new Error(`不支持的 ZIP 压缩方式 ${entry.method}：${entry.name}`)
    if (data.length !== entry.uncompressedSize) throw new Error(`ZIP 条目大小不符：${entry.name}`)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, data)
    written += 1
  }
  return written
}

async function downloadZipMarket(source, dataDir) {
  const target = join(dataDir, 'cache', 'zips', safeName(source.id))
  const marker = join(target, '.bridge-source.json')
  if (await exists(marker)) return target
  const buffer = await fetchBuffer(source.url, 120000)
  await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  const files = await extractZip(buffer, target)
  await writeJson(marker, { url: source.url, files, fetchedAt: new Date().toISOString() })
  return target
}

// Qoder publishes every plugin as a standalone zip on its CDN and pins a sha256
// in marketplace.json. Download once per entry, verify the digest, unpack, then
// hand the plugin root to the layout detector. Some archives wrap everything in
// a single top-level folder — unwrap it so the manifest sits at the root.
async function unwrapArchiveRoot(root) {
  const items = await readdir(root, { withFileTypes: true })
  const dirs = items.filter(item => item.isDirectory() && item.name !== '__MACOSX')
  // The cache marker lives next to the extracted tree; it must not count as
  // plugin content or every archive would look multi-entry.
  const files = items.filter(item => item.isFile() && item.name !== '.bridge-archive.json')
  if (dirs.length === 1 && files.length === 0) return join(root, dirs[0].name)
  return root
}

async function downloadPluginArchive({ url, sha256, target }) {
  const marker = join(target, '.bridge-archive.json')
  if (await exists(target)) {
    const cached = await readJson(marker, null)
    if (cached !== null && cached?.url === url) return await unwrapArchiveRoot(target)
  }
  const buffer = await fetchBuffer(url, 180000)
  if (sha256 !== '') {
    const actual = createHash('sha256').update(buffer).digest('hex')
    if (actual !== sha256.toLowerCase()) {
      throw new Error(`插件归档 sha256 校验失败：${basename(url.split(/[?#]/)[0])}`)
    }
  }
  await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  const files = await extractZip(buffer, target)
  await writeJson(marker, { url, sha256, files, fetchedAt: new Date().toISOString() })
  return await unwrapArchiveRoot(target)
}

// ---- Qoder account catalogue ------------------------------------------------
// Qoder's public marketplace.json is only a curated snapshot (31 entries at the
// time of writing). The catalogue the client actually renders — 222 plugins —
// comes from a paginated API that requires the account token the Qoder client
// keeps locally. The token is read at runtime, used for the list request only,
// and never written into sources.json, the catalog or a generated bundle.
const QODER_API_BASE = 'https://openapi.qoder.sh'
const QODER_AUTH_FILES = [
  '.dsh/dsh-workbuddy-qoder-global.json',
  '.dsh/dsh-workbuddy-qoder-cn.json',
]

function qoderAuthFiles() {
  const configured = String(process.env.DSH_XMARKET_QODER_AUTH_FILES ?? '').trim()
  if (configured === '') return QODER_AUTH_FILES.map(rel => join(homedir(), rel))
  return configured.split(/[;|]/).map(item => resolve(item.trim())).filter(item => item !== '')
}

async function resolveQoderAuth() {
  const envToken = String(process.env.DSH_XMARKET_QODER_TOKEN ?? '').trim()
  if (envToken !== '') return { token: envToken, host: '' }
  for (const file of qoderAuthFiles()) {
    const data = await readJson(file, null)
    const token = typeof data?.token === 'string' ? data.token.trim() : ''
    if (token === '') continue
    // Expired tokens are skipped rather than reported, so a stale CN login does
    // not mask a working global one further down the list.
    const expiresAt = Number(data?.expiresAt ?? 0)
    if (expiresAt > 0 && expiresAt < Date.now()) continue
    return { token, host: typeof data?.host === 'string' ? data.host : '' }
  }
  return null
}

function qoderHosts(preferred) {
  const candidates = [
    process.env.DSH_XMARKET_QODER_API,
    preferred,
    QODER_API_BASE,
    'https://qoder.com',
  ]
  const hosts = []
  for (const item of candidates) {
    const value = String(item ?? '').trim().replace(/\/+$/, '')
    if (value !== '' && /^https?:\/\//i.test(value) && !hosts.includes(value)) hosts.push(value)
  }
  return hosts
}

async function qoderApi(pathname, token, preferredHost) {
  let lastError = null
  for (const host of qoderHosts(preferredHost)) {
    try {
      const response = await fetch(`${host}/apphub/api/v1/${pathname}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          'user-agent': 'dsh-xmarket',
        },
        signal: AbortSignal.timeout(30000),
      })
      if (response.status === 401 || response.status === 403) {
        lastError = new Error(`Qoder 登录态无效或已过期（HTTP ${response.status}）`)
        continue
      }
      if (!response.ok) {
        lastError = new Error(`Qoder 目录请求失败（HTTP ${response.status}）`)
        continue
      }
      return await response.json()
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('Qoder 目录请求失败')
}

// Two catalogues share one API: plugins and skills. They differ only in the
// list path, the item key and the query parameter their category filter uses.
const QODER_KINDS = {
  plugin: { path: 'plugins', itemKey: 'plugins', categoryParam: 'category', label: '插件' },
  skill: { path: 'skills', itemKey: 'skills', categoryParam: 'category_v2', label: '技能' },
  connector: { path: 'connectors', itemKey: 'connectors', categoryParam: 'categories', label: 'MCP' },
}

export function qoderKinds() {
  return Object.keys(QODER_KINDS)
}

export function qoderKindLabel(kind) {
  return QODER_KINDS[kind]?.label ?? '插件'
}

async function qoderCategories(kind, auth) {
  const data = await qoderApi(
    `extensions/categories?extension_type=${kind}&include_count=true&clients=qoderapp`,
    auth.token,
    auth.host,
  )
  const list = Array.isArray(data?.[kind]) ? data[kind] : []
  return list
    .map(item => ({
      code: String(item?.code ?? ''),
      label: String(item?.display_name_i18n?.['zh-CN'] ?? item?.display_name_i18n?.['en-US'] ?? item?.code ?? ''),
      count: Number(item?.count ?? 0),
    }))
    .filter(item => item.code !== '' && item.count > 0)
}

// Skills carry no package hash, so sha256 stays empty and the download is not
// verified — the same shape the archive branch already tolerates.
function qoderEntry(item, kind) {
  const isSkill = kind === 'skill'
  const meta = item?.extra?.package_metadata ?? {}
  const url = String(item?.download_url ?? '').trim()
  const name = String((isSkill ? item?.skill_name : item?.plugin_name) ?? '').trim()
  if (name === '' || url === '') return null
  const repo = typeof item?.github_repo === 'string' ? item.github_repo.trim() : ''
  return {
    name,
    displayName: String(item?.display_name ?? item?.skill_name_cn ?? name),
    description: String(item?.description ?? ''),
    version: String(item?.version ?? ''),
    author: typeof item?.author === 'string' ? item.author : String(item?.author?.name ?? ''),
    category: String(isSkill ? (item?.category_v2 ?? item?.category ?? '') : (item?.category ?? '')),
    repository: repo === '' ? undefined : `https://github.com/${repo}`,
    source: {
      source: 'archive',
      url,
      sha256: typeof meta.file_hash === 'string' ? meta.file_hash : '',
    },
  }
}

// Connectors are remote MCP servers, not downloadable plugin packages. Turn each
// one into an inline MCP-only plugin so it follows the same preview/install path,
// while labelling the auth requirements the host cannot satisfy on its own.
function qoderConnectorEntry(item) {
  const servers = item?.config?.mcp_servers ?? {}
  const usable = {}
  for (const [name, value] of Object.entries(servers)) {
    if (value !== null && typeof value === 'object' && (value.url || value.command)) usable[name] = value
  }
  if (Object.keys(usable).length === 0) return null
  const authTypes = new Set(((item?.config?.servers) ?? [])
    .map(server => server?.auth_type)
    .filter(value => typeof value === 'string' && value !== '' && value !== 'none'))
  let warning = ''
  if (authTypes.has('oauth')) warning = '需要 OAuth 授权，DSH 的 MCP 管理器不支持该流程'
  else if (authTypes.has('api_key')) warning = '需要 API Key，导入后需在 DSH 侧另行配置凭据'
  const name = String(item?.connector_name ?? '').trim()
  if (name === '') return null
  return {
    name,
    displayName: String(item?.connector_name_cn ?? item?.display_name ?? name),
    description: String(item?.description ?? '') + (warning === '' ? '' : `（${warning}）`),
    version: String(item?.version ?? ''),
    author: typeof item?.author === 'string' ? item.author : String(item?.author?.name ?? ''),
    category: String(item?.category ?? ''),
    mcpServers: usable,
  }
}

// One page of the live catalogue. Pagination, keyword and category are all done
// server side: 19k skills must never be materialized into catalog.json.
export async function queryQoderCatalog(options = {}) {
  const kind = QODER_KINDS[options.kind] ? options.kind : 'plugin'
  const spec = QODER_KINDS[kind]
  const auth = await resolveQoderAuth()
  if (auth === null) {
    throw new Error('未找到可用的 Qoder 登录态：请先在 Qoder 客户端登录，或设置 DSH_XMARKET_QODER_TOKEN')
  }
  const page = Math.max(1, Math.floor(Number(options.page) || 1))
  const pageSize = Math.min(60, Math.max(1, Math.floor(Number(options.pageSize) || 24)))
  const params = new URLSearchParams(kind === 'connector'
    ? {
      clients: 'qoderapp',
      sort_by: 'comprehensive',
      'pagination.current_page': String(page),
      'pagination.page_size': String(pageSize),
    }
    : {
      client: 'qoderapp',
      'pagination.current_page': String(page),
      'pagination.page_size': String(pageSize),
      'pagination.order_by': 'popular',
      'pagination.order': '-1',
    })
  const keyword = String(options.keyword ?? '').trim()
  if (keyword !== '') params.set('keyword', keyword)
  const category = String(options.category ?? '').trim()
  if (category !== '') params.append(spec.categoryParam, category)

  const [list, categories] = await Promise.all([
    qoderApi(`${spec.path}?${params.toString()}`, auth.token, auth.host),
    // Callers that only resolve one known item do not need the category counts.
    options.includeCategories === false ? Promise.resolve([]) : qoderCategories(kind, auth).catch(() => []),
  ])
  const sourceId = String(options.sourceId ?? 'qoder-official')
  const loaded = {
    market: 'qoder',
    marketplacePath: `qoder://${spec.path}`,
    marketplaceUrl: QODER_API_BASE,
    branch: null,
    repoUrl: null,
  }
  const items = Array.isArray(list?.[spec.itemKey]) ? list[spec.itemKey] : []
  const entries = []
  for (const item of items) {
    const raw = kind === 'connector' ? qoderConnectorEntry(item) : qoderEntry(item, kind)
    if (raw === null) continue
    const entry = normalizeEntry(raw, { id: sourceId, label: 'Qoder 官方市场（账号目录）' }, loaded)
    if (entry === null) continue
    // A plugin and a skill can share a name, so the kind is part of the identity.
    entry.id = `${sourceId}:${kind}:${entry.name}`
    entry.kind = kind
    if (kind === 'skill') {
      // Every skill archive contains exactly one SKILL.md, so the component
      // summary is known without downloading it.
      entry.components = { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0 }
      entry.mcpAvailable = false
      entry.onlyMcp = false
      entry.importable = true
      entry.reason = ''
    }
    if (kind === 'connector') {
      entry.components = { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 1 }
      entry.mcpAvailable = true
      entry.onlyMcp = true
      entry.importable = true
      entry.reason = ''
    }
    entries.push(entry)
  }
  const total = Number(list?.pages?.total_size ?? entries.length)
  return {
    kind,
    kindLabel: spec.label,
    page,
    pageSize,
    total,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    entries,
    categories,
  }
}

// One keyword across every live kind. The single search box uses this so an entry
// that only exists online still shows up next to the local snapshot: each kind
// returns a few hits plus its upstream total, and one kind failing (for example
// connectors needing a different scope) never hides the others.
export async function searchQoderCatalog(options = {}) {
  const keyword = String(options.keyword ?? '').trim()
  const perKind = Math.min(12, Math.max(1, Math.floor(Number(options.perKind) || 5)))
  const sourceId = String(options.sourceId ?? 'qoder-official')
  const groups = await Promise.all(qoderKinds().map(async kind => {
    try {
      const result = await queryQoderCatalog({
        sourceId,
        kind,
        page: 1,
        pageSize: perKind,
        keyword,
        includeCategories: false,
      })
      return { kind, kindLabel: result.kindLabel, total: result.total, entries: result.entries, error: '' }
    } catch (error) {
      return {
        kind,
        kindLabel: qoderKindLabel(kind),
        total: 0,
        entries: [],
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }))
  return {
    kind: 'all',
    kindLabel: '全部',
    keyword,
    page: 1,
    pageSize: perKind,
    total: groups.reduce((sum, group) => sum + group.total, 0),
    entries: groups.flatMap(group => group.entries),
    groups,
    categories: [],
  }
}

// The snapshot list stays empty for a live catalogue: only the totals are read
// here, so refreshAll never writes 19k rows into catalog.json.
async function loadQoderAccountMarket() {
  const auth = await resolveQoderAuth()
  if (auth === null) {
    throw new Error('未找到可用的 Qoder 登录态：请先在 Qoder 客户端登录，或设置 DSH_XMARKET_QODER_TOKEN')
  }
  const liveCounts = {}
  let liveTotal = 0
  let succeeded = 0
  let failure = null
  for (const kind of qoderKinds()) {
    try {
      const categories = await qoderCategories(kind, auth)
      liveCounts[kind] = categories.reduce((sum, item) => sum + item.count, 0)
      succeeded += 1
    } catch (error) {
      liveCounts[kind] = 0
      failure = error
    }
    liveTotal += liveCounts[kind]
  }
  // Every catalogue call failing means the login state is unusable; reporting a
  // zero-count "ok" source would hide that.
  if (succeeded === 0) throw failure ?? new Error('Qoder 目录请求失败')
  return {
    marketplace: { name: 'qoder-catalog', plugins: [] },
    market: 'qoder',
    marketplacePath: 'qoder://catalog',
    marketplaceUrl: QODER_API_BASE,
    branch: null,
    repoUrl: null,
    live: true,
    liveCounts,
    liveTotal,
  }
}

export function makeSource(input, options = {}) {
  const value = String(input ?? '').trim()
  if (value === '') throw new Error('市场地址不能为空')
  const market = KNOWN_MARKETS.has(options.market) ? options.market : 'auto'
  if (/^qoder:\/\//i.test(value)) {
    return {
      id: options.id ?? 'qoder-account',
      label: options.label ?? 'Qoder 官方市场（账号目录）',
      market: 'qoder',
      kind: 'qoder-api',
      input: value,
    }
  }
  if (/^https?:\/\/.+\.zip(?:[?#].*)?$/i.test(value)) {
    return {
      id: options.id ?? `zip-${safeName(value).slice(0, 24)}`,
      label: options.label ?? basename(value.split(/[?#]/)[0]),
      market,
      kind: 'zip',
      input: value,
      url: value,
    }
  }
  if (/^https?:\/\/.+\.json(?:[?#].*)?$/i.test(value)) {
    return {
      id: options.id ?? `url-${safeName(value).slice(0, 24)}`,
      label: options.label ?? basename(value.split(/[?#]/)[0]),
      market: inferMarket(value) === 'unknown' ? market : inferMarket(value),
      kind: 'url',
      input: value,
      url: value,
    }
  }
  const repo = githubRepo(value)
  if (repo !== null) {
    return {
      id: options.id ?? `${repo.owner}-${repo.repo}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
      label: options.label ?? `${repo.owner}/${repo.repo}`,
      market,
      kind: 'repo',
      input: value,
      repo,
    }
  }
  return {
    id: options.id ?? `local-${safeName(value).slice(0, 24)}`,
    label: options.label ?? basename(value),
    market,
    kind: 'local',
    input: value,
    dir: resolve(value),
  }
}

async function fetchText(url, timeoutMs = 20000) {
  const response = await fetch(url, {
    headers: { accept: 'application/json, text/plain, */*', 'user-agent': 'dsh-xmarket' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.text()
}

async function fetchBuffer(url, timeoutMs = 20000) {
  const response = await fetch(url, {
    headers: { accept: '*/*', 'user-agent': 'dsh-xmarket' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function apiJson(url) {
  return JSON.parse(await fetchText(url, 30000))
}

function githubUrlParts(url) {
  const value = String(url ?? '')
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/.*)?$/.exec(value)
  if (match === null) return null
  return { owner: match[1], repo: match[2].replace(/\.git$/, '') }
}

async function downloadGitHubTree({ owner, repo, subdir = '', ref = 'main', target }) {
  const marker = join(target, '.bridge-source.json')
  if (await exists(marker)) return target
  const tree = await apiJson(`https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`)
  if (!Array.isArray(tree?.tree)) throw new Error('GitHub tree 响应无效')
  const prefix = subdir === '' ? '' : `${subdir.replace(/^\/+|\/+$/g, '')}/`
  const blobs = tree.tree
    .filter(item => item?.type === 'blob' && typeof item.path === 'string' && item.path.startsWith(prefix))
    .filter(item => !item.path.split('/').some(part => part === 'node_modules' || part === '.git'))
    .slice(0, 500)
  if (blobs.length === 0) throw new Error(`GitHub 目录中没有文件：${subdir || '/'}`)
  await mkdir(target, { recursive: true })
  let cursor = 0
  async function worker() {
    for (;;) {
      const index = cursor++
      const item = blobs[index]
      if (item === undefined) return
      const rel = item.path.slice(prefix.length)
      if (rel === '') continue
      const dest = join(target, rel)
      await mkdir(dirname(dest), { recursive: true })
      const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${item.path.split('/').map(encodeURIComponent).join('/')}`
      try {
        await writeFile(dest, await fetchBuffer(raw))
      } catch {
        const blob = await apiJson(`https://api.github.com/repos/${owner}/${repo}/git/blobs/${item.sha}`)
        if (typeof blob?.content !== 'string') throw new Error(`无法读取文件：${item.path}`)
        await writeFile(dest, Buffer.from(blob.content.replace(/\s/g, ''), 'base64'))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, blobs.length) }, worker))
  await writeJson(marker, { owner, repo, subdir, ref, files: blobs.length })
  return target
}

async function githubContentsText(owner, repo, path, branch) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(branch)}`
  const text = await fetchText(url)
  const payload = JSON.parse(text)
  if (typeof payload?.content !== 'string') throw new Error('GitHub contents 响应缺少 content')
  return Buffer.from(payload.content.replace(/\s/g, ''), 'base64').toString('utf8')
}

async function readMarketplaceFromRepo(repo, preferredPaths = []) {
  const paths = [...new Set([
    ...preferredPaths,
    ...CLAUDE_PATHS,
    ...WORKBUDDY_PATHS,
    ...QODER_PATHS,
    ...CURSOR_PATHS,
    ...CODEX_PATHS,
  ])]
  const failures = []
  for (const branch of ['main', 'master']) {
    for (const path of paths) {
      const raw = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${branch}/${path}`
      try {
        return { text: await fetchText(raw), path, branch, url: raw }
      } catch (error) {
        failures.push(`${path}@${branch}: ${formatError(error)}`)
        try {
          return {
            text: await githubContentsText(repo.owner, repo.repo, path, branch),
            path,
            branch,
            url: raw,
          }
        } catch (apiError) {
          failures.push(`${path}@${branch} api: ${formatError(apiError)}`)
        }
      }
    }
  }
  throw new Error(`未找到 marketplace.json（${failures.slice(0, 4).join('；')}）`)
}

async function readMarketplaceLocal(dir, preferredPaths = []) {
  const candidates = [...new Set([
    ...preferredPaths,
    ...CLAUDE_PATHS,
    ...WORKBUDDY_PATHS,
    ...QODER_PATHS,
    ...CURSOR_PATHS,
    ...CODEX_PATHS,
  ])]
  for (const path of candidates) {
    const full = join(dir, path)
    if (await exists(full)) {
      return { text: await readFile(full, 'utf8'), path, url: full, branch: null }
    }
  }
  throw new Error(`目录中没有 .claude-plugin / .codebuddy-plugin / .workbuddy-plugin / .qoder-plugin / .cursor-plugin / .agents/plugins marketplace.json：${dir}`)
}

// Scan an installed-skills directory. A cloud skill can land as a plain
// <name>/SKILL.md folder, or wrapped by an extra directory (zip extraction) or
// nested under a skills/ container. Each child is searched up to two levels
// deep for a SKILL.md; hidden folders and macOS zip leftovers are skipped.
// Nothing is copied here — materialize points back at the original folder.
const SKILL_SCAN_DEPTH = 2

function isSkillFileName(name) {
  return name.toLowerCase() === 'skill.md'
}

async function findSkillRoots(dir, maxDepth) {
  const found = []
  const queue = [{ dir, depth: 0 }]
  while (queue.length > 0) {
    const current = queue.shift()
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    if (entries.some(entry => entry.isFile() && isSkillFileName(entry.name))) {
      // Stop at the skill root so references/examples never become extra entries.
      found.push(current.dir)
      continue
    }
    if (current.depth >= maxDepth) continue
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue
      if (entry.isDirectory()) {
        queue.push({ dir: join(current.dir, entry.name), depth: current.depth + 1 })
      }
    }
  }
  return found
}

async function readSkillMeta(skillRoot, fallbackName) {
  let name = fallbackName
  let hadName = false
  let description = ''
  let version = ''
  try {
    const entries = await readdir(skillRoot, { withFileTypes: true })
    const skillFile = entries.find(entry => entry.isFile() && isSkillFileName(entry.name))
    if (skillFile !== undefined) {
      const raw = await readFile(join(skillRoot, skillFile.name), 'utf8')
      const { data } = parseFrontmatter(raw)
      if (typeof data.name === 'string' && data.name.trim() !== '') {
        name = data.name.trim()
        hadName = true
      }
      if (typeof data.description === 'string') description = data.description
      else if (data.description !== undefined && data.description !== null) description = String(data.description)
      if (typeof data.version === 'string') version = data.version
    }
  } catch {
    // A readable SKILL.md is enough; frontmatter is best-effort metadata.
  }
  // WorkBuddy cloud skills carry a _skillhub_meta.json next to SKILL.md; use it
  // to fill in a missing description (and a missing name when the folder name
  // is just an id).
  if (description.trim() === '') {
    const meta = await readJson(join(skillRoot, '_skillhub_meta.json'), null)
    if (meta !== null && typeof meta === 'object') {
      const fallback = meta.description_zh ?? meta.description ?? meta.description_en
      if (typeof fallback === 'string' && fallback.trim() !== '') description = fallback
      if (!hadName && typeof meta.name === 'string' && meta.name.trim() !== '') name = meta.name.trim()
      if (version === '' && typeof meta.version === 'string') version = meta.version
    }
  }
  return { name, description: String(description).slice(0, 400), version: String(version) }
}

async function scanLocalSkills(dir, limit = Infinity) {
  let children
  try {
    children = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const plugins = []
  const usedNames = new Set()
  for (const child of children) {
    if (plugins.length >= limit) break
    if (!child.isDirectory() || child.name.startsWith('.') || child.name === '__MACOSX') continue
    const roots = await findSkillRoots(join(dir, child.name), SKILL_SCAN_DEPTH)
    for (const skillRoot of roots) {
      if (plugins.length >= limit) break
      const meta = await readSkillMeta(skillRoot, basename(skillRoot))
      let name = meta.name
      if (usedNames.has(name)) {
        const folderName = basename(skillRoot)
        name = usedNames.has(folderName) ? meta.name : folderName
      }
      let unique = name
      let counter = 2
      while (usedNames.has(unique)) {
        unique = `${name}-${counter}`
        counter += 1
      }
      usedNames.add(unique)
      plugins.push({
        name: unique,
        displayName: unique,
        description: meta.description,
        version: meta.version,
        source: { source: 'local-dir', path: skillRoot },
      })
    }
  }
  return plugins
}

export async function loadMarketplace(source, dataDir = DATA_DIR) {
  let loaded
  const preferred = source.market === 'workbuddy'
    ? WORKBUDDY_PATHS
    : source.market === 'claude'
      ? CLAUDE_PATHS
      : source.market === 'qoder'
        ? QODER_PATHS
        : source.market === 'cursor'
          ? CURSOR_PATHS
          : source.market === 'codex'
            ? CODEX_PATHS
            : []
  if (source.kind === 'local-skills') {
    const plugins = await scanLocalSkills(source.dir)
    return {
      marketplace: { plugins },
      market: source.market === 'auto' ? 'workbuddy' : source.market,
      marketplacePath: source.dir,
      marketplaceUrl: null,
      branch: null,
      repoUrl: null,
    }
  }
  if (source.kind === 'qoder-api') {
    return await loadQoderAccountMarket()
  }
  if (source.kind === 'zip') {
    const root = await downloadZipMarket(source, dataDir)
    loaded = { ...(await readMarketplaceLocal(root, preferred)), dir: root }
  } else if (source.kind === 'url') {
    loaded = { text: await fetchText(source.url), path: 'marketplace.json', url: source.url, branch: null }
  } else if (source.kind === 'local') {
    loaded = await readMarketplaceLocal(source.dir, preferred)
  } else {
    loaded = await readMarketplaceFromRepo(source.repo, preferred)
  }
  let marketplace
  try {
    marketplace = JSON.parse(loaded.text)
  } catch (error) {
    throw new Error(`marketplace.json 不是合法 JSON：${formatError(error)}`)
  }
  if (!Array.isArray(marketplace?.plugins)) {
    throw new Error('marketplace.json 缺少 plugins 数组')
  }
  const detected = inferMarket(loaded.path)
  const market = detected !== 'unknown' ? detected : source.market
  const repoUrl = source.kind === 'repo'
    ? `https://github.com/${source.repo.owner}/${source.repo.repo}`
    : source.kind === 'local'
      ? null
      : null
  return {
    marketplace,
    market: market === 'auto' ? 'unknown' : market,
    marketplacePath: loaded.path,
    marketplaceUrl: loaded.url,
    branch: loaded.branch,
    repoUrl,
  }
}

function componentHints(entry) {
  return {
    skills: asArray(entry.skills).length,
    commands: asArray(entry.commands).length,
    agents: asArray(entry.agents).length,
    hooks: entry.hooks === undefined ? 0 : 1,
    mcp: entry.mcpServers === undefined ? 0 : 1,
  }
}

function sourceDescription(sourceValue) {
  if (typeof sourceValue === 'string') return sourceValue
  if (sourceValue === null || typeof sourceValue !== 'object') return '内联条目'
  if (sourceValue.source === 'github') return `github:${sourceValue.repo ?? ''}`
  if (sourceValue.source === 'url') return sourceValue.url ?? 'git'
  if (sourceValue.source === 'git-subdir') return `${sourceValue.url ?? ''}#${sourceValue.path ?? ''}`
  if (sourceValue.source === 'npm') return `npm:${sourceValue.package ?? ''}`
  if (sourceValue.source === 'archive') return sourceValue.url ?? 'archive'
  if (sourceValue.source === 'command') return 'command（已禁用）'
  if (sourceValue.source === 'local-dir') return `本地技能：${sourceValue.path ?? ''}`
  if (sourceValue.source === 'local') return `本地插件：${sourceValue.path ?? ''}`
  return JSON.stringify(sourceValue)
}

// Antigravity's catalog describes each download as { type: 'archive', url, sha256 };
// everything downstream expects the internal { source: 'archive', ... } shape.
function normalizeSourceSpec(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value ?? null
  if (typeof value.source === 'string') return value
  if (typeof value.type === 'string') return { ...value, source: value.type }
  return value
}

export function normalizeEntry(entry, source, loaded) {
  const name = String(entry?.name ?? '').trim()
  if (name === '') return null
  const hints = componentHints(entry)
  const onlyMcp = hints.mcp > 0 && hints.skills + hints.commands + hints.agents + hints.hooks === 0
  const sourceSpec = normalizeSourceSpec(entry.source)
  // npm and command sources would require running the registry / a shell on the
  // host, so they stay unsupported. archive (a plain zip on a CDN, as Qoder uses)
  // is downloaded and unpacked like a plugin directory.
  const unsupportedSource = typeof sourceSpec === 'object' && sourceSpec !== null
    && ['npm', 'command'].includes(sourceSpec.source)
  const repoUrl = typeof entry.repository === 'string'
    ? entry.repository
    : typeof entry.homepage === 'string'
      ? entry.homepage
      : typeof entry.interface?.websiteURL === 'string'
        ? entry.interface.websiteURL
        : loaded.repoUrl
  return {
    id: `${source.id}:${name}`,
    sourceId: source.id,
    sourceLabel: source.label,
    market: loaded.market,
    marketLabel: marketLabel(loaded.market),
    name,
    displayName: String(entry.displayName ?? entry.title ?? entry.interface?.displayName ?? name),
    description: String(entry.description ?? entry.interface?.shortDescription ?? ''),
    version: String(entry.version ?? ''),
    author: typeof entry.author === 'string'
      ? entry.author
      : String(entry.author?.name ?? entry.interface?.developerName ?? ''),
    license: String(entry.license ?? ''),
    repoUrl: repoUrl ?? '',
    marketplacePath: loaded.marketplacePath,
    marketplaceUrl: loaded.marketplaceUrl,
    branch: loaded.branch,
    sourceSpec,
    // Inline MCP-only entries (Qodel connectors) carry their server table here;
    // normalizeEntry must not drop it or the synthetic plugin loses its MCP.
    ...(entry.mcpServers === undefined ? {} : { mcpServers: entry.mcpServers }),
    sourceDescription: sourceDescription(sourceSpec),
    components: hints,
    mcpAvailable: hints.mcp > 0,
    onlyMcp,
    importable: !unsupportedSource,
    reason: unsupportedSource ? `暂不支持 ${sourceSpec.source} 来源` : '',
  }
}

// Codex marketplace entries only carry name/source/policy/category — the
// description, display name, version and publisher live in each plugin's
// .codex-plugin/plugin.json. Fill them in at refresh time so list cards and
// model search results are not stuck on "无描述". Local plugins are read from
// disk; repo plugins are fetched from raw.githubusercontent (best effort, with
// bounded concurrency so one slow manifest never blocks the whole source).
const CODEX_MANIFEST_PATH = '.codex-plugin/plugin.json'

function marketplaceRootDir(loaded) {
  if (typeof loaded?.dir === 'string' && loaded.dir !== '') return loaded.dir
  const url = typeof loaded?.marketplaceUrl === 'string' ? loaded.marketplaceUrl : ''
  if (url === '' || /^https?:/i.test(url)) return null
  const full = toPosix(url)
  const rel = toPosix(String(loaded.marketplacePath ?? '')).replace(/^\/+/, '')
  if (rel !== '' && full.toLowerCase().endsWith(`/${rel.toLowerCase()}`)) {
    return full.slice(0, full.length - rel.length - 1)
  }
  return dirname(url)
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  async function run() {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}

async function readLocalCodexManifest(rootDir, rel) {
  const clean = normalizeRelativePath(String(rel ?? ''))
  if (clean.split('/').includes('..')) return null
  const file = join(rootDir, clean, ...CODEX_MANIFEST_PATH.split('/'))
  if (!inside(rootDir, file)) return null
  if (!await exists(file)) return null
  return await readJson(file, null)
}

async function fetchRepoCodexManifest(owner, repo, ref, rel) {
  const clean = normalizeRelativePath(String(rel ?? ''))
  if (clean.split('/').includes('..')) return null
  const path = [clean, CODEX_MANIFEST_PATH].filter(Boolean).join('/').replace(/^\/+/, '')
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}`
  try {
    return JSON.parse(await fetchText(raw, 8000))
  } catch {
    try {
      return JSON.parse(await githubContentsText(owner, repo, path, ref))
    } catch {
      return null
    }
  }
}

async function codexManifestFor(entry, source, loaded, rootDir) {
  const spec = entry?.source
  let rel = ''
  let remote = null
  if (typeof spec === 'string') {
    rel = spec
  } else if (spec !== null && typeof spec === 'object') {
    if (spec.source === 'local') {
      rel = String(spec.path ?? '')
    } else if (spec.source === 'git-subdir') {
      const gh = githubUrlParts(spec.url)
      if (gh === null) return null
      remote = { ...gh, ref: String(spec.ref ?? spec.sha ?? 'main') }
      rel = String(spec.path ?? '')
    } else if (spec.source === 'url') {
      const gh = githubUrlParts(spec.url)
      if (gh === null) return null
      remote = { ...gh, ref: String(spec.ref ?? spec.sha ?? 'main') }
    } else {
      return null
    }
  } else {
    return null
  }
  if (remote !== null) return await fetchRepoCodexManifest(remote.owner, remote.repo, remote.ref, rel)
  if (source.kind === 'repo' && source.repo !== undefined) {
    return await fetchRepoCodexManifest(source.repo.owner, source.repo.repo, loaded.branch ?? 'main', rel)
  }
  if (rootDir !== null) return await readLocalCodexManifest(rootDir, rel)
  return null
}

function mergeCodexManifest(entry, manifest) {
  if (manifest === null || typeof manifest !== 'object') return entry
  const merged = { ...entry }
  const iface = manifest.interface !== null && typeof manifest.interface === 'object' ? manifest.interface : {}
  const existingIface = merged.interface !== null && typeof merged.interface === 'object' ? merged.interface : {}
  if (Object.keys(iface).length > 0) merged.interface = { ...iface, ...existingIface }
  if (merged.description === undefined || merged.description === '') {
    const description = manifest.description ?? iface.shortDescription ?? ''
    if (description !== '') merged.description = description
  }
  if (merged.displayName === undefined && merged.interface?.displayName !== undefined) {
    merged.displayName = merged.interface.displayName
  }
  if ((merged.version === undefined || merged.version === '') && manifest.version !== undefined) merged.version = manifest.version
  if (merged.author === undefined && manifest.author !== undefined) merged.author = manifest.author
  if (merged.license === undefined && manifest.license !== undefined) merged.license = manifest.license
  if (merged.repository === undefined && manifest.repository !== undefined) merged.repository = manifest.repository
  if (merged.homepage === undefined && manifest.homepage !== undefined) merged.homepage = manifest.homepage
  return merged
}

const CODEX_META_TTL_MS = 6 * 60 * 60 * 1000

function codexMetaCacheFile(dataDir, sourceId) {
  return join(dataDir, 'cache', 'codex-meta', `${safeName(sourceId)}.json`)
}

async function loadCodexMetaCache(dataDir, sourceId) {
  const raw = await readJson(codexMetaCacheFile(dataDir, sourceId), null)
  if (raw === null || typeof raw !== 'object' || raw.entries === null || typeof raw.entries !== 'object') {
    return {}
  }
  const stamp = Date.parse(String(raw.updatedAt ?? ''))
  if (!Number.isFinite(stamp) || Date.now() - stamp >= CODEX_META_TTL_MS) return {}
  return raw.entries
}

async function enrichCodexEntries(entries, source, loaded, dataDir) {
  const rootDir = marketplaceRootDir(loaded)
  const needs = entries.filter(entry => entry !== null && typeof entry === 'object'
    && (entry.description === undefined || entry.description === ''
      || entry.displayName === undefined
      || entry.version === undefined || entry.version === ''))
  if (needs.length === 0) return entries
  // Remote manifests are cached for a few hours: refreshing the catalogue every
  // six hours still picks up upstream edits, while an explicit refresh inside
  // that window stays fast instead of issuing 60+ requests again.
  const useCache = source.kind !== 'local' && source.kind !== 'zip'
  const cached = useCache ? await loadCodexMetaCache(dataDir, source.id) : {}
  const pending = []
  const resolved = new Map()
  for (const entry of needs) {
    const name = String(entry.name ?? '')
    if (useCache && Object.prototype.hasOwnProperty.call(cached, name)) {
      resolved.set(entry, cached[name])
    } else {
      pending.push(entry)
    }
  }
  if (pending.length > 0) {
    const manifests = await mapLimit(pending, 10, async entry => {
      try {
        return await codexManifestFor(entry, source, loaded, rootDir)
      } catch {
        return null
      }
    })
    let cacheChanged = false
    pending.forEach((entry, index) => {
      const manifest = manifests[index]
      resolved.set(entry, manifest)
      if (useCache && manifest !== null && typeof manifest === 'object') {
        cached[String(entry.name ?? '')] = manifest
        cacheChanged = true
      }
    })
    if (useCache && cacheChanged) {
      try {
        await writeJson(codexMetaCacheFile(dataDir, source.id), {
          updatedAt: new Date().toISOString(),
          entries: cached,
        })
      } catch {
        // A cache write failure must not break the catalogue refresh.
      }
    }
  }
  return entries.map(entry => mergeCodexManifest(entry, resolved.get(entry)))
}

export async function refreshSource(source, dataDir = DATA_DIR, options = {}) {
  const loaded = await loadMarketplace(source, dataDir)
  let plugins = loaded.marketplace.plugins
  if (options.enrich !== false && loaded.market === 'codex') {
    plugins = await enrichCodexEntries(plugins, source, loaded, dataDir)
  }
  const entries = plugins
    .map(entry => normalizeEntry(entry, source, loaded))
    .filter(entry => entry !== null)
  return { loaded, entries }
}

async function cloneRepo(url, target) {
  const key = `${url}::${target}`
  if (cloneCache.has(key)) return cloneCache.get(key)
  const task = (async () => {
    if (await exists(target)) return target
    await mkdir(dirname(target), { recursive: true })
    try {
      await execFileAsync('git', ['clone', '--depth', '1', url, target], {
        timeout: 300000,
        windowsHide: true,
      })
      return target
    } catch (error) {
      try {
        await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      } catch {
        // Windows may keep a git pack file locked briefly; the original error is more useful.
      }
      const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
      throw new Error(`克隆失败：${stderr || formatError(error)}`)
    }
  })()
  cloneCache.set(key, task)
  try {
    return await task
  } finally {
    cloneCache.delete(key)
  }
}

function repoCacheDir(dataDir, owner, repo) {
  return join(dataDir, 'cache', 'repos', `${safeName(owner)}__${safeName(repo)}`)
}

async function cloneMarketplaceRepo(source, loaded, dataDir) {
  if (source.kind === 'local') return source.dir
  if (source.kind === 'zip') return await downloadZipMarket(source, dataDir)
  if (source.kind === 'repo') {
    return await cloneRepo(`https://github.com/${source.repo.owner}/${source.repo.repo}.git`, repoCacheDir(dataDir, source.repo.owner, source.repo.repo))
  }
  if (source.kind === 'url') {
    if (loaded.marketplaceUrl?.startsWith('http') && !loaded.marketplaceUrl.includes('raw.githubusercontent.com')) {
      return await cloneRepo(source.url, join(dataDir, 'cache', 'repos', safeName(source.id)))
    }
  }
  throw new Error('该市场来源没有可克隆的仓库，无法下载插件内容')
}

async function syntheticPlugin(entry, workDir) {
  await mkdir(workDir, { recursive: true })
  const manifest = { ...entry }
  delete manifest.source
  await writeJson(join(workDir, 'plugin.json'), manifest)
  if (entry.hooks !== undefined) {
    await mkdir(join(workDir, 'hooks'), { recursive: true })
    await writeFile(join(workDir, 'hooks', 'hooks.json'), `${JSON.stringify({ hooks: entry.hooks }, null, 2)}\n`, 'utf8')
  }
  return workDir
}

// Claude writes './plugins/foo'; Cursor writes the same path without the
// leading './' ('teaching', 'third_party/agentline'); Codex wraps it as
// { source: 'local', path: './plugins/foo' }. All three resolve against the
// marketplace root, so a bare relative path is accepted too.
async function materializeRelativePath(spec, { entry, source, loaded, dataDir }) {
  const value = String(spec)
  const bareRelative = !/^[A-Za-z]:[\\/]/.test(value)
    && !/^[a-z][a-z0-9+.-]*:/i.test(value)
    && !value.startsWith('/')
    && !value.startsWith('\\')
  if (!value.startsWith('./') && !value.startsWith('../') && !bareRelative) {
    throw new Error(`不支持的插件 source：${value}`)
  }
  const rel = normalizeRelativePath(value)
  if (rel.split('/').includes('..')) throw new Error(`插件 source 不能越出市场仓库：${value}`)
  if (source.kind === 'repo') {
    const target = join(dataDir, 'cache', 'gh', safeName(source.repo.owner), safeName(source.repo.repo), safeName(rel))
    return await downloadGitHubTree({
      owner: source.repo.owner,
      repo: source.repo.repo,
      subdir: rel,
      ref: loaded.branch ?? 'main',
      target,
    })
  }
  const base = await cloneMarketplaceRepo(source, loaded, dataDir)
  const pluginRoot = resolve(base, rel)
  if (!inside(base, pluginRoot)) throw new Error('插件 source 越出市场仓库目录')
  if (!await exists(pluginRoot)) throw new Error(`插件目录不存在：${pluginRoot}`)
  return pluginRoot
}

export async function materializeEntry({ entry, source, loaded, dataDir }) {
  const spec = entry.sourceSpec
  const workRoot = join(dataDir, 'work', safeName(entry.sourceId), safeName(entry.name))
  if (spec === null || spec === undefined) {
    return await syntheticPlugin(entry, workRoot)
  }
  if (typeof spec === 'string') {
    return await materializeRelativePath(spec, { entry, source, loaded, dataDir })
  }
  if (spec.source === 'local') {
    const path = String(spec.path ?? '')
    if (path === '') throw new Error('local 来源缺少 path')
    return await materializeRelativePath(path, { entry, source, loaded, dataDir })
  }
  if (spec.source === 'local-dir') {
    const dir = String(spec.path ?? '')
    const base = source.kind === 'local-skills' ? resolve(source.dir) : resolve(dataDir)
    const target = resolve(dir)
    if (!inside(base, target)) throw new Error('本地技能目录越出来源范围')
    if (!await exists(target)) throw new Error(`本地技能目录不存在：${target}`)
    return target
  }
  if (spec.source === 'github') {
    const repo = githubRepo(String(spec.repo ?? ''))
    if (repo === null) throw new Error(`无效 GitHub 仓库：${spec.repo}`)
    const target = join(dataDir, 'cache', 'gh', safeName(repo.owner), safeName(repo.repo), 'root')
    return await downloadGitHubTree({
      owner: repo.owner,
      repo: repo.repo,
      ref: String(spec.ref ?? spec.branch ?? 'main'),
      target,
    })
  }
  if (spec.source === 'url') {
    const url = String(spec.url ?? '')
    if (!/^(https?:\/\/|git@)/.test(url)) throw new Error(`无效 Git URL：${url}`)
    const gh = githubUrlParts(url)
    if (gh !== null) {
      const target = join(dataDir, 'cache', 'gh', safeName(gh.owner), safeName(gh.repo), 'root')
      return await downloadGitHubTree({
        owner: gh.owner,
        repo: gh.repo,
        ref: String(spec.sha ?? spec.ref ?? 'main'),
        target,
      })
    }
    return await cloneRepo(url, join(dataDir, 'cache', 'repos', safeName(entry.id)))
  }
  if (spec.source === 'git-subdir') {
    const url = String(spec.url ?? '')
    const path = normalizeRelativePath(spec.path ?? '')
    const gh = githubUrlParts(url)
    if (gh !== null) {
      const target = join(dataDir, 'cache', 'gh', safeName(gh.owner), safeName(gh.repo), safeName(path))
      return await downloadGitHubTree({
        owner: gh.owner,
        repo: gh.repo,
        subdir: path,
        ref: String(spec.sha ?? spec.ref ?? 'main'),
        target,
      })
    }
    const base = await cloneRepo(url, join(dataDir, 'cache', 'repos', safeName(entry.id)))
    const pluginRoot = resolve(base, path)
    if (!inside(base, pluginRoot)) throw new Error('git-subdir 路径越界')
    return pluginRoot
  }
  if (spec.source === 'npm' || spec.source === 'command') {
    throw new Error(`当前版本不支持 ${spec.source} 来源`)
  }
  if (spec.source === 'archive') {
    const url = String(spec.url ?? '')
    if (!/^https?:\/\//i.test(url)) throw new Error(`无效插件归档地址：${url}`)
    return await downloadPluginArchive({
      url,
      sha256: typeof spec.sha256 === 'string' ? spec.sha256 : '',
      target: join(dataDir, 'cache', 'archives', safeName(entry.name)),
    })
  }
  throw new Error(`未知插件 source：${JSON.stringify(spec)}`)
}

export async function loadSourceSafe(source, dataDir = DATA_DIR) {
  try {
    const { loaded, entries } = await refreshSource(source, dataDir)
    return {
      source: {
        ...source,
        market: loaded.market,
        marketplaceUrl: loaded.marketplaceUrl,
        marketplacePath: loaded.marketplacePath,
        count: loaded.live === true ? (loaded.liveTotal ?? 0) : entries.length,
        live: loaded.live === true,
        liveCounts: loaded.liveCounts ?? null,
        status: 'ok',
        error: '',
      },
      loaded,
      entries,
    }
  } catch (error) {
    return {
      source: { ...source, count: 0, status: 'error', error: formatError(error) },
      loaded: null,
      entries: [],
    }
  }
}

export function mergeSources(saved) {
  const byId = new Map(DEFAULT_SOURCES.map(item => [
    item.id,
    makeSource(item.input, { id: item.id, label: item.label, market: item.market }),
  ]))
  for (const item of Array.isArray(saved) ? saved : []) {
    if (item && typeof item.id === 'string') {
      // Saved sources win over defaults, which would otherwise pin an upgraded
      // machine to an address we have since replaced. Only inputs we ourselves
      // shipped earlier are dropped; anything the user typed is left alone.
      const superseded = SUPERSEDED_INPUTS.get(item.id)
      if (superseded !== undefined && superseded.includes(String(item.input ?? ''))) continue
      byId.set(item.id, item.kind === undefined
        ? makeSource(item.input, { id: item.id, label: item.label, market: item.market })
        : item)
    }
  }
  return [...byId.values()]
}

// WorkBuddy's built-in market has no remote zip — it ships inside the client
// installation. Discover it from WorkBuddy's own state file at runtime so no
// machine-specific path is compiled into the package. On machines without
// WorkBuddy installed this simply returns an empty list.
// Standard skill locations across agents. Adding a new agent later is a one-line
// change here. Both WorkBuddy editions are covered: the international build uses
// ~/.workbuddy-ai, the mainland build uses ~/.workbuddy (no -ai suffix).
export const LOCAL_SKILL_CANDIDATES = [
  { dir: '.workbuddy-ai/skills', label: 'WorkBuddy 国际服', market: 'workbuddy' },
  { dir: '.workbuddy/skills', label: 'WorkBuddy 国服', market: 'workbuddy' },
  { dir: '.codebuddy/skills', label: 'CodeBuddy', market: 'workbuddy' },
  { dir: '.claude/skills', label: 'Claude Code', market: 'claude' },
  { dir: '.agents/skills', label: '通用技能', market: 'unknown' },
  { dir: '.codex/skills', label: 'Codex', market: 'codex' },
  { dir: '.qoder/skills', label: 'Qoder', market: 'unknown' },
  { dir: '.trae/skills', label: 'Trae', market: 'unknown' },
  { dir: '.trae-cn/skills', label: 'Trae CN', market: 'unknown' },
  { dir: '.sclaw/agent/skills', label: 'Sclaw', market: 'unknown' },
  { dir: '.gemini/config/skills', label: 'Antigravity', market: 'antigravity' },
]

function candidateLabel(dir) {
  const posix = toPosix(dir)
  for (const item of LOCAL_SKILL_CANDIDATES) {
    if (posix.endsWith(`/${item.dir}`)) return item.label
  }
  return '自定义技能'
}

// Discover installed-skill directories at runtime. Standard agent locations are
// probed automatically; DSH_XMARKET_LOCAL_SKILL_DIRS adds extra custom paths
// (semicolon or pipe separated). Machines without an agent simply skip it.
export async function detectLocalSkillSources() {
  const dirs = LOCAL_SKILL_CANDIDATES.map(item => join(homedir(), item.dir))
  const configured = process.env.DSH_XMARKET_LOCAL_SKILL_DIRS
  if (configured) {
    for (const item of configured.split(/[;|]/)) {
      const dir = item.trim()
      if (dir !== '') dirs.push(resolve(dir))
    }
  }
  const found = []
  const seen = new Set()
  for (const dir of dirs) {
    const key = toPosix(dir).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (!await exists(dir)) continue
    // Detection only needs to know whether the folder holds at least one skill;
    // the full scan happens when the source is loaded.
    const plugins = await scanLocalSkills(dir, 1)
    if (plugins.length === 0) continue
    const label = candidateLabel(dir)
    const matching = LOCAL_SKILL_CANDIDATES.find(item => toPosix(dir).endsWith(`/${item.dir}`))
    // Full-path hash keeps ids unique even when two agents share a long home
    // prefix (e.g. .workbuddy vs .workbuddy-ai collided with a truncated name).
    const fingerprint = createHash('sha256').update(toPosix(dir)).digest('hex').slice(0, 10)
    found.push(makeLocalSkillsSource(dir, {
      id: `local-skills-${fingerprint}`,
      label: `${label} · ${basename(dir)}`,
      market: matching?.market ?? 'unknown',
    }))
  }
  return found
}

// Codex keeps its personal marketplace at ~/.agents/plugins/marketplace.json
// and resolves each entry's source.path against the marketplace root (the home
// directory, not .agents/plugins). Repo marketplaces live at
// <repo>/.agents/plugins/marketplace.json and are added as ordinary sources.
export async function detectCodexSources() {
  const configured = String(process.env.DSH_XMARKET_CODEX_ROOT ?? '').trim()
  const root = configured === '' ? homedir() : resolve(configured)
  const marketplace = join(root, '.agents', 'plugins', 'marketplace.json')
  if (!await exists(marketplace)) return []
  return [makeSource(root, {
    id: 'codex-personal',
    label: 'Codex 个人市场',
    market: 'codex',
  })]
}

export async function detectBuiltinSources() {
  const stateFile = process.env.DSH_XMARKET_WORKBUDDY_MARKETPLACES
    ?? join(homedir(), '.workbuddy-ai', 'plugins', 'known_marketplaces.json')
  const raw = await readJson(stateFile, null)
  if (raw === null || typeof raw !== 'object') return []
  const found = []
  for (const [id, info] of Object.entries(raw)) {
    if (info?.type !== 'directory') continue
    const dir = info.installLocation
    if (typeof dir !== 'string' || dir === '' || !await exists(dir)) continue
    found.push(makeSource(dir, {
      id: `wb-builtin-${safeName(id)}`,
      label: `WorkBuddy 内置 · ${id}`,
      market: 'workbuddy',
    }))
  }
  return found
}
