/**
 * Host-service probing: read the workspace registry without assuming it exists,
 * and fold session titles through the optional session-query service.
 *
 * Every capability here is optional. A profile without `ctx.workspaceRegistry`
 * (a base or headless composition) leaves the tool registered but reporting a
 * clear "no registry" result instead of failing the plugin tree; a profile
 * without `ctx.sessionQuery` simply reports workspaces without session titles.
 * @module dsh-workspace-search/registry
 */

/**
 * Read a service by name from a Cordis context.
 *
 * `ctx.get(name)` returns `undefined` for an absent service and a disabled or
 * still-loading provider, so this never throws on an unsupported composition.
 * @param {object} ctx - plugin context.
 * @param {string} name - service name.
 * @returns {unknown} the service value, or `undefined`.
 */
export function getService(ctx, name) {
  if (ctx === null || typeof ctx !== 'object' || typeof ctx.get !== 'function') return undefined
  try {
    return ctx.get(name)
  } catch {
    return undefined
  }
}

function asString(value) {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item === 'string') out.push(item)
  }
  return out
}

/**
 * Project one unknown registry record, or `undefined` when it has no id.
 * @param {unknown} raw - one value returned by the registry `list()`.
 * @returns {object|undefined} `{ id, title, path, createdAt, updatedAt, status, sessionIds }`.
 */
export function projectRecord(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const id = asString(raw.id)
  if (id === '') return undefined
  return {
    id,
    title: asString(raw.title),
    path: asString(raw.path),
    createdAt: asString(raw.createdAt),
    updatedAt: asString(raw.updatedAt),
    // The registry caches this status when it observes the directory state; a
    // recomputed value would need I/O this module deliberately avoids.
    status: raw.status,
    sessionIds: asStringArray(raw.sessionIds),
  }
}

/**
 * Check that a value looks like the workspace registry.
 * @param {unknown} value - value read from `ctx.get('workspaceRegistry')`.
 * @returns {{available: boolean, registry?: object, reason?: string}} the probe result.
 */
export function probeRegistry(value) {
  if (value === undefined || value === null) {
    return {
      available: false,
      reason: 'this profile mounts no workspace registry (ctx.workspaceRegistry)',
    }
  }
  if (typeof value !== 'object') {
    return { available: false, reason: 'ctx.workspaceRegistry is not an object' }
  }
  if (typeof value.list !== 'function') {
    return { available: false, reason: 'ctx.workspaceRegistry exposes no list() method' }
  }
  return { available: true, registry: value }
}

/**
 * Read and project every workspace plus the registry-global archive set.
 *
 * A throwing or non-array `list()` is a hard failure the tool reports. One
 * malformed record is skipped rather than aborting the whole listing.
 * @param {object} registry - probed registry.
 * @returns {{entries: object[], archivedSessionIds: string[]}} the snapshot.
 * @throws {Error} when the registry cannot be read at all.
 */
export function readSnapshot(registry) {
  if (registry === null || typeof registry !== 'object' || typeof registry.list !== 'function') {
    throw new Error('workspace registry exposes no list() method')
  }
  const raw = registry.list()
  if (!Array.isArray(raw)) throw new Error('workspace registry list() did not return an array')
  const entries = []
  for (const item of raw) {
    const projected = projectRecord(item)
    if (projected !== undefined) entries.push(projected)
  }
  return { entries, archivedSessionIds: asStringArray(registry.archivedSessionIds) }
}

/**
 * Fold session titles for a bounded set of sessions.
 *
 * Titles are decoration: a missing, disabled, or throwing query service yields
 * an empty map and the caller still reports the workspaces.
 * @param {unknown} query - value read from `ctx.get('sessionQuery')`.
 * @param {readonly string[]} sessionIds - ids to fold, in caller order.
 * @param {AbortSignal} [signal] - cancellation forwarded to the service.
 * @returns {Promise<Map<string, string>>} session id to non-empty title.
 */
export async function readTitles(query, sessionIds, signal) {
  const titles = new Map()
  if (sessionIds.length === 0) return titles
  if (query === null || typeof query !== 'object') return titles
  if (typeof query.readTitleSnapshots !== 'function') return titles

  let results
  try {
    results = await query.readTitleSnapshots(sessionIds, signal)
  } catch {
    return titles
  }
  if (!Array.isArray(results)) return titles

  for (const item of results) {
    if (item === null || typeof item !== 'object') continue
    if (item.status !== 'fulfilled') continue
    const sessionId = asString(item.sessionId)
    if (sessionId === '') continue
    const snapshot = item.value === null || typeof item.value !== 'object' ? undefined : item.value.title
    const title = snapshot === null || typeof snapshot !== 'object' ? '' : asString(snapshot.title)
    if (title !== '') titles.set(sessionId, title)
  }
  return titles
}
