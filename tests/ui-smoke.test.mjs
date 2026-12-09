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
  walk(mod.__tab(), (text, node) => {
    if (text !== null) texts.push(String(text))
    if (node?.props?.style) styles.push(node.props.style)
  })
  return { text: texts.join(' '), styles }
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
    '', '', 'all', '', '', 'auto', '', false, false, errors, visible, false, preview,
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
function liveStatesFor({ entries = [], categories = [], total = 222, view = 'qoder', snapshot = [], liveCounts = { plugin: 222, skill: 19577, connector: 161 } } = {}) {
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
    '', '', 'all', '', '', 'auto', '', false, false, {}, 40, false, {},
    view, 'plugin', '', '', 1,
    { kind: 'plugin', kindLabel: '插件', page: 1, pageSize: 24, total, pageCount: 93, entries, categories },
    false, '',
  ]
}

const failures = []
function check(name, ok, detail) {
  if (ok) console.log('  ok   ' + name)
  else { console.log('  FAIL ' + name + (detail ? ' -> ' + detail : '')); failures.push(name) }
}

console.log('ui-smoke')

const paged = render(statesFor({ items: 100, visible: 40 }))
const cardCount = (paged.text.match(/Plugin \d+/g) || []).length
check('分页只渲染 40 张卡片', cardCount === 40, '实际 ' + cardCount)
check('显示加载更多并给出剩余条数', paged.text.includes('还有 60 条'))
check('计数文案为 匹配/共', paged.text.includes('匹配 100 / 共 100'))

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
check('预览标注 Agents 不注册', previewed.text.includes('保留，不注册'))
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
check('Qoder 与来源共用一个筛选行', live.text.includes('全部 Claude WorkBuddy Qoder'))
check('可导入选项已移除', !live.text.includes('可导入'))
check('在线目录类型计数', live.text.includes('技能 19577') && live.text.includes('MCP 161'))
check('在线视图不显示快照搜索框', !live.text.includes('搜索快照目录'))
check('在线目录展示分类与计数', live.text.includes('代码开发 45'))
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
check('快照视图不渲染在线目录控件', !liveSnapshot.text.includes('在 Qoder 目录里搜索'))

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
