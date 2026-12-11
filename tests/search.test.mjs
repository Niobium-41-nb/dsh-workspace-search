/**
 * Unit tests for the pure ranking and rendering core.
 *
 * Run: node --test tests/search.test.mjs
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  basenameOf, compareRanked, DEFAULT_LIMIT, DEFAULT_TITLES_PER_WORKSPACE, MAX_LIMIT, MAX_QUERY_CHARS,
  MAX_TITLES_PER_WORKSPACE, normalizeText, pageMatches, rankWorkspaces, renderResult, scoreWorkspace,
  splitSessions, tokenize, truncate,
} from '../search.js'

/** One registry-shaped workspace. */
function workspace(overrides = {}) {
  return {
    id: 'w-1',
    title: 'dsh-plugin',
    path: 'D:\\work\\example-project',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    status: 'ok',
    sessionIds: [],
    ...overrides,
  }
}

test('normalizeText lowercases, trims, and collapses whitespace', () => {
  assert.equal(normalizeText('  ACM  协会 '), 'acm 协会')
  assert.equal(normalizeText('E:\\Deep Seek'), 'e:\\deep seek')
  assert.equal(normalizeText(''), '')
  assert.equal(normalizeText(undefined), '')
})

test('normalizeText bounds very long input', () => {
  const huge = 'x'.repeat(10_000)
  assert.equal(normalizeText(huge).length, 4096)
})

test('tokenize splits only on spaces and keeps CJK tokens whole', () => {
  assert.deepEqual(tokenize(''), [])
  assert.deepEqual(tokenize('acm 文件'), ['acm', '文件'])
  assert.deepEqual(tokenize('算法竞赛'), ['算法竞赛'])
})

test('basenameOf handles both separators, trailing slashes, and roots', () => {
  assert.equal(basenameOf('D:\\work\\example-project'), 'example-project')
  assert.equal(basenameOf('/srv/app/'), 'app')
  assert.equal(basenameOf('D:/work/example-project/'), 'example-project')
  assert.equal(basenameOf(''), '')
})

test('an empty query matches every workspace with the same score', () => {
  assert.equal(scoreWorkspace(workspace(), ''), 1)
  assert.equal(scoreWorkspace(workspace({ title: 'other', path: 'C:\\x' }), ''), 1)
})

test('a title hit outranks a path hit', () => {
  const byTitle = scoreWorkspace(workspace({ title: 'acm', path: 'C:\\work' }), 'acm')
  const byPath = scoreWorkspace(workspace({ title: 'unrelated', path: 'C:\\acm' }), 'acm')
  assert.ok(byTitle > byPath, `${String(byTitle)} should exceed ${String(byPath)}`)
})

test('exact title beats prefix, which beats substring', () => {
  const exact = scoreWorkspace(workspace({ title: 'acm', path: '' }), 'acm')
  const prefix = scoreWorkspace(workspace({ title: 'acm files', path: '' }), 'acm')
  const substring = scoreWorkspace(workspace({ title: 'my acm files', path: '' }), 'acm')
  assert.ok(exact > prefix && prefix > substring, `${String(exact)} > ${String(prefix)} > ${String(substring)}`)
})

test('the folder name segment of a path is a strong hit', () => {
  const leaf = scoreWorkspace(workspace({ title: 'unrelated', path: 'D:\\work\\acm' }), 'acm')
  const deep = scoreWorkspace(workspace({ title: 'unrelated', path: 'D:\\work\\acm\\inner' }), 'acm')
  assert.ok(leaf > deep, `${String(leaf)} should exceed ${String(deep)}`)
})

test('every token must match somewhere for a multi-token query', () => {
  const both = scoreWorkspace(workspace({ title: 'ACM 协会文件', path: 'D:\\x' }), 'acm 文件')
  const onlyOne = scoreWorkspace(workspace({ title: 'ACM', path: 'D:\\x' }), 'acm 文件')
  assert.ok(both > 0)
  assert.equal(onlyOne, 0)
})

test('tokens may straddle the title and the path', () => {
  const mixed = scoreWorkspace(workspace({ title: 'dsh plugins', path: 'D:\\work\\example-project' }), 'plugins d:')
  assert.ok(mixed > 0)
})

test('match restricts which field may match', () => {
  const record = workspace({ title: 'hosted', path: 'E:\\acm' })
  assert.equal(scoreWorkspace(record, 'acm', 'title'), 0)
  assert.ok(scoreWorkspace(record, 'acm', 'path') > 0)
  assert.ok(scoreWorkspace(record, 'hosted', 'title') > 0)
})

test('a case-insensitive query finds a mixed-case title', () => {
  assert.ok(scoreWorkspace(workspace({ title: 'DeepSeek Harness' }), 'deepseek') > 0)
})

test('an unmatched query returns zero', () => {
  assert.equal(scoreWorkspace(workspace(), 'nonexistent-token'), 0)
})

test('compareRanked orders by score then recency then title then id', () => {
  const base = { id: 'a', title: 'a', updatedAt: '2026-01-01T00:00:00.000Z', score: 10 }
  const newer = { ...base, id: 'b', updatedAt: '2026-02-01T00:00:00.000Z' }
  assert.ok(compareRanked(newer, base) < 0, 'newer sorts first on equal score')
  const higher = { ...base, id: 'c', score: 20 }
  assert.ok(compareRanked(higher, base) < 0, 'higher score sorts first')
  const tieA = { ...base, id: 'a', title: 'a' }
  const tieB = { ...base, id: 'b', title: 'b' }
  assert.ok(compareRanked(tieA, tieB) < 0, 'id breaks a full tie deterministically')
})

test('splitSessions separates archived sessions from live ones', () => {
  const split = splitSessions(['s1', 's2', 's3'], new Set(['s2']))
  assert.deepEqual(split.live, ['s1', 's3'])
  assert.equal(split.archivedCount, 1)
})

test('rankWorkspaces counts archived sessions without listing them', () => {
  const entries = [
    workspace({ id: 'a', title: 'alpha', sessionIds: ['s1', 's2'] }),
    workspace({ id: 'b', title: 'beta', sessionIds: [] }),
  ]
  const ranked = rankWorkspaces(entries, { query: 'alpha', archivedSessionIds: ['s2'] })
  assert.equal(ranked.total, 1)
  assert.equal(ranked.scanned, 2)
  assert.equal(ranked.matches[0].sessionCount, 1)
  assert.equal(ranked.matches[0].archivedCount, 1)
  assert.deepEqual(ranked.matches[0].sessions, ['s1'])
})

test('rankWorkspaces lists everything for an empty query', () => {
  const entries = [workspace({ id: 'a', updatedAt: '2026-01-01T00:00:00.000Z' }), workspace({ id: 'b', updatedAt: '2026-02-01T00:00:00.000Z' })]
  const ranked = rankWorkspaces(entries)
  assert.equal(ranked.total, 2)
  assert.equal(ranked.matches[0].id, 'b', 'more recently updated workspace leads')
})

test('rankWorkspaces tolerates a record without sessionIds', () => {
  const ranked = rankWorkspaces([{ id: 'x', title: 'x', path: '', updatedAt: '', createdAt: '' }])
  assert.equal(ranked.matches[0].sessionCount, 0)
  assert.deepEqual(ranked.matches[0].sessions, [])
})

test('rankWorkspaces carries a missing-directory status through', () => {
  const ranked = rankWorkspaces([workspace({ status: 'missing-dir' })])
  assert.equal(ranked.matches[0].directory, 'missing-dir')
})

test('pageMatches reports truncation truthfully', () => {
  const entries = [1, 2, 3].map(index => workspace({ id: `w-${String(index)}`, title: `t${String(index)}` }))
  const ranked = rankWorkspaces(entries)
  const page = pageMatches(ranked, 2)
  assert.equal(page.matches.length, 2)
  assert.equal(page.hasMore, true)
  assert.equal(page.total, 3)

  const all = pageMatches(ranked, 10)
  assert.equal(all.matches.length, 3)
  assert.equal(all.hasMore, false)
})

test('pageMatches treats a non-integer limit as zero rather than throwing', () => {
  const ranked = rankWorkspaces([workspace()])
  for (const bad of [Number.NaN, -1, 1.5]) {
    const page = pageMatches(ranked, bad)
    assert.equal(page.matches.length, 0)
    assert.equal(page.hasMore, true)
  }
})

test('truncate never splits a surrogate pair', () => {
  const text = 'a😀b'
  const cut = truncate(text, 2)
  assert.equal(cut.truncated, true)
  assert.equal(cut.text, 'a', 'the high surrogate alone is dropped with the pair')
})

test('truncate leaves short text and non-strings alone', () => {
  assert.deepEqual(truncate('short', 10), { text: 'short', truncated: false })
  assert.deepEqual(truncate(undefined), { text: '', truncated: false })
})

test('renderResult reports failure text', () => {
  const text = renderResult({ ok: false, message: 'no registry' })
  assert.match(text, /workspace_search failed: no registry/)
})

test('renderResult summarizes matches with counts and session titles', () => {
  const text = renderResult({
    ok: true,
    query: 'acm',
    total: 1,
    returned: 1,
    hasMore: false,
    workspaces: [{
      id: 'w-1',
      title: 'ACM 协会文件',
      path: 'D:\\算法竞赛\\ACM协会文件',
      sessionCount: 2,
      archivedCount: 1,
      directory: 'missing-dir',
      sessions: [{ sessionId: 'session-1', title: '整理 2026 招新材料' }],
    }],
    message: 'scanned 3 workspaces.',
  })
  assert.match(text, /1 workspace match "acm"\./)
  assert.match(text, /ACM 协会文件/)
  assert.match(text, /D:\\算法竞赛\\ACM协会文件/)
  assert.match(text, /2 sessions, 1 archived, directory missing/)
  assert.match(text, /· 整理 2026 招新材料 \[session-1\]/)
  assert.match(text, /scanned 3 workspaces\./)
})

test('renderResult marks truncation and the empty case', () => {
  const long = 'x'.repeat(500)
  const text = renderResult({
    ok: true,
    query: '',
    total: 1,
    returned: 1,
    hasMore: false,
    workspaces: [{ id: 'w', title: long, path: long, sessionCount: 0, archivedCount: 0, directory: 'ok', sessions: [] }],
    message: 'scanned 1 workspace.',
  })
  assert.ok(text.includes('…'), 'long fields are ellipsized')
  assert.match(text, /Pass `query` to narrow/)

  const empty = renderResult({
    ok: true, query: 'zzz', total: 0, returned: 0, hasMore: false, workspaces: [], message: 'scanned 1 workspace.',
  })
  assert.match(empty, /No workspace matches "zzz"\./)
})

test('caps are the documented numbers', () => {
  assert.equal(DEFAULT_LIMIT, 10)
  assert.equal(MAX_LIMIT, 50)
  assert.equal(DEFAULT_TITLES_PER_WORKSPACE, 3)
  assert.equal(MAX_TITLES_PER_WORKSPACE, 10)
  assert.equal(MAX_QUERY_CHARS, 500)
})
