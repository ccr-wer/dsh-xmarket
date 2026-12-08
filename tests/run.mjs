// Cross-platform test entry: shell globs (tests/*.test.mjs) are not expanded by
// PowerShell on Windows, so enumerate test files with Node instead. Importing
// them registers their node:test cases with the runner that launched this file.
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const files = (await readdir(here))
  .filter(name => name.endsWith('.test.mjs'))
  .sort()

for (const file of files) {
  await import(pathToFileURL(join(here, file)).href)
}
