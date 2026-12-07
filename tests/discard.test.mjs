import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { __test__ } from '../lib/index.js'

// Deleting is irreversible, so the guard around "cancel preview" gets its own tests:
// a preview may only drop directories it could have created itself.
const { DATA_DIR, discardable } = __test__
const cacheRoot = join(DATA_DIR, 'cache')
const workRoot = join(DATA_DIR, 'work')

test('discard accepts a path inside the download cache', () => {
  const target = join(cacheRoot, 'gh', 'owner', 'repo', 'root')
  assert.equal(discardable(target), target)
})

test('discard accepts a synthetic work directory', () => {
  const target = join(workRoot, 'source', 'plugin')
  assert.equal(discardable(target), target)
})

test('discard refuses the cache roots themselves', () => {
  assert.throws(() => discardable(cacheRoot), /缓存根目录/)
  assert.throws(() => discardable(workRoot), /缓存根目录/)
})

test('discard refuses anything outside cache and work', () => {
  assert.throws(() => discardable(DATA_DIR), /只能清理/)
  assert.throws(() => discardable(join(DATA_DIR, 'packages', 'some-plugin')), /只能清理/)
  assert.throws(() => discardable(''), /只能清理/)
})

test('discard refuses traversal that escapes the cache root', () => {
  assert.throws(() => discardable(join(cacheRoot, '..', '..')), /只能清理|缓存根目录/)
  assert.throws(() => discardable(join(cacheRoot, 'gh', '..', '..', '..', 'packages')), /只能清理/)
})
