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
]

const cloneCache = new Map()

export function inferMarket(path) {
  const value = toPosix(path)
  if (value.includes('.codebuddy-plugin') || value.includes('.workbuddy-plugin')) return 'workbuddy'
  if (value.includes('.claude-plugin')) return 'claude'
  return 'unknown'
}

export function marketLabel(market) {
  if (market === 'claude') return 'Claude Code'
  if (market === 'workbuddy') return 'WorkBuddy'
  return '未知来源'
}

export function sourceKindLabel(kind) {
  if (kind === 'local') return '本地目录'
  if (kind === 'local-skills') return '本地技能'
  if (kind === 'url') return '远程清单'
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

export function makeSource(input, options = {}) {
  const value = String(input ?? '').trim()
  if (value === '') throw new Error('市场地址不能为空')
  const market = options.market === 'claude' || options.market === 'workbuddy' ? options.market : 'auto'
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
    headers: { accept: 'application/json, text/plain, */*', 'user-agent': 'dsh-xmarket/0.3.0' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.text()
}

async function fetchBuffer(url, timeoutMs = 20000) {
  const response = await fetch(url, {
    headers: { accept: '*/*', 'user-agent': 'dsh-xmarket/0.3.0' },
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

async function readMarketplaceLocal(dir) {
  const candidates = [...CLAUDE_PATHS, ...WORKBUDDY_PATHS]
  for (const path of candidates) {
    const full = join(dir, path)
    if (await exists(full)) {
      return { text: await readFile(full, 'utf8'), path, url: full, branch: null }
    }
  }
  throw new Error(`目录中没有 .claude-plugin / .codebuddy-plugin / .workbuddy-plugin marketplace.json：${dir}`)
}

// Scan an installed-skills directory: each immediate child holding a SKILL.md
// becomes one synthetic marketplace entry. Metadata files and hidden/utility
// directories are ignored. Nothing is copied here — materialize points back
// at the original folder.
async function scanLocalSkills(dir) {
  let children
  try {
    children = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const plugins = []
  for (const child of children) {
    if (!child.isDirectory() || child.name.startsWith('.') || child.name === '__MACOSX') continue
    const skillFile = join(dir, child.name, 'SKILL.md')
    if (!await exists(skillFile)) continue
    let name = child.name
    let description = ''
    let version = ''
    try {
      const raw = await readFile(skillFile, 'utf8')
      const { data } = parseFrontmatter(raw)
      if (typeof data.name === 'string' && data.name.trim() !== '') name = data.name.trim()
      if (typeof data.description === 'string') description = data.description
      if (typeof data.version === 'string') version = data.version
    } catch {
      // A readable SKILL.md is enough; frontmatter is best-effort metadata.
    }
    plugins.push({
      name,
      displayName: name,
      description: String(description).slice(0, 400),
      version: String(version),
      source: { source: 'local-dir', path: join(dir, child.name) },
    })
  }
  return plugins
}

export async function loadMarketplace(source, dataDir = DATA_DIR) {
  let loaded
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
  if (source.kind === 'zip') {
    const root = await downloadZipMarket(source, dataDir)
    loaded = { ...(await readMarketplaceLocal(root)), dir: root }
  } else if (source.kind === 'url') {
    loaded = { text: await fetchText(source.url), path: 'marketplace.json', url: source.url, branch: null }
  } else if (source.kind === 'local') {
    loaded = await readMarketplaceLocal(source.dir)
  } else {
    const preferred = source.market === 'workbuddy' ? WORKBUDDY_PATHS : source.market === 'claude' ? CLAUDE_PATHS : []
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
  return JSON.stringify(sourceValue)
}

export function normalizeEntry(entry, source, loaded) {
  const name = String(entry?.name ?? '').trim()
  if (name === '') return null
  const hints = componentHints(entry)
  const onlyMcp = hints.mcp > 0 && hints.skills + hints.commands + hints.agents + hints.hooks === 0
  const unsupportedSource = typeof entry.source === 'object' && entry.source !== null
    && ['npm', 'archive', 'command'].includes(entry.source.source)
  const repoUrl = typeof entry.repository === 'string'
    ? entry.repository
    : typeof entry.homepage === 'string'
      ? entry.homepage
      : loaded.repoUrl
  return {
    id: `${source.id}:${name}`,
    sourceId: source.id,
    sourceLabel: source.label,
    market: loaded.market,
    marketLabel: marketLabel(loaded.market),
    name,
    displayName: String(entry.displayName ?? entry.title ?? name),
    description: String(entry.description ?? ''),
    version: String(entry.version ?? ''),
    author: typeof entry.author === 'string' ? entry.author : String(entry.author?.name ?? ''),
    license: String(entry.license ?? ''),
    repoUrl: repoUrl ?? '',
    marketplacePath: loaded.marketplacePath,
    marketplaceUrl: loaded.marketplaceUrl,
    branch: loaded.branch,
    sourceSpec: entry.source ?? null,
    sourceDescription: sourceDescription(entry.source),
    components: hints,
    mcpAvailable: hints.mcp > 0,
    onlyMcp,
    importable: !unsupportedSource,
    reason: unsupportedSource ? `暂不支持 ${entry.source.source} 来源` : '',
  }
}

export async function refreshSource(source, dataDir = DATA_DIR) {
  const loaded = await loadMarketplace(source, dataDir)
  const entries = loaded.marketplace.plugins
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

export async function materializeEntry({ entry, source, loaded, dataDir }) {
  const spec = entry.sourceSpec
  const workRoot = join(dataDir, 'work', safeName(entry.sourceId), safeName(entry.name))
  if (spec === null || spec === undefined) {
    return await syntheticPlugin(entry, workRoot)
  }
  if (typeof spec === 'string') {
    if (!spec.startsWith('./') && !spec.startsWith('../') && !spec.startsWith('/')) {
      throw new Error(`不支持的插件 source：${spec}`)
    }
    const rel = normalizeRelativePath(spec)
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
  if (spec.source === 'npm' || spec.source === 'archive' || spec.source === 'command') {
    throw new Error(`当前版本不支持 ${spec.source} 来源`)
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
        count: entries.length,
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
  { dir: '.claude/skills', label: 'Claude Code', market: 'claude' },
  { dir: '.agents/skills', label: '通用技能', market: 'unknown' },
  { dir: '.codex/skills', label: 'Codex', market: 'unknown' },
  { dir: '.qoder/skills', label: 'Qoder', market: 'unknown' },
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
    const plugins = await scanLocalSkills(dir)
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
