/**
 * Wiring tests: mount the plugin against a fake Cordis context, drive the tool,
 * and cover the absent-service and failing-service paths.
 *
 * Run: node --test tests/plugin.test.mjs
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply } from '../index.js'
import {
  clampInteger, executeSearch, normalizeArgs, registerTool,
} from '../tool.js'
import {
  getService, probeRegistry, projectRecord, readSnapshot, readTitles,
} from '../registry.js'
import { DEFAULT_LIMIT, MAX_LIMIT } from '../search.js'

/** One fake registry matching `WorkspaceRegistry`'s observable shape. */
function fakeRegistry(records, archived) {
  return { list: () => records, archivedSessionIds: archived }
}

/** One registry-shaped record. */
function record(overrides = {}) {
  return {
    id: 'w-1',
    title: 'dsh-plugin',
    path: 'D:\\work\\example-project',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    status: 'ok',
    sessionIds: [],
    ...overrides,
  }
}

/** Build a fake context around a service table. */
function fakeContext(services) {
  const registered = []
  const injections = []
  const sections = []
  const tools = {
    register: definition => {
      registered.push(definition)
      return () => {}
    },
  }
  const ctx = {
    get: name => (name === 'tools' ? tools : services[name]),
    tools,
    inject(deps, callback) {
      injections.push(deps)
      callback({ ...ctx, systemPrompt: { section: section => sections.push(section) } })
      return () => {}
    },
  }
  return { ctx, registered, injections, sections }
}

test('apply registers exactly one tool and the prompt section', () => {
  const { ctx, registered, injections, sections } = fakeContext({
    workspaceRegistry: fakeRegistry([record()], []),
    sessionQuery: { readTitleSnapshots: async () => [] },
  })
  apply(ctx, {})
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'workspace_search')
  assert.ok(injections.some(deps => deps.includes('systemPrompt')))
  assert.equal(sections.length, 1)
  assert.match(sections[0].text, /workspace_search/)
  assert.equal(typeof sections[0].order, 'number')
})

test('apply with no tools service does not throw', () => {
  const ctx = { get: () => undefined, inject: () => () => {} }
  assert.doesNotThrow(() => apply(ctx, {}))
})

test('apply survives a context without inject', () => {
  const { ctx } = fakeContext({ workspaceRegistry: fakeRegistry([], []) })
  delete ctx.inject
  assert.doesNotThrow(() => apply(ctx, {}))
})

test('the registered definition declares the documented parameters', () => {
  const { ctx, registered } = fakeContext({})
  apply(ctx, {})
  const tool = registered[0]
  assert.equal(tool.parameters.type, 'object')
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(), [
    'includeSessionTitles', 'limit', 'match', 'query', 'titlesPerWorkspace',
  ])
  assert.deepEqual(tool.parameters.required, [])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.equal(tool.isConcurrencySafe(), true)
  assert.equal(typeof tool.output.render, 'function')
})

test('an empty query lists every workspace', async () => {
  const registry = fakeRegistry([
    record({ id: 'a', title: 'alpha', updatedAt: '2026-01-01T00:00:00.000Z' }),
    record({ id: 'b', title: 'beta', updatedAt: '2026-02-01T00:00:00.000Z' }),
  ], [])
  const result = await executeSearch({ get: name => ({ workspaceRegistry: registry })[name] }, normalizeArgs({}))
  assert.equal(result.ok, true)
  assert.equal(result.total, 2)
  assert.equal(result.returned, 2)
  assert.equal(result.hasMore, false)
  assert.deepEqual(result.workspaces.map(row => row.id), ['b', 'a'])
})

test('a query narrows results and the rendered text stays compact', async () => {
  const registry = fakeRegistry([
    record({ id: 'a', title: 'ACM 协会文件', path: 'D:\\算法竞赛\\ACM协会文件', sessionIds: ['s1'] }),
    record({ id: 'b', title: 'unrelated', path: 'C:\\other' }),
  ], [])
  const { ctx, registered } = fakeContext({
    workspaceRegistry: registry,
    sessionQuery: { readTitleSnapshots: async ids => ids.map(sessionId => ({
      sessionId, status: 'fulfilled', value: { title: { title: `标题 ${sessionId}` } },
    })) },
  })
  apply(ctx, {})
  const tool = registered[0]
  const value = await tool.execute({ query: 'acm 文件' }, {})
  assert.equal(value.ok, true)
  assert.equal(value.total, 1)
  assert.equal(value.workspaces[0].id, 'a')
  assert.equal(value.workspaces[0].sessionCount, 1)
  assert.deepEqual(value.workspaces[0].sessions, [{ sessionId: 's1', title: '标题 s1' }])

  const text = tool.output.render({ query: 'acm 文件' }, value)
  assert.equal(text.length, 1)
  assert.equal(text[0].type, 'text')
  assert.match(text[0].text, /ACM 协会文件/)
  assert.match(text[0].text, /· 标题 s1 \[s1\]/)
})

test('archived sessions are counted but never sampled', async () => {
  const registry = fakeRegistry([
    record({ id: 'a', title: 'acm', sessionIds: ['s1', 's2', 's3'] }),
  ], ['s2', 's3'])
  const result = await executeSearch({ get: name => ({ workspaceRegistry: registry })[name] }, normalizeArgs({}))
  assert.equal(result.workspaces[0].sessionCount, 1)
  assert.equal(result.workspaces[0].archivedCount, 2)
  assert.deepEqual(result.workspaces[0].sessions, [{ sessionId: 's1', title: '' }])
})

test('titlesPerWorkspace bounds the sample and 0 skips titles', async () => {
  const calls = []
  const services = {
    workspaceRegistry: fakeRegistry([record({ sessionIds: ['s1', 's2', 's3', 's4'] })], []),
    sessionQuery: {
      readTitleSnapshots: async ids => {
        calls.push(ids)
        return ids.map(sessionId => ({ sessionId, status: 'fulfilled', value: { title: { title: sessionId } } }))
      },
    },
  }
  const capped = await executeSearch({ get: name => services[name] }, normalizeArgs({ titlesPerWorkspace: 2 }))
  assert.deepEqual(calls.at(-1), ['s1', 's2'])
  assert.equal(capped.workspaces[0].sessions.length, 2)

  const skipped = await executeSearch({ get: name => services[name] }, normalizeArgs({ includeSessionTitles: false }))
  assert.equal(skipped.workspaces[0].sessions.length, 0)
  assert.match(skipped.message, /session titles were skipped/)
})

test('a missing registry yields an explanatory failure, not a throw', async () => {
  const result = await executeSearch({ get: () => undefined }, normalizeArgs({}))
  assert.equal(result.ok, false)
  assert.equal(result.registryAvailable, false)
  assert.match(result.message, /mounts no workspace registry/)
  assert.deepEqual(result.workspaces, [])
})

test('a registry whose list() throws yields a failure result', async () => {
  const registry = { list: () => { throw new Error('storage offline') }, archivedSessionIds: [] }
  const result = await executeSearch({ get: () => registry }, normalizeArgs({}))
  assert.equal(result.ok, false)
  assert.equal(result.registryAvailable, true)
  assert.match(result.message, /storage offline/)
})

test('a non-array list() is reported as a failure', async () => {
  const registry = { list: () => ({ not: 'an array' }), archivedSessionIds: [] }
  const result = await executeSearch({ get: () => registry }, normalizeArgs({}))
  assert.equal(result.ok, false)
  assert.match(result.message, /did not return an array/)
})

test('a throwing title service still reports the workspaces', async () => {
  const services = {
    workspaceRegistry: fakeRegistry([record({ sessionIds: ['s1'] })], []),
    sessionQuery: { readTitleSnapshots: async () => { throw new Error('search disabled') } },
  }
  const result = await executeSearch({ get: name => services[name] }, normalizeArgs({}))
  assert.equal(result.ok, true)
  assert.deepEqual(result.workspaces[0].sessions, [{ sessionId: 's1', title: '' }])
})

test('a rejected per-session title outcome is skipped, not fatal', async () => {
  const services = {
    workspaceRegistry: fakeRegistry([record({ sessionIds: ['s1', 's2'] })], []),
    sessionQuery: {
      readTitleSnapshots: async ids => ids.map((sessionId, index) => (index === 0
        ? { sessionId, status: 'rejected', reason: new Error('gone') }
        : { sessionId, status: 'fulfilled', value: { title: { title: 'ok' } } })),
    },
  }
  const result = await executeSearch({ get: name => services[name] }, normalizeArgs({}))
  assert.deepEqual(result.workspaces[0].sessions, [
    { sessionId: 's1', title: '' },
    { sessionId: 's2', title: 'ok' },
  ])
})

test('limit clamps to the declared range instead of rejecting', async () => {
  const records = Array.from({ length: 60 }, (_, index) => record({ id: `w-${String(index)}`, title: `t${String(index)}` }))
  const registry = fakeRegistry(records, [])
  const low = await executeSearch({ get: () => registry }, normalizeArgs({ limit: 0 }))
  assert.equal(low.returned, 1, 'a below-range limit clamps to 1')

  const high = await executeSearch({ get: () => registry }, normalizeArgs({ limit: 9999 }))
  assert.equal(high.returned, MAX_LIMIT)
  assert.equal(high.hasMore, true)

  const defaulted = await executeSearch({ get: () => registry }, normalizeArgs({}))
  assert.equal(defaulted.returned, DEFAULT_LIMIT)
  assert.equal(defaulted.hasMore, true)
})

test('an over-long query is cut rather than rejected', async () => {
  const result = await executeSearch({ get: () => fakeRegistry([], []) }, normalizeArgs({ query: 'x'.repeat(2000) }))
  assert.equal(result.query.length, 500)
})

test('a malformed record is skipped and the rest still list', async () => {
  const registry = fakeRegistry([{ no: 'id' }, record({ id: 'good' })], [])
  const result = await executeSearch({ get: () => registry }, normalizeArgs({}))
  assert.equal(result.ok, true)
  assert.equal(result.total, 1)
  assert.equal(result.workspaces[0].id, 'good')
})

test('normalizeArgs defaults and clamps every field', () => {
  assert.deepEqual(normalizeArgs(undefined), {
    query: '', match: 'any', limit: DEFAULT_LIMIT, titlesPerWorkspace: 3, includeSessionTitles: true,
  })
  assert.equal(normalizeArgs({ match: 'nonsense' }).match, 'any')
  assert.equal(normalizeArgs({ match: 'path' }).match, 'path')
  assert.equal(normalizeArgs({ query: 42 }).query, '')
  assert.equal(normalizeArgs({ includeSessionTitles: false }).includeSessionTitles, false)
  assert.equal(normalizeArgs({ includeSessionTitles: 'no' }).includeSessionTitles, true)
})

test('clampInteger handles absent, fractional, and out-of-range values', () => {
  assert.equal(clampInteger(undefined, 7, 1, 9), 7)
  assert.equal(clampInteger('3', 7, 1, 9), 7)
  assert.equal(clampInteger(3.9, 7, 1, 9), 3)
  assert.equal(clampInteger(0, 7, 1, 9), 1)
  assert.equal(clampInteger(99, 7, 1, 9), 9)
  assert.equal(clampInteger(Number.POSITIVE_INFINITY, 7, 1, 9), 7)
})

test('registerTool reports whether the tools service was usable', () => {
  const registered = []
  const ctx = { get: name => (name === 'tools' ? { register: definition => registered.push(definition) } : undefined) }
  assert.equal(registerTool(ctx), true)
  assert.equal(registered.length, 1)
  assert.equal(registerTool({ get: () => undefined }), false)
  assert.equal(registerTool({ get: () => ({}) }), false)
})

test('getService never throws on a hostile context', () => {
  assert.equal(getService(undefined, 'x'), undefined)
  assert.equal(getService({}, 'x'), undefined)
  assert.equal(getService({ get: () => { throw new Error('boom') } }, 'x'), undefined)
  assert.equal(getService({ get: () => 5 }, 'x'), 5)
})

test('probeRegistry distinguishes each unavailable shape', () => {
  assert.equal(probeRegistry(undefined).available, false)
  assert.match(probeRegistry(undefined).reason, /mounts no workspace registry/)
  assert.equal(probeRegistry(5).available, false)
  assert.equal(probeRegistry({}).available, false)
  assert.match(probeRegistry({}).reason, /no list\(\) method/)
  assert.equal(probeRegistry({ list: () => [] }).available, true)
})

test('projectRecord normalizes an unknown record', () => {
  const projected = projectRecord({ id: 'w', title: 7, path: 'C:\\x', sessionIds: ['a', 2, 'b'], status: 'ok' })
  assert.deepEqual(projected, {
    id: 'w', title: '', path: 'C:\\x', createdAt: '', updatedAt: '', status: 'ok', sessionIds: ['a', 'b'],
  })
  assert.equal(projectRecord(null), undefined)
  assert.equal(projectRecord({ title: 'no id' }), undefined)
})

test('readSnapshot keeps the archive set and drops unusable records', () => {
  const snapshot = readSnapshot(fakeRegistry([record(), {}, record({ id: 'b' })], ['s9']))
  assert.equal(snapshot.entries.length, 2)
  assert.deepEqual(snapshot.archivedSessionIds, ['s9'])
})

test('readTitles tolerates every absence shape', async () => {
  assert.equal((await readTitles(undefined, ['s1'])).size, 0)
  assert.equal((await readTitles({}, ['s1'])).size, 0)
  assert.equal((await readTitles({ readTitleSnapshots: async () => 'nope' }, ['s1'])).size, 0)
  assert.equal((await readTitles({ readTitleSnapshots: async () => [{ sessionId: 's1', status: 'fulfilled', value: {} }] }, ['s1'])).size, 0)
  const empty = await readTitles({ readTitleSnapshots: async () => { throw new Error('x') } }, [])
  assert.equal(empty.size, 0)
})

test('the render of a failure is a single readable block', async () => {
  const { ctx, registered } = fakeContext({})
  apply(ctx, {})
  const value = await registered[0].execute({ query: 'acm' }, {})
  const text = registered[0].output.render({ query: 'acm' }, value)
  assert.match(text[0].text, /workspace_search failed:/)
})
