# dsh-xmarket

在 DeepSeek Harness（DSH）的「设置」里增加一个「跨市场插件」分区，用来浏览 Claude Code、WorkBuddy、Qoder、Cursor、Codex 和 Antigravity 插件，并把其中的 **Skills、Commands、Agents、Hooks、MCP** 转换为 DSH Bundle。

当前范围刻意不包含：

- Trae：IDE 扩展与 MCP 都不在 v1。

Agents 会注册为真正的 DSH 子代理：每个 `agents/*.md` 生成一个 Agent Preset（正文作为 persona，`tools:` 映射为 DSH 工具插件），并注册一个 `xmarket_subagent_*` 工具供模型按 `agent_preset` 启动。原宿主的 `model:` 字段不生效（沿用父代理模型），DSH 没有对应工具的名称（如 `LSP`）会被忽略并在预览里列出。

## 它做什么

1. 读取 `.claude-plugin/marketplace.json`、`.codebuddy-plugin/marketplace.json`、`.workbuddy-plugin/marketplace.json`、`.qoder-plugin/marketplace.json`、`.cursor-plugin/marketplace.json`、`.agents/plugins/marketplace.json` 或 Antigravity 的远程目录 `marketplace.json`；
2. 统一成一份目录：来源、版本、许可证、组件、是否只含 MCP、是否可导入；
3. 按需下载插件内容，解析 `plugin.json`、`SKILL.md`、`commands/*.md`、`agents/*.md`、`hooks/hooks.json`、`.mcp.json`；
4. 生成一个独立的 DSH Bundle：
   - `skills.json`：注册为 DSH 运行时技能；
   - `mcp.json`：MCP 服务器清单（仅勾选后生成）；
   - `index.js`：Host 插件，调用 `ctx.skills.register()` 和 `ctx.mcpManager.register()`，并注册一段说明本插件子代理 preset 的提示词；
   - `content/`：保留原插件全部内容，供脚本和相对资源使用；
   - `cordis.patch.yml`：声明 Bundle，可选挂载 Claude Hooks 桥；有 Agents 时追加 `xmarket_subagent_*` 委派工具和每个 Agent 的 `@deepseek-ai/dsh-agent-preset` 行；
5. 调用 DSH 的 `pluginManager.installBundle()` 安装到当前 profile。

## Agents 子代理

`agents/*.md` 会转换成 DSH 原生的 Agent Preset + 一个委派工具：

- **Preset**：每个 Agent 一行 `@deepseek-ai/dsh-agent-preset`，id 为 `xmarket-<插件短哈希>-<agent 名>`，正文作为 `@deepseek-ai/dsh-persona` 的 `prefix`，`tools:` 映射成 DSH 工具插件（见下表）。没有 `tools:` 字段时给默认工具集（文件读写、搜索、shell、Web、Todo、Skill）；`tools: []` 则只有 persona。
- **委派工具**：每个插件注册一个 host 级 `@deepseek-ai/dsh-tool-subagent` 行，工具名 `xmarket_subagent_<短哈希>`，`allowedAgentPresets` 只包含本插件的 preset（默认 preset 是第一个 Agent）。模型调用时用 `agent_preset` 选择子代理，子代理在独立上下文里运行并把结果返回父代理。
- **提示词**：生成的 `index.js` 往系统提示词里加一段（`interpolate: false`），列出可用 preset 及其描述，模型不必靠猜 id 选子代理。
- **转义**：Agent 正文里若有字面 `{{...}}`（给其它宿主用的模板），会改写成 `{ {...}}`，避免 DSH 提示词插值的严格校验把 preset 挂载搞挂。

| 原 `tools:` 名称 | DSH 工具插件 |
|---|---|
| `Read` / `NotebookRead` / `LS` | `@deepseek-ai/dsh-tool-fs`（只开 `read`） |
| `Write` | `@deepseek-ai/dsh-tool-fs`（只开 `write`） |
| `Edit` / `MultiEdit` / `NotebookEdit` | `@deepseek-ai/dsh-tool-fs`（只开 `edit`，不开 `apply_patch`） |
| `Grep` / `Glob` | `@deepseek-ai/dsh-tool-fs-search` |
| `Bash` / `Shell` | Windows 上为 `@deepseek-ai/dsh-tool-pwsh`，其余平台为 `@deepseek-ai/dsh-tool-bash`，并附带 `tool-jobs` |
| `BashOutput` / `KillShell` | `@deepseek-ai/dsh-tool-jobs` |
| `WebSearch` / `WebFetch` | `@deepseek-ai/dsh-tool-web`（按需只开 search 或 fetch） |
| `TodoWrite` | `@deepseek-ai/dsh-tool-todo` |
| `Skill` | `@deepseek-ai/dsh-tool-skill` |
| `AskUserQuestion` | `@deepseek-ai/dsh-tool-ask-user` |
| `mcp__*` | 不单独映射（MCP 导入后工具全局可见），预览不报忽略 |
| `LSP`、`Task`、`SendMessage` 等 | DSH 无对应工具，忽略并在预览警告里列出 |

限制：原 frontmatter 的 `model:` 不生效（子代理沿用父代理模型）；preset 会出现在 DSH 的 Agent Preset 选择器里（排序靠后），大合集插件（如 100 个 Agent）会注册较多 preset。子代理的递归深度由 DSH 的 subagent depth 设置限制（默认 1 层）。

## 渐进式启动（多插件冷启动加速）

当通过本插件转换并安装了较多插件包（尤其是带大量子代理 preset 的包）时，DSH 首启会同时 import 并挂载全部行（每个 preset 都是独立 loader 行，叠加 `tool-subagent` 与客户端模块注册表的反复扫描，首屏会被拖到几十秒）。渐进式启动把这些行**推迟到宿主完成启动后再小批平滑放行**：

- **只推迟本插件生成的行**：每个生成包 `cordis.patch.yml` 的顶层行（主行、Hooks、`tool-subagent` 委派行、每个 preset 行）带有 `disabled: !!js` 门表达式，不含其它插件的行。xmarket 生成的行只消费宿主服务（`skills` / `agentPresets` / `mcpManager`），不对外提供服务，因此不会把其它插件卡在 `inject` 等待上。
- **首启审计兼容**：被门挡住的行没有 fiber 和加载任务，`ctx.loader.await()` 不等它们，DSH 启动审计也会跳过 disabled 条目；宿主先完成自身初始化并发布 Web 入口。
- **等真正的宿主就绪信号**：等 `appReady`（`boot()` 完成 `loader.await()` 与启动审计后触发）并经过一段 loader 任务静默期才开始放行。不直接用单次 `loader.await()`，因为启动早期 PENDING fiber 尚未产生任务，单次 `await()` 会在 1 秒内假就绪。
- **按包原子、按小批平滑放行**：主行 / Hooks / 委派行 / preset 永远按**整个插件包**一起释放，不会半加载；默认每批最多 2 个包且不超过 12 行，批内并发 `refresh()`、批间 sleep 让出主线程；小包在前、大合集在后。超过 20s 预算不会一次性倾倒剩余包，而是自动改为后台慢速间隔继续放行，直至全部加载完。
- **实测（46 个本插件包 / 302 个行 / 221 个 preset，4 轮交错冷启动中位数）**：
  - 宿主 `loader.await()` 首次就绪：23.4s → 16.9s（快约 6.5s）；
  - 端口开始监听可连：22.6s → 16.1s（快约 6.5s）；
  - 带会话首页 HTTP 200（首屏可打开）：31.2s → 25.4s（快约 5.8s）；
  - 后台 39 批全部放行后 302 行 100% 激活，0 导入失败。插件越少收益越小，只有 1–2 个包时可忽略。
- **Fail-open（绝不卡住插件）**：
  - 初始化后门表达式只做 O(1) 状态判断（`state.enabled` + `Set.has`）且整体 `try/catch`，异常一律返回 `false`（照常加载）；
  - `dsh-xmarket` 主行不存在或被用户禁用 → 所有门立即失效；
  - 进程启动超过 15 秒主插件仍未初始化（且共享状态未建立）→ 门自动失效；
  - 编排器报错或运行中途被禁用/卸载 → 立即设置 `enabled:false` 并放行全部挂起行；
  - 进程内一旦完成本轮放行（`done: true`），后续热重载或新装插件都照常立即加载，不再二次推迟。

**开关与生效方式**：

- 默认开启。面板「来源与本地导入」→「启动加速（渐进式加载）」里有开关，本次启动推迟了多少包、分几批加载可在同一位置看到；门控本身不依赖主插件 fiber 进入 ACTIVE。
- 只改本插件自己的配置文件（`~/.dsh/xmarket/progressive-boot.json`）和生成包目录里的 `cordis.patch.yml`，**从不修改 profile 的 `package.json` / `cordis.patch.yml`**，因此不会触发 HMR 配置重放循环。
- 老版本已生成的磁盘包会在首次运行时自动补齐门行（幂等、带字节级往返校验）。改动在**下次重启 DSH 冷启动**时生效；用户在面板手动 `disabled: true` 的某一行仍然优先保持禁用。

## MCP 导入

MCP 服务器会被映射到 DSH 原生的 `ctx.mcpManager.register(name, entry)`，只透传 `McpManagedServerEntry` 认识的字段：

| 原配置 | 映射结果 |
|---|---|
| `command` + `args` + `env` + `cwd` | stdio 服务器，原样透传 |
| `url` + `headers` | 远程服务器，原样透传 |
| `serverUrl` + `headers`（Antigravity `mcp_config.json`） | 远程服务器，`serverUrl` 映射为 `url` |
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

安装后重启 DSH，打开「设置」，左侧会多出「跨市场插件」一项。

> DSH 0.3.0-rc.1 删除了 `settings.plugins.tab`（连同「设置 → 内置插件」整页），第三方面板改为挂在 `settings.section` 上。本插件同时注册两个挂载点：新版走 `settings.section`，老版本仍走 `settings.plugins.tab`，不存在的 slot 不会触发，所以两边都能正常显示。

## 默认来源

| 来源 | 类型 | 地址 |
|---|---|---|
| Claude 官方目录 | GitHub | `anthropics/claude-plugins-official` |
| CodeBuddy 官方目录（GitHub 镜像） | GitHub | `masx200/codebuddy-plugins-official` |
| CodeBuddy 官方市场 | ZIP | `download.codebuddy.cn/.../codebuddy-plugins-official-*.zip` |
| CodeBuddy 团队市场 | ZIP | `download.codebuddy.cn/.../cb_teams_marketplace-*.zip` |
| CodeBuddy 连接器市场 | ZIP | `download.codebuddy.ai/connector-agent-plugins/connector-plugins.zip` |
| WorkBuddy 企微能力市场 | ZIP | `static.workbuddy.cn/wecom-skills/wecom-unified.zip` |
| Qoder 官方市场（账号目录） | Qoder API | `qoder://plugins`（需本机 Qoder 登录态，插件 222 / 技能 19,577） |
| Cursor 官方目录 | GitHub | `cursor/plugins`（`.cursor-plugin/marketplace.json`，当前 331 条） |
| Codex 官方目录 | GitHub | `openai/plugins`（`.agents/plugins/marketplace.json`，当前 65 条） |
| Antigravity 官方插件市场 | 远程清单 | `www.gstatic.com/antigravity/plugins/marketplace.json`（当前 37 条） |
| Antigravity 合作伙伴市场 | 远程清单 | `www.gstatic.com/antigravity/plugins-partners/marketplace.json`（当前 135 条） |

ZIP 来源会在首次刷新时下载并解压到 `cache/zips/`，之后复用；解压做了 zip-slip 防护，拒绝绝对路径与越界条目。GitHub 镜像那一条是社区镜像，不是官方仓库。

### 目录随上游更新

快照来源（Claude / WorkBuddy / Cursor / Codex / Antigravity / ZIP / 本地市场）不是一次写死的：每次刷新都会重新拉取上游的 `marketplace.json`。为避免只靠手动点「刷新目录」：

- 目录超过 **6 小时**（`updatedAt` 过期）后，打开面板或模型检索时会自动在后台重新拉取上游，面板轮询等待新目录写入；期间先展示旧快照，不阻塞界面；
- 自动刷新间隔可用 `DSH_XMARKET_AUTO_REFRESH_MS` 调整（毫秒，设为 `0` 关闭自动刷新，回到纯手动）；
- 本地技能目录每次读取状态时都会即时重扫（纯文件系统操作，不发网络请求），新下载的云端技能不需要手动刷新就会出现；
- Qoder 在线目录本来就是实时查询上游，不受此影响。

Cursor 仓库里有两份清单：`.claude-plugin/marketplace.json` 只有 2 条，`.cursor-plugin/marketplace.json` 才是全量（当前 331 条）。所以 Cursor 是独立市场类型，固定优先读 `.cursor-plugin`，不会被 Claude 路径抢先。Cursor 的 `source` 是裸相对路径（`teaching`、`third_party/agentline`），与 Claude 的 `./plugins/foo` 不同，两套写法都按市场仓库根目录解析；`rules/` 是 Cursor 专有目录，当前原样保留在 `content/`，不映射成 Skills。

Codex 的市场清单在 `.agents/plugins/marketplace.json`（仓库或团队）和 `~/.agents/plugins/marketplace.json`（个人），插件清单位于 `.codex-plugin/plugin.json`。市场条目本身只有名称/来源/分类，没有描述和版本，所以刷新时会按条目读取各插件的 `.codex-plugin/plugin.json` 补全描述、显示名、版本、作者与许可证（远端结果在 `cache/codex-meta/` 缓存 6 小时，刷新更快；本地市场直接读盘）。条目的 `source` 有三种写法：`{ "source": "local", "path": "./plugins/foo" }`（相对市场根目录）、`{ "source": "url", "url": "https://github.com/..." }`（插件在仓库根）和 `{ "source": "git-subdir", "url": "...", "path": "./plugins/foo" }`（插件在子目录），三种都已支持。`source.path` 按 Codex 规范相对**市场根目录**解析（个人市场即家目录，不是 `.agents/plugins/`）。Codex 的 `.mcp.json` 既可能是直接映射，也可能是 `{ "mcp_servers": { ... } }` 包装，两种都能读；钩子命令里的 `${PLUGIN_ROOT}` 会被替换成转换后 `content/` 的实际路径。本机装了 Codex 时，插件会自动把 `~/.agents/plugins/marketplace.json` 探测为「Codex 个人市场」本地源；`~/.codex/skills/` 也照旧扫描为本地技能。

Antigravity（Google 的 Agent IDE，中文社区称「反重力」）的插件目录托管在 gstatic 上：官方 `antigravity-plugins-official`（37 条）与合作伙伴 `antigravity-plugins-partners`（135 条）两份 `marketplace.json`，条目里的下载地址写成 `{ "type": "archive", "url": "....zip", "sha256": "..." }`。适配层把它归一成内部的 `archive` 来源（下载后校验 sha256 再解压），插件归档就是根目录 `plugin.json` + `skills/` + `mcp_config.json` + `rules/` + `agents/`，`plugin.json` 直接放在根目录，`layout.js` 原本就能识别。Antigravity 的 MCP 配置在 `mcp_config.json`（远程端点用 `serverUrl` 而不是 `url`），转换器两种键名都能读，映射进 DSH 的 `url` / `headers`；`rules/` 与 `agents/` 和 Cursor 一样保留在 `content/` 不注册。Antigravity 的全局技能目录 `~/.gemini/config/skills/` 也加入本地技能候选；已安装插件目录 `~/.gemini/config/plugins/` 里的插件可直接用「从本地目录导入」填插件目录。

Qoder 有两套目录，别搞混：

- 公开的 `qoder.com/apphub/api/v1/marketplace/marketplace.json` 只是**精选快照**（当前 31 条，其中 30 条在线上全量里也能找到）；
- 客户端真正渲染的是分页接口 `/apphub/api/v1/plugins`（当前 **222** 条、14 个分类），需要账号 token，匿名一律 401。

所以默认源用 `qoder://plugins` 走账号目录：运行时从 `~/.dsh/dsh-workbuddy-qoder-global.json` / `-cn.json` 读取登录态（`expiresAt` 已过期的跳过），token 只用于发请求，**不写入 `sources.json`、不进 catalog、不进生成的 bundle**。也可以用环境变量覆盖：`DSH_XMARKET_QODER_TOKEN` 直接给 token，`DSH_XMARKET_QODER_API` 换接口域名，`DSH_XMARKET_QODER_AUTH_FILES` 指定别处的登录态文件（`;` 或 `|` 分隔）。拿不到登录态时该来源显示一条明确的错误，不影响其它来源。

### 在线目录：搜索、分页、模型检索

19,577 个技能不可能一次性塞进目录文件，所以 Qoder 这一路是**在线查询**而不是快照：来源本身不往 `catalog.json` 写任何条目（只记总数），面板里另开一块「Qoder 在线目录」，每次只取一页。

| 能力 | 实现 |
|---|---|
| 类型切换 | 插件（222）/ 技能（19,577）/ MCP（161，桌面端可用部分） |
| 搜索 | **全页面只有一个搜索框**：在快照视图输入关键词时，除过滤本地快照外还会并发搜索在线目录（`kind=all`，每种类型取前 5 条并给出总数），**在线命中直接并入同一个结果列表**，按匹配度排序（精确命中 > 名称前缀 > 名称包含 > 描述包含），不分两段展示；在线结果没列全时，列表下方给出总数并引导到 Qoder 标签页查看全部。在 Qoder 标签页则用同一个关键词按类型分页查询。输入有 350ms 防抖，回车立即搜索 |
| 分页 | `pagination.current_page` / `pagination.page_size`，面板底部显示「第 x / y 页 · 共 N 条」 |
| 分类筛选 | **面板里已移除**；改由会话模型通过 `xmarket_search` 传 `kind` / `market` / `query` 检索，见「会话模型检索工具」 |

上游仍提供 `GET /apphub/api/v1/extensions/categories?extension_type=<kind>&include_count=true`（14 / 19 个分类及计数），服务端按需查询时保留 `category` 参数，但设置页不再拉取分类计数，也不渲染分类 chips。

面板顶部只有一行筛选：`全部 / Claude / WorkBuddy / Cursor / Codex / Antigravity / Qoder / 已安装`（点 Qoder 进在线目录，点已安装进管理视图，其余进快照目录并作为过滤条件；没有在线来源时 Qoder 不显示）。搜索框在快照视图与 Qoder 视图共用同一个；只有「已安装」视图有自己独立的搜索框，也只搜已安装的 Bundle。

### 已安装管理

每个由本插件生成的 Bundle 都在 `packages/<名称>/xmarket-meta.json` 里留了来源、版本、组件数量、生成时间和来源条目 id。「已安装」视图直接读这份元数据，再和宿主 `listBundles()` 的结果对照：

| 状态 | 含义 | 可做的操作 |
|---|---|---|
| 已注册 | 目录存在且宿主已加载 | 查看明细、重新导入、卸载 |
| 未注册 · 残留目录 | 目录存在但宿主不认识（安装失败或卸载残留） | 查看明细、单独清理目录、批量清理全部残留 |

- 明细里列出 Skills 名称、MCP server 名称、Bundle 目录和来源条目 id，便于核对“装进去的到底是什么”。
- 「重新导入」只在两种情况下出现在主按钮行：副本未注册（恢复安装），或上游版本比已装版本新（显示「更新到 vX」）。已注册且版本一致时按钮收起，避免每次进来都看到一个已经做完的动作；确实要覆盖重装，可在明细里用「重新导入并覆盖当前安装」。
- 重新导入会沿用该 Bundle 原来的 Hooks / MCP 启用状态，不会被全局复选框悄悄关掉。
- 卸载成功后会同时删掉 `packages/` 下的生成副本；删不掉（文件被占用）就留成残留，交给清理入口。
- 清理只处理 `packages/` 的直接子目录、只认带 `xmarket-meta.json` 且包名以 `dsh-xmarket-` 开头的目录，并拒绝符号链接；宿主读取失败时直接报错取消，不会把正常安装误判成残留。
- 在线目录（Qoder）的条目不在 `catalog.json` 里，管理视图会按 `sourceEntryId` 回查账号目录（`POST /xmarket/api/installed/lookup`，按名称取一页），所以 Qoder 的 Bundle 同样能检查更新和重新导入；登录态失效时只是不显示更新入口，不影响列表。

对应接口是 `GET /xmarket/api/qoder?kind=plugin|skill|connector|all&page=1&keyword=`。`kind=all` 是合并搜索用的跨类型查询：对每种类型各取前 `perKind`（默认 5）条并返回分组 `groups` 与合计 `total`，某一类失败只在对应分组里带 `error`，不影响其它类型。因为在线条目不进目录，安装/预览时前端会把该条目本身回传，服务端只接受「属于在线来源、且下载地址是 http(s) 归档」的条目。

技能包解压后通常是 `skills/<名>/SKILL.md` 或单层 `<名>/SKILL.md`，走 `standalone-skill` 布局，转换结果就是一个 DSH 技能；技能名与插件名可能重复，所以 Bundle 名对技能额外加 `-skill` 后缀。

Qoder 的条目全是 `source: archive`，即一个 CDN 上的独立 zip（`download_url` + `extra.package_metadata.file_hash` 就是 sha256）。这类条目按需下载到 `cache/archives/<插件名>/`，先校验 sha256 再解压；若归档把所有内容套在一层目录里，会自动下钻到真正的插件根目录。清单里的 `npm` 与 `command` 来源仍然拒绝——前者要在宿主机跑包管理器，后者直接执行 shell 命令，都不适合在导入流程里静默完成。

同一套接口下还有 **19,577 个技能**和 **349 个连接器（远端 MCP）**。技能需要分页 + 服务端搜索才不会把列表淹掉，已接。连接器用 `clients=qoderapp` 过滤后是 **161 个**桌面端可用项，也接进来了——但它们是**远端 MCP**，不是可下载的插件包：条目直接映射成 MCP-only 的内联插件（`mcpServers`），走同一套预览/安装链路，Bundle 名加 `-mcp` 后缀。**大部分需要 OAuth 或 API Key**（抽样 100 个里 81 个 OAuth、16 个 api_key），DSH 的 mcp-manager 不支持 OAuth 流程，所以卡片描述里会标出限制；能不能真正连上取决于 DSH 侧的凭据支持。

此外，若本机装有 WorkBuddy，插件会从 WorkBuddy 自己的状态文件（`.workbuddy-ai/plugins/known_marketplaces.json`）自动探测其**内置目录市场**并作为本地源加入，不写死任何安装路径；没有安装 WorkBuddy 的机器会自动跳过。全部来源都可在面板里移除或用自己的地址替换。

## 会话模型检索工具

目录有一千多条（加上 Qoder 在线目录近两万条），人翻不动，所以插件把检索能力注册成了 DSH 工具，会话里的模型可以直接调用：

| 工具 | 作用 | 参数 |
|---|---|---|
| `xmarket_search` | 按关键词 / 市场 / 类型搜索目录 | `query`、`market`（`claude`/`workbuddy`/`cursor`/`codex`/`qoder`）、`kind`（`plugin`/`skill`/`connector`）、`limit`（1-30，默认 10） |
| `xmarket_inspect` | 用 id 查看单个条目的完整信息 | `id`（来自搜索结果的 `id` 字段） |
| `xmarket_install` | 把条目转换并安装到当前 DSH profile | `id`、`enableMcp`（默认 `false`）、`enableHooks`（默认 `false`） |

- 搜索同时覆盖 **快照目录**（`catalog.json`，读缓存不发网络请求）和 **Qoder 在线目录**（实时查询上游，不落盘）；Qoder 未登录或登录过期时只在结果里附一条说明，不影响快照结果。
- 返回条目包含 `id`、名称、市场、类型、版本、描述、是否已安装、是否可导入；`xmarket_inspect` 额外返回组件数量（skills/commands/agents/hooks/MCP）、作者、许可、仓库地址和已安装的 Bundle 名。
- **`xmarket_install` 安装**：只在用户同意或明确要求后由模型调用；走和设置页相同的 `resolveTarget` / `liveEntry` 校验（Qoder 在线条目按 id 回查在线目录），所以模型只能装面板本身能装的条目。`enableMcp` / `enableHooks` 默认 `false`，需用户明确同意才传 `true`；只含 MCP 的 connector 条目不传 `enableMcp: true` 会直接报错。返回 bundle 名、各组件数量、是否覆盖升级（`upgraded` / `previousVersion`）以及是否需要重启；卸载仍在设置页「已安装」里操作。
- 实现上 `inject` 多声明了 `tools` 服务，注册时把三个工具定义直接交给 `ctx.tools.register()`。`@deepseek-ai/dsh-tools` 不在 profile 的依赖树里，所以没有用 `defineTool`，工具定义按宿主 `assertToolDefinition` 的要求手写（`parameters` 用 JSON Schema，`output` 必须带 `schema` 和 `render`）。

### 找不到时的回退：DSH 社区插件市场

`xmarket_search` 只覆盖跨市场目录（也就是设置页「跨市场插件」里能搜到的同一批条目），**不包含 DSH 社区插件市场**。为了让会话模型在跨市场目录里搜不到时不要直接放弃，插件通过 DSH 的 `systemPrompt` 服务注册了一段提示词（段名 `plugin:dsh-xmarket`，顺序 9250）：

- 先查 `xmarket_search`（换 2–3 组同义关键词，必要时加 `kind: "skill"` / `"connector"`）；
- 没有合适条目（零结果、不相关或都不可导入）时，再用 DSH 内置的 `plugin_market` 工具查社区插件市场：`action: "list_indexes"` 取已配置的市场索引 URL，再对每个索引 `action: "list_plugins"`（`target` + `query`），需要版本时用 `action: "list_versions"`；
- 用户明确问「DSH 社区插件」时直接查 `plugin_market`；两边都没有时如实说明查过哪些来源，不编造插件。

同一引导也写进了 `xmarket_search` 的工具描述和空结果提示里。`systemPrompt` 是可选服务：插件优先用 `ctx.get('systemPrompt')` 直接接入，服务晚到时走 `ctx.inject(['systemPrompt'], …)`，服务不存在（旧版 DSH 或精简 profile）时静默跳过，不影响其它功能。

## 导入前预览

「预览」按钮走 `POST /xmarket/api/inspect`：下载并分析插件，但**不生成包、不安装**。返回：

- 将注册的 Skills / Commands / Agents 名称（Agents 标注「将注册为子代理 preset」）；preset id 与工具映射在安装后写入 `xmarket-meta.json`
- Hooks 的触发事件与**将要执行的命令原文**（含超时），无论当前是否勾选启用
- 每个 MCP server 的原始 `command` + `args`（或 `url`），以及 env / headers 的键名
- 风险提示，例如远程 MCP 在 DSH 上不支持 OAuth、Hooks 会以宿主权限执行命令

市场条目本身不声明组件（Claude 官方目录 520 条里 0 条声明 `mcpServers`），所以预览是判断“这个插件到底带不带 MCP、会不会执行命令”的唯一可靠方式。

预览需要把插件下载到 `cache/` 才能分析。如果看完不想装，可以：

- 卡片内「取消预览并清理下载缓存」→ `POST /xmarket/api/discard`，只删这一个条目对应的目录
- 「插件来源」面板里的「清理全部预览缓存」→ `POST /xmarket/api/cache/clear`

## 本地目录统一适配

「来源与本地导入」里填任意本地目录，适配器会先识别布局再转换，四种形态统一走同一条转换链（Qoder 已安装插件的版本目录，如 `~/.qoder/plugins/cache/qoder-marketplace/office-docx/0.4.0`，也可以直接填）：

| 布局 | 特征 | 处理方式 |
|---|---|---|
| `plugin` | 有 `plugin.json`（`.claude-plugin` / `.codebuddy-plugin` / `.qoder-plugin` / 根目录） | 按清单声明收集 Skills / Commands / Agents / MCP / Hooks；清单未声明 `skills` 时兼容根目录 `SKILL.md`、顶层 `<名称>/SKILL.md` 集合；Agents 注册为子代理 preset |
| `standalone-skill` | 根目录直接放 `SKILL.md`，无清单 | 合成一个技能，目录整体作为资源（scripts / references 保留） |
| `skills-dir` | 有 `skills/` 容器但无清单 | 收集其中的 `SKILL.md` |
| `unknown` | 都不匹配 | 预览时如实报告，不生成包 |

这带来一个实际用途：**WorkBuddy 技能市场里安装的云端技能也能导入 DSH**。云端技能安装后会在 `~/.workbuddy-ai/skills/<名称>/` 落成一个完整目录（SKILL.md + scripts + references），其中相当一部分只调用自身的 shell/Python 脚本、不依赖 WorkBuddy 专有运行时，因此可以直接转换并在 DSH 中执行。填入该目录即可。

导入时会自动剔除 WorkBuddy 写入的私有元数据（`_skillhub_meta.json`、`_user_meta.json`、`__MACOSX`），它们含本机绝对路径和 CDN 地址，不会进入生成的 bundle。转换产物的 `resourcePath` 指向内容根目录，确保技能的脚本与参考资料可被运行时定位。

### 本地技能自动进目录

不需要手填路径：插件在运行时会探测各 Agent 的标准技能目录，把其中每个带 `SKILL.md` 的子目录扫描成独立的目录条目，和远端市场条目一起出现在列表里（卡片上标「本地技能」）。内置候选：

| Agent | 目录 | 说明 |
|---|---|---|
| WorkBuddy 国际服 | `~/.workbuddy-ai/skills/` | 带 `-ai` 后缀 |
| WorkBuddy 国服 | `~/.workbuddy/skills/` | 无后缀 |
| CodeBuddy | `~/.codebuddy/skills/` | |
| Claude Code | `~/.claude/skills/` | |
| 通用 | `~/.agents/skills/` | |
| Codex | `~/.codex/skills/` | 另外自动探测 `~/.agents/plugins/marketplace.json` 作为「Codex 个人市场」 |
| Qoder | `~/.qoder/skills/` | |
| Trae / Trae CN | `~/.trae/skills/`、`~/.trae-cn/skills/` | 只扫描本地技能，不接 Trae 插件市场 |
| Sclaw | `~/.sclaw/agent/skills/` | 支持它的 JSON 风格 frontmatter |
| Antigravity | `~/.gemini/config/skills/` | 另外 `~/.gemini/config/plugins/` 可用「从本地目录导入」 |

云端技能下载后的落盘形态不完全一致，扫描器都能识别：直接的 `<名称>/SKILL.md`、zip 解压多套一层目录的 `<名称>/<包装目录>/SKILL.md`、以及 `<集合>/skills/<技能>/SKILL.md`（最多向下找两层）。`SKILL.md` 的 frontmatter 同时支持 YAML、完整 JSON 对象和 Sclaw 那种不带花括号的 `"key": value` 行；描述缺失时回退读取同目录的 `_skillhub_meta.json`（`description_zh` / `description`）。同名技能会自动按目录名去重。本地技能目录每次读取状态都会重扫，下载完新技能后不需要手动刷新或手填路径。

以后接入新 Agent 只需往 `LOCAL_SKILL_CANDIDATES` 加一行。任一目录不存在或为空就跳过，不影响其余来源；来源 id 用完整路径哈希，避免 `~/.workbuddy` 与 `~/.workbuddy-ai` 这类相似路径撞车。

于是流程简化为：

1. 在 Agent 里装好技能（如 WorkBuddy 技能市场的云端技能）
2. 打开 DSH 设置页，点一次「刷新目录」
3. 在搜索框输技能名 → 点「预览」→「安装」

自定义目录可用 `DSH_XMARKET_LOCAL_SKILL_DIRS` 环境变量添加（多个路径用 `;` 或 `|` 分隔），它是**追加**而非替换，标准候选仍会探测。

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
- **`Ultmebius/universal-plugin-hub`**：思路最接近本项目。内置官方 Claude 目录，支持添加 Claude/Codex marketplace 与 Git 源、上传插件包，转换 Skills/Commands/Agents/MCP/Hooks/LSP，还提供 `@` 按需加载与 MCP 工具级开关。但它只识别 `.claude-plugin` / `.codex-plugin` 清单，**不支持 WorkBuddy/CodeBuddy 的 `.codebuddy-plugin` 格式**，也不自动拉取 zip CDN 市场；能力是同步到 DSH 原生 skills 目录，而非产出独立 Bundle。
- `biedongbin/dsh-claude-compat`：桥接本机 `.claude/` 配置，带插件管理界面；运行时读取，不产出 Bundle；
- `CleverC2200/dsh-agent-manage`：按 Agent 管理配置，明确「read in place, without converting manifests」，与批量转换路线不同；
- `Bcy2020/dsh-cc-ecosystem`、`cnzgray/dsh-claude-marketplace-bridge`、`kirkchinese/harness-forge-adapters`：分别是本地挂载、读 `installed_plugins.json` 挂载、逐插件手工移植。

「跨生态导入」这个概念本身并不独特——`universal-plugin-hub` 在 Claude/Codex 一侧做得更完整。本项目的差异在五处：

1. **WorkBuddy/CodeBuddy 的 `.codebuddy-plugin` 与 Qoder 的 `.qoder-plugin` 市场格式**（上述项目都只认 Claude/Codex）；
2. **自动拉取 `download.codebuddy.cn` / `static.workbuddy.cn` 的 zip CDN 市场**，零依赖解析；
3. **按需下载并校验 `source: archive` 插件归档**（Qoder 的清单全部是这种），sha256 不符直接拒绝；
4. **编译时快照产出独立可分发 Bundle**，可版本化、审计、回滚；
5. **运行时探测本机 WorkBuddy 内置市场**，不硬编码安装路径。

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
