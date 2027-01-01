import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import {
  asArray,
  copyTree,
  ensureDir,
  exists,
  firstParagraph,
  normalizeRelativePath,
  parseFrontmatter,
  readJson,
  resetDir,
  safeName,
  toPosix,
  walkFiles,
  writeJson,
} from './util.js'
import { detectLayout, PRIVATE_META_FILES } from './layout.js'
import { gateLine } from './progressive-boot.js'

const MANIFEST_PATHS = [
  '.claude-plugin/plugin.json',
  '.workbuddy-plugin/plugin.json',
  '.codebuddy-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  'plugin.json',
]

const MAX_SKILLS = 200
const MAX_COMMANDS = 200
const MAX_AGENTS = 100

async function findManifest(root) {
  for (const rel of MANIFEST_PATHS) {
    const full = join(root, rel)
    if (await exists(full)) {
      return { path: full, rel, data: await readJson(full, {}) }
    }
  }
  return { path: null, rel: null, data: {} }
}

function mergeManifest(entry, manifest) {
  const merged = { ...entry, ...manifest }
  for (const key of ['skills', 'commands', 'agents', 'hooks', 'mcpServers']) {
    if (manifest[key] === undefined && entry[key] !== undefined) merged[key] = entry[key]
  }
  return merged
}

function pluginName(manifest, entry, root) {
  return String(manifest.name ?? entry.name ?? basename(root)).trim() || 'plugin'
}

function invocationForSkill(data) {
  const model = data['disable-model-invocation'] !== true
  const user = data['user-invocable'] !== false
  return { modelInvocable: model, userInvocable: user }
}

function invocationForCommand(data) {
  const user = data['user-invocable'] === false ? false : true
  return { modelInvocable: false, userInvocable: user }
}

async function readSkillFile(file, root, pluginSlug) {
  const raw = await readFile(file, 'utf8')
  const { data, body } = parseFrontmatter(raw)
  const isSkillMd = basename(file).toLowerCase() === 'skill.md'
  const base = isSkillMd ? basename(dirname(file)) : basename(file, extname(file))
  const rawName = String(data.name ?? base)
  const name = safeName(rawName, `${pluginSlug}-skill`)
  const description = String(data.description ?? firstParagraph(body) ?? '').slice(0, 400)
  // A SKILL.md at the directory root has no "skill folder" to point at, but its
  // scripts/references still live there. Use '.' so the generated bundle passes
  // a resourceBase pointing at content/ instead of dropping resources entirely.
  const rel = toPosix(relative(root, dirname(file)))
  return {
    name,
    description: description === '' ? `${pluginNameFromSlug(pluginSlug)} 技能` : description,
    whenToUse: typeof data.when_to_use === 'string' ? data.when_to_use : typeof data.whenToUse === 'string' ? data.whenToUse : undefined,
    content: body,
    invocation: invocationForSkill(data),
    resourcePath: rel === '' ? '.' : rel,
    origin: toPosix(relative(root, file)),
    kind: 'skill',
  }
}

async function readCommandFile(file, root, pluginSlug) {
  const raw = await readFile(file, 'utf8')
  const { data, body } = parseFrontmatter(raw)
  const base = basename(file, extname(file))
  const name = safeName(`${pluginSlug}-${String(data.name ?? base)}`, `${pluginSlug}-command`)
  const description = String(data.description ?? firstParagraph(body) ?? '').slice(0, 400)
  return {
    name,
    description: description === '' ? `${pluginNameFromSlug(pluginSlug)} 命令` : description,
    content: body,
    invocation: invocationForCommand(data),
    resourcePath: toPosix(relative(root, dirname(file))),
    origin: toPosix(relative(root, file)),
    kind: 'command',
  }
}

function pluginNameFromSlug(slug) {
  return slug.split('-').filter(Boolean).slice(-2).join(' ') || slug
}

async function listMarkdown(root, { skillDirs = false } = {}) {
  if (!await exists(root)) return []
  const entries = await walkFiles(root, { maxDepth: 4 })
  const files = entries.filter(file => extname(file).toLowerCase() === '.md')
  if (!skillDirs) return files
  const nestedSkill = files.filter(file => basename(file).toLowerCase() === 'skill.md')
  const topLevel = files.filter(file => dirname(file) === root)
  return [...new Set([...nestedSkill, ...topLevel])]
}

async function collectComponentFiles(root, spec, { skillDirs = false, limit = MAX_SKILLS } = {}) {
  const paths = asArray(spec)
  const out = []
  const add = file => {
    if (out.length >= limit) return
    if (!out.includes(file)) out.push(file)
  }
  for (const raw of paths) {
    const path = resolve(root, normalizeRelativePath(raw))
    if (!await exists(path)) continue
    const info = await stat(path)
    if (info.isFile() && extname(path).toLowerCase() === '.md') {
      add(path)
    } else if (info.isDirectory()) {
      const files = await listMarkdown(path, { skillDirs })
      for (const file of files) add(file)
    }
  }
  return out
}

// Some bundled skill collections keep each skill in a top-level <name>/SKILL.md
// folder without a `skills/` directory or a `skills` manifest field.
async function topLevelSkillDirs(root) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    if (await exists(join(root, entry.name, 'SKILL.md'))) out.push(`./${entry.name}`)
    if (out.length >= MAX_SKILLS) break
  }
  return out.sort()
}

async function collectSkills(root, manifest, pluginSlug) {
  const spec = manifest.skills === undefined ? ['./skills'] : manifest.skills
  const files = await collectComponentFiles(root, spec, { skillDirs: true, limit: MAX_SKILLS })
  const skills = []
  for (const file of files) skills.push(await readSkillFile(file, root, pluginSlug))
  return skills
}

async function collectCommands(root, manifest, pluginSlug) {
  const spec = manifest.commands === undefined ? ['./commands'] : manifest.commands
  const files = await collectComponentFiles(root, spec, { limit: MAX_COMMANDS })
  const commands = []
  for (const file of files) commands.push(await readCommandFile(file, root, pluginSlug))
  return commands
}

// Claude/CodeBuddy agent frontmatter accepts `tools: Read, Bash`, a JSON-ish
// list, or a YAML block list. parseFrontmatter returns a string for the first
// two shapes, so split commas and strip stray list markers here.
function parseAgentTools(value) {
  const out = []
  for (const item of asArray(value)) {
    for (const part of String(item).split(',')) {
      const name = part.trim().replace(/^-\s*/, '').replace(/^['"]|['"]$/g, '').trim()
      if (name !== '' && !out.includes(name)) out.push(name)
    }
  }
  return out
}

async function collectAgents(root, manifest) {
  const spec = manifest.agents === undefined ? ['./agents'] : manifest.agents
  const files = await collectComponentFiles(root, spec, { limit: MAX_AGENTS })
  const agents = []
  for (const file of files) {
    const raw = await readFile(file, 'utf8')
    const { data, body } = parseFrontmatter(raw)
    agents.push({
      name: String(data.name ?? basename(file, extname(file))),
      description: String(data.description ?? firstParagraph(body) ?? ''),
      model: data.model === undefined ? undefined : String(data.model),
      tools: parseAgentTools(data.tools),
      toolsSpecified: data.tools !== undefined,
      origin: toPosix(relative(root, file)),
      body,
    })
  }
  return agents
}

// Claude agents without a `tools:` field inherit the host's whole toolset.
const AGENT_DEFAULT_TOOLS = ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Bash', 'WebSearch', 'WebFetch', 'TodoWrite', 'Skill']

// Claude/CodeBuddy tool names → DSH tool plugin groups. MCP tools (mcp__*) are
// served globally by the MCP manager, and tools with no DSH counterpart (LSP,
// Task, SendMessage, ...) are reported as ignored instead of silently dropped.
const AGENT_TOOL_GROUPS = {
  read: ['read', 'notebookread', 'ls'],
  write: ['write'],
  edit: ['edit', 'multiedit', 'notebookedit'],
  search: ['grep', 'glob'],
  shell: ['bash', 'shell'],
  jobs: ['bashoutput', 'killshell'],
  webSearch: ['websearch'],
  webFetch: ['webfetch'],
  todo: ['todowrite'],
  skill: ['skill'],
  askUser: ['askuserquestion'],
}

const AGENT_TOOL_LOOKUP = new Map()
for (const [group, names] of Object.entries(AGENT_TOOL_GROUPS)) {
  for (const name of names) AGENT_TOOL_LOOKUP.set(name, group)
}

function shellToolPlugin() {
  return process.platform === 'win32' ? '@deepseek-ai/dsh-tool-pwsh' : '@deepseek-ai/dsh-tool-bash'
}

function shellToolRowId() {
  return process.platform === 'win32' ? 'tool-pwsh' : 'tool-bash'
}

// dsh-persona's prefix is a strict prompt template: any `{{name}}` must be a
// registered variable or assembly throws. Agent prose that contains literal
// `{{...}}` (templates for other hosts) is neutralized before it reaches the
// preset so one agent cannot break its own preset mount.
function escapePromptBraces(text) {
  let out = String(text ?? '')
  while (out.includes('{{')) out = out.replaceAll('{{', '{ {')
  return out
}

function oneLine(value, max = 200) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function agentToolRows(agent) {
  const tools = agent.toolsSpecified ? agent.tools : AGENT_DEFAULT_TOOLS
  const groups = new Set()
  const ignored = []
  const mcpTools = []
  for (const tool of tools) {
    if (/^mcp__/i.test(tool)) {
      mcpTools.push(tool)
      continue
    }
    const group = AGENT_TOOL_LOOKUP.get(tool.toLowerCase())
    if (group === undefined) {
      if (!ignored.includes(tool)) ignored.push(tool)
    } else {
      groups.add(group)
    }
  }
  const rows = []
  if (groups.has('read') || groups.has('write') || groups.has('edit')) {
    rows.push({
      id: 'tool-fs',
      name: '@deepseek-ai/dsh-tool-fs',
      config: {
        read: groups.has('read'),
        readImage: groups.has('read'),
        write: groups.has('write'),
        edit: groups.has('edit'),
        applyPatch: false,
      },
    })
  }
  if (groups.has('search')) {
    rows.push({ id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } })
  }
  if (groups.has('shell')) {
    rows.push({ id: shellToolRowId(), name: shellToolPlugin() })
  }
  if (groups.has('shell') || groups.has('jobs')) {
    rows.push({ id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' })
  }
  if (groups.has('webSearch') || groups.has('webFetch')) {
    rows.push({
      id: 'tool-web',
      name: '@deepseek-ai/dsh-tool-web',
      config: { search: groups.has('webSearch'), fetch: groups.has('webFetch'), searchTimeoutMs: 60000 },
    })
  }
  if (groups.has('todo')) {
    rows.push({ id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } })
  }
  if (groups.has('skill')) {
    rows.push({ id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' })
  }
  if (groups.has('askUser')) {
    rows.push({ id: 'tool-ask-user', name: '@deepseek-ai/dsh-tool-ask-user' })
  }
  return { rows, ignored, mcpTools }
}

// Each agent becomes a real DSH agent preset: its markdown body is the persona
// and the frontmatter `tools:` list is mapped onto DSH tool plugins. The preset
// id is what the model passes as `agent_preset` to the subagent tool, so it
// carries a short plugin hash to stay unique across installed plugins.
function buildAgentPresets({ slug, pluginName, agents }) {
  const hash = shortHash(slug, 6)
  const used = new Set()
  return agents.map((agent, index) => {
    const base = safeName(agent.name, 'agent')
    let agentSlug = base
    let counter = 2
    while (used.has(agentSlug)) {
      agentSlug = `${base}-${counter}`
      counter += 1
    }
    used.add(agentSlug)
    const description = oneLine(agent.description || `${agent.name} agent`, 200)
    const { rows, ignored, mcpTools } = agentToolRows(agent)
    return {
      id: `xmarket-${hash}-${agentSlug}`,
      slug: agentSlug,
      name: `${pluginName} / ${agent.name}`,
      description,
      order: 900 + index,
      agentName: agent.name,
      origin: agent.origin,
      ignoredTools: ignored,
      mcpTools,
      rows: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: escapePromptBraces(agent.body) } },
        ...rows,
      ],
    }
  })
}

// Compact system-prompt section that tells the model which subagent presets
// exist. The subagent tool's `agent_preset` enum only lists ids, so without
// this the model would have to guess what each agent does.
function buildAgentPromptText(pluginName, toolName, presets) {
  const lines = [
    `The plugin "${pluginName}" provides subagent presets. Start one with the \`${toolName}\` tool and set \`agent_preset\`; omit \`agent_preset\` to use \`${presets[0].id}\`.`,
  ]
  const maxAgents = 40
  const maxChars = 4000
  let length = lines[0].length
  let listed = 0
  for (const preset of presets) {
    if (listed >= maxAgents) break
    const line = `- \`${preset.id}\`: ${oneLine(preset.description, 140)}`
    if (length + line.length + 1 > maxChars) break
    lines.push(line)
    length += line.length + 1
    listed += 1
  }
  if (listed < presets.length) lines.push(`- ... and ${presets.length - listed} more valid \`agent_preset\` values.`)
  return lines.join('\n')
}

async function readHooks(root, manifest) {
  const spec = manifest.hooks
  if (spec === undefined || spec === null) {
    const fallback = join(root, 'hooks', 'hooks.json')
    if (await exists(fallback)) {
      const data = await readJson(fallback, null)
      return { data, origin: 'hooks/hooks.json', inline: false }
    }
    return { data: null, origin: null, inline: false }
  }
  if (typeof spec === 'object' && !Array.isArray(spec)) {
    return { data: { hooks: spec.hooks ?? spec }, origin: 'inline', inline: true }
  }
  const paths = asArray(spec)
  const merged = {}
  const origins = []
  for (const raw of paths) {
    const path = resolve(root, normalizeRelativePath(raw))
    if (!await exists(path)) continue
    const parsed = await readJson(path, null)
    const hooks = parsed?.hooks ?? parsed
    if (hooks && typeof hooks === 'object') {
      for (const [event, value] of Object.entries(hooks)) {
        if (merged[event] === undefined) merged[event] = []
        merged[event] = Array.isArray(merged[event]) ? [...merged[event], ...(Array.isArray(value) ? value : [value])] : [value]
      }
      origins.push(toPosix(relative(root, path)))
    }
  }
  return { data: Object.keys(merged).length === 0 ? null : { hooks: merged }, origin: origins.join(', '), inline: false }
}

function normalizeStringMap(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (item === null || item === undefined) continue
    out[String(key)] = String(item)
  }
  return Object.keys(out).length === 0 ? undefined : out
}

// Claude Code keeps MCP servers either in .mcp.json or inline in plugin.json,
// and the value may also be a path list. Collect all three shapes into one table.
async function readMcpServers(root, manifest) {
  const servers = {}
  const origins = []
  const absorb = (data, origin) => {
    // Codex accepts both a direct server map and a wrapped { mcp_servers } object.
    const table = data?.mcpServers ?? data?.mcp_servers ?? data
    if (table === null || typeof table !== 'object' || Array.isArray(table)) return
    let added = 0
    for (const [key, value] of Object.entries(table)) {
      if (value === null || typeof value !== 'object') continue
      if (servers[key] !== undefined) continue
      servers[key] = value
      added += 1
    }
    if (added > 0) origins.push(origin)
  }

  const dotMcp = join(root, '.mcp.json')
  if (await exists(dotMcp)) absorb(await readJson(dotMcp, null), '.mcp.json')

  // Antigravity keeps MCP servers in mcp_config.json instead of .mcp.json.
  const antigravityMcp = join(root, 'mcp_config.json')
  if (await exists(antigravityMcp)) absorb(await readJson(antigravityMcp, null), 'mcp_config.json')

  const spec = manifest.mcpServers
  if (typeof spec === 'string' || Array.isArray(spec)) {
    for (const raw of asArray(spec)) {
      const path = resolve(root, normalizeRelativePath(raw))
      if (!await exists(path)) continue
      absorb(await readJson(path, null), toPosix(relative(root, path)))
    }
  } else if (spec !== null && typeof spec === 'object') {
    absorb({ mcpServers: spec }, 'inline')
  }

  return { servers, origins }
}

// DSH's McpManagedServerEntry only understands command/args/env/cwd or url/headers,
// so transport type is inferred from which field is present and unknown keys are dropped.
function toMcpEntry(raw, contentRoot) {
  if (raw === null || typeof raw !== 'object') return null
  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  // Antigravity's mcp_config.json names remote endpoints serverUrl.
  const url = (typeof raw.url === 'string' ? raw.url : typeof raw.serverUrl === 'string' ? raw.serverUrl : '').trim()
  if (command === '' && url === '') return null
  const entry = {}
  if (command !== '') {
    entry.command = replacePluginRoots(command, contentRoot)
    if (Array.isArray(raw.args)) {
      entry.args = raw.args.map(arg => replacePluginRoots(String(arg), contentRoot))
    }
    const env = normalizeStringMap(raw.env)
    if (env !== undefined) entry.env = replacePluginRoots(env, contentRoot)
    if (typeof raw.cwd === 'string' && raw.cwd.trim() !== '') {
      entry.cwd = replacePluginRoots(raw.cwd.trim(), contentRoot)
    }
  } else {
    entry.url = replacePluginRoots(url, contentRoot)
    const headers = normalizeStringMap(raw.headers)
    if (headers !== undefined) entry.headers = replacePluginRoots(headers, contentRoot)
  }
  return entry
}

const MCP_NAME_MAX = 32
const MCP_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

function shortHash(input, length = 5) {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36).padStart(length, '0').slice(-length)
}

// DSH rejects any MCP server name outside /^[A-Za-z0-9_-]{1,32}$/, and the first
// scheme (bridge-<slug>-<server>) blew past that for 85% of the marketplace. Keep the
// server name readable and carry the plugin identity in a short hash instead.
function mcpServerName(slug, serverName, taken) {
  const clean = safeName(serverName, 'server') || 'server'
  const head = 'xmarket-'
  const tail = `-${shortHash(slug)}`
  const room = Math.max(1, MCP_NAME_MAX - head.length - tail.length)
  const base = clean.slice(0, room)
  let candidate = head + base + tail
  let counter = 2
  while (taken.has(candidate)) {
    const suffix = `-${counter}`
    candidate = head + base.slice(0, Math.max(1, room - suffix.length)) + suffix + tail
    counter += 1
  }
  if (!MCP_NAME_PATTERN.test(candidate)) {
    throw new Error(`生成的 MCP server 名不合法：${candidate}`)
  }
  return candidate
}

function buildMcpList(analysis, contentRoot) {
  const out = []
  const used = new Set()
  for (const [serverName, raw] of Object.entries(analysis.mcp)) {
    const entry = toMcpEntry(raw, contentRoot)
    if (entry === null) continue
    const name = mcpServerName(analysis.slug, serverName, used)
    used.add(name)
    out.push({ name, entry, origin: serverName })
  }
  return out
}

// Preview form: keeps the original command/url so the user can judge what will run,
// instead of the package-path-substituted form used in the generated bundle.
function describeMcpServer(origin, raw) {
  if (raw === null || typeof raw !== 'object') {
    return { origin, transport: 'unknown', problem: '配置不是对象' }
  }
  const command = typeof raw.command === 'string' ? raw.command.trim() : ''
  const url = typeof raw.url === 'string' ? raw.url.trim() : ''
  if (command === '' && url === '') {
    return { origin, transport: 'unknown', problem: '既没有 command 也没有 url' }
  }
  if (command !== '') {
    return {
      origin,
      transport: 'stdio',
      command,
      args: Array.isArray(raw.args) ? raw.args.map(String) : [],
      envKeys: Object.keys(raw.env ?? {}),
    }
  }
  return { origin, transport: 'remote', url, headerKeys: Object.keys(raw.headers ?? {}) }
}

// Flattens the hook tree into events and the commands they would spawn, so a preview
// can show the actual command line instead of just "hooks detected".
function describeHooks(hooks) {
  const data = hooks?.data
  if (data === null || data === undefined) return { events: [], commands: [] }
  const table = data.hooks ?? data
  const events = []
  const commands = []
  for (const [event, value] of Object.entries(table)) {
    const groups = Array.isArray(value) ? value : [value]
    let count = 0
    for (const group of groups) {
      const inner = Array.isArray(group?.hooks) ? group.hooks : [group]
      for (const item of inner) {
        if (item === null || typeof item !== 'object') continue
        count += 1
        if (typeof item.command === 'string' && item.command.trim() !== '') {
          commands.push({
            event,
            command: item.command.trim(),
            timeout: typeof item.timeout === 'number' ? item.timeout : null,
            matcher: typeof group?.matcher === 'string' ? group.matcher : '',
          })
        }
      }
    }
    if (count > 0) events.push({ event, count })
  }
  return { events, commands }
}

export async function inspectPlugin({ root, entry, enableHooks = false, enableMcp = false }) {
  const analysis = await analyzePlugin({ root, entry, enableHooks })
  const servers = Object.entries(analysis.mcp).map(([origin, raw]) => describeMcpServer(origin, raw))
  const warnings = []
  if (servers.some(item => item.transport === 'remote')) {
    warnings.push('远程 MCP：DSH 的 mcp-manager 不支持 OAuth 流程，需要授权的端点会连接失败')
  }
  if (servers.some(item => item.transport === 'stdio')) {
    warnings.push('stdio MCP：导入后会在宿主机启动下方列出的命令')
  }
  if (servers.some(item => (item.envKeys ?? []).length > 0)) {
    warnings.push('MCP 环境变量原样透传，${VAR} 不做展开，密钥不会写入产物')
  }
  if (analysis.agents.length > 0) {
    warnings.push(`Agents ${analysis.agents.length} 个：将注册为子代理 preset（工具 ${analysis.subagentTool}，用 agent_preset 选择，沿用父代理模型）`)
    const ignored = [...new Set(analysis.agentPresets.flatMap(preset => preset.ignoredTools))]
    if (ignored.length > 0) {
      warnings.push(`这些 Agent 工具在 DSH 没有对应，已忽略：${ignored.slice(0, 8).join('、')}${ignored.length > 8 ? ' 等' : ''}`)
    }
  }
  if (analysis.hooksDetected && describeHooks(analysis.hooksRaw).commands.length > 0) {
    warnings.push('Hooks 默认不启用；勾选后会在每次工具调用前以你的权限执行下方命令')
  }
  return {
    name: analysis.name,
    slug: analysis.slug,
    layout: analysis.layout,
    version: normalizeVersion(analysis.manifest.version ?? entry.version ?? '0.1.0'),
    skills: analysis.skills.map(item => ({ name: item.name, description: item.description, origin: item.origin })),
    commands: analysis.commands.map(item => ({ name: item.name, description: item.description, origin: item.origin })),
    agents: analysis.agents.map(item => ({ name: item.name, description: item.description, origin: item.origin })),
    agentPresets: analysis.agentPresets.map(item => ({
      id: item.id,
      name: item.name,
      description: item.description,
      tools: item.rows.filter(row => row.id !== 'persona').map(row => row.name),
      ignoredTools: item.ignoredTools,
    })),
    subagentTool: analysis.subagentTool,
    hooks: {
      detected: analysis.hooksDetected,
      origin: analysis.hooks.origin,
      enabled: analysis.hooks.data !== null,
      ...describeHooks(analysis.hooksRaw),
    },
    mcp: { servers, enabled: enableMcp && servers.length > 0 },
    warnings,
  }
}

function yamlQuote(value) {
  return JSON.stringify(String(value))
}

function renderIndex(meta, skills, mcpServers = [], agentContext = null) {
  const lines = [
    mcpServers.length > 0
      ? "import { readFileSync, writeFileSync } from 'node:fs'"
      : "import { readFileSync } from 'node:fs'",
    "import { dirname, join } from 'node:path'",
    "import { fileURLToPath } from 'node:url'",
    '',
    'const root = dirname(fileURLToPath(import.meta.url))',
    "const skills = JSON.parse(readFileSync(join(root, 'skills.json'), 'utf8'))",
  ]
  if (mcpServers.length > 0) {
    lines.push("const mcpServers = JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8'))")
  }
  lines.push(
    '',
    `export const name = ${JSON.stringify(meta.pluginId)}`,
    "export const inject = ['skills']",
    '',
  )
  if (agentContext !== null) {
    lines.push(
      '// Agent presets are declared in cordis.patch.yml and started through the host',
      '// subagent tool. This section tells the model which presets exist and what each',
      '// one does; the tool enum alone only exposes the preset ids.',
      `const agentContext = ${JSON.stringify(agentContext, null, 2)}`,
      '',
    )
  }
  if (mcpServers.length > 0) {
    lines.push(
      '// mcpManager is resolved lazily: the service may be absent on a stripped-down',
      '// profile, and in that case skills must still register instead of the bundle failing.',
      'function resolveMcpManager(ctx) {',
      '  try {',
      "    if (typeof ctx.get === 'function') {",
      "      const found = ctx.get('mcpManager')",
      '      if (found !== undefined && found !== null) return found',
      '    }',
      "  } catch (error) {}",
      '  return ctx.mcpManager',
      '}',
      '',
      '// Registration failures must stay visible: an earlier build swallowed them, so a',
      '// rejected server name looked identical to a healthy setup. Record the outcome.',
      'function recordMcpStatus(payload) {',
      '  try {',
      "    writeFileSync(join(root, 'mcp-status.json'), JSON.stringify(payload, null, 2))",
      '  } catch (error) {}',
      '}',
      '',
    )
  }
  lines.push(
    'export function apply(ctx) {',
    '  for (const skill of skills) {',
    '    const { resourcePath, ...registration } = skill',
    "    const resourceBase = typeof resourcePath === 'string' && resourcePath !== ''",
    "      ? { kind: 'directory', path: join(root, 'content', resourcePath) }",
    '      : undefined',
    '    ctx.skills.register(resourceBase === undefined ? registration : { ...registration, resourceBase })',
    '  }',
  )
  if (agentContext !== null) {
    lines.push(
      '  if (agentContext.text !== \'\') {',
      '    const attachAgentPrompt = systemPrompt => {',
      "      if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.section !== 'function') return () => {}",
      '      return systemPrompt.section({',
      "        name: 'xmarket:agents:' + name,",
      '        order: 2850,',
      '        text: agentContext.text,',
      '        interpolate: false,',
      '      })',
      '    }',
      "    const directPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined",
      '    if (directPrompt !== undefined && directPrompt !== null) {',
      "      ctx.effect(() => attachAgentPrompt(directPrompt), 'xmarket agent presets prompt')",
      "    } else if (typeof ctx.inject === 'function') {",
      "      ctx.inject(['systemPrompt'], scope => {",
      "        const service = typeof scope.get === 'function' ? scope.get('systemPrompt') : scope.systemPrompt",
      "        scope.effect(() => attachAgentPrompt(service), 'xmarket agent presets prompt')",
      '      })',
      '    }',
      '  }',
    )
  }
  if (mcpServers.length > 0) {
    lines.push(
      '',
      '  if (mcpServers.length === 0) return',
      '  const manager = resolveMcpManager(ctx)',
      "  if (manager === undefined || manager === null || typeof manager.register !== 'function') {",
      "    recordMcpStatus({ managerFound: false, registered: [], failed: [], checkedAt: new Date().toISOString() })",
      '    return',
      '  }',
      '  const disposers = []',
      '  const registered = []',
      '  const failed = []',
      '  for (const server of mcpServers) {',
      '    try {',
      '      const dispose = manager.register(server.name, server.entry)',
      '      registered.push(server.name)',
      "      if (typeof dispose === 'function') disposers.push(dispose)",
      '    } catch (error) {',
      "      failed.push({ name: server.name, error: String(error && error.message ? error.message : error) })",
      '    }',
      '  }',
      '  recordMcpStatus({ managerFound: true, registered, failed, checkedAt: new Date().toISOString() })',
      "  if (disposers.length > 0 && typeof ctx.effect === 'function') {",
      "    ctx.effect(() => () => {",
      '      for (const dispose of disposers) {',
      '        try { dispose() } catch (error) {}',
      '      }',
      "    }, 'xmarket mcp servers')",
      '  }',
    )
  }
  lines.push('}', '')
  return lines.join('\n')
}

function renderPatch(meta, hookConfigPath, presets = [], progressiveBoot = true) {
  const gated = (id, lines) => progressiveBoot
    ? [lines[0], lines[1], gateLine(id), ...lines.slice(2)]
    : lines
  const rows = gated(meta.pluginId, [
    `    - id: ${meta.pluginId}`,
    `      name: ${yamlQuote(meta.packageName)}`,
  ])
  if (hookConfigPath !== null) {
    rows.push(
      ...gated(`${meta.pluginId}-hooks`, [
        `    - id: ${meta.pluginId}-hooks`,
        "      name: '@deepseek-ai/dsh-hooks-claude-code'",
        '      config:',
        `        configPath: ${yamlQuote(hookConfigPath)}`,
        `        pluginRoot: ${yamlQuote(join(meta.packageDir, 'content'))}`,
      ]),
    )
  }
  if (presets.length > 0) {
    const ids = presets.map(preset => preset.id)
    // Host-level delegation tool: the built-in `subagent` row lives inside each
    // preset's group and the profile may restate it, so a generated bundle
    // registers its own tool whose enum only offers this plugin's presets.
    rows.push(
      ...gated(`${meta.pluginId}-delegation`, [
        `    - id: ${meta.pluginId}-delegation`,
        "      name: '@deepseek-ai/dsh-tool-subagent'",
        '      inject:',
        '        - agentPresets',
        '      config:',
        '        provider: spawn',
        `        toolName: ${yamlQuote(meta.subagentTool)}`,
        `        agentPreset: ${yamlQuote(ids[0])}`,
        '        allowedAgentPresets:',
        ...ids.map(id => `          - ${yamlQuote(id)}`),
      ]),
    )
    for (const preset of presets) {
      rows.push(
        ...gated(`${meta.pluginId}-preset-${preset.slug}`, [
          `    - id: ${meta.pluginId}-preset-${preset.slug}`,
          "      name: '@deepseek-ai/dsh-agent-preset'",
          '      config:',
          `        id: ${yamlQuote(preset.id)}`,
          `        name: ${yamlQuote(preset.name)}`,
          `        description: ${yamlQuote(preset.description)}`,
          `        order: ${preset.order}`,
          '        plugins:',
        ]),
      )
      for (const row of preset.rows) {
        rows.push(
          `          - id: ${row.id}`,
          `            name: ${yamlQuote(row.name)}`,
        )
        if (row.config !== undefined) {
          rows.push('            config:')
          for (const [key, value] of Object.entries(row.config)) {
            if (typeof value === 'boolean' || typeof value === 'number') {
              rows.push(`              ${key}: ${String(value)}`)
            } else {
              rows.push(`              ${key}: ${yamlQuote(value)}`)
            }
          }
        }
      }
    }
  }
  return `- insert:\n${rows.join('\n')}\n`
}

function uniqueNames(items) {
  const used = new Set()
  for (const item of items) {
    const base = safeName(item.name, 'item')
    let name = base
    let counter = 2
    while (used.has(name)) {
      name = `${base}-${counter}`
      counter += 1
    }
    used.add(name)
    item.name = name
  }
  return items
}

export function bundleNameForEntry(entry) {
  // A live catalogue can hold a plugin and a skill under the same name; the kind
  // keeps their bundles (and install state) apart.
  const suffix = entry.kind === 'skill' ? '-skill' : entry.kind === 'connector' ? '-mcp' : ''
  return `dsh-xmarket-${safeName(`${entry.sourceId}-${entry.name}${suffix}`)}`
}

function normalizeVersion(value) {
  const match = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(String(value ?? ''))
  return match === null ? '0.1.0' : match[0]
}

function replacePluginRoots(value, contentRoot) {
  if (typeof value === 'string') {
    // Codex hooks use ${PLUGIN_ROOT}; the other agents prefix it with their name.
    return value.replace(/\$\{?(?:(?:CLAUDE|CODEBUDDY|WORKBUDDY)_)?PLUGIN_ROOT\}?/g, contentRoot)
  }
  if (Array.isArray(value)) return value.map(item => replacePluginRoots(item, contentRoot))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replacePluginRoots(item, contentRoot)]))
  }
  return value
}

export async function analyzePlugin({ root, entry, enableHooks = false }) {
  const manifestFile = await findManifest(root)
  const layout = await detectLayout(root)
  const manifest = mergeManifest(entry, manifestFile.data)
  // A standalone SKILL.md directory has no manifest. Fill in only what it can
  // legitimately declare, and never override an explicit entry or real manifest.
  if (layout.synthetic !== null && manifestFile.path === null) {
    for (const key of ['name', 'description', 'skills']) {
      if (manifest[key] === undefined) manifest[key] = layout.synthetic[key]
    }
  }
  // Some single-skill plugin packages ship a manifest with no `skills` field and
  // put SKILL.md at the package root instead of skills/<name>/SKILL.md. Treat
  // that file as the skill, otherwise these plugins look empty to the converter.
  if (manifestFile.path !== null
    && manifest.skills === undefined
    && !(await exists(join(root, 'skills')))) {
    if (await exists(join(root, 'SKILL.md'))) {
      manifest.skills = ['./SKILL.md']
    } else {
      const dirs = await topLevelSkillDirs(root)
      if (dirs.length > 0) manifest.skills = dirs
    }
  }
  const name = pluginName(manifest, entry, root)
  const slug = safeName(`${entry.sourceId}-${name}`)
  const skills = await collectSkills(root, manifest, slug)
  const commands = await collectCommands(root, manifest, slug)
  const agents = await collectAgents(root, manifest)
  // Agents become real DSH subagents through agent presets: one preset per
  // agent with its markdown body as the persona and its `tools:` mapped onto
  // DSH tool plugins. A plugin-level subagent tool exposes only these presets.
  const agentPresets = buildAgentPresets({ slug, pluginName: name, agents })
  const subagentTool = agentPresets.length > 0 ? `xmarket_subagent_${shortHash(slug, 6)}` : ''
  uniqueNames([...skills, ...commands])
  const hooks = await readHooks(root, manifest)
  const mcp = await readMcpServers(root, manifest)
  return {
    name,
    slug,
    manifest,
    manifestPath: manifestFile.rel,
    layout: layout.kind,
    skills,
    commands,
    agents,
    agentPresets,
    subagentTool,
    hooks: enableHooks ? hooks : { data: null, origin: null, inline: false, skipped: hooks.data !== null },
    // Kept regardless of enableHooks so a preview can show what the hooks would run.
    hooksRaw: hooks,
    hooksDetected: hooks.data !== null,
    mcp: mcp.servers,
    mcpOrigins: mcp.origins,
    mcpDetected: Object.keys(mcp.servers).length > 0,
    mcpCount: Object.keys(mcp.servers).length,
  }
}

export async function convertPlugin({ root, entry, dataDir, enableHooks = false, enableMcp = false, progressiveBoot = true }) {
  const analysis = await analyzePlugin({ root, entry, enableHooks })
  const packageName = `dsh-xmarket-${analysis.slug}`
  const pluginId = `xmarket-${analysis.slug}`
  const packageDir = join(dataDir, 'packages', analysis.slug)
  const contentDir = join(packageDir, 'content')
  const mcpList = enableMcp ? buildMcpList(analysis, contentDir) : []
  const components = [...analysis.skills, ...analysis.commands]
  // Plugin-root placeholders in agent prose point at the copied content tree.
  const presets = analysis.agentPresets.map(preset => ({
    ...preset,
    rows: preset.rows.map(row => row.id === 'persona'
      ? { ...row, config: { ...row.config, prefix: replacePluginRoots(row.config.prefix, contentDir) } }
      : row),
  }))
  if (components.length === 0 && presets.length === 0 && analysis.hooks.data === null && mcpList.length === 0) {
    throw new Error('该插件没有可转换的 Skills / Commands / Agents / Hooks / MCP')
  }
  await resetDir(packageDir)
  await ensureDir(contentDir)
  await copyTree(root, contentDir, PRIVATE_META_FILES)

  const registrations = components.map(item => ({
    name: item.name,
    description: item.description,
    ...(item.whenToUse === undefined ? {} : { whenToUse: item.whenToUse }),
    content: replacePluginRoots(item.content, contentDir),
    invocation: item.invocation,
    source: 'custom',
    provider: 'xmarket',
    resourcePath: item.resourcePath,
  }))
  await writeJson(join(packageDir, 'skills.json'), registrations)
  if (mcpList.length > 0) await writeJson(join(packageDir, 'mcp.json'), mcpList)

  let hookConfigPath = null
  if (analysis.hooks.data !== null) {
    const hookFile = join(contentDir, 'hooks', 'hooks.json')
    await ensureDir(dirname(hookFile))
    await writeFile(hookFile, `${JSON.stringify(replacePluginRoots(analysis.hooks.data, contentDir), null, 2)}\n`, 'utf8')
    hookConfigPath = hookFile
  }

  const meta = {
    pluginId,
    packageName,
    packageDir,
    sourceEntryId: entry.id,
    sourceName: analysis.name,
    sourceMarket: entry.market,
    version: normalizeVersion(analysis.manifest.version ?? entry.version ?? '0.1.0'),
    skills: analysis.skills.length,
    commands: analysis.commands.length,
    agents: analysis.agents.length,
    agentPresets: presets.length,
    subagentTool: analysis.subagentTool,
    progressiveBoot: progressiveBoot === true,
    hooks: analysis.hooks.data === null ? 0 : 1,
    mcp: analysis.mcpCount,
    mcpEnabled: mcpList.length,
    mcpExcluded: enableMcp ? 0 : analysis.mcpCount,
    generatedAt: new Date().toISOString(),
  }
  const agentContext = presets.length > 0
    ? {
        toolName: analysis.subagentTool,
        defaultPreset: presets[0].id,
        text: buildAgentPromptText(analysis.name, analysis.subagentTool, presets),
      }
    : null

  await writeJson(join(packageDir, 'package.json'), {
    name: packageName,
    version: meta.version,
    private: true,
    description: `由 dsh-xmarket 从 ${entry.marketLabel} 插件 ${analysis.name} 生成`,
    type: 'module',
    main: 'index.js',
    exports: { '.': { default: './index.js' }, './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    files: ['index.js', 'skills.json', 'mcp.json', 'content', 'cordis.patch.yml', 'xmarket-meta.json'],
    license: String(analysis.manifest.license ?? 'UNLICENSED'),
  })
  await writeFile(join(packageDir, 'index.js'), renderIndex(meta, registrations, mcpList, agentContext), 'utf8')
  await writeFile(join(packageDir, 'cordis.patch.yml'), renderPatch(meta, hookConfigPath, presets, progressiveBoot !== false), 'utf8')
  await writeJson(join(packageDir, 'xmarket-meta.json'), {
    ...meta,
    agentsDetected: analysis.agents,
    agentPresetList: presets.map(preset => ({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      origin: preset.origin,
      tools: preset.rows.filter(row => row.id !== 'persona').map(row => row.name),
      ignoredTools: preset.ignoredTools,
      mcpTools: preset.mcpTools,
    })),
    hooksOrigin: analysis.hooks.origin,
    hooksSkipped: analysis.hooks.skipped === true,
    mcpOrigins: analysis.mcpOrigins,
    mcpServers: mcpList.map(item => ({ name: item.name, transport: item.entry.url === undefined ? 'stdio' : 'remote' })),
  })
  await writeFile(join(packageDir, 'README.md'), [
    `# ${analysis.name}`,
    '',
    `由 dsh-xmarket 从 ${entry.marketLabel} 插件转换生成。`,
    '',
    `- Skills: ${meta.skills}`,
    `- Commands: ${meta.commands}`,
    meta.agents > 0
      ? `- Agents: ${meta.agents}（已注册为子代理 preset，工具 ${meta.subagentTool}，用 agent_preset 选择）`
      : '- Agents: 0',
    `- Hooks: ${meta.hooks}${meta.hooks === 0 && analysis.hooksDetected ? '（检测到但未启用）' : ''}`,
    `- MCP: ${meta.mcp}${meta.mcp === 0 ? '' : meta.mcpEnabled > 0 ? `（已导入 ${meta.mcpEnabled} 个 server）` : '（检测到但未启用）'}`,
    '',
    '原始插件内容完整保存在 `content/`，供技能脚本和相对资源使用。',
    '',
  ].join('\n'), 'utf8')
  return { ...meta, analysis }
}
