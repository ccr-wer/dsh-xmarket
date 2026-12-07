import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  asArray,
  ensureDir,
  exists,
  formatError,
  inside,
  normalizeRelativePath,
  readJson,
  safeName,
  toPosix,
  writeJson,
} from './util.js'

const execFileAsync = promisify(execFile)

const CLAUDE_PATHS = ['.claude-plugin/marketplace.json', 'marketplace.json']
const WORKBUDDY_PATHS = ['.codebuddy-plugin/marketplace.json', '.workbuddy-plugin/marketplace.json', 'marketplace.json']

export const DEFAULT_SOURCES = [
  {
    id: 'claude-official',
    label: 'Claude 官方目录',
    market: 'claude',
    input: 'anthropics/claude-plugins-official',
  },
  {
    id: 'workbuddy-community',
    label: 'WorkBuddy 社区镜像',
    market: 'workbuddy',
    input: 'masx200/codebuddy-plugins-official',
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
  if (kind === 'url') return '远程清单'
  return 'GitHub'
}

function githubRepo(input) {
  const value = String(input ?? '').trim()
  const short = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(value)
  if (short !== null) return { owner: short[1], repo: short[2].replace(/\.git$/, '') }
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/.*)?$/.exec(value)
  if (url !== null) return { owner: url[1], repo: url[2].replace(/\.git$/, '') }
  return null
}

export function makeSource(input, options = {}) {
  const value = String(input ?? '').trim()
  if (value === '') throw new Error('市场地址不能为空')
  const market = options.market === 'claude' || options.market === 'workbuddy' ? options.market : 'auto'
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

export async function loadMarketplace(source) {
  let loaded
  if (source.kind === 'url') {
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

export async function refreshSource(source) {
  const loaded = await loadMarketplace(source)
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

export async function loadSourceSafe(source) {
  try {
    const { loaded, entries } = await refreshSource(source)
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
