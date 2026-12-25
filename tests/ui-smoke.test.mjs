// Renders the settings tab with a minimal hooks shim, so no React install is needed.
// Guards the P0 fixes: theme tokens, list pagination, per-card error rendering.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const raw = await readFile(join(here, '..', 'lib', 'client.js'), 'utf8')
const source = raw.replace(
  'return module.exports',
  'module.exports.__tab = function () { return h(BridgeTab, null) }\n    return module.exports',
)

function load() {
  let captured = null
  const factory = new Function('window', source)
  factory({ __ModuleLoader__: { load(entry) { captured = entry } } })
  return captured
}

function render(states) {
  const queue = states.slice()
  let cursor = 0
  const React = {
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
      }
    },
    useState() { return [queue[cursor++], () => {}] },
    useEffect() {},
    Fragment: 'fragment',
  }
  const mod = load().factory(() => React)
  const texts = []
  const styles = []
  const inputs = []
  walk(mod.__tab(), (text, node) => {
    if (text !== null) texts.push(String(text))
    if (node?.props?.style) styles.push(node.props.style)
    if (node?.type === 'input') inputs.push(node.props)
  })
  return { text: texts.join(' '), styles, inputs }
}

// Text inputs only: the hook/MCP checkboxes are inputs too.
function searchInputs(rendered) {
  return rendered.inputs.filter(input => input.type !== 'checkbox')
}

function walk(node, visit) {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') { visit(String(node), null); return }
  if (Array.isArray(node)) { node.forEach(child => walk(child, visit)); return }
  if (typeof node.type === 'function') { walk(node.type(node.props), visit); return }
  visit(null, node)
  node.children.forEach(child => walk(child, visit))
}

function makeEntries(count, installed = false) {
  return Array.from({ length: count }, (_, index) => ({
    id: 'e' + index,
    name: 'plugin-' + index,
    displayName: 'Plugin ' + index,
    description: 'demo plugin',
    market: index % 2 === 0 ? 'claude' : 'workbuddy',
    components: { skills: 2, commands: 1, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    installed: installed === true,
    mcpAvailable: index % 3 === 0,
    onlyMcp: false,
    reason: '',
    repoUrl: '',
  }))
}

function statesFor({ items = 100, visible = 40, errors = {}, preview = {}, installed = false }) {
  return [
    {
      phase: 'ready',
      error: '',
      data: {
        sources: [{ id: 's1', label: 'demo source', status: 'ok', count: items, input: 'owner/repo' }],
        entries: makeEntries(items, installed),
      },
    },
    '',
    '', 'all', '', '', 'auto', '', false, false, errors,     visible, false, preview,
    'snapshot', 'plugin', '', 1, null, false, '',
    '', '', false, {}, false,
  ]
}

const PREVIEW = {
  phase: 'ready',
  data: {
    name: 'demo',
    skills: [{ name: 'release-check' }, { name: 'doc-check' }],
    commands: [{ name: 'summarize' }],
    agents: [{ name: 'reviewer' }],
    hooks: {
      detected: true,
      enabled: false,
      events: [{ event: 'PreToolUse', count: 1 }],
      commands: [{ event: 'PreToolUse', command: 'node ${CODEBUDDY_PLUGIN_ROOT}/dist/guard.cjs', timeout: 60 }],
    },
    mcp: {
      enabled: true,
      servers: [
        { origin: 'demo-stdio', transport: 'stdio', command: 'npx', args: ['-y', '@demo/mcp'], envKeys: ['TOKEN'] },
        { origin: 'demo-remote', transport: 'remote', url: 'https://example.test/mcp', headerKeys: [] },
      ],
    },
    warnings: ['远程 MCP：DSH 的 mcp-manager 不支持 OAuth 流程，需要授权的端点会连接失败'],
    cachePath: 'C:/Users/demo/.dsh/xmarket/cache/gh/demo/root',
  },
}


// A live (account) catalogue: the snapshot is empty and the panel holds one page.
function liveStatesFor({ entries = [], categories = [], total = 222, view = 'qoder', snapshot = [], liveCounts = { plugin: 222, skill: 19577, connector: 161 }, query = '', liveHits = null } = {}) {
  return [
    {
      phase: 'ready',
      error: '',
      data: {
        sources: [{
          id: 'qoder-official',
          label: 'Qoder 官方市场（账号目录）',
          status: 'ok',
          count: 19799,
          input: 'qoder://plugins',
          live: true,
          liveCounts: liveCounts,
        }],
        entries: snapshot,
      },
    },
    '', '', 'all', query, '', 'auto', '', false, false, {}, 40, false, {},
    view, 'plugin', liveHits, 1,
    { kind: 'plugin', kindLabel: '插件', page: 1, pageSize: 24, total, pageCount: 93, entries, categories },
    false, '',
    '', '', false, {}, false,
  ]
}

// The management view: bundles on disk, one of them no longer registered.
function installedStatesFor({ view = 'installed', items = [], entries = [], query = '', open = '', cleanConfirm = false, updates = {} } = {}) {
  return [
    {
      phase: 'ready',
      error: '',
      data: {
        sources: [{ id: 's1', label: 'demo source', status: 'ok', count: 0, input: 'owner/repo' }],
        entries: entries,
        installedBundles: items,
      },
    },
    '', '', 'all', '', '', 'auto', '', false, false, {}, 40, false, {},
    view, 'plugin', '', 1, null, false, '',
    query, open, cleanConfirm, updates, false,
  ]
}

const failures = []
function check(name, ok, detail) {
  if (ok) console.log('  ok   ' + name)
  else { console.log('  FAIL ' + name + (detail ? ' -> ' + detail : '')); failures.push(name) }
}

console.log('ui-smoke')

// Where the panel mounts. DSH 0.3.0-rc.1 removed `settings.plugins.tab` and mounts
// third-party panels as `settings.section` entries instead; both are registered so
// either build finds one. This guards against the panel silently disappearing again.
{
  const mod = load().factory(() => ({ createElement() {} }))
  const injected = []
  const registered = []
  mod.apply({
    slots: {
      inject(name, register) { injected.push(name); register() },
      register(meta) { registered.push(meta.name + ':' + meta.id); return () => {} },
    },
  })
  check('注入 settings.section（0.3.0+ 挂载点）', injected.includes('settings.section'), injected.join(','))
  check('保留 settings.plugins.tab（旧版兼容）', injected.includes('settings.plugins.tab'), injected.join(','))
  check('注册项 id 为 xmarket', registered.every(item => item.endsWith(':xmarket')), registered.join(','))
  check('注册了 settings.section 条目', registered.includes('settings.section:xmarket'))
}

const paged = render(statesFor({ items: 100, visible: 40 }))
const cardCount = (paged.text.match(/Plugin \d+/g) || []).length
check('分页只渲染 40 张卡片', cardCount === 40, '实际 ' + cardCount)
check('显示加载更多并给出剩余条数', paged.text.includes('还有 60 条'))
check('计数文案为 匹配/共', paged.text.includes('匹配 100 / 共 100'))
check('首屏简介列出全部已接市场', paged.text.includes('Claude Code、WorkBuddy、Qoder、Cursor、Codex 与 Antigravity'))

const errored = render(statesFor({ items: 3, errors: { e1: '转换失败：找不到 plugin.json' } }))
check('单条错误渲染在卡片上', errored.text.includes('找不到 plugin.json'))
check('其他卡片不受影响', (errored.text.match(/Plugin \d+/g) || []).length === 3)

check('提供 MCP 勾选项', errored.text.includes('导入 MCP 服务器'))
check('提供 Hooks 勾选项', errored.text.includes('启用 Hooks'))
check('MCP 徽章按条目显示', paged.text.includes('MCP · 可选'))
check('来源面板默认折叠', !paged.text.includes('插件来源'))
check('提供预览按钮', paged.text.includes('预览'))

const previewed = render(statesFor({ items: 2, preview: { e0: PREVIEW } }))
check('预览列出技能名', previewed.text.includes('release-check') && previewed.text.includes('doc-check'))
check('预览列出命令名', previewed.text.includes('summarize'))
check('预览标注 Agents 转为子代理 preset', previewed.text.includes('将注册为子代理 preset'))
check('预览显示 stdio 命令原文', previewed.text.includes('npx -y @demo/mcp'))
check('预览显示 env 键名', previewed.text.includes('env: TOKEN'))
check('预览显示远程 url', previewed.text.includes('https://example.test/mcp'))
check('预览给出 OAuth 警告', previewed.text.includes('不支持 OAuth'))
check('预览显示 Hooks 事件与未启用状态', previewed.text.includes('Hooks PreToolUse（未启用）'))
check('预览显示 Hook 命令原文', previewed.text.includes('dist/guard.cjs'))
check('预览显示 Hook 超时', previewed.text.includes('60s 超时'))
check('未安装时可取消预览', previewed.text.includes('取消预览并清理下载缓存'))

const bare = render(statesFor({
  items: 1,
  preview: {
    e0: {
      phase: 'ready',
      data: {
        skills: [], commands: [{ name: 'code-review' }], agents: [],
        hooks: { detected: false, enabled: false, events: [], commands: [] },
        mcp: { enabled: false, servers: [] },
        warnings: [], cachePath: '',
      },
    },
  },
}))
check('MCP 为 0 时不再说“未勾选”', bare.text.includes('MCP 0') && !bare.text.includes('未勾选'))
check('MCP 为 0 时显示“无”', bare.text.includes('无'))
check('无缓存路径时不提供取消预览', !bare.text.includes('取消预览并清理下载缓存'))
check('未检测到 Hooks 时如实说明', bare.text.includes('未检测到'))

const installedPreview = render(statesFor({ items: 1, installed: true, preview: { e0: PREVIEW } }))
check('已安装的卡片不提供取消预览', !installedPreview.text.includes('取消预览并清理下载缓存'))

const failing = render(statesFor({ items: 1, preview: { e0: { phase: 'error', error: '下载失败：仓库不存在' } } }))
check('预览失败显示在卡片内', failing.text.includes('下载失败：仓库不存在'))


const live = render(liveStatesFor({
  entries: [{
    id: 'qoder-official:plugin:alpha',
    name: 'alpha',
    displayName: 'Alpha Plugin',
    description: 'demo',
    market: 'qoder',
    components: { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    installed: false,
    mcpAvailable: false,
    onlyMcp: false,
    reason: '',
    repoUrl: '',
  }],
  categories: [{ code: 'Coding', label: '代码开发', count: 45 }],
}))
check('Qoder 与来源共用一个筛选行', live.text.includes('全部 Claude WorkBuddy Cursor Codex Antigravity Qoder'))
check('可导入选项已移除', !live.text.includes('可导入'))
check('在线目录类型计数', live.text.includes('技能 19577') && live.text.includes('MCP 161'))
check('在线视图只保留一个统一搜索框', searchInputs(live).length === 1 && searchInputs(live)[0].placeholder.includes('Qoder 在线目录'), JSON.stringify(searchInputs(live).map(input => input.placeholder)))
check('在线目录不再渲染分类 chips', !live.text.includes('代码开发 45') && !live.text.includes('全部分类'))
check('在线目录仍保留搜索与类型切换', live.text.includes('插件 222') && searchInputs(live)[0].placeholder.includes('搜索'))
check('在线目录展示分页信息', live.text.includes('共 222 条'))
check('在线目录渲染条目卡片', live.text.includes('Alpha Plugin'))
check('在线目录提供翻页按钮', live.text.includes('上一页') && live.text.includes('下一页'))

// Regression: Claude / WorkBuddy entries must stay reachable behind the snapshot tab.
const liveSnapshot = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [{
    id: 'claude-official:demo',
    name: 'demo',
    displayName: 'Claude Demo',
    description: 'demo',
    market: 'claude',
    components: { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    installed: false,
    mcpAvailable: false,
    onlyMcp: false,
    reason: '',
    repoUrl: '',
  }],
}))
check('快照标签仍渲染 Claude/WorkBuddy 条目', liveSnapshot.text.includes('Claude Demo'))
check('快照视图与在线视图共用同一个搜索框', searchInputs(liveSnapshot).length === 1 && searchInputs(liveSnapshot)[0].placeholder === searchInputs(live)[0].placeholder, JSON.stringify(searchInputs(liveSnapshot).map(input => input.placeholder)))
check('快照搜索框同时提示会搜在线目录', searchInputs(liveSnapshot)[0].placeholder.includes('Qoder 在线目录'))

// Merged search: online hits join the snapshot results in one list, not a
// second section below it.
const ONLINE_HIT = {
  id: 'qoder-official:plugin:overseas-content-creator',
  name: 'overseas-content-creator',
  displayName: 'Overseas Content Creator',
  description: 'demo',
  market: 'qoder',
  version: '1.0.3',
  components: { skills: 3, commands: 0, agents: 0, hooks: 0, mcp: 0 },
  importable: true,
  installed: false,
  mcpAvailable: false,
  onlyMcp: false,
  reason: '',
  repoUrl: '',
}
function liveHitsFor(keyword, { total = 1, entries = [ONLINE_HIT], groups = null } = {}) {
  return {
    keyword,
    phase: 'ready',
    data: {
      kind: 'all', kindLabel: '全部', keyword, total,
      groups: groups || [
        { kind: 'plugin', kindLabel: '插件', total, entries, error: '' },
        { kind: 'skill', kindLabel: '技能', total: 0, entries: [], error: '' },
        { kind: 'connector', kindLabel: 'MCP', total: 0, entries: [], error: '' },
      ],
      entries,
    },
  }
}
const merged = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [],
  query: 'overseas-content-creator',
  liveHits: liveHitsFor('overseas-content-creator'),
}))
check('快照视图展示在线目录命中', merged.text.includes('Overseas Content Creator'))
check('在线命中并入同一个结果列表', merged.text.includes('匹配 1 条（快照 0 / 共 0 条 · Qoder 在线 1 条）') && !merged.text.includes('Qoder 在线目录 · 共'))
check('在线命中已全部列出时不再提示去 Qoder 标签页', !merged.text.includes('在 Qoder 标签页查看全部'))
check('快照视图在线命中仍只用一个搜索框', searchInputs(merged).length === 1)

// Local snapshot hit and online hit share one list, ordered by match quality
// (exact online hit ahead of a local description-only match).
const mergedBoth = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [{
    id: 'claude-official:notes',
    name: 'notes',
    displayName: 'Notes',
    description: 'a plugin mentioning overseas-content-creator',
    market: 'claude',
    components: { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0 },
    importable: true,
    installed: false,
    mcpAvailable: false,
    onlyMcp: false,
    reason: '',
    repoUrl: '',
  }],
  query: 'overseas-content-creator',
  liveHits: liveHitsFor('overseas-content-creator'),
}))
check('快照与在线结果合并计数', mergedBoth.text.includes('匹配 2 条（快照 1 / 共 1 条 · Qoder 在线 1 条）'))
check('合并后按匹配度排序：精确命中的在线条目排在描述命中之前',
  mergedBoth.text.includes('Overseas Content Creator') && mergedBoth.text.includes('Notes')
  && mergedBoth.text.indexOf('Overseas Content Creator') < mergedBoth.text.indexOf('Notes'))

const mergedMore = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [],
  query: 'overseas-content-creator',
  liveHits: liveHitsFor('overseas-content-creator', { total: 30 }),
}))
check('在线命中未列全时给出总数并引导去 Qoder 标签页',
  mergedMore.text.includes('Qoder 在线目录共 30 条匹配（插件 30 · 技能 0 · MCP 0），此处列出前 1 条')
  && mergedMore.text.includes('在 Qoder 标签页查看全部'))

const mergedPartial = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [],
  query: 'overseas-content-creator',
  liveHits: liveHitsFor('overseas-content-creator', {
    groups: [
      { kind: 'plugin', kindLabel: '插件', total: 1, entries: [ONLINE_HIT], error: '' },
      { kind: 'skill', kindLabel: '技能', total: 0, entries: [], error: 'boom' },
      { kind: 'connector', kindLabel: 'MCP', total: 0, entries: [], error: '' },
    ],
  }),
}))
check('单个在线类型失败不影响其它命中', mergedPartial.text.includes('Overseas Content Creator')
  && mergedPartial.text.includes('部分在线类型搜索失败：技能（boom）'))

const mergedLoading = render(liveStatesFor({ view: 'snapshot', snapshot: [], query: 'overseas-content-creator' }))
check('在线搜索进行中给出提示', mergedLoading.text.includes('正在搜索 Qoder 在线目录'))

const mergedMiss = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [],
  query: 'no-such-plugin',
  liveHits: liveHitsFor('no-such-plugin', { total: 0, entries: [] }),
}))
check('两边都无结果时明确说明', mergedMiss.text.includes('快照目录和 Qoder 在线目录里都没有匹配「no-such-plugin」的条目'))

const mergedError = render(liveStatesFor({
  view: 'snapshot',
  snapshot: [],
  query: 'demo',
  liveHits: liveHitsFor('demo', {
    total: 0, entries: [],
    groups: [
      { kind: 'plugin', kindLabel: '插件', total: 0, entries: [], error: '未找到可用的 Qoder 登录态' },
      { kind: 'skill', kindLabel: '技能', total: 0, entries: [], error: '未找到可用的 Qoder 登录态' },
      { kind: 'connector', kindLabel: 'MCP', total: 0, entries: [], error: '未找到可用的 Qoder 登录态' },
    ],
  }),
}))
check('在线目录整体失败时显示错误而非无结果', mergedError.text.includes('Qoder 在线目录搜索失败：未找到可用的 Qoder 登录态'))

const noQueryLive = render(liveStatesFor({ view: 'snapshot', snapshot: [] }))
check('未输入关键词时不请求也不显示在线结果区', !noQueryLive.text.includes('正在搜索 Qoder 在线目录') && !noQueryLive.text.includes('Qoder 在线'))

const qoderSearched = render(liveStatesFor({ view: 'qoder', query: 'alpha', entries: [ONLINE_HIT] }))
check('Qoder 视图沿用统一搜索词', qoderSearched.text.includes('在 Qoder 在线目录中搜索「alpha」'))

// Cursor shares the snapshot filter row; its entries must be reachable.
const cursorStates = statesFor({ items: 4, visible: 4 })
cursorStates[0].data.entries[0].market = 'cursor'
cursorStates[0].data.entries[0].name = 'cursor-demo'
cursorStates[0].data.entries[0].displayName = 'Cursor Demo'
cursorStates[3] = 'cursor'
const cursorView = render(cursorStates)
check('Cursor 筛选只显示 Cursor 条目', cursorView.text.includes('Cursor Demo') && !cursorView.text.includes('Plugin 1'))

// Codex shares the snapshot filter row; its entries must be reachable.
const codexStates = statesFor({ items: 4, visible: 4 })
codexStates[0].data.entries[0].market = 'codex'
codexStates[0].data.entries[0].name = 'codex-demo'
codexStates[0].data.entries[0].displayName = 'Codex Demo'
codexStates[3] = 'codex'
const codexView = render(codexStates)
check('Codex 筛选只显示 Codex 条目', codexView.text.includes('Codex Demo') && !codexView.text.includes('Plugin 1'))
check('Codex 条目带 Codex 市场徽章', codexView.text.includes('Codex'))

// Management view: one registered bundle, one leftover directory.
const UNITY_ENTRY = {
  id: 'claude-official:unity',
  name: 'unity',
  displayName: 'Unity',
  description: 'demo',
  market: 'claude',
  version: '0.2.0',
  components: { skills: 33, commands: 0, agents: 0, hooks: 0, mcp: 0 },
  importable: true,
  installed: false,
  mcpAvailable: false,
  onlyMcp: false,
  reason: '',
  repoUrl: '',
}
const INSTALLED_ITEMS = [
  {
    bundle: 'dsh-xmarket-claude-official-unity', name: 'unity', market: 'claude', version: '0.1.9-beta',
    registered: false, skills: 33, commands: 0, agents: 0, hooks: 0, mcp: 0, mcpEnabled: 0, mcpExcluded: 0,
    mcpServers: [], generatedAt: '2026-12-10T13:08:51.557Z', sourceEntryId: 'claude-official:unity',
    packageDir: 'C:/Users/demo/.dsh/xmarket/packages/claude-official-unity',
    skillNames: ['2d-pixel-perfect', 'build-gtk'],
  },
  {
    bundle: 'dsh-xmarket-qoder-official-ai-websearch-expert', name: 'ai-websearch-expert', market: 'qoder', version: '1.0.0',
    registered: true, skills: 3, commands: 0, agents: 0, hooks: 0, mcp: 1, mcpEnabled: 1, mcpExcluded: 0,
    mcpServers: ['web-search'], generatedAt: '2026-12-09T12:26:34.203Z', sourceEntryId: 'qoder-official:ai-websearch-expert',
    packageDir: 'C:/Users/demo/.dsh/xmarket/packages/qoder-official-ai-websearch-expert',
    skillNames: ['web-search'],
  },
]

const installedView = render(installedStatesFor({
  items: INSTALLED_ITEMS,
  entries: [UNITY_ENTRY],
  open: 'dsh-xmarket-claude-official-unity',
}))
check('已安装作为第五个筛选项并带数量', installedView.text.includes('已安装 2'))
check('已安装视图列出 Bundle', installedView.text.includes('unity') && installedView.text.includes('ai-websearch-expert'))
check('区分已注册与残留目录', installedView.text.includes('已注册') && installedView.text.includes('未注册 · 残留目录'))
check('统计已注册与残留数量', installedView.text.includes('共 2 个 Bundle · 已注册 1 · 残留 1'))
check('提供清理未注册残留入口', installedView.text.includes('清理未注册残留 1'))
check('可回目录重新导入', installedView.text.includes('重新导入'))
check('已注册项可卸载', installedView.text.includes('卸载'))
check('残留项可单独清理目录', installedView.text.includes('清理目录'))
check('明细列出技能名', installedView.text.includes('2d-pixel-perfect'))
check('明细给出 Bundle 目录', installedView.text.includes('packages/claude-official-unity'))
check('明细给出来源条目', installedView.text.includes('claude-official:unity'))
check('已安装视图只保留自己的搜索框', searchInputs(installedView).length === 1
  && searchInputs(installedView)[0].placeholder === '搜索已安装的 Bundle'
  && !installedView.text.includes('搜索全部来源'), JSON.stringify(searchInputs(installedView).map(input => input.placeholder)))

const cleaning = render(installedStatesFor({ items: INSTALLED_ITEMS, cleanConfirm: true }))
check('清理残留需要二次确认', cleaning.text.includes('确认清理 1 个未注册目录') && cleaning.text.includes('取消'))

const installedSnapshot = render(installedStatesFor({ view: 'snapshot', items: INSTALLED_ITEMS, entries: [UNITY_ENTRY] }))
check('切回快照视图仍显示目录条目', installedSnapshot.text.includes('Unity'))
check('快照视图不渲染已安装明细', !installedSnapshot.text.includes('Bundle 目录'))

const QODER_LIVE = {
  id: 'qoder-official:plugin:ai-websearch-expert',
  name: 'ai-websearch-expert',
  displayName: 'AI Web Search',
  description: 'demo',
  market: 'qoder',
  version: '1.0.0',
  components: { skills: 3, commands: 0, agents: 0, hooks: 0, mcp: 1 },
  importable: true,
  installed: true,
  mcpAvailable: true,
  onlyMcp: false,
  reason: '',
  repoUrl: '',
}

const settled = render(installedStatesFor({
  items: [INSTALLED_ITEMS[1]],
  updates: { 'dsh-xmarket-qoder-official-ai-websearch-expert': QODER_LIVE },
  open: 'dsh-xmarket-qoder-official-ai-websearch-expert',
}))
const settledHits = (settled.text.match(/重新导入/g) || []).length
check('已注册且版本一致时主按钮不再显示重新导入', settledHits === 1)
check('注册成功后仍可在明细里覆盖安装', settled.text.includes('重新导入并覆盖当前安装'))

const updatable = render(installedStatesFor({
  items: [INSTALLED_ITEMS[1]],
  updates: {
    'dsh-xmarket-qoder-official-ai-websearch-expert': Object.assign({}, QODER_LIVE, { version: '2.0.0' }),
  },
}))
check('在线来源有新版本时提示更新', updatable.text.includes('更新到 v2.0.0'))


const styleText = JSON.stringify(errored.styles)
check('改用 label-primary 体系', styleText.includes('--dsw-alias-label-primary') && !styleText.includes('--dsw-alias-text-primary'))
check('主按钮用 label-primary-inverted', styleText.includes('--dsw-alias-label-primary-inverted'))
check('不再引用不存在的 state-error-tertiary', !styleText.includes('--dsw-alias-state-error-tertiary'))
check('错误底色走 color-mix', styleText.includes('color-mix'))
check('无裸 hex 颜色（只允许出现在 var 兜底位）', !/[:,\s]'#[0-9a-fA-F]{3,8}'/.test(styleText))

if (failures.length > 0) {
  console.error('\n' + failures.length + ' 项失败：' + failures.join('、'))
  process.exit(1)
}
console.log('\n全部通过')
