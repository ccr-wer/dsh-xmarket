// Model-facing catalogue tools. The matching rules live here as pure helpers so
// they can be tested without a DSH host; index.js supplies the data loaders.
import { bundleNameForEntry } from './convert.js'

const MAX_DESCRIPTION = 180
const MAX_LIMIT = 30
const DEFAULT_LIMIT = 10

function truncate(text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function haystack(entry) {
  return [entry.name, entry.displayName, entry.description, entry.marketLabel]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

// Snapshot entries have no explicit kind; only live Qoder rows carry one.
export function entryKind(entry) {
  if (entry.kind === 'plugin' || entry.kind === 'skill' || entry.kind === 'connector') return entry.kind
  return entry.onlyMcp === true ? 'connector' : 'plugin'
}

export function clampLimit(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_LIMIT
  const number = Math.floor(Number(value))
  if (!Number.isFinite(number)) return DEFAULT_LIMIT
  return Math.min(MAX_LIMIT, Math.max(1, number))
}

export function searchEntries(entries, options = {}) {
  const query = String(options.query ?? '').trim().toLowerCase()
  const market = String(options.market ?? '').trim().toLowerCase()
  const kind = String(options.kind ?? '').trim().toLowerCase()
  const limit = clampLimit(options.limit)
  const matched = []
  for (const entry of entries) {
    if (market !== '' && String(entry.market ?? '') !== market) continue
    if (kind !== '' && entryKind(entry) !== kind) continue
    if (query !== '' && !haystack(entry).includes(query)) continue
    matched.push(entry)
  }
  return { total: matched.length, entries: matched.slice(0, limit) }
}

export function summarizeEntry(entry, installed) {
  const bundle = bundleNameForEntry(entry)
  return {
    id: String(entry.id ?? ''),
    name: String(entry.name ?? ''),
    market: String(entry.market ?? ''),
    kind: entryKind(entry),
    version: String(entry.version ?? ''),
    description: truncate(entry.description, MAX_DESCRIPTION),
    installed: Object.prototype.hasOwnProperty.call(installed, bundle),
    importable: entry.importable !== false,
  }
}

export function detailEntry(entry, installed) {
  const bundle = bundleNameForEntry(entry)
  const components = entry.components ?? {}
  return {
    id: String(entry.id ?? ''),
    name: String(entry.name ?? ''),
    market: String(entry.market ?? ''),
    marketLabel: String(entry.marketLabel ?? entry.market ?? ''),
    kind: entryKind(entry),
    version: String(entry.version ?? ''),
    description: String(entry.description ?? ''),
    author: String(entry.author ?? ''),
    license: String(entry.license ?? ''),
    repoUrl: String(entry.repoUrl ?? ''),
    sourceLabel: String(entry.sourceLabel ?? ''),
    importable: entry.importable !== false,
    reason: String(entry.reason ?? ''),
    installed: Object.prototype.hasOwnProperty.call(installed, bundle),
    bundle,
    components: {
      skills: Number(components.skills) || 0,
      commands: Number(components.commands) || 0,
      agents: Number(components.agents) || 0,
      hooks: Number(components.hooks) || 0,
      mcp: Number(components.mcp) || 0,
    },
  }
}

const SEARCH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    total: { type: 'number', description: 'Total matches across all searched sources.' },
    shown: { type: 'number', description: 'How many entries are listed in results.' },
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          market: { type: 'string' },
          kind: { type: 'string' },
          version: { type: 'string' },
          description: { type: 'string' },
          installed: { type: 'boolean' },
          importable: { type: 'boolean' },
        },
        required: ['id', 'name', 'market', 'kind', 'version', 'description', 'installed', 'importable'],
      },
    },
    note: { type: 'string', description: 'Warnings such as an unavailable live source.' },
  },
  required: ['total', 'shown', 'results', 'note'],
}

const INSPECT_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    market: { type: 'string' },
    marketLabel: { type: 'string' },
    kind: { type: 'string' },
    version: { type: 'string' },
    description: { type: 'string' },
    author: { type: 'string' },
    license: { type: 'string' },
    repoUrl: { type: 'string' },
    sourceLabel: { type: 'string' },
    importable: { type: 'boolean' },
    reason: { type: 'string' },
    installed: { type: 'boolean' },
    bundle: { type: 'string' },
    components: {
      type: 'object',
      additionalProperties: false,
      properties: {
        skills: { type: 'number' },
        commands: { type: 'number' },
        agents: { type: 'number' },
        hooks: { type: 'number' },
        mcp: { type: 'number' },
      },
      required: ['skills', 'commands', 'agents', 'hooks', 'mcp'],
    },
  },
  required: [
    'id', 'name', 'market', 'marketLabel', 'kind', 'version', 'description',
    'author', 'license', 'repoUrl', 'sourceLabel', 'importable', 'reason',
    'installed', 'bundle', 'components',
  ],
}

const INSTALL_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    bundle: { type: 'string' },
    installed: { type: 'boolean' },
    upgraded: { type: 'boolean' },
    previousVersion: { type: 'string' },
    version: { type: 'string' },
    skills: { type: 'number' },
    commands: { type: 'number' },
    agents: { type: 'number' },
    agentPresets: { type: 'number' },
    subagentTool: { type: 'string' },
    hooks: { type: 'number' },
    hooksDetected: { type: 'boolean' },
    mcp: { type: 'number' },
    mcpEnabled: { type: 'number' },
    hooksEnabled: { type: 'boolean' },
    application: { type: 'string' },
    nextStep: { type: 'string' },
  },
  required: [
    'id', 'name', 'bundle', 'installed', 'upgraded', 'previousVersion', 'version',
    'skills', 'commands', 'agents', 'agentPresets', 'subagentTool',
    'hooks', 'hooksDetected', 'mcp', 'mcpEnabled', 'hooksEnabled',
    'application', 'nextStep',
  ],
}

export function renderInstallText(value) {
  const lines = []
  const head = `${value.name} 已安装为 ${value.bundle}`
  lines.push(value.upgraded
    ? `${head}（此前已装 ${value.previousVersion === '' ? '旧版本' : value.previousVersion}，已覆盖升级）`
    : head)
  if (value.version !== '') lines.push(`版本：${value.version}`)
  lines.push(`组件：skills ${value.skills} · commands ${value.commands}`
    + ` · agents ${value.agents} · hooks ${value.hooks} · mcp ${value.mcp}`)
  if (value.agents > 0 && typeof value.subagentTool === 'string' && value.subagentTool !== '') {
    lines.push(`子代理：${value.agentPresets ?? value.agents} 个 preset，模型用 ${value.subagentTool} 工具按 agent_preset 启动`)
  }
  if (value.mcp > 0 && value.mcpEnabled === 0) {
    lines.push(`注意：检测到 ${value.mcp} 个 MCP server 但未启用；用户同意后可带 enableMcp: true 重新安装。`)
  } else if (value.mcp > 0) {
    lines.push(`MCP：已启用 ${value.mcpEnabled} 个 server`)
  }
  if (value.hooksDetected === true && value.hooks === 0) {
    lines.push('注意：检测到 Hooks 但未启用；用户同意后可带 enableHooks: true 重新安装。')
  }
  lines.push(`生效：${value.nextStep}`)
  lines.push('卸载或管理：打开 DSH 设置 →「跨市场插件」→「已安装」。')
  return lines.join('\n')
}

export function renderSearchText(result) {
  const lines = [`共 ${result.total} 条匹配，显示 ${result.shown} 条${result.note === '' ? '' : `（${result.note}）`}`]
  if (result.results.length === 0) {
    lines.push('没有匹配的条目。可换关键词重试；仍无结果时，用 plugin_market 工具检索 DSH 社区插件市场。')
    return lines.join('\n')
  }
  result.results.forEach((item, index) => {
    const flags = [item.market, item.kind, item.installed ? '已安装' : '未安装']
    if (item.importable === false) flags.push('不可导入')
    lines.push(`${index + 1}. ${item.name} · ${flags.join(' · ')}${item.version === '' ? '' : ` · v${item.version}`}`)
    if (item.description !== '') lines.push(`   ${item.description}`)
    lines.push(`   id: ${item.id}`)
  })
  return lines.join('\n')
}

export function renderInspectText(value) {
  const lines = []
  lines.push(`${value.name}（${value.marketLabel} / ${value.kind}）`)
  if (value.version !== '') lines.push(`版本：${value.version}`)
  if (value.author !== '') lines.push(`作者：${value.author}`)
  if (value.license !== '') lines.push(`许可：${value.license}`)
  if (value.description !== '') lines.push(`描述：${value.description}`)
  lines.push(`组件：skills ${value.components.skills} · commands ${value.components.commands}`
    + ` · agents ${value.components.agents} · hooks ${value.components.hooks} · mcp ${value.components.mcp}`)
  lines.push(`状态：${value.installed ? `已安装（${value.bundle}）` : '未安装'}`)
  lines.push(`可导入：${value.importable ? '是' : `否${value.reason === '' ? '' : `（${value.reason}）`}`}`)
  if (value.sourceLabel !== '') lines.push(`来源：${value.sourceLabel}`)
  if (value.repoUrl !== '') lines.push(`仓库：${value.repoUrl}`)
  lines.push(`id: ${value.id}`)
  return lines.join('\n')
}

// Handlers are injected so the same definitions can run inside DSH or a test.
export function buildToolDefinitions(handlers) {
  return [
    {
      name: 'xmarket_search',
      description: 'Search the dsh-xmarket cross-market plugin catalogue (Claude Code, WorkBuddy, Cursor, Codex, Qoder, Antigravity; '
        + 'the same entries as the dsh-xmarket settings page). It does NOT include the DSH community plugin market. '
        + 'Use this when the user asks what plugins or skills are available, wants to find a plugin for a task, '
        + 'or mentions a plugin name. Returns matching entries with id, market, kind, description and install status. '
        + 'Qoder entries are queried live and may include skills and MCP connectors. '
        + 'If no suitable entry is found here, search the DSH community plugin market with the built-in plugin_market tool '
        + '(action "list_indexes", then action "list_plugins" with target and query) before telling the user nothing exists.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keyword matched against name and description. Empty lists popular entries.' },
          market: { type: 'string', enum: ['claude', 'workbuddy', 'cursor', 'codex', 'qoder', 'antigravity'], description: 'Restrict to one market.' },
          kind: { type: 'string', enum: ['plugin', 'skill', 'connector'], description: 'Restrict to one entry kind.' },
          limit: { type: 'number', description: 'Maximum results to return (1-30, default 10).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: SEARCH_OUTPUT,
        render: (_args, value) => [{ type: 'text', text: renderSearchText(value) }],
      },
      execute: args => handlers.search(args ?? {}),
    },
    {
      name: 'xmarket_inspect',
      description: 'Show full details of one catalogue entry by its id (from xmarket_search): '
        + 'description, components (skills/commands/agents/hooks/MCP), version, importability and install status. '
        + 'Call this before recommending a plugin so the user knows exactly what it contains.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Entry id exactly as returned by xmarket_search.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        schema: INSPECT_OUTPUT,
        render: (_args, value) => [{ type: 'text', text: renderInspectText(value) }],
      },
      execute: args => handlers.inspect(args ?? {}),
    },
    {
      name: 'xmarket_install',
      description: 'Install one dsh-xmarket catalogue entry into the current DSH profile as a converted bundle. '
        + 'Use this only after the user has agreed to install (or explicitly asked you to), and after calling '
        + 'xmarket_inspect so the user knows what the entry contains. Installation writes to the DSH profile; '
        + 'MCP servers and Hooks are NOT enabled unless enableMcp / enableHooks is true, and those should only be '
        + 'set after the user explicitly agrees (MCP may launch local processes or connect to remote servers; '
        + 'Hooks run local commands). Returns the bundle name, installed components and whether a restart is needed. '
        + 'Use the id from xmarket_search, or the id returned by xmarket_inspect.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Entry id exactly as returned by xmarket_search / xmarket_inspect.' },
          enableMcp: { type: 'boolean', default: false, description: 'Also register MCP servers from the entry. Default false; needs explicit user consent.' },
          enableHooks: { type: 'boolean', default: false, description: 'Also enable Hooks from the entry. Default false; needs explicit user consent.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        schema: INSTALL_OUTPUT,
        render: (_args, value) => [{ type: 'text', text: renderInstallText(value) }],
      },
      execute: args => handlers.install(args ?? {}),
    },
  ]
}
