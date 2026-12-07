# dsh-xmarket

在 DeepSeek Harness（DSH）的「设置 → 插件」里增加一个「跨市场插件」页，用来浏览 Claude Code 和 WorkBuddy 插件，并把其中的 **Skills、Commands、Hooks、MCP** 转换为 DSH Bundle。

当前范围刻意不包含：

- Trae：IDE 扩展与 MCP 都不在 v1；
- Agents：会随插件内容一起保留，但暂不注册为 DSH 子代理。

## 它做什么

1. 读取 `.claude-plugin/marketplace.json`、`.codebuddy-plugin/marketplace.json` 或 `.workbuddy-plugin/marketplace.json`；
2. 统一成一份目录：来源、版本、许可证、组件、是否只含 MCP、是否可导入；
3. 按需下载插件内容，解析 `plugin.json`、`SKILL.md`、`commands/*.md`、`hooks/hooks.json`、`.mcp.json`；
4. 生成一个独立的 DSH Bundle：
   - `skills.json`：注册为 DSH 运行时技能；
   - `mcp.json`：MCP 服务器清单（仅勾选后生成）；
   - `index.js`：Host 插件，调用 `ctx.skills.register()` 和 `ctx.mcpManager.register()`；
   - `content/`：保留原插件全部内容，供脚本和相对资源使用；
   - `cordis.patch.yml`：声明 Bundle，可选挂载 Claude Hooks 桥；
5. 调用 DSH 的 `pluginManager.installBundle()` 安装到当前 profile。

## MCP 导入

MCP 服务器会被映射到 DSH 原生的 `ctx.mcpManager.register(name, entry)`，只透传 `McpManagedServerEntry` 认识的字段：

| 原配置 | 映射结果 |
|---|---|
| `command` + `args` + `env` + `cwd` | stdio 服务器，原样透传 |
| `url` + `headers` | 远程服务器，原样透传 |
| `type` | 丢弃，由上面两组字段推断 |
| `${CLAUDE_PLUGIN_ROOT}` 等 | 替换为 Bundle 内 `content/` 的绝对路径 |

约束：

- 服务器名加前缀 `bridge-<插件 slug>-<原名>`，避免与已有 MCP 冲突；
- `${VAR}` 形式的环境变量**不做展开**，留给 DSH 运行时处理，避免把明文密钥写进落盘产物；
- 服务不可用时（精简 profile 没有 `mcpManager`）只跳过 MCP 注册，技能仍正常注册。

## 安装

在 DSH 源码或已安装的 profile 中：

```bash
dsh plugin --profile web add /absolute/path/to/dsh-xmarket
```

或直接从 GitHub（发布后）：

```bash
dsh plugin --profile web add 'github:<owner>/dsh-xmarket'
```

安装后重启 DSH，打开「设置 → 插件」，会看到「跨市场插件」标签页。

## 默认来源

| 来源 | 类型 | 地址 |
|---|---|---|
| Claude 官方目录 | GitHub | `anthropics/claude-plugins-official` |
| CodeBuddy 官方目录（GitHub 镜像） | GitHub | `masx200/codebuddy-plugins-official` |
| CodeBuddy 官方市场 | ZIP | `download.codebuddy.cn/.../codebuddy-plugins-official-*.zip` |
| CodeBuddy 团队市场 | ZIP | `download.codebuddy.cn/.../cb_teams_marketplace-*.zip` |
| CodeBuddy 连接器市场 | ZIP | `download.codebuddy.ai/connector-agent-plugins/connector-plugins.zip` |
| WorkBuddy 企微能力市场 | ZIP | `static.workbuddy.cn/wecom-skills/wecom-unified.zip` |

ZIP 来源会在首次刷新时下载并解压到 `cache/zips/`，之后复用；解压做了 zip-slip 防护，拒绝绝对路径与越界条目。GitHub 镜像那一条是社区镜像，不是官方仓库。

此外，若本机装有 WorkBuddy，插件会从 WorkBuddy 自己的状态文件（`.workbuddy-ai/plugins/known_marketplaces.json`）自动探测其**内置目录市场**并作为本地源加入，不写死任何安装路径；没有安装 WorkBuddy 的机器会自动跳过。全部来源都可在面板里移除或用自己的地址替换。

## 导入前预览

「预览」按钮走 `POST /xmarket/api/inspect`：下载并分析插件，但**不生成包、不安装**。返回：

- 将注册的 Skills / Commands 名称
- Agents（保留但不注册）
- Hooks 的触发事件与**将要执行的命令原文**（含超时），无论当前是否勾选启用
- 每个 MCP server 的原始 `command` + `args`（或 `url`），以及 env / headers 的键名
- 风险提示，例如远程 MCP 在 DSH 上不支持 OAuth、Hooks 会以宿主权限执行命令

市场条目本身不声明组件（Claude 官方目录 520 条里 0 条声明 `mcpServers`），所以预览是判断“这个插件到底带不带 MCP、会不会执行命令”的唯一可靠方式。

预览需要把插件下载到 `cache/` 才能分析。如果看完不想装，可以：

- 卡片内「取消预览并清理下载缓存」→ `POST /xmarket/api/discard`，只删这一个条目对应的目录
- 「插件来源」面板里的「清理全部预览缓存」→ `POST /xmarket/api/cache/clear`

两者都只作用于 `cache/` 和 `work/`，已安装的 Bundle 在 `packages/` 下有完整副本，不受影响；清理后再次预览会重新下载。删除路径会校验必须位于这两个目录内，且不能是目录本身。

## 诊断

- `GET /xmarket/api/diagnose`：`ctx.mcpManager` 是否可用、是否具备 `register` / `list` / `probe`，以及 `list()` 的真实输出
- 每个生成的包会在运行时写 `mcp-status.json`，含 `managerFound` / `registered` / `failed[{name,error}]`

## 安全边界

- **Hooks 和 MCP 默认都关闭**，需要在面板上勾选后才写入 Bundle；
- Hooks 会以 Host 用户权限执行插件脚本；
- stdio 型 MCP 会在宿主机启动命令（通常是 `npx -y <pkg>` 或本地脚本），远程型 MCP 会收到你的对话内容；
- 生成的 Bundle 是独立包，卸载时只删除该 Bundle；
- 第三方插件内容仍应自行审查，尤其是 `bin/`、`scripts/`、Hook 命令和 MCP 的 `command`。

## 相关工作

生态里已有的项目，避免重复造轮子：

- `dsh-market/dsh-market`：DSH 原生插件市场，12,000+ 条目，只收 DSH 原生包；
- `Bcy2020/dsh-cc-ecosystem`：只读挂载本地 `.claude/` 到 DSH，运行时解析，不产 Bundle；
- `kirkchinese/harness-forge-adapters`：逐个手工移植 Claude/Codex/OpenCode 插件，不复制原插件。

本项目的差异点：把**远端市场**当数据源，批量解析并生成**可安装的静态 Bundle**，且覆盖 WorkBuddy/CodeBuddy 格式。

## 致谢

这个项目有几个关键做法不是自己发明的，是照着别人的代码学的，在此明确致谢：

- **[`1010n111/dsh-about`](https://github.com/1010n111/dsh-about)**（MIT）—— 手写浏览器半区 bundle 的范式。`window.__ModuleLoader__.load({ id, factory })` 注册、工厂内 `require('react')`、以及「所有视觉样式内联在 React style 上、不引外部 CSS」的双保险策略，都来自这个仓库。本项目 `lib/client.js` 没有构建工具、全部内联样式，就是学它的做法。
- **[`yoli-mi/dsh-client-ui-custom`](https://github.com/yoli-mi/dsh-client-ui-custom)**（MIT）—— 在设置页注册市场标签页的做法。`ctx.slots.inject('settings.plugins.tab', ...)` 配合 `ctx.slots.register({ name, id, order, label }, Component)` 的组合，是照它的用法写的。
- **DSH 官方 `@deepseek-ai/dsh-experimental-plugin-market-bundle`** —— Bundle 的清单字段约定（`dsh.bundle.patch`、`dsh.client`、`exports`）参照了它，没有复用其代码。

上述两个社区项目均为 MIT 许可，本项目同样以 MIT 发布。这里学的是 API 用法与结构约定，代码为自行编写；如果将来有片段直接取自它们，应在对应文件保留原始版权声明。

上一节列出的 `dsh-market`、`dsh-cc-ecosystem`、`harness-forge-adapters` 只做过对比，没有使用其代码。

## 开发

```bash
npm test
npm run check
```

测试使用 `fixtures/claude-demo` 和 `fixtures/workbuddy-demo`，不依赖网络。`tests/ui-smoke.test.mjs` 用最小 hooks 桩渲染设置页，不需要安装 React。
