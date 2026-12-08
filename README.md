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

## 本地目录统一适配

「来源与本地导入」里填任意本地目录，适配器会先识别布局再转换，四种形态统一走同一条转换链：

| 布局 | 特征 | 处理方式 |
|---|---|---|
| `plugin` | 有 `plugin.json`（`.claude-plugin` / `.codebuddy-plugin` / 根目录） | 按清单声明收集 Skills / Commands / Agents / MCP / Hooks |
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
| Claude Code | `~/.claude/skills/` | |
| 通用 | `~/.agents/skills/` | |
| Codex | `~/.codex/skills/` | |
| Qoder | `~/.qoder/skills/` | |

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

「跨生态导入」这个概念本身并不独特——`universal-plugin-hub` 在 Claude/Codex 一侧做得更完整。本项目的差异在四处：

1. **WorkBuddy/CodeBuddy 的 `.codebuddy-plugin` 市场格式**（上述项目都只认 Claude/Codex）；
2. **自动拉取 `download.codebuddy.cn` / `static.workbuddy.cn` 的 zip CDN 市场**，零依赖解析；
3. **编译时快照产出独立可分发 Bundle**，可版本化、审计、回滚；
4. **运行时探测本机 WorkBuddy 内置市场**，不硬编码安装路径。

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
