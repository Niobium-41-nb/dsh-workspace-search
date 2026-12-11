/**
 * Smoke check against the real, installed harness layout: build a stand-in
 * context whose `workspaceRegistry` reads the actual `workspace.json` storage
 * document, then print what the tool would return.
 *
 * This proves the projection and ranking against real user data without
 * touching the profile or the running Host.
 *
 * Run: node tests/live-registry.mjs [query]
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const storagePath = join(homedir(), '.dsh', 'storages', 'workspace.json')
const document = JSON.parse(readFileSync(storagePath, 'utf8'))
const tables = document?.tables?.workspaces ?? {}
const archived = document?.global?.archivedSessionIds ?? []
const order = document?.global?.workspaceIds ?? Object.keys(tables)

/** Registry stand-in: same observable shape the Host service exposes. */
const workspaceRegistry = {
  list: () => order.filter(id => id in tables).map(id => ({ id, ...tables[id] })),
  archivedSessionIds: archived,
}

const registered = []
const tools = { register: definition => { registered.push(definition); return () => {} } }
const ctx = {
  get: name => {
    if (name === 'tools') return tools
    if (name === 'workspaceRegistry') return workspaceRegistry
    return undefined
  },
  tools,
  inject: () => () => {},
}

apply(ctx, {})
const tool = registered[0]
const query = process.argv[2] ?? ''
const value = await tool.execute({ query, limit: 5 }, {})
const rendered = tool.output.render({ query }, value)

process.stdout.write(`${String(value.total)} matches out of ${String(workspaceRegistry.list().length)} workspaces\n\n`)
process.stdout.write(`${rendered[0].text}\n`)
