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

    var S = {
      root: { padding: '4px 2px 28px', color: C.text, maxWidth: 920 },
      hero: { display: 'flex', gap: 16, alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 16 },
      title: { margin: 0, fontSize: 15, lineHeight: 1.4, fontWeight: 500 },
      intro: { margin: '6px 0 0', color: C.sub, fontSize: 13, lineHeight: 1.65, maxWidth: 640 },
      toolbar: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 14 },
      button: {
        border: '1px solid ' + C.border, background: C.card, color: C.text, borderRadius: 8,
        padding: '7px 12px', fontSize: 13, cursor: 'pointer', lineHeight: 1.3,
      },
      primary: {
        border: '1px solid ' + C.brand, background: C.brand, color: C.onBrand, borderRadius: 8,
        padding: '7px 13px', fontSize: 13, cursor: 'pointer', lineHeight: 1.3,
      },
      dangerButton: {
        border: '1px solid ' + C.border, background: 'transparent', color: C.danger, borderRadius: 8,
        padding: '6px 10px', fontSize: 12, cursor: 'pointer',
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

    function marketBadge(market) {
      if (market === 'claude') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.brand, background: tint(C.brand, 12) }) }, 'Claude Code')
      }
      if (market === 'workbuddy') {
        return h('span', { style: Object.assign({}, S.badge, { color: C.business, background: tint(C.business, 12) }) }, 'WorkBuddy')
      }
      return h('span', { style: S.badge }, '本地 / 未知')
    }

    function componentBadges(entry) {
      var c = entry.components || {}
      var out = []
      if (c.skills) out.push(h('span', { key: 's', style: S.badge }, 'Skills ' + c.skills))
      if (c.commands) out.push(h('span', { key: 'c', style: S.badge }, 'Commands ' + c.commands))
      if (c.agents) out.push(h('span', { key: 'a', style: S.badgeWarn }, 'Agents ' + c.agents + ' · 仅保留'))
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
      if (d.agents.length > 0) groups.push({ key: 'agents', label: 'Agents ' + d.agents.length + '（保留，不注册）', names: d.agents.map(function (i) { return i.name }) })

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

      function inspect(entry) {
        setPreview(function (prev) { return Object.assign({}, prev, { [entry.id]: { phase: 'loading' } }) })
        request('/inspect', {
          method: 'POST',
          body: JSON.stringify({ entryId: entry.id, enableHooks: enableHooks, enableMcp: enableMcp }),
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

      function applyData(data) {
        setState({ phase: 'ready', data: data, error: '' })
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
          if ((data.entries || []).length === 0 && (data.sources || []).length > 0) refresh()
        }).catch(fail)
      }

      React.useEffect(function () { load() }, [])
      React.useEffect(function () { setVisible(PAGE_SIZE) }, [filter, query])

      function refresh() {
        setBusy('__refresh__')
        request('/refresh', { method: 'POST', body: '{}' })
          .then(function (data) { applyData(data); flash('目录已刷新') })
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
          body: JSON.stringify({ entryId: entry.id, enableHooks: enableHooks, enableMcp: enableMcp }),
        }).then(function (result) {
          applyData(result.state)
          flash('已导入 ' + entry.name + '：' + summarize(result) + (result.nextStep ? '，' + result.nextStep : ''))
        }).catch(function (error) { markError(entry.id, error) }).then(function () { setBusy('') })
      }

      function uninstall(entry) {
        setBusy(entry.id)
        clearError(entry.id)
        request('/uninstall', { method: 'POST', body: JSON.stringify({ bundle: entry.bundle }) })
          .then(function (result) { applyData(result.state); flash('已卸载 ' + entry.name) })
          .catch(function (error) { markError(entry.id, error) }).then(function () { setBusy('') })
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
      var filtered = entries.filter(function (entry) {
        if (filter === 'claude' && entry.market !== 'claude') return false
        if (filter === 'workbuddy' && entry.market !== 'workbuddy') return false
        if (filter === 'importable' && !entry.importable) return false
        if (query.trim() !== '') {
          var hay = (entry.name + ' ' + (entry.displayName || '') + ' ' + (entry.description || '')).toLowerCase()
          if (hay.indexOf(query.trim().toLowerCase()) < 0) return false
        }
        return true
      })

      return h('div', { style: S.root },
        h('div', { style: S.hero },
          h('div', null,
            h('h2', { style: S.title }, '跨市场插件桥'),
            h('p', { style: S.intro }, '浏览 Claude Code 与 WorkBuddy 插件，把 Skills、Commands、可选 Hooks 与可选 MCP 转换为 DSH Bundle。Trae 不在当前范围内。')),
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
              style: S.input, value: sourceInput, placeholder: 'owner/repo、marketplace.json URL 或本地目录',
              onChange: function (event) { setSourceInput(event.target.value) },
              onKeyDown: function (event) { if (event.key === 'Enter') addSource() },
            }),
            h('select', {
              style: S.select, value: sourceMarket,
              onChange: function (event) { setSourceMarket(event.target.value) },
            },
              h('option', { value: 'auto' }, '自动识别'),
              h('option', { value: 'claude' }, 'Claude Code'),
              h('option', { value: 'workbuddy' }, 'WorkBuddy')),
            h('button', { type: 'button', style: S.button, disabled: busy === '__source__', onClick: addSource }, '添加来源')),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: S.button, disabled: busy === '__cache__', onClick: clearAllCache },
              busy === '__cache__' ? '清理中…' : '清理全部预览缓存'),
            h('span', { style: { color: C.faint, fontSize: 12 } }, '只删预览下载的副本，已安装的插件不受影响'))),

          h('div', { style: S.panel },
          h('div', { style: S.panelTitle }, '从本地目录导入（插件 / 技能通用）'),
          h('div', { style: { color: C.faint, fontSize: 12, marginBottom: 8 } },
            '自动识别插件包、单个 SKILL.md 技能目录、skills/ 容器。可填 WorkBuddy 已安装技能目录，如 ~/.workbuddy-ai/skills/<名称>'),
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

        h('div', { style: S.toolbar },
          h('input', {
            style: Object.assign({}, S.input, { maxWidth: 300 }),
            value: query, placeholder: '搜索插件',
            onChange: function (event) { setQuery(event.target.value) },
          }),
          ['all', 'claude', 'workbuddy', 'importable'].map(function (key) {
            var label = key === 'all' ? '全部' : key === 'claude' ? 'Claude' : key === 'workbuddy' ? 'WorkBuddy' : '可导入'
            return h('button', {
              key: key, type: 'button',
              style: filter === key ? Object.assign({}, S.button, { borderColor: C.brand, color: C.brand }) : S.button,
              onClick: function () { setFilter(key) },
            }, label)
          })),

        h('p', { style: S.caption },
          '匹配 ' + filtered.length + ' / 共 ' + entries.length + ' 条 · 已显示 ' + Math.min(visible, filtered.length)),

        filtered.length === 0
          ? h('div', { style: S.empty }, entries.length === 0 ? '目录为空。添加一个市场来源或从本地目录导入。' : '没有匹配的插件。')
          : h('div', { style: S.list }, filtered.slice(0, visible).map(function (entry) {
            return h(Card, {
              key: entry.id, entry: entry, busy: busy, error: errors[entry.id] || '',
              preview: preview[entry.id],
              onInstall: install, onUninstall: uninstall, onPreview: inspect, onDiscard: discard,
            })
          })),

        filtered.length > visible
          ? h('div', { style: S.more },
            h('button', {
              type: 'button', style: S.button,
              onClick: function () { setVisible(visible + PAGE_SIZE) },
            }, '加载更多（还有 ' + (filtered.length - visible) + ' 条）'))
          : null,

        h('p', { style: S.note },
          '导入会复制插件内容并生成独立 DSH Bundle。Agents 保留在 Bundle 中但暂不注册为子代理。Hooks 与 MCP 都只在勾选后启用：Hooks 以 Host 用户权限执行插件脚本；stdio 型 MCP 会在宿主机启动命令，远程型 MCP 会收到你的对话内容。第三方插件内容仍需自行审查。'),

        toast ? h('div', { style: S.toast }, toast) : null)
    }

    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      ctx.slots.inject('settings.plugins.tab', function () {
        return ctx.slots.register({
          name: 'settings.plugins.tab',
          id: 'xmarket',
          order: 40,
          label: function () { return '跨市场插件' },
        }, function () { return h(BridgeTab, null) })
      })
    }

    return module.exports
  },
})
