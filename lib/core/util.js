import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

export const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store'])

export function toPosix(value) {
  return String(value).replace(/\\/g, '/')
}

export function safeName(value, fallback = 'plugin') {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug === '' ? fallback : slug
}

export async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function readJson(path, fallback = undefined) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return fallback
  }
}

export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export async function ensureDir(path) {
  await mkdir(path, { recursive: true })
}

export async function resetDir(path) {
  await rm(path, { recursive: true, force: true })
  await mkdir(path, { recursive: true })
}

export async function copyTree(from, to, extraSkip = null) {
  await mkdir(dirname(to), { recursive: true })
  await cp(from, to, {
    recursive: true,
    force: true,
    filter(source) {
      const name = source.split(/[\\/]/).pop() ?? ''
      if (SKIP_DIRS.has(name)) return false
      if (extraSkip !== null && extraSkip.has(name)) return false
      return true
    },
  })
}

export async function walkFiles(root, { maxDepth = 4 } = {}) {
  const out = []
  async function visit(dir, depth) {
    if (depth > maxDepth) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await visit(full, depth + 1)
      } else if (entry.isFile()) {
        out.push(full)
      }
    }
  }
  await visit(root, 0)
  return out
}

export function inside(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep))
}

export function firstParagraph(text) {
  const cleaned = String(text ?? '')
    .replace(/^---[\s\S]*?---\s*/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/\n\s*\n/)
    .map(line => line.replace(/^#+\s*/gm, '').trim())
    .find(Boolean)
  return (cleaned ?? '').slice(0, 240)
}

function parseScalar(raw) {
  const value = raw.trim()
  if (value === '') return ''
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1)
  }
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null' || value === '~') return null
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value)
  if (value.startsWith('[') && value.endsWith(']')) {
    return value.slice(1, -1).split(',').map(part => parseScalar(part)).filter(part => part !== '')
  }
  return value
}

export function parseFrontmatter(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source)
  if (match === null) return { data: {}, body: source.trim() }
  // Some agents write JSON between the --- fences, either a complete object or
  // bare "key": value lines without braces/commas (seen in Sclaw skills).
  const inner = match[1].trim()
  const jsonCandidates = []
  if (inner.startsWith('{')) jsonCandidates.push(inner)
  const innerLines = inner.split(/\r?\n/).filter(line => line.trim() !== '')
  if (innerLines.length > 0 && innerLines.every(line => /^\s*"[^"]+"\s*:/.test(line))) {
    jsonCandidates.push(`{${innerLines.map(line => line.replace(/,\s*$/, '')).join(',')}}`)
  }
  for (const candidate of jsonCandidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { data: parsed, body: source.slice(match[0].length).trim() }
      }
    } catch {
      // Not valid JSON; fall through to the line-based parser below.
    }
  }
  const data = {}
  let currentKey = null
  let block = null // { key, marker, lines } for YAML | / > scalars
  const lines = match[1].split(/\r?\n/)
  const finishBlock = () => {
    if (block === null) return
    const joiner = block.marker === '>' ? ' ' : '\n'
    data[block.key] = block.lines.join(joiner).trim()
    block = null
  }
  for (const line of lines) {
    if (block !== null) {
      if (/^\s{2,}/.test(line) || line.trim() === '') {
        block.lines.push(line.replace(/^\s{2}/, ''))
        continue
      }
      finishBlock()
    }
    if (/^\s*#/.test(line) || line.trim() === '') continue
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item !== null && currentKey !== null) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = []
      data[currentKey].push(parseScalar(item[1]))
      continue
    }
    const pair = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line)
    if (pair === null) continue
    currentKey = pair[1]
    const value = pair[2]
    if (value === '|' || value === '>' || /^[|>][+-]?\d*$/.test(value)) {
      block = { key: currentKey, marker: value[0], lines: [] }
      continue
    }
    data[currentKey] = value === '' ? [] : parseScalar(value)
  }
  finishBlock()
  return { data, body: source.slice(match[0].length).trim() }
}

export function asArray(value) {
  if (value === undefined || value === null || value === '') return []
  return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [String(value)]
}

export function normalizeRelativePath(value) {
  return toPosix(String(value ?? '')).replace(/^\.\//, '').replace(/^\/+/, '')
}

export function formatError(error) {
  if (error instanceof Error) return error.message
  return String(error)
}
