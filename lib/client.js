window.__ModuleLoader__.load({
  id: 'dsh-xmarket',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var React = require('react')

    var h = React.createElement
    var API = '/xmarket/api'

    // DSH theme tokens. Names verified against app.asar; the hex values are last-resort
    // fallbacks only, so the panel still renders if a token is renamed in a future build.
    var C = {
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      sub: 'var(--dsw-alias-label-secondary, #667085)',
      faint: 'var(--dsw-alias-label-tertiary, #98a2b3)',
      bg: 'var(--dsw-alias-bg-base, transparent)',
      card: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      soft: 'var(--dsw-alias-bg-layer-2, #f5f6f8)',
      softStrong: 'var(--dsw-alias-bg-layer-3, #eceef1)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04))',
      border: 'var(--dsw-alias-border-l2, #e4e7ec)',
      borderSoft: 'var(--dsw-alias-border-l1, #f0f1f3)',
      brand: 'var(--dsw-alias-brand-primary, #4176e6)',
      onBrand: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
      danger: 'var(--dsw-alias-state-error-primary, #d92d20)',
      ok: 'var(--dsw-alias-state-success-primary, #067647)',
      warn: 'var(--dsw-alias-state-warn-label, #b54708)',
      warnSurface: 'var(--dsw-alias-state-warn-tertiary, rgba(247, 144, 9, 0.12))',
      business: 'var(--dsw-alias-state-business-primary, #4f46e5)',
      link: 'var(--dsw-alias-link, #4176e6)',
    }

    function tint(token, percent) {
      return 'color-mix(in srgb, ' + token + ' ' + percent + '%, transparent)'
    }

    var PAGE_SIZE = 40
    // Counts how many times the panel has polled while the server refreshes the
    // stale snapshot in the background. Reset once the refresh settles.
    var autoRefreshPolls = 0

    // DSH's own stylesheet paints a dark ring on focused buttons, and a clicked
    // button keeps focus, so every option the user has ever tried stays outlined.
    // Inline styles lose to a stylesheet rule with !important, hence this block.
    var FOCUS_CSS = '#xmarket-root button:focus, #xmarket-root button:focus-visible,'
      + ' #xmarket-root button:active { outline: none !important; box-shadow: none !important; }'
      + ' #xmarket-root button::-moz-focus-inner { border: 0; }'
      + ' #xmarket-root .xm-opt { border-color: var(--dsw-alias-border-l2, #e4e7ec) !important; }'
      + ' #xmarket-root .xm-opt.xm-active { border-color: var(--dsw-alias-brand-primary, #4176e6) !important; }'

    var S = {
      root: { padding: '4px 2px 28px', color: C.text, maxWidth: 920 },
      hero: { display: 'flex', gap: 16, alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 16 },
      title: { margin: 0, fontSize: 15, lineHeight: 1.4, fontWeight: 500 },
      intro: { margin: '6px 0 0', color: C.sub, fontSize: 13, lineHeight: 1.65, maxWidth: 640 },
      toolbar: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 14 },
      button: {
        border: '1px solid ' + C.border, background: C.card, color: C.text, borderRadius: 8,
        padding: '7px 12px', fontSize: 13, cursor: 'pointer', lineHeight: 1.3,
        outline: 'none', boxShadow: 'none',
      },
      primary: {
        border: '1px solid ' + C.brand, background: C.brand, color: C.onBrand, borderRadius: 8,
        padding: '7px 13px', fontSize: 13, cursor: 'pointer', lineHeight: 1.3,
        outline: 'none', boxShadow: 'none',
      },
      dangerButton: {
        border: '1px solid ' + C.border, background: 'transparent', color: C.danger, borderRadius: 8,
        padding: '6px 10px', fontSize: 12, cursor: 'pointer',
        outline: 'none', boxShadow: 'none',
      },
      input: {
        border: '1px solid ' + C.border, background: C.card, color: C.text, borderRadius: 8,
        padding: '7px 10px', fontSize: 13, minWidth: 220, flex: '1 1 260px', outline: 'none',
      },
      select: {
        border: '1px solid ' + C.border, background: C.card, color: C.text, borderRadius: 8,
        padding: '7px 9px', fontSize: 13,
      },
      panel: { border: '1px solid ' + C.borderSoft, background: C.soft, borderRadius: 12, padding: 14, marginBottom: 14 },
      panelTitle: { margin: '0 0 10px', fontSize: 13, fontWeight: 500, color: C.text },
      sourceRow: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      sourceChip: {
        display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid ' + C.border,
        background: C.card, borderRadius: 999, padding: '4px 9px', fontSize: 12, color: C.sub,
      },
      dot: { width: 7, height: 7, borderRadius: 999, background: C.ok, display: 'inline-block' },
      dotBad: { width: 7, height: 7, borderRadius: 999, background: C.danger, display: 'inline-block' },
      dotIdle: { width: 7, height: 7, borderRadius: 999, background: C.faint, display: 'inline-block' },
      list: { display: 'grid', gap: 10 },
      card: { border: '1px solid ' + C.border, background: C.card, borderRadius: 12, padding: 14 },
      cardHead: { display: 'flex', gap: 10, alignItems: 'flex-start', justifyContent: 'space-between' },
      name: { margin: 0, fontSize: 14, fontWeight: 500, lineHeight: 1.4, color: C.text },
      meta: { color: C.faint, fontSize: 12, marginTop: 3 },
      desc: { color: C.sub, fontSize: 13, lineHeight: 1.65, margin: '9px 0 10px' },
      badges: { display: 'flex', flexWrap: 'wrap', gap: 6 },
      badge: {
        display: 'inline-flex', alignItems: 'center', borderRadius: 6, padding: '2px 6px',
        background: C.soft, color: C.sub, fontSize: 11, lineHeight: 1.6,
      },
      badgeWarn: {
        display: 'inline-flex', alignItems: 'center', borderRadius: 6, padding: '2px 6px',
        background: C.warnSurface, color: C.warn, fontSize: 11, lineHeight: 1.6,
      },
      chipRow: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
      pager: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, flexWrap: 'wrap' },
      actions: { display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 },
      empty: { border: '1px dashed ' + C.border, borderRadius: 12, padding: 28, textAlign: 'center', color: C.sub, fontSize: 13 },
      optionRow: {
        display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center', marginBottom: 12,
        padding: '10px 12px', border: '1px solid ' + C.borderSoft, borderRadius: 10, background: C.soft,
      },
      optionLabel: { display: 'flex', gap: 7, alignItems: 'center', color: C.sub, fontSize: 12, cursor: 'pointer' },
      preview: {
        marginTop: 12, border: '1px solid ' + C.borderSoft, borderRadius: 10,
        background: C.soft, padding: 12, fontSize: 12, lineHeight: 1.7, color: C.sub,
      },
      previewGroup: { marginBottom: 10 },
      previewLabel: { color: C.text, fontSize: 12, fontWeight: 500, marginBottom: 3 },
      previewItem: { color: C.sub, fontSize: 12, lineHeight: 1.7, wordBreak: 'break-word' },
      previewFoot: { marginTop: 10, paddingTop: 9, borderTop: '1px solid ' + C.borderSoft },
      linkButton: {
        border: 0, background: 'transparent', color: C.sub, padding: 0,
        fontSize: 12, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2,
        outline: 'none', boxShadow: 'none',
      },
      mono: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 11.5, color: C.text, wordBreak: 'break-all',
      },
      warnBox: {
        border: '1px solid ' + tint(C.warn, 35), background: C.warnSurface,
        color: C.warn, borderRadius: 8, padding: '7px 9px', fontSize: 12, lineHeight: 1.6, marginTop: 8,
      },
      caption: { color: C.faint, fontSize: 12, margin: '0 0 10px' },
      heroActions: { display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' },
      error: {
        border: '1px solid ' + C.border, background: tint(C.danger, 8), color: C.danger,
        borderRadius: 10, padding: 10, fontSize: 12, lineHeight: 1.6, marginBottom: 12,
      },
      cardError: {
        marginTop: 8, border: '1px solid ' + tint(C.danger, 35), background: tint(C.danger, 8),
        color: C.danger, borderRadius: 8, padding: '7px 9px', fontSize: 12, lineHeight: 1.6,
        wordBreak: 'break-word',
      },
      more: { display: 'flex', justifyContent: 'center', marginTop: 14 },
      note: { color: C.faint, fontSize: 12, lineHeight: 1.65, marginTop: 16 },
      footer: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 14 },
      toast: {
        position: 'sticky', bottom: 8, marginTop: 12, border: '1px solid ' + C.border,
        background: C.card, borderRadius: 10, padding: '9px 12px', fontSize: 12, color: C.text,
      },
    }

    function cls() {
      return Array.prototype.slice.call(arguments).filter(Boolean).join(' ')
    }

    async function request(path, options) {
      var response = await fetch(API + path, Object.assign({
        headers: { 'content-type': 'application/json' },
      }, options || {}))
      var payload
      try { payload = await response.json() } catch (_) { payload = { ok: false, error: '响应不是 JSON' } }
      if (!response.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + response.status))
      return payload
    }

    // Relevance of a search hit, used to merge snapshot and online results into
    // one list: exact name first, then name prefix, name substring, description.
    function matchRank(entry, needle) {
      var name = String(entry.name || '').toLowerCase()
      var display = String(entry.displayName || '').toLowerCase()
      var desc = String(entry.description || '').toLowerCase()
      if (name === needle || display === needle) return 0
      if (name.indexOf(needle) === 0 || display.indexOf(needle) === 0) return 1
      if (name.indexOf(needle) >= 0 || display.indexOf(needle) >= 0) return 2
      if (desc.indexOf(needle) >= 0) return 3
      return 4
    }

    function marketBadge(market) {
      if (market === 'claude') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.brand, background: tint(C.brand, 12) }) }, 'Claude Code')
      }
      if (market === 'workbuddy') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.business, background: tint(C.business, 12) }) }, 'WorkBuddy')
      }
      if (market === 'qoder') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.warn, background: tint(C.warn, 12) }) }, 'Qoder')
      }
      if (market === 'cursor') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.ok, background: tint(C.ok, 12) }) }, 'Cursor')
      }
      if (market === 'codex') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.link, background: tint(C.link, 12) }) }, 'Codex')
      }
      if (market === 'antigravity') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.brand, background: tint(C.brand, 12) }) }, 'Antigravity')
      }
      return h('span', { style: S.badge }, '本地 / 未知')
    }

    function componentBadges(entry) {
      var c = entry.components || {}
      var out = []
      if (c.skills) out.push(h('span', { key: 's', style: S.badge }, 'Skills ' + c.skills))
      if (c.commands) out.push(h('span', { key: 'c', style: S.badge }, 'Commands ' + c.commands))
      if (c.agents) out.push(h('span', { key: 'a', style: S.badgeWarn }, 'Agents ' + c.agents + ' · 子代理'))
      if (c.hooks) out.push(h('span', { key: 'h', style: S.badgeWarn }, 'Hooks ' + c.hooks + ' · 可选'))
      if (entry.mcpAvailable) out.push(h('span', { key: 'm', style: S.badgeWarn }, entry.onlyMcp ? 'MCP · 仅此一项' : 'MCP · 可选'))
      if (out.length === 0) out.push(h('span', { key: 'u', style: S.badge }, '待解析'))
      return out
    }

    function SourceRow(props) {
      var source = props.source
      var ok = source.status === 'ok'
      var idle = source.status === 'idle'
      return h('span', { style: S.sourceChip, title: source.error || source.input },
        h('span', { style: ok ? S.dot : idle ? S.dotIdle : S.dotBad }),
        h('span', null, source.label),
        h('span', { style: { color: C.sub } }, ok ? (source.count + ' 个') : '失败'),
        h('button', {
          type: 'button', title: '移除来源', onClick: function () { props.onRemove(source) },
          style: { border: 0, background: 'transparent', color: C.sub, cursor: 'pointer', padding: 0, fontSize: 14 },
        }, '×'))
    }

    function PreviewBlock(props) {
      var p = props.preview
      if (!p) return null
      if (p.phase === 'loading') return h('div', { style: S.preview }, '正在下载并分析插件…')
      if (p.phase === 'error') return h('div', { style: S.cardError }, p.error)
      var d = p.data
      var groups = []
      if (d.skills.length > 0) groups.push({ key: 'skills', label: '将注册 Skills ' + d.skills.length, names: d.skills.map(function (i) { return i.name }) })
      if (d.commands.length > 0) groups.push({ key: 'commands', label: '将注册 Commands ' + d.commands.length, names: d.commands.map(function (i) { return i.name }) })
      if (d.agents.length > 0) groups.push({ key: 'agents', label: 'Agents ' + d.agents.length + '（将注册为子代理 preset）', names: d.agents.map(function (i) { return i.name }) })

      var servers = (d.mcp && d.mcp.servers) || []
      var mcpRows = servers.map(function (server) {
        if (server.transport === 'stdio') {
          return h('div', { key: server.origin, style: S.previewItem },
            h('span', { style: S.mono }, [server.command].concat(server.args || []).join(' ')),
            server.envKeys && server.envKeys.length > 0
              ? h('div', { style: S.previewItem }, 'env: ' + server.envKeys.join(', '))
              : null)
        }
        if (server.transport === 'remote') {
          return h('div', { key: server.origin, style: S.previewItem },
            h('span', { style: S.mono }, server.url),
            server.headerKeys && server.headerKeys.length > 0
              ? h('div', { style: S.previewItem }, 'headers: ' + server.headerKeys.join(', '))
              : null)
        }
        return h('div', { key: server.origin, style: S.previewItem }, server.origin + '：' + (server.problem || '无法识别'))
      })

      var hookCommands = (d.hooks && d.hooks.commands) || []
      var hookEvents = (d.hooks && d.hooks.events) || []
      var hookRows = hookCommands.map(function (item, index) {
        return h('div', { key: 'hc' + index, style: S.previewItem },
          h('span', { style: S.mono }, item.command),
          item.timeout ? h('span', { style: { color: C.faint, fontSize: 11 } }, ' · ' + item.timeout + 's 超时') : null)
      })

      return h('div', { style: S.preview },
        groups.map(function (group) {
          return h('div', { key: group.key, style: S.previewGroup },
            h('div', { style: S.previewLabel }, group.label),
            h('div', { style: S.previewItem }, group.names.join('、')))
        }),
        h('div', { style: S.previewGroup },
          h('div', { style: S.previewLabel },
            'Hooks'
            + (hookEvents.length > 0 ? ' ' + hookEvents.map(function (item) { return item.event }).join(' / ') : '')
            + (d.hooks.detected ? (d.hooks.enabled ? '（已启用）' : '（未启用）') : '')),
          !d.hooks.detected
            ? h('div', { style: S.previewItem }, '未检测到')
            : hookRows.length === 0
              ? h('div', { style: S.previewItem }, '检测到配置，但没有可执行命令')
              : hookRows),
        h('div', { style: S.previewGroup },
          h('div', { style: S.previewLabel },
            'MCP ' + servers.length
            + (servers.length === 0 ? '' : (d.mcp && d.mcp.enabled ? '（将导入）' : '（未勾选，不导入）'))),
          servers.length === 0 ? h('div', { style: S.previewItem }, '无') : mcpRows),
        (d.warnings || []).map(function (warning, index) {
          return h('div', { key: 'w' + index, style: S.warnBox }, warning)
        }),
        d.cachePath && !props.installed
          ? h('div', { style: S.previewFoot },
            h('button', { type: 'button', style: S.linkButton, onClick: function () { props.onDiscard() } },
              '取消预览并清理下载缓存'))
          : null)
    }

    function Card(props) {
      var entry = props.entry
      var busy = props.busy === entry.id
      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('div', { style: { minWidth: 0 } },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('h3', { style: S.name }, entry.displayName || entry.name),
              marketBadge(entry.market),
              typeof entry.sourceId === 'string' && entry.sourceId.indexOf('local-skills-') === 0
                ? h('span', { style: Object.assign({}, S.badge, { color: C.sub }) }, '本地技能') : null,
              entry.installed ? h('span', { style: Object.assign({}, S.badge, { color: C.ok }) }, '已安装') : null),
            h('div', { style: S.meta },
              entry.name,
              entry.version ? ' · v' + entry.version : '',
              entry.author ? ' · ' + entry.author : '',
              entry.license ? ' · ' + entry.license : '')),
          h('div', { style: S.actions },
            h('button', {
              type: 'button', style: S.button, disabled: !entry.importable || busy,
              onClick: function () { props.onPreview(entry) },
            }, props.preview ? '重新预览' : '预览'),
            entry.installed
              ? h('button', {
                type: 'button', style: S.dangerButton, disabled: busy,
                onClick: function () { props.onUninstall(entry) },
              }, busy ? '处理中…' : '卸载')
              : h('button', {
                type: 'button', style: entry.importable ? S.primary : Object.assign({}, S.button, { opacity: 0.55, cursor: 'not-allowed' }),
                disabled: !entry.importable || busy,
                onClick: function () { props.onInstall(entry) },
              }, busy ? '正在转换…' : '导入到 DSH'))),
        h('p', { style: S.desc }, entry.description || '无描述'),
        h('div', { style: S.badges }, componentBadges(entry)),
        entry.reason ? h('div', { style: { color: C.sub, fontSize: 12, marginTop: 8 } }, '不可导入：' + entry.reason) : null,
        props.error ? h('div', { style: S.cardError }, props.error) : null,
        h(PreviewBlock, {
          preview: props.preview,
          installed: entry.installed,
          onDiscard: function () { props.onDiscard(entry) },
        }),
        entry.repoUrl ? h('div', { style: { marginTop: 8 } },
          h('a', { href: entry.repoUrl, target: '_blank', rel: 'noreferrer', style: { color: C.link, fontSize: 12 } }, '查看来源仓库')) : null)
    }

    function formatTime(value) {
      var text = String(value || '')
      if (text === '') return ''
      return text.replace('T', ' ').slice(0, 16)
    }

    // One row per generated bundle, not per catalogue entry: bundles imported from
    // a live catalogue have no catalogue row to fall back on, and orphaned copies
    // have no catalogue row at all.
    function InstalledCard(props) {
      var item = props.item
      var busy = props.busy === 'installed:' + item.bundle
      var open = props.open === item.bundle
      var entry = props.entry || null
      var mcpLabel = 'MCP ' + item.mcp
      if (item.mcp > 0) mcpLabel += item.mcpEnabled > 0 ? ' · 已导入 ' + item.mcpEnabled : ' · 未导入'
      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('div', { style: { minWidth: 0 } },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('h3', { style: S.name }, item.name),
              marketBadge(item.market),
              h('span', { style: S.badge }, 'v' + (item.version || '?')),
              item.registered
                ? h('span', { style: Object.assign({}, S.badge, { color: C.ok }) }, '已注册')
                : h('span', { style: S.badgeWarn }, '未注册 · 残留目录')),
            h('div', { style: S.meta },
              item.bundle,
              item.generatedAt ? ' · ' + formatTime(item.generatedAt) : '')),
          h('div', { style: S.actions },
            props.showReimport && entry ? h('button', {
              type: 'button', style: S.button, disabled: busy,
              onClick: function () { props.onReimport(item, entry) },
            }, busy ? '处理中…' : (props.updateVersion ? '更新到 v' + props.updateVersion : '重新导入')) : null,
            item.registered
              ? h('button', {
                type: 'button', style: S.dangerButton, disabled: busy,
                onClick: function () { props.onUninstall(item) },
              }, busy ? '处理中…' : '卸载')
              : h('button', {
                type: 'button', style: S.dangerButton, disabled: busy,
                onClick: function () { props.onClean(item.bundle) },
              }, busy ? '清理中…' : '清理目录'))),
        h('div', { style: Object.assign({}, S.badges, { marginTop: 10 }) },
          h('span', { key: 's', style: S.badge }, 'Skills ' + item.skills),
          item.commands > 0 ? h('span', { key: 'c', style: S.badge }, 'Commands ' + item.commands) : null,
          item.agents > 0 ? h('span', { key: 'a', style: S.badgeWarn }, 'Agents ' + item.agents + (item.agentPresets > 0 ? ' · 子代理' : ' · 转为技能')) : null,
          item.hooks > 0 ? h('span', { key: 'h', style: S.badgeWarn }, 'Hooks ' + item.hooks) : null,
          item.mcp > 0 ? h('span', { key: 'm', style: S.badgeWarn }, mcpLabel) : null),
        h('div', { style: { marginTop: 8 } },
          h('button', {
            type: 'button', style: S.linkButton,
            onClick: function () { props.onToggle(item.bundle) },
          }, open ? '收起明细' : '查看明细')),
        open ? h('div', { style: S.preview },
          item.skillNames && item.skillNames.length > 0
            ? h('div', { style: S.previewGroup },
              h('div', { style: S.previewLabel }, 'Skills ' + item.skills),
              h('div', { style: S.previewItem },
                item.skillNames.join('、') + (item.skills > item.skillNames.length ? ' …' : '')))
            : null,
          item.mcpServers && item.mcpServers.length > 0
            ? h('div', { style: S.previewGroup },
              h('div', { style: S.previewLabel }, 'MCP 服务器'),
              h('div', { style: S.previewItem }, item.mcpServers.join('、')))
            : null,
          h('div', { style: S.previewGroup },
            h('div', { style: S.previewLabel }, 'Bundle 目录'),
            h('div', { style: S.mono }, item.packageDir)),
          item.sourceEntryId
            ? h('div', { style: S.previewItem }, '来源条目：' + item.sourceEntryId)
            : null,
          entry && !props.showReimport
            ? h('div', { style: S.previewFoot },
              h('button', {
                type: 'button', style: S.linkButton, disabled: busy,
                onClick: function () { props.onReimport(item, entry) },
              }, busy ? '处理中…' : '重新导入并覆盖当前安装'))
            : null) : null,
        props.error ? h('div', { style: S.cardError }, props.error) : null)
    }

    function BridgeTab() {
      var stateResult = React.useState({ phase: 'loading', data: null, error: '' })
      var state = stateResult[0]
      var setState = stateResult[1]
      var busyResult = React.useState('')
      var busy = busyResult[0]
      var setBusy = busyResult[1]
      var toastResult = React.useState('')
      var toast = toastResult[0]
      var setToast = toastResult[1]
      var filterResult = React.useState('all')
      var filter = filterResult[0]
      var setFilter = filterResult[1]
      var queryResult = React.useState('')
      var query = queryResult[0]
      var setQuery = queryResult[1]
      var sourceInputResult = React.useState('')
      var sourceInput = sourceInputResult[0]
      var setSourceInput = sourceInputResult[1]
      var sourceMarketResult = React.useState('auto')
      var sourceMarket = sourceMarketResult[0]
      var setSourceMarket = sourceMarketResult[1]
      var localPathResult = React.useState('')
      var localPath = localPathResult[0]
      var setLocalPath = localPathResult[1]
      var hooksResult = React.useState(false)
      var enableHooks = hooksResult[0]
      var setEnableHooks = hooksResult[1]
      var mcpResult = React.useState(false)
      var enableMcp = mcpResult[0]
      var setEnableMcp = mcpResult[1]
      var errorsResult = React.useState({})
      var errors = errorsResult[0]
      var setErrors = errorsResult[1]
      var visibleResult = React.useState(PAGE_SIZE)
      var visible = visibleResult[0]
      var setVisible = visibleResult[1]
      var setupResult = React.useState(false)
      var setupOpen = setupResult[0]
      var setSetupOpen = setupResult[1]
      var previewResult = React.useState({})
      var preview = previewResult[0]
      var setPreview = previewResult[1]
      var viewResult = React.useState('snapshot')
      var view = viewResult[0]
      var setView = viewResult[1]
      var qoderKindResult = React.useState('plugin')
      var qoderKind = qoderKindResult[0]
      var setQoderKind = qoderKindResult[1]
      var liveHitsResult = React.useState(null)
      var liveHits = liveHitsResult[0]
      var setLiveHits = liveHitsResult[1]
      var qoderPageResult = React.useState(1)
      var qoderPage = qoderPageResult[0]
      var setQoderPage = qoderPageResult[1]
      var qoderDataResult = React.useState(null)
      var qoderData = qoderDataResult[0]
      var setQoderData = qoderDataResult[1]
      var qoderBusyResult = React.useState(false)
      var qoderBusy = qoderBusyResult[0]
      var setQoderBusy = qoderBusyResult[1]
      var qoderErrorResult = React.useState('')
      var qoderError = qoderErrorResult[0]
      var setQoderError = qoderErrorResult[1]
      var installedQueryResult = React.useState('')
      var installedQuery = installedQueryResult[0]
      var setInstalledQuery = installedQueryResult[1]
      var installedOpenResult = React.useState('')
      var installedOpen = installedOpenResult[0]
      var setInstalledOpen = installedOpenResult[1]
      var cleanConfirmResult = React.useState(false)
      var cleanConfirm = cleanConfirmResult[0]
      var setCleanConfirm = cleanConfirmResult[1]
      var installedUpdatesResult = React.useState({})
      var installedUpdates = installedUpdatesResult[0]
      var setInstalledUpdates = installedUpdatesResult[1]
      var updatesBusyResult = React.useState(false)
      var updatesBusy = updatesBusyResult[0]
      var setUpdatesBusy = updatesBusyResult[1]

      function inspect(entry) {
        setPreview(function (prev) { return Object.assign({}, prev, { [entry.id]: { phase: 'loading' } }) })
        request('/inspect', {
          method: 'POST',
          body: JSON.stringify({ entryId: entry.id, entry: entry, enableHooks: enableHooks, enableMcp: enableMcp }),
        }).then(function (data) {
          setPreview(function (prev) { return Object.assign({}, prev, { [entry.id]: { phase: 'ready', data: data } }) })
        }).catch(function (error) {
          var message = String(error && error.message ? error.message : error)
          setPreview(function (prev) { return Object.assign({}, prev, { [entry.id]: { phase: 'error', error: message } }) })
        })
      }

      function clearPreview(id) {
        setPreview(function (prev) {
          if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev
          var next = Object.assign({}, prev)
          delete next[id]
          return next
        })
      }

      // Previewing downloads the plugin. Dropping the preview should also drop that copy,
      // otherwise every exploration leaves a full plugin tree behind.
      function discard(entry) {
        var current = preview[entry.id]
        var cachePath = current && current.data ? current.data.cachePath : ''
        if (!cachePath) {
          clearPreview(entry.id)
          return
        }
        clearError(entry.id)
        setBusy(entry.id)
        request('/discard', { method: 'POST', body: JSON.stringify({ cachePath: cachePath }) })
          .then(function (result) {
            applyData(result.state)
            clearPreview(entry.id)
            flash('已清理 ' + (entry.displayName || entry.name) + ' 的预览缓存')
          })
          .catch(function (error) { markError(entry.id, error) })
          .then(function () { setBusy('') })
      }

      function clearAllCache() {
        setBusy('__cache__')
        request('/cache/clear', { method: 'POST', body: '{}' })
          .then(function (result) {
            applyData(result.state)
            setPreview({})
            flash('已清理缓存：' + (result.cleared.length > 0 ? result.cleared.join('、') : '本来就是空的'))
          })
          .catch(fail)
          .then(function () { setBusy('') })
      }

      function clearError(id) {
        setErrors(function (prev) {
          if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev
          var next = Object.assign({}, prev)
          delete next[id]
          return next
        })
      }

      function markError(id, error) {
        var message = String(error && error.message ? error.message : error)
        setErrors(function (prev) { return Object.assign({}, prev, { [id]: message }) })
      }

      function toggleProgressiveBoot(event) {
        var next = event && event.target ? event.target.checked !== false : true
        setBusy('__boot__')
        request('/progressive-boot', { method: 'POST', body: JSON.stringify({ enabled: next }) })
          .then(function (result) {
            applyData(result.state)
            flash(next ? '已开启渐进式启动：重启 DSH 后生效，只分批加载本插件转换的包' : '已关闭渐进式启动：已释放挂起条目，下次重启恢复常规加载')
          })
          .catch(fail)
          .then(function () { setBusy('') })
      }

      function applyData(data) {
        setState({ phase: 'ready', data: data, error: '' })
        // Installed rows need the live entry to offer an update; refresh the lookup
        // whenever the underlying list changed while the management view is open.
        if (view === 'installed') loadInstalledUpdates(data)
      }

      function fail(error) {
        setState(function (prev) {
          return { phase: prev.data ? 'ready' : 'error', data: prev.data, error: String(error.message || error) }
        })
      }

      function flash(text) {
        setToast(text)
        setTimeout(function () { setToast('') }, 4000)
      }

      function load() {
        setState(function (prev) { return Object.assign({}, prev, { phase: prev.data ? 'ready' : 'loading' }) })
        request('/state').then(function (data) {
          applyData(data)
          // A stale snapshot is refreshed by the server in the background; poll
          // a few times so the panel picks up the new upstream catalogue itself.
          if (data.refreshing === true && autoRefreshPolls < 10) {
            autoRefreshPolls += 1
            setBusy('__refresh__')
            setTimeout(function () { load() }, 2500)
            return
          }
          if (autoRefreshPolls > 0) setBusy('')
          autoRefreshPolls = 0
          var live = (data.sources || []).filter(function (item) { return item.live })
          // Counts saved by an older build may not know about newer kinds (MCP).
          // A refresh recomputes them from the upstream category totals.
          var staleCounts = live.some(function (item) {
            return !item.liveCounts || item.liveCounts.connector === undefined
          })
          if (((data.entries || []).length === 0 && (data.sources || []).length > 0) || staleCounts) {
            refresh()
          }
        }).catch(fail)
      }

      // The live catalogue is queried page by page: 19k skills can never be held
      // in memory at once, and filtering is done upstream.
      function loadQoder(kind, page, keyword) {
        setQoderBusy(true)
        setQoderError('')
        request('/qoder?kind=' + encodeURIComponent(kind)
          + '&page=' + page
          + '&keyword=' + encodeURIComponent(keyword || ''))
          .then(function (payload) {
            setQoderData(payload.data)
            setQoderBusy(false)
          })
          .catch(function (error) {
            setQoderError(String(error && error.message ? error.message : error))
            setQoderBusy(false)
          })
      }

      // A clicked button keeps keyboard focus in DSH's webview, which leaves a
      // focus border on the previously selected option. Drop focus explicitly.
      function blur(event) {
        if (event && event.currentTarget && event.currentTarget.blur) event.currentTarget.blur()
      }

      function selectView(key, event) {
        blur(event)
        setCleanConfirm(false)
        if (key === 'qoder') {
          setView('qoder')
          return
        }
        if (key === 'installed') {
          setView('installed')
          return
        }
        setView('snapshot')
        setFilter(key)
      }

      function switchQoderKind(next) {
        if (next === qoderKind) return
        setQoderKind(next)
        setQoderPage(1)
        loadQoder(next, 1, query)
      }

      function searchQoder() {
        setQoderPage(1)
        loadQoder(qoderKind, 1, query)
      }

      // Installed state is per page, so re-read the page the user is looking at
      // after anything that changes what is installed.
      function syncQoderPage() {
        if (qoderData === null) return
        loadQoder(qoderKind, qoderPage, query)
      }

      function gotoQoderPage(next) {
        if (next < 1) return
        if (qoderData && next > qoderData.pageCount) return
        setQoderPage(next)
        loadQoder(qoderKind, next, query)
      }

      // The snapshot search box also queries the live catalogue, so a plugin that
      // only exists online (not in the local snapshot) still shows up where the
      // user is typing. One keyword, a handful of hits per kind.
      function loadLiveHits(keyword) {
        var trimmed = keyword.trim()
        if (trimmed === '') {
          setLiveHits(null)
          return
        }
        setLiveHits({ keyword: trimmed, phase: 'loading', data: null, error: '' })
        request('/qoder?kind=all&keyword=' + encodeURIComponent(trimmed))
          .then(function (payload) {
            setLiveHits(function (prev) {
              if (!prev || prev.keyword !== trimmed) return prev
              return { keyword: trimmed, phase: 'ready', data: payload.data, error: '' }
            })
          })
          .catch(function (error) {
            setLiveHits(function (prev) {
              if (!prev || prev.keyword !== trimmed) return prev
              return {
                keyword: trimmed, phase: 'error', data: null,
                error: String(error && error.message ? error.message : error),
              }
            })
          })
      }

      var liveReady = ((state.data && state.data.sources) || []).some(function (item) { return item.live })

      React.useEffect(function () { load() }, [])
      React.useEffect(function () { if (view === 'installed') loadInstalledUpdates() }, [view])
      React.useEffect(function () { setVisible(PAGE_SIZE) }, [filter, query])
      // One search box drives both catalogues. Debounce so typing does not fire a
      // request per keystroke, then query whichever view is open: the Qoder tab
      // pages the live catalogue by kind, the snapshot view previews live hits.
      React.useEffect(function () {
        if (view === 'installed') return undefined
        var keyword = query.trim()
        if (view === 'qoder') {
          if (!liveReady) return undefined
          var qoderTimer = setTimeout(function () {
            setQoderPage(1)
            loadQoder(qoderKind, 1, keyword)
          }, qoderData === null ? 0 : 350)
          return function () { clearTimeout(qoderTimer) }
        }
        if (!liveReady || filter !== 'all') {
          setLiveHits(function (prev) { return prev === null ? prev : null })
          return undefined
        }
        var hitsTimer = setTimeout(function () { loadLiveHits(keyword) }, 350)
        return function () { clearTimeout(hitsTimer) }
      }, [query, view, filter, liveReady])

      function refresh() {
        setBusy('__refresh__')
        request('/refresh', { method: 'POST', body: '{}' })
          .then(function (data) {
            applyData(data)
            if (data.sources && data.sources.filter(function (item) { return item.live }).length > 0) {
              loadQoder(qoderKind, 1, query)
              setQoderPage(1)
            }
            flash('目录已刷新')
          })
          .catch(fail)
          .then(function () { setBusy('') })
      }

      function addSource() {
        if (sourceInput.trim() === '') return
        setBusy('__source__')
        request('/sources', {
          method: 'POST',
          body: JSON.stringify({ input: sourceInput.trim(), market: sourceMarket }),
        }).then(function (data) {
          applyData(data)
          setSourceInput('')
          flash('已添加来源并刷新')
        }).catch(fail).then(function () { setBusy('') })
      }

      function removeSource(source) {
        setBusy('__source__')
        request('/sources/remove', { method: 'POST', body: JSON.stringify({ id: source.id }) })
          .then(function (data) { applyData(data); flash('已移除来源') })
          .catch(fail).then(function () { setBusy('') })
      }

      function summarize(result) {
        var parts = [result.skills + ' Skills', result.commands + ' Commands']
        if (result.mcpEnabled > 0) parts.push(result.mcpEnabled + ' MCP')
        return parts.join(' / ')
      }

      function install(entry) {
        setBusy(entry.id)
        clearError(entry.id)
        request('/install', {
          method: 'POST',
          body: JSON.stringify({ entryId: entry.id, entry: entry, enableHooks: enableHooks, enableMcp: enableMcp }),
        }).then(function (result) {
          applyData(result.state)
          syncQoderPage()
          flash('已导入 ' + entry.name + '：' + summarize(result) + (result.nextStep ? '，' + result.nextStep : ''))
        }).catch(function (error) { markError(entry.id, error) }).then(function () { setBusy('') })
      }

      function uninstall(entry) {
        setBusy(entry.id)
        clearError(entry.id)
        request('/uninstall', { method: 'POST', body: JSON.stringify({ bundle: entry.bundle }) })
          .then(function (result) { applyData(result.state); syncQoderPage(); flash('已卸载 ' + entry.name) })
          .catch(function (error) { markError(entry.id, error) }).then(function () { setBusy('') })
      }

      function uninstallBundle(item) {
        var key = 'installed:' + item.bundle
        setBusy(key)
        clearError(key)
        request('/uninstall', { method: 'POST', body: JSON.stringify({ bundle: item.bundle }) })
          .then(function (result) { applyData(result.state); syncQoderPage(); flash('已卸载 ' + item.name) })
          .catch(function (error) { markError(key, error) }).then(function () { setBusy('') })
      }

      // Re-import keeps the choices the bundle was built with: an MCP-enabled or
      // hook-enabled bundle must not silently lose them just because the global
      // checkboxes are off.
      function reimport(item, entry) {
        var key = 'installed:' + item.bundle
        setBusy(key)
        clearError(key)
        request('/install', {
          method: 'POST',
          body: JSON.stringify({
            entryId: entry.id,
            enableHooks: enableHooks || item.hooks > 0,
            enableMcp: enableMcp || item.mcpEnabled > 0,
          }),
        }).then(function (result) {
          applyData(result.state)
          syncQoderPage()
          flash('已重新导入 ' + item.name + '：' + summarize(result) + (result.nextStep ? '，' + result.nextStep : ''))
        }).catch(function (error) { markError(key, error) }).then(function () { setBusy('') })
      }

      function cleanOrphans(bundle) {
        setBusy('__clean__')
        request('/installed/clean', {
          method: 'POST',
          body: JSON.stringify(bundle ? { bundle: bundle } : {}),
        }).then(function (result) {
          applyData(result.state)
          setCleanConfirm(false)
          flash(result.removed.length > 0
            ? '已清理 ' + result.removed.length + ' 个残留目录'
            : '没有可清理的残留目录')
        }).catch(fail).then(function () { setBusy('') })
      }

      // Qoder entries live only in the account catalogue, so an installed Qoder
      // bundle has no local row to re-import from. Resolve those by name before
      // deciding whether an update or a re-import is possible.
      function loadInstalledUpdates(data) {
        var payload = data || state.data || {}
        var all = payload.installedBundles || []
        var targets = all
          .filter(function (item) { return item.market === 'qoder' })
          .map(function (item) { return item.bundle })
        if (targets.length === 0) {
          setInstalledUpdates({})
          return
        }
        setUpdatesBusy(true)
        request('/installed/lookup', { method: 'POST', body: JSON.stringify({ bundles: targets }) })
          .then(function (result) { setInstalledUpdates(result.entries || {}) })
          .catch(function () { setInstalledUpdates({}) })
          .then(function () { setUpdatesBusy(false) })
      }

      function importLocal() {
        if (localPath.trim() === '') return
        setBusy('__local__')
        request('/import-local', {
          method: 'POST',
          body: JSON.stringify({ path: localPath.trim(), enableHooks: enableHooks, enableMcp: enableMcp }),
        }).then(function (result) {
          applyData(result.state)
          setLocalPath('')
          flash('已从本地目录导入：' + summarize(result))
        }).catch(function (error) { markError('__local__', error) }).then(function () { setBusy('') })
      }

      if (state.phase === 'loading') {
        return h('div', { style: S.root }, h('p', { style: S.intro }, '正在读取插件目录…'))
      }
      if (state.phase === 'error') {
        return h('div', { style: S.root },
          h('h2', { style: S.title }, '跨市场插件桥'),
          h('div', { style: S.error }, state.error),
          h('button', { type: 'button', style: S.button, onClick: load }, '重试'))
      }

      var data = state.data || {}
      var entries = data.entries || []
      var sources = data.sources || []
      var liveSource = sources.filter(function (source) { return source.live })[0] || null
      var filtered = entries.filter(function (entry) {
        if (filter === 'claude' && entry.market !== 'claude') return false
        if (filter === 'workbuddy' && entry.market !== 'workbuddy') return false
        if (filter === 'cursor' && entry.market !== 'cursor') return false
        if (filter === 'codex' && entry.market !== 'codex') return false
        if (filter === 'antigravity' && entry.market !== 'antigravity') return false
        if (filter === 'importable' && !entry.importable) return false
        if (query.trim() !== '') {
          var hay = (entry.name + ' ' + (entry.displayName || '') + ' ' + (entry.description || '')).toLowerCase()
          if (hay.indexOf(query.trim().toLowerCase()) < 0) return false
        }
        return true
      })

      // Snapshot matches and live Qoder hits are one result list, not two sections:
      // local filtering is instant while the online query is in flight, and the
      // merged list is ranked by match quality so an exact online hit is not
      // buried under local description matches.
      var needle = query.trim().toLowerCase()
      var liveActive = liveSource !== null && filter === 'all' && needle !== ''
      var hits = liveActive && liveHits && liveHits.keyword === query.trim() ? liveHits : null
      var onlineLoading = liveActive && (hits === null || hits.phase === 'loading')
      var onlineError = liveActive && hits !== null && hits.phase === 'error' ? hits.error : ''
      var onlineReady = liveActive && hits !== null && hits.phase === 'ready'
      var onlineData = onlineReady ? (hits.data || {}) : {}
      var onlineGroups = onlineData.groups || []
      var onlineFailed = onlineGroups.filter(function (group) { return group.error })
      var onlineAllFailed = onlineGroups.length > 0 && onlineFailed.length === onlineGroups.length
      if (onlineReady && onlineAllFailed) onlineError = onlineFailed[0].error
      var onlineEntries = onlineReady && !onlineAllFailed ? (onlineData.entries || []) : []
      var onlineTotal = onlineReady && !onlineAllFailed ? (onlineData.total || 0) : 0
      var combined = filtered.slice()
      if (liveActive) {
        var seenIds = {}
        combined.forEach(function (entry) { seenIds[entry.id] = true })
        onlineEntries.forEach(function (entry) {
          if (seenIds[entry.id]) return
          seenIds[entry.id] = true
          combined.push(entry)
        })
        combined.sort(function (a, b) { return matchRank(a, needle) - matchRank(b, needle) })
      }

      return h('div', { id: 'xmarket-root', style: S.root },
        h('style', null, FOCUS_CSS),
        h('div', { style: S.hero },
          h('div', null,
            h('h2', { style: S.title }, '跨市场插件桥'),
            h('p', { style: S.intro }, '浏览 Claude Code、WorkBuddy、Qoder、Cursor、Codex 与 Antigravity 插件，把 Skills、Commands、可选 Hooks 与可选 MCP 转换为 DSH Bundle。Trae 不接插件市场，仅扫描本地技能。')),
          h('div', { style: S.heroActions },
            h('button', { type: 'button', style: S.button, onClick: function () { setSetupOpen(!setupOpen) } },
              setupOpen ? '收起来源与导入' : '来源与本地导入'),
            h('button', { type: 'button', style: S.button, disabled: busy === '__refresh__', onClick: refresh },
              busy === '__refresh__' ? '刷新中…' : '刷新目录'))),

        state.error ? h('div', { style: S.error }, state.error) : null,

        setupOpen ? h('div', null,
        h('div', { style: S.panel },
          h('div', { style: S.panelTitle }, '插件来源'),
          h('div', { style: S.sourceRow },
            sources.length === 0
              ? h('span', { style: { color: C.sub, fontSize: 12 } }, '还没有可用来源')
              : sources.map(function (source) { return h(SourceRow, { key: source.id, source: source, onRemove: removeSource }) })),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
            h('input', {
              style: S.input, value: sourceInput, placeholder: 'owner/repo、marketplace.json URL、qoder://plugins 或本地目录',
              onChange: function (event) { setSourceInput(event.target.value) },
              onKeyDown: function (event) { if (event.key === 'Enter') addSource() },
            }),
            h('select', {
              style: S.select, value: sourceMarket,
              onChange: function (event) { setSourceMarket(event.target.value) },
            },
              h('option', { value: 'auto' }, '自动识别'),
              h('option', { value: 'claude' }, 'Claude Code'),
              h('option', { value: 'workbuddy' }, 'WorkBuddy'),
              h('option', { value: 'cursor' }, 'Cursor'),
              h('option', { value: 'codex' }, 'Codex'),
              h('option', { value: 'antigravity' }, 'Antigravity'),
              h('option', { value: 'qoder' }, 'Qoder')),
            h('button', { type: 'button', style: S.button, disabled: busy === '__source__', onClick: addSource }, '添加来源')),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: S.button, disabled: busy === '__cache__', onClick: clearAllCache },
              busy === '__cache__' ? '清理中…' : '清理全部预览缓存'),
            h('span', { style: { color: C.faint, fontSize: 12 } }, '只删预览下载的副本，已安装的插件不受影响'))),

          h('div', { style: S.panel },
          h('div', { style: S.panelTitle }, '启动加速（渐进式加载）'),
          h('label', { style: S.optionLabel },
            h('input', {
              type: 'checkbox',
              checked: (data.progressiveBoot || {}).enabled !== false,
              disabled: busy === '__boot__',
              onChange: toggleProgressiveBoot,
            }),
            '开启渐进式启动（减少插件装多后的冷启动等待）'),
          h('div', { style: { color: C.faint, fontSize: 12, marginTop: 8, lineHeight: 1.6 } },
            (function () {
              var boot = data.progressiveBoot || {}
              var st = boot.runtime && boot.runtime.stats
              if (st && st.deferredBundles > 0) {
                return '本次启动推迟了 ' + st.deferredBundles + ' 个本插件包（' + st.deferredRows + ' 个组件行），分 ' + st.batches + ' 批加载完成，用时 ' + st.elapsedMs + ' ms' + (st.budgetExceeded ? '（超出时间预算后已转为后台慢速放行）' : '') + '。'
              }
              return '只推迟本插件转换出来的插件包，宿主和其它插件照常先加载；重启 DSH 后生效，关闭开关或禁用本插件会立即全部放行。'
            })())),

          h('div', { style: S.panel },
          h('div', { style: S.panelTitle }, '从本地目录导入（插件 / 技能通用）'),
          h('div', { style: { color: C.faint, fontSize: 12, marginBottom: 8 } },
            '自动识别插件包（.claude-plugin / .codebuddy-plugin / .qoder-plugin / .cursor-plugin / .codex-plugin / 根目录 plugin.json）、单个 SKILL.md 技能目录、skills/ 容器。可填 WorkBuddy 已安装技能目录，如 ~/.workbuddy-ai/skills/<名称>'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('input', {
              style: S.input, value: localPath, placeholder: '例如 C:\\\\my-plugins\\\\my-plugin 或 ~/.workbuddy-ai/skills/m365-buddy',
              onChange: function (event) { setLocalPath(event.target.value) },
              onKeyDown: function (event) { if (event.key === 'Enter') importLocal() },
            }),
            h('button', { type: 'button', style: S.primary, disabled: busy === '__local__', onClick: importLocal },
              busy === '__local__' ? '转换中…' : '分析并导入')))) : null,

        h('div', { style: S.optionRow },
          h('label', { style: S.optionLabel },
            h('input', { type: 'checkbox', checked: enableHooks, onChange: function (event) { setEnableHooks(event.target.checked) } }),
            '启用 Hooks（执行插件自带脚本）'),
          h('label', { style: S.optionLabel },
            h('input', { type: 'checkbox', checked: enableMcp, onChange: function (event) { setEnableMcp(event.target.checked) } }),
            '导入 MCP 服务器（在宿主机执行命令）'),
          h('span', { style: { color: C.faint, fontSize: 12, marginLeft: 'auto' } }, '对下面所有导入生效，默认都关闭')),

        h('div', { style: Object.assign({}, S.toolbar, { marginBottom: 6 }) },
          ['all', 'claude', 'workbuddy', 'cursor', 'codex', 'antigravity'].concat(liveSource ? ['qoder'] : []).concat(['installed']).map(function (key) {
            var installedCount = (data.installedBundles || []).length
            var label = key === 'all' ? '全部'
              : key === 'claude' ? 'Claude'
                : key === 'workbuddy' ? 'WorkBuddy'
                  : key === 'cursor' ? 'Cursor'
                    : key === 'codex' ? 'Codex'
                      : key === 'antigravity' ? 'Antigravity'
                  : key === 'qoder' ? 'Qoder'
                    : '已安装' + (installedCount > 0 ? ' ' + installedCount : '')
            var active = key === 'qoder'
              ? view === 'qoder'
              : key === 'installed'
                ? view === 'installed'
                : view === 'snapshot' && filter === key
            return h('button', {
              key: key, type: 'button',
              className: active ? 'xm-opt xm-active' : 'xm-opt',
              style: active
                ? Object.assign({}, S.button, { borderColor: C.brand, color: C.brand, background: tint(C.brand, 10) })
                : S.button,
              onClick: function (event) { selectView(key, event) },
            }, label)
          })),

        liveSource && view === 'qoder' ? h('div', { style: S.panel },
          h('div', { style: S.chipRow },
            [['plugin', '插件'], ['skill', '技能'], ['connector', 'MCP']].map(function (pair) {
              var count = liveSource.liveCounts ? (liveSource.liveCounts[pair[0]] || 0) : 0
              if (count === 0 && qoderData && qoderData.kind === pair[0]) count = qoderData.total
              return h('button', {
                key: 'kind-' + pair[0], type: 'button',
                className: qoderKind === pair[0] ? 'xm-opt xm-active' : 'xm-opt',
                style: qoderKind === pair[0]
                  ? Object.assign({}, S.button, { borderColor: C.brand, color: C.brand, background: tint(C.brand, 10) })
                  : S.button,
                onClick: function (event) { blur(event); switchQoderKind(pair[0]) },
              }, pair[1] + (count > 0 ? ' ' + count : ''))
            })),
          query.trim() === '' ? null : h('p', { style: S.caption }, '在 Qoder 在线目录中搜索「' + query.trim() + '」'),
          qoderError ? h('div', { style: S.error }, qoderError) : null,
          qoderBusy && !qoderData ? h('div', { style: { color: C.sub, fontSize: 12 } }, '正在读取目录…') : null,
          qoderData ? h('div', null,
            qoderData.entries.length === 0
              ? h('div', { style: S.empty }, query.trim() === ''
                ? '没有匹配的条目。'
                : 'Qoder 在线目录里没有匹配「' + query.trim() + '」的' + (qoderData.kindLabel || '条目') + '。')
              : h('div', { style: S.list }, qoderData.entries.map(function (entry) {
                return h(Card, {
                  key: entry.id, entry: entry, busy: busy, error: errors[entry.id] || '',
                  preview: preview[entry.id],
                  onInstall: install, onUninstall: uninstall, onPreview: inspect, onDiscard: discard,
                })
              })),
            h('div', { style: S.pager },
              h('button', {
                type: 'button', style: S.button, disabled: qoderBusy || qoderPage <= 1,
                onClick: function (event) { blur(event); gotoQoderPage(qoderPage - 1) },
              }, '上一页'),
              h('span', { style: { color: C.sub, fontSize: 12 } },
                '第 ' + qoderData.page + ' / ' + qoderData.pageCount + ' 页 · 共 ' + qoderData.total + ' 条'),
              h('button', {
                type: 'button', style: S.button, disabled: qoderBusy || qoderPage >= qoderData.pageCount,
                onClick: function (event) { blur(event); gotoQoderPage(qoderPage + 1) },
              }, '下一页'))) : null) : null,

        view === 'installed' ? (function () {
          var all = data.installedBundles || []
          var byEntry = {}
          entries.forEach(function (entry) { byEntry[entry.id] = entry })
          var needle = installedQuery.trim().toLowerCase()
          var shown = all.filter(function (item) {
            if (needle === '') return true
            var hay = (item.name + ' ' + item.bundle + ' ' + item.sourceEntryId + ' ' + (item.market || '')).toLowerCase()
            return hay.indexOf(needle) >= 0
          })
          var orphans = all.filter(function (item) { return !item.registered })
          return h('div', { style: S.panel },
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 } },
              h('input', {
                style: Object.assign({}, S.input, { maxWidth: 300 }), value: installedQuery,
                placeholder: '搜索已安装的 Bundle',
                onChange: function (event) { setInstalledQuery(event.target.value) },
              }),
              orphans.length === 0 ? null : (cleanConfirm
                ? h('span', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  h('span', { style: { color: C.warn, fontSize: 12 } },
                    '确认清理 ' + orphans.length + ' 个未注册目录？只删 packages/ 下的生成副本。'),
                  h('button', {
                    type: 'button', style: S.dangerButton, disabled: busy === '__clean__',
                    onClick: function (event) { blur(event); cleanOrphans('') },
                  }, busy === '__clean__' ? '清理中…' : '确认清理'),
                  h('button', {
                    type: 'button', style: S.button,
                    onClick: function (event) { blur(event); setCleanConfirm(false) },
                  }, '取消'))
                : h('button', {
                  type: 'button', style: S.dangerButton,
                  onClick: function (event) { blur(event); setCleanConfirm(true) },
                }, '清理未注册残留 ' + orphans.length))),
            h('p', { style: S.caption },
              '共 ' + all.length + ' 个 Bundle · 已注册 ' + (all.length - orphans.length)
              + (orphans.length > 0 ? ' · 残留 ' + orphans.length : '')
              + ' · 显示 ' + shown.length
              + (updatesBusy ? ' · 正在核对在线版本…' : '')),
            shown.length === 0
              ? h('div', { style: S.empty }, all.length === 0
                ? '还没有通过本插件导入的 Bundle。'
                : '没有匹配的 Bundle。')
              : h('div', { style: S.list }, shown.map(function (item) {
                var entry = byEntry[item.sourceEntryId] || installedUpdates[item.bundle] || null
                if (entry !== null && !entry.importable) entry = null
                // A registered bundle only needs an action when upstream is newer;
                // otherwise the button is stale noise. Unregistered copies always
                // need one to recover.
                var updateVersion = entry !== null && item.registered && entry.version
                  && item.version && entry.version !== item.version ? entry.version : ''
                return h(InstalledCard, {
                  key: item.bundle, item: item,
                  entry: entry,
                  showReimport: !item.registered || updateVersion !== '',
                  updateVersion: updateVersion,
                  busy: busy, error: errors['installed:' + item.bundle] || '',
                  open: installedOpen,
                  onUninstall: uninstallBundle,
                  onReimport: reimport,
                  onClean: cleanOrphans,
                  onToggle: function (bundle) { setInstalledOpen(installedOpen === bundle ? '' : bundle) },
                })
              })))
        })() : null,

        view === 'installed' ? null : h('div', { style: S.toolbar },
          h('input', {
            style: Object.assign({}, S.input, { maxWidth: 380 }),
            value: query,
            placeholder: liveSource ? '搜索全部来源（同时搜索 Qoder 在线目录）' : '搜索插件目录',
            onChange: function (event) { setQuery(event.target.value) },
            onKeyDown: function (event) {
              if (event.key !== 'Enter') return
              if (view === 'qoder') { searchQoder(); return }
              if (liveSource && filter === 'all' && query.trim() !== '') loadLiveHits(query)
            },
          }),
          liveSource && view === 'qoder' && qoderBusy
            ? h('span', { style: { color: C.faint, fontSize: 12 } }, '搜索中…')
            : null),

        view === 'installed' || view === 'qoder' ? null : h('div', null,
          h('p', { style: S.caption }, liveActive
            ? '匹配 ' + combined.length + ' 条（快照 ' + filtered.length + ' / 共 ' + entries.length + ' 条'
              + (onlineReady && !onlineAllFailed ? ' · Qoder 在线 ' + onlineTotal + ' 条' : '')
              + (onlineLoading ? ' · 正在搜索 Qoder 在线目录…' : '')
              + '）· 已显示 ' + Math.min(visible, combined.length)
            : '匹配 ' + filtered.length + ' / 共 ' + entries.length + ' 条 · 已显示 ' + Math.min(visible, filtered.length)),

          onlineError ? h('div', { style: S.error }, 'Qoder 在线目录搜索失败：' + onlineError) : null,
          onlineReady && !onlineAllFailed && onlineFailed.length > 0
            ? h('p', { style: S.caption }, '部分在线类型搜索失败：'
              + onlineFailed.map(function (group) { return group.kindLabel + '（' + group.error + '）' }).join('；'))
            : null,

          combined.length === 0
            ? (liveActive && onlineLoading
              ? h('div', { style: S.empty }, '正在搜索 Qoder 在线目录…')
              : liveActive && onlineError
                ? null
                : h('div', { style: S.empty }, liveActive
                  ? '快照目录和 Qoder 在线目录里都没有匹配「' + query.trim() + '」的条目。'
                  : (entries.length === 0 ? '目录为空。添加一个市场来源或从本地目录导入。' : '没有匹配的插件。')))
            : h('div', { style: S.list }, combined.slice(0, visible).map(function (entry) {
              return h(Card, {
                key: entry.id, entry: entry, busy: busy, error: errors[entry.id] || '',
                preview: preview[entry.id],
                onInstall: install, onUninstall: uninstall, onPreview: inspect, onDiscard: discard,
              })
            })),

          combined.length > visible
            ? h('div', { style: S.more },
              h('button', {
                type: 'button', style: S.button,
                onClick: function () { setVisible(visible + PAGE_SIZE) },
              }, '加载更多（还有 ' + (combined.length - visible) + ' 条）'))
            : null,

          // The online preview holds only a few hits per kind. When the online total
          // is larger, point to the Qoder tab where the same keyword pages through all.
          liveActive && onlineReady && !onlineAllFailed && onlineTotal > onlineEntries.length
            ? h('p', { style: Object.assign({}, S.caption, { marginTop: 14 }) },
              'Qoder 在线目录共 ' + onlineTotal + ' 条匹配'
              + (onlineGroups.length > 0
                ? '（' + onlineGroups.map(function (group) { return group.kindLabel + ' ' + group.total }).join(' · ') + '）'
                : '')
              + '，此处列出前 ' + onlineEntries.length + ' 条 · ',
              h('button', {
                type: 'button', style: S.linkButton,
                onClick: function (event) { blur(event); selectView('qoder', event) },
              }, '在 Qoder 标签页查看全部'))
            : null),

        h('p', { style: S.note },
          '导入会复制插件内容并生成独立 DSH Bundle。Agents 会注册为子代理 preset：模型通过 xmarket_subagent_* 工具按 agent_preset 启动，工具按 frontmatter 映射，model 字段沿用父代理模型。Hooks 与 MCP 都只在勾选后启用：Hooks 以 Host 用户权限执行插件脚本；stdio 型 MCP 会在宿主机启动命令，远程型 MCP 会收到你的对话内容。第三方插件内容仍需自行审查。'),

        toast ? h('div', { style: S.toast }, toast) : null)
    }

    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      var Section = function () { return h(BridgeTab, null) }
      // DSH 0.3.0-rc.1 dropped `settings.plugins.tab` (with the whole built-in
      // settings-plugins page) and mounts third-party panels as top-level
      // `settings.section` entries instead. Registering both keeps old builds
      // working: an absent slot never fires, so the stale name costs nothing.
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({
          name: 'settings.section',
          id: 'xmarket',
          order: 40,
          label: function () { return '跨市场插件' },
        }, Section)
      })
      ctx.slots.inject('settings.plugins.tab', function () {
        return ctx.slots.register({
          name: 'settings.plugins.tab',
          id: 'xmarket',
          order: 40,
          label: function () { return '跨市场插件' },
        }, Section)
      })
    }

    return module.exports
  },
})
