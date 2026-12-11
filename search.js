/**
 * Pure workspace matching and presentation helpers.
 *
 * No I/O, no imports, no Cordis types: everything here is deterministic so the
 * ranking rules can be unit-tested without a running Harness.
 *
 * A "workspace" is one durable record of the Harness workspace registry: a
 * stable id over a canonical directory path, a display title, creation/update
 * instants, and an ordered account of the sessions that belong to it.
 * @module dsh-workspace-search/search
 */

/** Longest query accepted; longer input is cut before matching rather than rejected. */
export const MAX_QUERY_CHARS = 500

/** Longest title or path inspected per workspace, in code units. */
export const MAX_HAYSTACK_CHARS = 4096

/** Default and hard result caps. */
export const DEFAULT_LIMIT = 10
export const MAX_LIMIT = 50

/** Default and hard caps on sampled session titles per workspace. */
export const DEFAULT_TITLES_PER_WORKSPACE = 3
export const MAX_TITLES_PER_WORKSPACE = 10

/** Longest rendered title or path before an ellipsis, in code units. */
export const RENDER_TEXT_CHARS = 200

/** Title tiers: exact, prefix, substring. */
const TITLE_EXACT = 1000
const TITLE_PREFIX = 800
const TITLE_SUBSTRING = 600

/** Path tiers stay below every title tier, so a title hit always outranks a path hit. */
const PATH_EXACT = 500
const PATH_PREFIX = 420
const PATH_SUBSTRING = 360

/** Floor for a multi-token match that has no whole-string hit. */
const TOKEN_ONLY_FLOOR = 120

/**
 * Lowercase and collapse internal whitespace so `"my  folder"` and
 * `"my folder"` behave the same.
 * @param {string} value - raw text.
 * @returns {string} the bounded, normalized text.
 */
export function normalizeText(value) {
  if (typeof value !== 'string') return ''
  const bounded = value.length > MAX_HAYSTACK_CHARS ? value.slice(0, MAX_HAYSTACK_CHARS) : value
  return bounded.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * Split a normalized query into its tokens.
 * @param {string} normalized - output of {@link normalizeText}.
 * @returns {string[]} tokens; empty when the query is blank.
 */
export function tokenize(normalized) {
  return normalized === '' ? [] : normalized.split(' ')
}

/**
 * Final path segment of a Windows or POSIX path.
 * @param {string} path - directory path.
 * @returns {string} the last non-empty segment, or the trimmed input when it has none.
 */
export function basenameOf(path) {
  if (typeof path !== 'string' || path === '') return ''
  const trimmed = path.length > 1 && /[\\/]$/.test(path) ? path.slice(0, -1) : path
  const parts = trimmed.split(/[\\/]/)
  const last = parts[parts.length - 1] ?? ''
  return last === '' ? trimmed : last
}

/**
 * Whether a workspace has disappeared from disk, judged from the record's
 * cached status when the registry offers one.
 * @param {object} record - one registry record, possibly with `status`.
 * @returns {'ok' | 'missing-dir' | 'unknown'} the cached directory state.
 */
export function directoryStatusOf(record) {
  const status = record?.status
  return status === 'ok' || status === 'missing-dir' ? status : 'unknown'
}

/**
 * Tier for one haystack against one needle.
 * @param {string} haystack - normalized text.
 * @param {string} needle - normalized query.
 * @param {number} exact - tier for an exact match.
 * @param {number} prefix - tier for a prefix match.
 * @param {number} substring - tier for a substring match.
 * @returns {number} the tier, or 0 when the needle does not occur.
 */
function tier(haystack, needle, exact, prefix, substring) {
  if (haystack === '' || needle === '') return 0
  if (haystack === needle) return exact
  if (haystack.startsWith(needle)) return prefix
  if (haystack.includes(needle)) return substring
  return 0
}

/**
 * Score one workspace against a normalized query.
 *
 * A whole-string hit in the title or path dominates. Otherwise every token must
 * occur somewhere for the workspace to match at all, which is what lets
 * `"acm 文件"` still find `ACM协会文件` and `"e dsh"` find `D:\work\example-project`.
 * @param {object} facts - `{ title, path, ... }` projection of one workspace.
 * @param {string} query - normalized query; empty matches everything.
 * @param {'any'|'title'|'path'} [match] - which field may match.
 * @returns {number} a positive score when it matches, otherwise 0.
 */
export function scoreWorkspace(facts, query, match = 'any') {
  const titleText = normalizeText(facts?.title)
  const pathText = normalizeText(facts?.path)
  const titleAllowed = match !== 'path'
  const pathAllowed = match !== 'title'

  if (query === '') return 1

  const titleHit = titleAllowed ? tier(titleText, query, TITLE_EXACT, TITLE_PREFIX, TITLE_SUBSTRING) : 0
  const leafText = basenameOf(pathText)
  const leafHit = pathAllowed ? tier(leafText, query, TITLE_PREFIX, TITLE_SUBSTRING, PATH_SUBSTRING) : 0
  const pathHit = pathAllowed ? tier(pathText, query, PATH_EXACT, PATH_PREFIX, PATH_SUBSTRING) : 0
  const whole = Math.max(titleHit, leafHit, pathHit)

  const tokens = tokenize(query)
  let matched = 0
  for (const token of tokens) {
    const inTitle = titleAllowed && titleText.includes(token)
    const inPath = pathAllowed && pathText.includes(token)
    if (inTitle || inPath) matched += 1
  }
  if (whole === 0 && matched !== tokens.length) return 0

  if (whole > 0) {
    // A query whose tokens all sit in the title is a more specific title hit.
    let titleTokens = 0
    for (const token of tokens) {
      if (titleAllowed && titleText.includes(token)) titleTokens += 1
    }
    return whole + 20 * titleTokens
  }
  return TOKEN_ONLY_FLOOR + 10 * matched
}

/**
 * Total order for results: score, then last registry update, then title, then id.
 * @param {object} left - first candidate.
 * @param {object} right - second candidate.
 * @returns {number} negative when `left` sorts first.
 */
export function compareRanked(left, right) {
  if (left.score !== right.score) return right.score - left.score
  const updated = String(right.updatedAt).localeCompare(String(left.updatedAt))
  if (updated !== 0) return updated
  const title = String(left.title).localeCompare(String(right.title))
  if (title !== 0) return title
  return String(left.id).localeCompare(String(right.id))
}

/**
 * Keep a workspace's live sessions, dropping the registry-global archived set.
 *
 * Archiving keeps a session's account slot so unarchiving restores its
 * position, so an archived id must be filtered out of both counts and samples.
 * @param {readonly string[]} sessionIds - the workspace account, newest first.
 * @param {ReadonlySet<string>} archived - registry-global archive set.
 * @returns {{live: string[], archivedCount: number}} the split.
 */
export function splitSessions(sessionIds, archived) {
  const live = []
  let archivedCount = 0
  for (const id of sessionIds) {
    if (archived.has(id)) archivedCount += 1
    else live.push(id)
  }
  return { live, archivedCount }
}

/**
 * Rank the whole registry against one query.
 * @param {readonly object[]} entries - workspace projections in registry order.
 * @param {object} [options] - `{ query, match, archivedSessionIds }`.
 * @returns {{matches: object[], total: number, scanned: number}} rank order with counts.
 */
export function rankWorkspaces(entries, options = {}) {
  const query = normalizeText(options.query ?? '')
  const match = options.match === 'title' || options.match === 'path' ? options.match : 'any'
  const archived = new Set(options.archivedSessionIds ?? [])
  const matches = []

  for (const entry of entries) {
    const score = scoreWorkspace(entry, query, match)
    if (score <= 0) continue
    const { live, archivedCount } = splitSessions(entry.sessionIds ?? [], archived)
    matches.push({
      id: entry.id,
      title: entry.title,
      path: entry.path,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      directory: directoryStatusOf(entry),
      sessionCount: live.length,
      archivedCount,
      sessions: live,
      score,
    })
  }

  matches.sort(compareRanked)
  return { matches, total: matches.length, scanned: entries.length }
}

/**
 * Apply the caller's result cap.
 * @param {object} ranked - output of {@link rankWorkspaces}.
 * @param {number} limit - maximum entries to keep.
 * @returns {{matches: object[], hasMore: boolean, total: number, scanned: number}} the bounded page.
 */
export function pageMatches(ranked, limit) {
  const bounded = Number.isSafeInteger(limit) && limit >= 0 ? limit : 0
  return {
    matches: ranked.matches.slice(0, bounded),
    hasMore: ranked.matches.length > bounded,
    total: ranked.total,
    scanned: ranked.scanned,
  }
}

/**
 * Shorten text without splitting a surrogate pair.
 * @param {string} value - source text.
 * @param {number} [maxChars] - positive bound.
 * @returns {{text: string, truncated: boolean}} the shortened text and whether it was cut.
 */
export function truncate(value, maxChars = RENDER_TEXT_CHARS) {
  if (typeof value !== 'string') return { text: '', truncated: false }
  const bounded = Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : 0
  if (value.length <= bounded) return { text: value, truncated: false }
  let end = bounded
  if (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  return { text: value.slice(0, end), truncated: true }
}

/**
 * Render one search result as compact text for the model.
 * @param {object} result - canonical tool result.
 * @returns {string} the model-facing block.
 */
export function renderResult(result) {
  if (result?.ok !== true) {
    return `workspace_search failed: ${String(result?.message ?? 'unknown failure')}`
  }
  const scope = result.query === '' ? 'all workspaces' : `"${result.query}"`
  const lines = []
  if (result.total === 0) {
    lines.push(`No workspace matches ${scope}.`)
  } else {
    const noun = result.total === 1 ? 'workspace' : 'workspaces'
    const cut = result.hasMore ? `; showing the top ${String(result.returned)}` : ''
    lines.push(`${String(result.total)} ${noun} match ${scope}${cut}.`)
  }

  for (const row of result.workspaces) {
    const title = truncate(row.title === '' ? '(untitled workspace)' : row.title)
    const path = truncate(row.path === '' ? '(no recorded path)' : row.path)
    const counts = [`${String(row.sessionCount)} session${row.sessionCount === 1 ? '' : 's'}`]
    if (row.archivedCount > 0) counts.push(`${String(row.archivedCount)} archived`)
    if (row.directory === 'missing-dir') counts.push('directory missing')
    lines.push(`- ${title.text}${title.truncated ? '…' : ''} — ${path.text}${path.truncated ? '…' : ''} (${counts.join(', ')})`)
    lines.push(`  id: ${row.id}`)
    for (const session of row.sessions) {
      if (session.title === '') {
        // No title service, or this session never got one: the id is the only
        // fact, so do not fabricate a placeholder title next to it.
        lines.push(`  · [${session.sessionId}]`)
        continue
      }
      const sample = truncate(session.title)
      lines.push(`  · ${sample.text}${sample.truncated ? '…' : ''} [${session.sessionId}]`)
    }
  }

  if (result.total > 0 && result.query === '') {
    lines.push('Pass `query` to narrow by title or directory path; use `match` to search only one field.')
  }
  lines.push(result.message)
  return lines.join('\n')
}
