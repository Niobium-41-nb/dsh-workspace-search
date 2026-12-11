# dsh-workspace-search

[![check](https://github.com/Niobium-41-nb/dsh-workspace-search/actions/workflows/check.yml/badge.svg)](https://github.com/Niobium-41-nb/dsh-workspace-search/actions/workflows/check.yml) [![license](https://img.shields.io/github/license/Niobium-41-nb/dsh-workspace-search)](https://github.com/Niobium-41-nb/dsh-workspace-search/blob/main/LICENSE)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that adds **one read-only Agent
tool**, `workspace_search`, for finding a workspace (a registered project folder) by title or directory path.

When the sidebar shows dozens of workspaces, "the ACM folder" or "that ssh plugin repo" is easy for a person to
say and hard for a model to turn into an exact directory. This tool answers that question from the workspace
registry itself: it matches titles and canonical paths, reports live and archived session counts, and samples
recent session titles so a folder can be identified without opening every session.

> 🇨🇳 中文说明见下文。

## What it does

| Capability | Detail |
|---|---|
| Title and path matching | Case-insensitive; `match: "title"` / `"path"` restricts the field |
| Multi-token queries | Every space-separated token must occur; tokens may straddle title and path |
| Ranking | Exact title > title prefix > title substring > folder-name hit > path hit; ties break by last update |
| Session counts | Live sessions and archived sessions are reported separately |
| Session titles | Up to 10 recent unarchived sessions per workspace, folded through `ctx.sessionQuery` when mounted |
| Empty query | Lists every workspace in rank order |

## What it never does

The tool is strictly read-only. It never creates, renames, deletes, or archives a workspace, never touches
files on disk, starts no process, opens no port, and makes no network request. It reads two Host services:

- `ctx.workspaceRegistry` — `list()` and `archivedSessionIds`, both synchronous reads of the in-memory registry.
- `ctx.sessionQuery` — only `readTitleSnapshots()`, and only when the profile mounts it. A missing or disabled
  query service just means session rows show their ids without titles.

## Requirements

- DeepSeek Harness `0.2.1-rc.5` or newer (verified on `0.2.2-rc.5`), Desktop or Web profile.
- A profile that mounts the workspace registry. Web and Desktop do; a bare `@deepseek-ai/dsh-base` composition
  does not, and there the tool stays registered but reports that it is unavailable instead of failing the tree.
- Node 22.19+ or 24+ (inherited from the Host). The plugin has **no dependencies at all** — not even
  `@deepseek-ai/*`, because a profile-installed plugin must resolve its own imports.

## Install

**From source** (this repository):

```bash
# In the plugin directory — there is nothing to build; the bundle is plain ESM.
"<HARNESS>/resources/runtime/cli/bin/dsh.cmd" plugin --profile web remove dsh-workspace-search
"<HARNESS>/resources/runtime/cli/bin/dsh.cmd" plugin --profile web add file:<PLUGINS>/dsh-workspace-search
```

Or add it from the Web GUI: **Plugins → Add plugin → local directory**. Installing or replacing a bundle needs
one Host restart before the new module generation loads; the tool then appears in the next session's tool list.

## Usage

Ask the Agent something that names a folder approximately:

> Where is the ACM folder? Did I put the reimbursement files in it?

The Agent should call:

```json
{ "query": "acm 文件" }
```

and receives one block like:

```
3 workspaces match "acm 文件".
- ACM 协会文件 — D:\workspace\ACM\协会文件 (1 session, 10 archived)
  id: fbedf394-97e9-4c45-aa8b-33445bc46bad
  · Reimbursement material for H1 2026 [session-ac32a249-...]
- 2026 H1 CCPC Invitational — D:\workspace\ACM\协会文件\reimbursement\2026H1 (1 session, 1 archived)
  ...
scanned 64 workspaces; the listed sessions are the most recent unarchived ones, not a full session search.
```

### Parameters

| Parameter | Type | Default | Meaning |
|---|---|---|---|
| `query` | string | `""` | Title or path text; every token must occur. Longer than 500 characters is cut. |
| `match` | `any` \| `title` \| `path` | `any` | Which field may match. |
| `limit` | integer | `10` | Results returned, clamped to 1–50. |
| `titlesPerWorkspace` | integer | `3` | Session titles sampled per workspace, clamped to 0–10. |
| `includeSessionTitles` | boolean | `true` | Set `false` to skip the title read entirely. |

Every out-of-range value is clamped rather than rejected, because a raw tool definition is not argument-validated
by the registry and a rejected call would waste a model round trip.

## Configuration

The bundle inserts one row and needs no configuration:

```yaml
- id: workspace-search
  name: 'dsh-workspace-search'
```

Turn it off per profile with **Plugins → Workspace search → Disable**, or by overriding the row's `disabled`.

## Behaviour when a service is absent

| Missing | Result |
|---|---|
| `ctx.workspaceRegistry` | `ok: false`, `registryAvailable: false`, message naming the missing service |
| `registry.list()` throws | `ok: false`, `registryAvailable: true`, message carrying the original reason |
| `ctx.sessionQuery` | Workspaces still list; session rows carry ids only |
| `ctx.systemPrompt` | Tool still registers; no prompt section |

## Design notes

- **Ranking is explicit and pure.** `search.js` has no imports; the ordering rules are unit-tested directly.
- **Services are read per call.** `ctx.get(name)` runs inside `execute`, so a registry that appears, reloads, or
  is replaced by HMR within one Host lifetime is followed without re-registering the tool.
- **Counts respect the archive set.** The registry keeps an archived session's account slot so unarchiving can
  restore its position, so `sessionCount` filters the registry-global `archivedSessionIds` and `archivedCount`
  reports the remainder.
- **Output is validated by the registry.** The declared `output.schema` uses only the supported JSON Schema
  subset (`type`/`properties`/`required`/`additionalProperties`/`items`/`enum`), and the canonical value always
  matches it.
- **Title folding is decoration.** A throwing, disabled, or partially failing query service never fails a call;
  per-session rejections are skipped.

## Known limitations

- **Not a content search.** The tool finds workspaces, not messages. For session content use the Harness
  session-search tools (`session_search`) where that bundle is enabled.
- **No fuzzy matching.** Matching is literal lowercased substring plus token coverage; there is no typo
  tolerance, pinyin, or edit distance.
- **Titles reflect the log.** A session with no title event shows its id only; titles are read from the newest
  unarchived sessions, not from every session in the workspace.
- **Registry order is not workspace order after sorting.** Results are ranked by match quality, so an empty
  query lists workspaces by last registry update rather than by the sidebar's manual order.
- **`directory` status depends on the registry.** It reports `missing-dir` only when the registry has cached
  that observation; the tool performs no filesystem stat of its own.

## Development

There is no build step; the plugin is plain ESM.

```bash
node --test tests/search.test.mjs tests/plugin.test.mjs   # 52 checks, no Host required
node tests/live-registry.mjs "acm 文件"                    # read-only smoke check against real storage
```

`tests/live-registry.mjs` parses `~/.dsh/storages/workspace.json` into a registry-shaped stand-in. It reads
only, and it is not part of the published file set.

## License

MIT — see [LICENSE](LICENSE).

---

## 中文说明

这个插件给 Agent 增加**一个只读工具** `workspace_search`：按标题或目录路径查找 Harness 的工作区（项目文件夹）。

工作区一多，人很自然会问「那个 ACM 文件夹在哪」，但模型没法可靠地把这句话变成一个确切路径。这个工具直接查
工作区注册表：匹配标题与规范路径，报出未归档/已归档会话数，并抽样最近几个会话标题，因此在不必逐个点开会话的
前提下也能确认是哪个文件夹。

**它做什么**：标题与路径匹配（大小写不敏感，可用 `match` 限定单字段）；多词查询要求每个词都出现（可以一个词命中
标题、另一个命中路径）；排序为「标题精确 > 标题前缀 > 标题子串 > 目录名命中 > 路径命中」，同分按最近更新时间；
会话数与已归档数分开统计；每个工作区最多抽样 10 条未归档会话标题（经 `ctx.sessionQuery` 折叠，该服务不存在时
只显示 id）；`query` 留空则按排序列出全部工作区。

**它不做什么**：不创建、不改名、不删除、不归档工作区，不读写磁盘文件，不起进程、不监听端口、不联网。只读两个
Host 服务：`ctx.workspaceRegistry`（`list()` 与 `archivedSessionIds`）和可选的 `ctx.sessionQuery`（只用
`readTitleSnapshots()`）。

**安装**：`dsh plugin --profile <name> remove dsh-workspace-search` 之后 `add file:<插件目录>`；或在 Web GUI 的
**插件 → 添加插件** 里选本地目录。新增/替换插件包需要重启一次 Host。

**已知限制**：不搜会话正文（那是会话搜索工具的职责）；无模糊匹配、拼音或编辑距离；没有标题事件的会话只显示 id；
空 `query` 按最近更新时间排序，不是侧边栏的手工顺序；`directory` 状态只在注册表已缓存该观察时才是 `missing-dir`。
