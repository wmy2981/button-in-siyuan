---
name: button-block
description: Create, edit, organize, and debug SiYuan button blocks (;;;button-in-siyuan/button), top bar quick actions, and sidebar grouped buttons from the button-in-siyuan plugin. Use whenever a note needs a clickable button, when configuring top bar or sidebar shortcut buttons, when binding a button to a link, SiYuan command, AI agent prompt, button link, or JavaScript action, or when inspecting, updating, or troubleshooting an existing button.
---

# SiYuan Button Blocks (`button-in-siyuan`)

The `button-in-siyuan` plugin renders clickable buttons from plain data stored in the workspace. Because the block
or JSON file is the source of truth, buttons sync, export, and survive plugin disables intact. Never hand-edit
rendered DOM or `data-content` — always read and write through SiYuan's `block`, `sql`, and `file` tools (or
kernel `/api/*` endpoints).

## Reference documents (load on demand)

Load a reference file before working on its domain using the `skill` tool (preferred — needs no absolute path):

```
skill action=load name=button-block/references/javascript.md
skill action=load name=button-block/references/icons.md
```

Fallback workspace path via the `file` tool: `data/storage/ai/agent/skills/button-block/references/<file>`.

| Reference | When to load it | What it covers |
| --- | --- | --- |
| `references/javascript.md` | **Before creating, editing, or debugging any `script` or `file` action.** | Inline vs. file scripts, allowed `.js` workspace paths, output channels, `@bis-*` header declarations, complete injected APIs, official kernel API docs links, runnable examples, storage, and JS caveats. |
| `references/icons.md` | **Before setting any `icon` field.** | Every SVG icon id currently loaded in this SiYuan instance (built-in set, active icon pack, plugin icons) plus a filtered intent lookup table. Never invent an icon id. |

## Choose the right surface

Pick the surface that matches where the user wants the button to live:

| Surface | Storage location | `color` | Block context | Reload |
| --- | --- | --- | --- | --- |
| **Document button block** | `;;;button-in-siyuan/button` custom block inside a note | Yes (`1`–`12`) | Yes | Instant on block update |
| **Top bar quick action** | `data/storage/petal/button-in-siyuan/topbar/<name>.json` | Ignored (omit) | No | Read on every open |
| **Sidebar grouped button** | `data/storage/petal/button-in-siyuan/sidebar/groups.json` + `buttons/<name>.json` | Yes (`1`–`12`) | No | Auto-reloads on file write/remove |

## Common button payload

All three surfaces share the same core JSON fields (sidebar buttons add `groupId` and `order`; top bar files omit
`color`):

| Field | Required | Meaning |
| --- | --- | --- |
| `text` | Optional | Button label. Empty or omitted falls back to the plugin's default label. |
| `icon` | Optional | Exact SVG symbol id from `references/icons.md` (e.g. `iconCirclePlay`). Empty string or omitted = no icon. Unknown ids are silently dropped. |
| `color` | Optional | Integer `1`–`12` matching SiYuan's built-in text colour variables (`--b3-font-colorN`). Omit for the theme's default primary colour (index `6` equals that colour, so omit it instead). Ignored in `topbar/`. |
| `action` | Optional | One of the six action objects below. Omit for an inert button. |

A payload must be a valid JSON object containing at least one recognized field (`text`, `icon`, valid `color`, or
valid `action`). Invalid JSON or unrelated objects are not treated as buttons (document blocks render as raw
`<pre>`; top bar and sidebar files are skipped and logged).

## Action guide

Choose the simplest action type that fits the user's goal:

### 1. `link` — Open a URL, SiYuan URI, or asset

```json
{"type": "link", "link": "siyuan://blocks/20240101000000-abcdefg"}
```

Opens `link` using the same rules as clicking a link in a SiYuan document:
- External URLs (`https://…`, `mailto:…`, etc.) open in the system handler.
- SiYuan URIs (`siyuan://blocks/<id>`, `siyuan://plugins/…`, `siyuan://bazaar/…`) are handled inside SiYuan.
- Workspace assets use `assets/<path>` (without a leading `data/`, matching Markdown links) and follow the user's
  asset-opening setting.

### 2. `command` — Run a SiYuan or plugin command

```json
{"type": "command", "command": "globalSearch"}
```

- Always store the command **id**, never its display label.
- **Core commands**: keys under `keymap.general` in `conf.json` (e.g. `globalSearch`, `dailyNote`, `config`).
  Excluded because they are input-only or lack a public plugin entrypoint: `openContextMenu`, `commandPanel`,
  `agentChat`, `agentSend`, and editor-context-only commands (insert heading/table, fold, search/replace).
- **Plugin commands**: `plugin/<encodeURIComponent(pluginName)>/<encodeURIComponent(langKey)>` (matching SiYuan's
  command panel).
- If the command's plugin is disabled or the command cannot run on the current platform, clicking shows a toast
  and does nothing else.

### 3. `prompt` — Send a fixed prompt to SiYuan's AI agent chat

```json
{"type": "prompt", "prompt": "Summarize the open document into 3 bullets.", "newChat": true, "autoSend": true}
```

- `prompt` (required string): Markdown inserted into SiYuan's AI agent chat with formatting preserved.
- `newChat` (optional boolean): only `true` starts a fresh conversation before inserting; omitting or `false`
  reuses the current conversation.
- `autoSend` (optional boolean): only `true` submits immediately; omitting or `false` leaves the prompt in the
  input box for review.

### 4. `buttonLink` — Forward execution to another button

```json
{"type": "buttonLink", "targetType": "sidebar", "target": "daily-review.json"}
```

Forwards clicks to another button's `action` while keeping appearance (`text`, `icon`, `color`) on the source
button. Useful for placing one shared action in multiple notes, the top bar, or the sidebar without duplicating
config.

| `targetType` | Expected `target` value |
| --- | --- |
| `"block"` | Target document button block ID (bare ID preferred; `siyuan://blocks/<id>` is also normalized). |
| `"topbar"` | Single-level `.json` file name under `topbar/` (e.g. `01-daily.json`, no directory prefix). |
| `"sidebar"` | Single-level `.json` file name under `sidebar/buttons/` (e.g. `work-sync.json`, no directory prefix). |

Rules:
- **Single-hop only**: pointing to itself or to another `buttonLink` fails with a toast without executing.
- Target must exist, parse as a valid button, and define a non-empty `action`.
- Sidebar targets ignore their group's `scope` when invoked via `buttonLink`.
- Forwarded scripts run with the clicked source button's execution context (not the target's).

### 5. `script` — Run inline JavaScript

```json
{"type": "script", "script": "showMessage(\"Clicked\");"}
```

Best for short inline snippets (~a dozen lines max). **Load `references/javascript.md` before writing, editing, or
debugging any `script` action.**

### 6. `file` — Run a JavaScript file

```json
{"type": "file", "file": "data/storage/petal/button-in-siyuan/scripts/my-script.js"}
```

Best for multi-line or reusable scripts; re-read on every click. **Load `references/javascript.md` before choosing
a script path, creating/editing the `.js` file, or writing code** (it specifies the two allowed workspace
directories, path pitfalls, and asset-reference rules).

## Document button blocks

In Markdown and `get_kramdown`, a button block is a `;;;` custom-block fence with info string
`button-in-siyuan/button` and a **single-line JSON payload** as its body (in SQLite, `markdown` holds the full
fence and `content` holds the payload):

```
;;;button-in-siyuan/button
{"text":"Open home","icon":"iconCirclePlay","action":{"type":"link","link":"siyuan://blocks/20240101000000-abcdefg"}}
;;;
```

Why single-line JSON: Lute ends the custom block at any line equal to `;;;`, and compact single-line JSON avoids
accidental fence breaks and keeps `get_kramdown` diffing predictable.

### Create a button block

Use the `block` tool with `dataType: "markdown"` and `data` set to the full `;;;` fence string (newlines included):
- `insert` with `previousID` / `nextID` (sibling placement) or `parentID` (container block such as a document,
  list item, or blockquote).
- `append` or `prepend` with `parentID` to add at the end or start of a container.
- Record the returned block ID for subsequent updates or `buttonLink` references.

```json
{
    "action": "insert",
    "dataType": "markdown",
    "previousID": "<block ID to insert after>",
    "data": ";;;button-in-siyuan/button\n{\"text\":\"Open home\",\"icon\":\"iconCirclePlay\",\"action\":{\"type\":\"link\",\"link\":\"siyuan://blocks/20240101000000-abcdefg\"}}\n;;;"
}
```

### Find, read, update, and delete a button block

1. **Find**: query with the `sql` tool using an explicit `LIMIT` (SiYuan caps SQL results at the user's search
   limit, often 64, if `LIMIT` is omitted):
   ```sql
   SELECT id, content, markdown FROM blocks WHERE type = 'custom' AND markdown LIKE ';;;button-in-siyuan/button%' LIMIT 200
   ```
   Or walk a specific document with `block` (`get_children` / `breadcrumb`).
2. **Read**: call `block` `get_kramdown` on the block ID and `JSON.parse` the line inside the `;;;` fence.
3. **Update**: modify the JSON object, re-serialize as **one line**, and write back the full fence via `block`
   `update` (`id`, `dataType: "markdown"`, `data`). The plugin re-renders automatically when the transaction lands.
4. **Verify**: call `block` `get_kramdown` once after writing to confirm what the kernel stored.
5. **Delete**: call `block` `delete` with the block ID.

## Top bar quick actions

Each top bar quick action is a standalone JSON file under:

```
data/storage/petal/button-in-siyuan/topbar/<name>.json
```

Use the `file` tool or `/api/file/putFile` / `/api/file/removeFile` with the full workspace path above (the
parent directory is created on first write). Changes take effect on the next menu open without reloading.

- **Ordering**: files are listed in file name order — prefix names with `01-`, `02-` to control order.
- **Schema**: indented JSON object with `text`, `icon`, and `action` (all six action types supported). Do **not**
  include `color` (it is ignored).
- **Safety**: empty files, invalid JSON, or objects with none of `text` / `icon` / `action` are skipped and logged.

```json
{
    "text": "Daily note",
    "icon": "iconCalendar",
    "action": {"type": "command", "command": "dailyNote"}
}
```

## Sidebar grouped buttons

Sidebar groups and custom buttons are stored separately from `topbar/` so breaking one file cannot corrupt others:

```
data/storage/petal/button-in-siyuan/sidebar/groups.json
data/storage/petal/button-in-siyuan/sidebar/buttons/<name>.json
```

Use the `file` tool or `/api/file/putFile` / `/api/file/removeFile` with full workspace paths. Any write or delete
under `sidebar/` triggers an automatic panel reload without restarting. Section collapse state is per-device and
is not stored in these files.

### Groups (`sidebar/groups.json`)

Always read the existing `groups.json` first (if present), preserve existing group IDs, apply edits, and write
back indented JSON. Array order controls group display order.

```json
{
    "groups": [
        {
            "id": "20261218130000-abc1234",
            "name": "Work",
            "scope": {
                "type": "notebook",
                "notebookId": "20240101000000-box1234"
            }
        }
    ]
}
```

| Field | Meaning |
| --- | --- |
| `id` | Stable unique string ID. Preserve existing IDs on edit; generate a unique ID (e.g. a SiYuan node ID) on add. |
| `name` | Required non-empty group name (empty names are skipped). |
| `scope` | Optional visibility rule; defaults to `{"type": "global"}`. |

| `scope` object | When the group is visible |
| --- | --- |
| `{"type": "global"}` | Always visible, even when no document is open. |
| `{"type": "notebook", "notebookId": "…"}` | When the open document belongs to that notebook (resolve IDs via `/api/notebook/lsNotebooks`). |
| `{"type": "document", "documentId": "…"}` | When that exact document is open (resolve IDs via `sql` or `block`). |
| `{"type": "documentTree", "documentId": "…"}` | When that document or any descendant subdocument is open. |

If `groups.json` is malformed on disk, the plugin leaves it untouched and surfaces valid buttons as ungrouped
while keeping each button's `groupId` intact until `groups.json` is fixed.

### Sidebar button files (`sidebar/buttons/<name>.json`)

Each button is one indented JSON file whose stem (name without `.json`) is its stable identity. Use any safe
single-level file name ending in `.json` (no `/`, `\`, or null bytes). Deleting the file removes the button.

```json
{
    "groupId": "20261218130000-abc1234",
    "order": 0,
    "text": "Daily note",
    "icon": "iconCalendar",
    "color": 2,
    "action": {"type": "command", "command": "dailyNote"}
}
```

| Field | Meaning |
| --- | --- |
| `groupId` | Optional. Must match an `id` in `groups.json`; omit or use `""` for ungrouped. Unknown IDs show as ungrouped without erasing `groupId` from disk. |
| `order` | Optional finite number sorting ascending within the group. Buttons with `order` sort before those without; ties break by file name (`localeCompare`). |
| `text`, `icon`, `color`, `action` | Same as common button payload (`color` and all six action types are supported). |

Invalid, empty, or unrecognized button files are skipped and logged — the plugin never deletes or overwrites them.

> **Scope of the `file` tool**: SiYuan restricts `file` to debugging/logs; use it only for this plugin's `topbar/`,
> `sidebar/`, and script files and for reading this skill's `references/` documents, not general workspace notes.

## Before reporting back

- **Document blocks**: `get_kramdown` returns the `;;;button-in-siyuan/button` fence, the body parses as one-line
  JSON, and `action.type` (if set) is one of `link`, `command`, `prompt`, `buttonLink`, `script`, `file`.
- **Top bar / Sidebar files**: valid indented JSON, safe `.json` filename, no `color` in `topbar/`, and
  `groups.json` preserves existing IDs.
- **Appearance**: every `icon` id appears verbatim in `references/icons.md` (or is `""`); `color`, if set, is an
  integer `1`–`12` (not `6`).
- **Button links**: target exists, has a non-empty non-`buttonLink` action, and does not reference itself.
- **JavaScript (`script` / `file`)**: verify against the checklist in `references/javascript.md` §4 (path validity,
  output channel choice, idempotency, and safety).
