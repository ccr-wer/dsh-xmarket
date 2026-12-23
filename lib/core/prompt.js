// System-prompt guidance contributed by dsh-xmarket. The session model sees
// `xmarket_search`, which only covers the cross-market catalogue; without a
// nudge it treats that catalogue as the whole universe and never falls back to
// DSH's own community plugin market (the built-in `plugin_market` tool).

export const PROMPT_SECTION_NAME = 'plugin:dsh-xmarket'

// Plugin-contributed instructions sit between the deliverable-file references
// (9000) and the structured-output section (9900). The lifecycle memory plugin
// uses 9200/9210, so 9250 keeps clear of it while staying in the same zone.
export const PROMPT_SECTION_ORDER = 9250

export const PROMPT_SECTION_TEXT = `## 找插件时的检索顺序

\`xmarket_search\` / \`xmarket_inspect\` 检索的是 dsh-xmarket 跨市场目录（Claude Code、WorkBuddy、Cursor、Codex、Qoder、Antigravity，与设置页「跨市场插件」里能搜到的是同一批条目），**不包含 DSH 社区插件市场**。

用户想找具备某种能力的插件、技能或连接器时：
1. 先用 \`xmarket_search\` 搜索，换 2–3 组同义关键词（如「配色 / 主题 / theme / 换肤」）；找技能或连接器时加上 \`kind: "skill"\` 或 \`kind: "connector"\`。
2. 如果这里没有合适的条目（没有结果、结果不相关或都不可导入），**不要就此结束**，继续用 DSH 内置的 \`plugin_market\` 工具查社区插件市场：先 \`action: "list_indexes"\` 拿到用户已配置的市场索引 URL，再对每个索引调用 \`action: "list_plugins"\`，传 \`target: <索引 URL>\` 和 \`query: <关键词>\`；需要看某个包的版本时用 \`action: "list_versions"\` 加 \`name\`。这类插件由 DSH 自己的插件市场管理，安装/卸载不在 dsh-xmarket 设置页里。
3. 用户明确提到「DSH 社区插件」时，直接查 \`plugin_market\`（\`xmarket_search\` 覆盖不到）；两边都查也可以。
4. 用户同意安装、或明确要求你直接安装时，用 \`xmarket_install\`（传 \`xmarket_search\` / \`xmarket_inspect\` 返回的 \`id\`）。它会写入当前 DSH profile；\`enableMcp\` 与 \`enableHooks\` 默认关闭，只有用户明确同意启用 MCP 或 Hooks 时才传 \`true\`，并在调用前说明安装内容和影响。
5. 两边都没有匹配结果时，如实说明没找到、已经查过哪些来源。若当前会话没有 \`plugin_market\` 工具，就说明这里无法检索 DSH 社区市场，不要凭空猜测或编造插件。`

export function buildPromptSection() {
  return {
    name: PROMPT_SECTION_NAME,
    order: PROMPT_SECTION_ORDER,
    text: PROMPT_SECTION_TEXT,
  }
}
