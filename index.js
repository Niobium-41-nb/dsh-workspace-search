/**
 * dsh-workspace-search — host plugin.
 *
 * Registers one read-only Agent tool that searches the user's Harness
 * workspaces by title or directory path. Everything is optional-injected: the
 * bundle stays inert in a profile without a tool registry, and the tool itself
 * reports the missing workspace registry instead of failing the plugin tree.
 *
 * There is deliberately no browser half and no runtime dependency on any
 * `@deepseek-ai/*` package: a profile-installed plugin resolves its own imports,
 * so this half imports only its sibling modules.
 * @module dsh-workspace-search
 */

import { registerTool } from './tool.js'

/** Stable Cordis plugin name. */
export const name = 'dsh-workspace-search'

/** Only the tool registry is required; the services the tool reads are optional. */
export const inject = ['tools']

/** Prompt text that tells the model when this tool is the right one. */
export const USAGE_TEXT = [
  '## Workspace search',
  '',
  'When the user refers to a project folder by an approximate name ("the ACM folder", "that ssh plugin repo") and you '
  + 'need its exact path or id, call `workspace_search` before guessing a path or listing a directory tree. '
  + 'It matches workspace titles and canonical directory paths, reports live and archived session counts, and '
  + 'samples recent session titles. Omit `query` to list every registered workspace.',
].join('\n')

/** Section name for the prompt contribution. */
const USAGE_SECTION = 'dsh-workspace-search:usage'

/** Order just after the harness's own tool guidance. */
const USAGE_SECTION_ORDER = 10_070

/**
 * Structural view of the optional system-prompt service.
 * @typedef {object} SystemPromptLike
 * @property {(section: {name: string, order: number, text: string}) => (() => void)} section
 */

/**
 * Mount the tool and, when the service exists, the prompt section.
 * @param {object} ctx - Cordis context.
 * @param {object} [config] - bundle configuration; reserved for future options.
 */
export function apply(ctx, config) {
  void config
  if (ctx === null || typeof ctx !== 'object') return

  registerTool(ctx)

  if (typeof ctx.inject !== 'function') return
  ctx.inject(['systemPrompt'], (scope) => {
    const systemPrompt = scope === null || typeof scope !== 'object' ? undefined : scope.systemPrompt
    if (systemPrompt === undefined || typeof systemPrompt.section !== 'function') return
    systemPrompt.section({ name: USAGE_SECTION, order: USAGE_SECTION_ORDER, text: USAGE_TEXT })
  })
}
