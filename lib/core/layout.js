import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { exists, parseFrontmatter, safeName, toPosix } from './util.js'

// A local directory can be one of several layouts. The converter historically
// assumed "plugin package" (manifest + skills/ subdir). WorkBuddy cloud skills
// land as a standalone directory with SKILL.md at the root, and plain skill
// folders follow the same shape. Detect the layout and normalize it into a
// synthetic manifest so the existing converter needs no format-specific branches.

const MANIFEST_PATHS = [
  '.claude-plugin/plugin.json',
  '.workbuddy-plugin/plugin.json',
  '.codebuddy-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  'plugin.json',
]

function localName(root, fallback) {
  const base = basename(root.replace(/[\\/]+$/, ''))
  return safeName(base || fallback || 'local-skill')
}

async function readSkillMeta(file, fallback) {
  try {
    const text = await readFile(file, 'utf8')
    const { data } = parseFrontmatter(text)
    return {
      name: String(data.name ?? fallback).trim() || fallback,
      description: String(data.description ?? '').slice(0, 400),
    }
  } catch {
    return { name: fallback, description: '' }
  }
}

export async function detectLayout(root) {
  let manifestRel = null
  for (const rel of MANIFEST_PATHS) {
    if (await exists(join(root, rel))) {
      manifestRel = rel
      break
    }
  }
  if (manifestRel !== null) {
    return { kind: 'plugin', manifestRel, synthetic: null }
  }

  const rootSkill = join(root, 'SKILL.md')
  if (await exists(rootSkill)) {
    const meta = await readSkillMeta(rootSkill, localName(root))
    return {
      kind: 'standalone-skill',
      manifestRel: null,
      synthetic: {
        name: meta.name,
        description: meta.description,
        skills: ['.'],
      },
    }
  }

  // Bare skills container: skills/<name>/SKILL.md, no plugin manifest.
  if (await exists(join(root, 'skills'))) {
    return { kind: 'skills-dir', manifestRel: null, synthetic: null }
  }

  return { kind: 'unknown', manifestRel: null, synthetic: null }
}

// Paths WorkBuddy writes into downloaded skill directories. They carry local
// absolute paths and CDN URLs; never ship them inside a generated bundle.
export const PRIVATE_META_FILES = new Set([
  '_skillhub_meta.json',
  '_user_meta.json',
  '__MACOSX',
])

export function isPrivateMeta(name) {
  return PRIVATE_META_FILES.has(name)
}

export async function layoutSummary(root) {
  const layout = await detectLayout(root)
  return { root: toPosix(root), kind: layout.kind, manifestRel: layout.manifestRel }
}
