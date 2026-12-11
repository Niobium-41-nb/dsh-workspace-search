/**
 * The one model-facing tool: `workspace_search`.
 *
 * Registered as a plain definition with an explicit JSON Schema. Raw
 * definitions are not argument-validated by the registry, so every model
 * argument is normalized and clamped here instead of throwing.
 * @module dsh-workspace-search/tool
 */

import {
  DEFAULT_LIMIT, DEFAULT_TITLES_PER_WORKSPACE, MAX_LIMIT, MAX_QUERY_CHARS,
  MAX_TITLES_PER_WORKSPACE, pageMatches, rankWorkspaces, renderResult,
} from './search.js'
import { getService, probeRegistry, readSnapshot, readTitles } from './registry.js'

/**
 * Coerce one number-like model argument to a bounded integer.
 * @param {unknown} value - raw argument.
 * @param {number} fallback - used when the argument is absent or not finite.
 * @param {number} min - inclusive lower bound.
 * @param {number} max - inclusive upper bound.
 * @returns {number} the clamped integer.
 */
export function clampInteger(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const floored = Math.floor(value)
  if (floored < min) return min
  if (floored > max) return max
  return floored
}

/**
 * Normalize model arguments into the shape the search core expects.
 * @param {unknown} raw - raw model arguments.
 * @returns {object} normalized arguments.
 */
export function normalizeArgs(raw) {
  const args = raw === null || typeof raw !== 'object' ? {} : raw
  const rawQuery = typeof args.query === 'string' ? args.query : ''
  const query = rawQuery.length > MAX_QUERY_CHARS ? rawQuery.slice(0, MAX_QUERY_CHARS) : rawQuery
  const match = args.match === 'title' || args.match === 'path' ? args.match : 'any'
  return {
    query,
    match,
    limit: clampInteger(args.limit, DEFAULT_LIMIT, 1, MAX_LIMIT),
    titlesPerWorkspace: clampInteger(args.titlesPerWorkspace, DEFAULT_TITLES_PER_WORKSPACE, 0, MAX_TITLES_PER_WORKSPACE),
    includeSessionTitles: args.includeSessionTitles !== false,
  }
}

/**
 * Build one failed result with the canonical shape.
 * @param {object} args - normalized arguments.
 * @param {string} message - what went wrong.
 * @param {boolean} registryAvailable - whether the registry itself was present.
 * @returns {object} canonical result.
 */
function failed(args, message, registryAvailable) {
  return {
    ok: false,
    query: args.query,
    match: args.match,
    registryAvailable,
    total: 0,
    returned: 0,
    hasMore: false,
    workspaces: [],
    message,
  }
}

/**
 * Run one search against the live services.
 *
 * Services are read per call, so the tool follows a registry that appears,
 * reloads, or is replaced within one Host lifetime (`applied` HMR and profile
 * changes) without needing a re-registration.
 * @param {object} ctx - plugin context holding the optional services.
 * @param {object} args - normalized arguments from {@link normalizeArgs}.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<object>} canonical result.
 */
export async function executeSearch(ctx, args, signal) {
  const probe = probeRegistry(getService(ctx, 'workspaceRegistry'))
  if (!probe.available) {
    return failed(
      args,
      `workspace_search is unavailable: ${probe.reason}. It needs a profile that mounts the workspace registry `
        + '(Web or Desktop), and stays available but empty in a headless composition.',
      false,
    )
  }

  let snapshot
  try {
    snapshot = readSnapshot(probe.registry)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return failed(args, `workspace_search could not list the workspace registry: ${reason}`, true)
  }

  const ranked = rankWorkspaces(snapshot.entries, {
    query: args.query,
    match: args.match,
    archivedSessionIds: snapshot.archivedSessionIds,
  })
  const page = pageMatches(ranked, args.limit)

  const limitTitles = args.titlesPerWorkspace
  const withTitles = args.includeSessionTitles && limitTitles > 0 && page.matches.length > 0
  const titles = new Map()
  if (withTitles) {
    const wanted = []
    for (const workspace of page.matches) {
      for (const sessionId of workspace.sessions.slice(0, limitTitles)) wanted.push(sessionId)
    }
    const folded = await readTitles(getService(ctx, 'sessionQuery'), wanted, signal)
    for (const [sessionId, title] of folded) titles.set(sessionId, title)
  }

  const workspaces = page.matches.map(workspace => ({
    id: workspace.id,
    title: workspace.title,
    path: workspace.path,
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    directory: workspace.directory,
    sessionCount: workspace.sessionCount,
    archivedCount: workspace.archivedCount,
    sessions: withTitles
      ? workspace.sessions.slice(0, limitTitles).map(sessionId => ({ sessionId, title: titles.get(sessionId) ?? '' }))
      : [],
  }))

  return {
    ok: true,
    query: args.query,
    match: args.match,
    registryAvailable: true,
    total: page.total,
    returned: workspaces.length,
    hasMore: page.hasMore,
    workspaces,
    message: describeCoverage(page, withTitles),
  }
}

/**
 * Closing sentence that states coverage honestly.
 * @param {object} page - capped ranking output.
 * @param {boolean} withTitles - whether session titles were folded.
 * @returns {string} one sentence.
 */
function describeCoverage(page, withTitles) {
  const scanned = `scanned ${String(page.scanned)} workspace${page.scanned === 1 ? '' : 's'}`
  if (page.total === 0) return `${scanned}; no title or directory path matched.`
  if (!withTitles) return `${scanned}; session titles were skipped for this call.`
  return `${scanned}; the listed sessions are the most recent unarchived ones, not a full session search.`
}

/** Inverse of `renderResult` for callers that want the structured value as text. */
export const TOOL_OUTPUT_RENDER = renderResult

/**
 * The raw tool definition registered on `ctx.tools`.
 * @param {object} ctx - plugin context.
 * @returns {object} a definition accepted by `ctx.tools.register`.
 */
export function buildTool(ctx) {
  return {
    name: 'workspace_search',
    description:
      'Find one of the user\'s workspaces (the project folders registered in DeepSeek Harness) by title or directory '
      + 'path. Each match reports its id, canonical path, live and archived session counts, and a few recent session '
      + 'titles, so a folder can be identified without opening every session. Read-only: it never creates, renames, '
      + 'deletes, or archives a workspace. Omit `query` to list workspaces in rank order.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Title or path text, case-insensitive; every space-separated token must occur somewhere in the title or '
            + `path. Omit or leave empty to list workspaces. Longer than ${String(MAX_QUERY_CHARS)} characters is `
            + 'cut, not rejected.',
        },
        match: {
          type: 'string',
          enum: ['any', 'title', 'path'],
          description: 'Which field may match. Defaults to `any`.',
        },
        limit: {
          type: 'integer',
          description: `Maximum results returned, 1-${String(MAX_LIMIT)}. Defaults to ${String(DEFAULT_LIMIT)}; `
            + 'larger values are clamped.',
        },
        titlesPerWorkspace: {
          type: 'integer',
          description: 'Recent session titles sampled per workspace, 0-'
            + `${String(MAX_TITLES_PER_WORKSPACE)}. Defaults to ${String(DEFAULT_TITLES_PER_WORKSPACE)}.`,
        },
        includeSessionTitles: {
          type: 'boolean',
          description: 'Set false to skip the session-title read entirely. Defaults to true.',
        },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          query: { type: 'string' },
          match: { type: 'string' },
          registryAvailable: { type: 'boolean' },
          total: { type: 'integer' },
          returned: { type: 'integer' },
          hasMore: { type: 'boolean' },
          workspaces: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                path: { type: 'string' },
                createdAt: { type: 'string' },
                updatedAt: { type: 'string' },
                directory: { type: 'string' },
                sessionCount: { type: 'integer' },
                archivedCount: { type: 'integer' },
                sessions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      sessionId: { type: 'string' },
                      title: { type: 'string' },
                    },
                    required: ['sessionId', 'title'],
                    additionalProperties: false,
                  },
                },
              },
              required: ['id', 'title', 'path', 'createdAt', 'updatedAt', 'directory', 'sessionCount', 'archivedCount', 'sessions'],
              additionalProperties: false,
            },
          },
          message: { type: 'string' },
        },
        required: ['ok', 'query', 'match', 'registryAvailable', 'total', 'returned', 'hasMore', 'workspaces', 'message'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: renderResult(value) }],
    },
    isConcurrencySafe: () => true,
    execute: async (raw, exec) => executeSearch(ctx, normalizeArgs(raw), exec?.signal),
  }
}

/**
 * Register the tool when the profile provides `tools`.
 * @param {object} ctx - plugin context.
 * @returns {boolean} whether it registered.
 */
export function registerTool(ctx) {
  const tools = getService(ctx, 'tools')
  if (tools === null || typeof tools !== 'object' || typeof tools.register !== 'function') return false
  tools.register(buildTool(ctx))
  return true
}
