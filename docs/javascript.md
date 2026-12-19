# JavaScript actions in button blocks

A button can run JavaScript in the SiYuan frontend page with access to every API SiYuan exposes to plugins
(`petal`). Read this reference before creating, editing, or debugging any `script` or `file` button action.

## Contents

- **1. How a script runs** — execution lifecycle and click context
  - **1.1** Inline `script` vs. `file` actions and workspace paths
  - **1.2** Choosing an output channel (result window, toast, custom dialog)
  - **1.3** Declaring script behaviour (`@bis-*` header comments)
- **2. The injected APIs** — kernel HTTP, UI dialogs/pickers, tabs/layout, docks, editor, platform, click context, `plugin.*`
- **3. Examples** — runnable snippets (3.1–3.7)
- **4. Caveats and verification** — idempotency, safety, storage, mobile/remote limits

---

## 1. How a script runs

- **When**: runs fresh on every click of the button. No in-memory state persists between clicks — use
  `plugin.saveData()` (§2.10, §3.4) or write into a note to store state.
- **Async wrapper**: the entire script is wrapped in an `async` function, so top-level `await` works and `return`
  ends execution.
- **Click context**: document button blocks receive their own `blockID` and enclosing `protyle`. Top bar quick
  actions and sidebar buttons have no block context (`blockID` is `""`, `protyle` is `undefined`) — use
  `getActiveEditor()` when they need the open document. When invoked via a `buttonLink`, the script inherits the
  clicked source button's `blockID` and `protyle`.
- **Kernel calls**: `const response = await fetchPost("/api/…", {…})`; `response.code === 0` means success.

### 1.1 Inline `script` vs. `file` actions and workspace paths

Choose the action type by script size and reuse:
- `{"type":"script","script":"…"}` — inline code stored inside the button JSON. Best for short snippets (~a dozen
  lines max).
- `{"type":"file","file":"…"}` — points to a local workspace `.js` file (or an `http(s)` URL) that is re-read on
  every click, so editing the file immediately updates the button's behaviour. Best for multi-line or shared
  scripts.

Local `.js` files are allowed in **exactly two workspace directories**, and `action.file` must always use the
**full path from the workspace root** (the same path form used by the `file` tool and `/api/file/*`):

| Directory | Example `action.file` value | Why choose it |
| --- | --- | --- |
| Asset directory | `data/assets/my-script.js` | Indexed as a SiYuan asset and follows asset sync. The plugin maintains the block attribute `custom-data-assets-button-in-siyuan` (holding `assets/my-script.js`, the prefix the kernel's asset scanner recognizes) so "clean unreferenced assets" keeps the file — do not remove that attribute. |
| Plugin `scripts/` | `data/storage/petal/button-in-siyuan/scripts/my-script.js` | Keeps the user's asset directory uncluttered while still living under `data/` so it syncs with the workspace. Not treated as an asset (no reference attribute). |

Path and file rules:
- **Never write short `assets/…` paths**: legacy buttons with `assets/my-script.js` are normalized to
  `data/assets/my-script.js` when read, but writing `assets/my-script.js` via `/api/file/putFile` creates a stray
  `<workspace>/assets/` directory that SiYuan neither indexes nor syncs and the button cannot find. If a script
  file cannot be found, verify the leading `data/` first.
- **File names**: must end in `.js`, cannot start with `.`, cannot contain `..` or
  `/ \ : * ? " < > | ~ [ ] ( ) ! \` & { } = # % $ ; '`, and must be at most 180 UTF-8 bytes.
- **Remote `http(s)` URLs**: re-downloaded on every click (`cache: "no-store"`). Prefer a local file — remote code
  can change unnoticed and runs with full read/write access to the user's workspace.

### 1.2 Choosing an output channel

A button is clicked repeatedly, so decide deliberately *per button* what each click should show. Three channels
exist and are not interchangeable:

| Channel | What the user sees | Reach for it when |
| --- | --- | --- |
| `return <value>` and `console.log / info / debug / warn / error / table / dir` | One result window holding every console line, the return value, and any thrown error as copyable plain text. Console lines are also forwarded to SiYuan's console (`console.debug` only when debug mode is on). | Developing or debugging a script, or when the output is long and needs to be copied. |
| `showMessage(text, timeout?, type?, id?)` | SiYuan's native auto-dismiss toast (§2.2). | A permanent button that only needs brief per-click confirmation with no window to close. |
| `new Dialog({…})` | A custom interactive window (§3.7). | The click needs user input, confirmation fields, or a choice before acting. |

With the default `@bis-output output` mode, the result window opens **only** when the script writes console
output, returns a non-`undefined` value, or throws — otherwise the run is silent. Toasts and custom dialogs are
unaffected by `@bis-output`. When reporting back to the user, state which channel you chose.

```javascript
// Permanent button: brief toast per click, no result window to dismiss.
showMessage("Done");

// While developing or when copyable output is needed, use console / return instead:
// console.log("Done");
// return "Done";
```

### 1.3 Declaring script behaviour (`@bis-*`)

At the very top of a script (before the first line of code), `//` comments can declare guards, confirmation,
concurrency controls, and output strategy. Declarations after the first code line are ignored; repeating a
declaration overrides the earlier one (`@bis-confirm` and `@bis-confirm-danger` override each other):

| Declaration | Effect | Values |
| --- | --- | --- |
| `// @bis-output <mode>` | When the result window opens (modes below) | `always` / `output` / `console` / `warn` / `error` / `never` |
| `// @bis-frontends <list>` | Frontends the script may run on | `all`, `desktop`, `desktop-window`, `mobile`, `browser-desktop`, `browser-mobile` |
| `// @bis-backends <list>` | Backends the script may run on | `all`, `windows`, `linux`, `darwin`, `docker`, `android`, `ios`, `harmony` |
| `// @bis-min-version <semver>` | Minimum SiYuan kernel version (inclusive) | SemVer, e.g. `3.8.6`, `3.9.0-alpha.1` (optional leading `v`) |
| `// @bis-max-version <semver>` | Maximum SiYuan kernel version (inclusive) | SemVer |
| `// @bis-min-plugin-version <semver>` | Minimum `button-in-siyuan` plugin version (inclusive) | SemVer, e.g. `0.5.0` |
| `// @bis-max-plugin-version <semver>` | Maximum `button-in-siyuan` plugin version (inclusive) | SemVer |
| `// @bis-readonly <mode>` | Whether execution is allowed in read-only or locked state | `allow` (default) / `deny` |
| `// @bis-context <mode>` | Required execution context | `any` (default) / `doc` (active document) / `block` (button block context) |
| `// @bis-plugins <list>` | Required enabled SiYuan plugins (all must be loaded) | Comma- or space-separated plugin names |
| `// @bis-confirm [message]` | Ask for confirmation before running | Optional plain-text prompt; empty uses default prompt |
| `// @bis-confirm-danger [message]` | Ask for destructive confirmation before running | Optional plain-text prompt; empty uses default prompt |
| `// @bis-lock [scope]` | Block re-entrant runs while a previous run is active | `none` (default) / `self` (default when omitted) / `global` |
| `// @bis-cooldown <duration>` | Minimum interval between runs of the same button/script | Positive duration: `ms` / `s` / `m` (bare number = `ms`), e.g. `500ms`, `2s`, `1m` |
| `// @bis-timeout <duration>` | Async execution timeout | Same format as `@bis-cooldown` |

Rules and limits:

- List values (`@bis-frontends`, `@bis-backends`, `@bis-plugins`) are comma- or space-separated. Omitting
  `@bis-frontends` / `@bis-backends` or writing `all` means unrestricted; their values match SiYuan's marketplace
  fields.
- **Guard declarations** (`@bis-frontends`, `@bis-backends`, `@bis-min/max-version`, `@bis-min/max-plugin-version`,
  `@bis-readonly`, `@bis-context`, `@bis-plugins`) **fail closed** on invalid values: when a guard is not met or
  invalid, no code runs, no result window opens, and the user is notified with a toast.
- **Policy declarations** (`@bis-output`, `@bis-lock`, `@bis-cooldown`, `@bis-timeout`) ignore invalid values and
  fall back to their defaults.
- **Evaluation order**: environment → versions → context → read-only → required plugins → cooldown → lock →
  confirmation → execution. Cancelling confirmation releases the lock immediately and does not start cooldown.
- **`@bis-timeout`** rejects with a timeout error (reported according to `@bis-output`), releases the lock, and
  restores console capture. Because JavaScript is single-threaded, it only stops awaiting an async promise and
  cannot interrupt a synchronous infinite loop.

`@bis-output` modes:

| Mode | Result window opens when |
| --- | --- |
| `always` | On every run |
| `output` (default) | The script writes console output, returns a value, or throws |
| `console` | The script writes console output; a thrown error alone does **not** open it |
| `warn` | A console `warn` / `error` line is written, or the script throws |
| `error` | A console `error` line is written, or the script throws |
| `never` | Never |

```javascript
// @bis-output error
// @bis-frontends desktop, mobile
// @bis-backends windows, linux, darwin
// @bis-min-version 3.8.6
// @bis-min-plugin-version 0.5.0
// @bis-readonly deny
// @bis-context doc
// @bis-confirm-danger Run batch processing on the current document?
// @bis-lock self
// @bis-cooldown 2s
// @bis-timeout 15s
return 1 + 1;
```

## 2. The injected APIs

The names below are injected as the parameters of the async wrapper function, so they are directly usable; any
SiYuan API not listed here is out of reach. Signatures match SiYuan's `petal` plugin API declarations and host
implementation. Entries marked "desktop only" exist there only — `getActiveTab` / `getAllModels` / `getAllTabs`
are `undefined` on mobile, and the dock helpers in §2.4 return `false` there.

### 2.1 Kernel HTTP API

The three functions below are the calling convention. **The endpoint catalogue itself is not maintained here**:
every route SiYuan serves is registered in `kernel/api/router.go`, and stable endpoints are documented in
`docs/API.md`. Read them for the exact path, parameters, and response body — the plugin injects the running
SiYuan version tag into these URLs:

| What you need | Where to read it |
| --- | --- |
| An endpoint's path, parameters, and response body | `https://gcore.jsdelivr.net/gh/siyuan-note/siyuan@{{siyuan-ref}}/docs/API.md` |
| Whether a route exists, its HTTP method, and middleware | `https://gcore.jsdelivr.net/gh/siyuan-note/siyuan@{{siyuan-ref}}/kernel/api/router.go` |

If the jsdelivr CDN is unreachable, use GitHub raw instead (`https://raw.githubusercontent.com/siyuan-note/siyuan/{{siyuan-ref}}/`)
with the same trailing path. Fetch with `web_fetch` or `http_request(action: "get", url: "…")`.

| Name | Signature | Notes |
| --- | --- | --- |
| `fetchPost` | `fetchPost(url, data?, cb?, headers?)` | Without `cb`, `await` returns the kernel response; with `cb`, uses SiYuan's callback style (`cb` runs only when `code >= 0`) |
| `fetchSyncPost` | `fetchSyncPost(url, data?, headers?)` | POST over synchronous XHR; still returns a promise, so `await` it like `fetchPost` |
| `fetchGet` | `fetchGet(url, cb?)` | GET; awaitable when `cb` is omitted |

Responses have the shape `{code, msg, data}`, and `code === 0` means success.

### 2.2 Messages, dialogs and pickers

| Name | Signature | Notes |
| --- | --- | --- |
| `showMessage` | `showMessage(text, timeout?, type?, id?)` | Native toast; `type` is `"info"` or `"error"`, returns the message id |
| `hideMessage` | `hideMessage(id?)` | Hides a toast |
| `confirm` | `confirm(title, text, onConfirm?, onCancel?)` / `confirm({title, text, confirm?, cancel?, isDelete?, mobileSheet?, …})` | Confirmation dialog; options form supports async `confirm` and mobile bottom sheet |
| `openInputDialog` | `openInputDialog({title, value, label?, type?, mobileSheet?, awaitConfirm?, onConfirm, …})` | Prompts the user for text input |
| `openMobileSheetDialog` | `openMobileSheetDialog({title?, content, mobileSheet?, …})` | Opens a bottom sheet on mobile, or a normal `Dialog` on desktop |
| `Dialog` | class | Custom window: `new Dialog({title, width, content, beforeClose?, containerClassName?})`, then query `dialog.element` |
| `Menu` | class | Custom menu: `new Menu()`, `menu.addItem({...})`, `menu.open({x, y})`, or `Menu.toggle({target, build, show})` |
| `Setting` | class | Settings-panel component (`open(name)` / `close()`) |
| `openSetting` | `openSetting(app)` | Opens SiYuan's **Settings** (Editor tab); open this plugin's settings with `plugin.openSetting()` |
| `openEmoji` | `openEmoji({position, selectedCB?})` | Icon panel; `selectedCB(emoji)` receives the picked icon |
| `openColorPicker` | `openColorPicker({value, title?, ownerPlugin, ownerElement, onPreview?, onPreviewEnd?})` | Built-in sRGB color picker (HEX/RGB); returns `{result, destroy()}` |
| `openDatePicker` | `openDatePicker({type, value?, min?, max?, step?, required?, title?, locale?, ownerPlugin, ownerElement})` | Built-in date/datetime-local/time picker; returns `{result, destroy()}` |
| `openAssetPicker` | `openAssetPicker({exts?, match?})` | Asset picker; resolves with `{path}` or `null` when cancelled |
| `openAttributePanel` | `openAttributePanel({data?, nodeElement?, focusName, protyle?})` | Block attribute panel; pass either `data` or `nodeElement` |

### 2.3 Tabs, windows and layout

| Name | Signature | Notes |
| --- | --- | --- |
| `openTab` | `openTab({app, doc?, asset?, pdf?, search?, card?, custom?, position?, …})` | Opens a document / asset / PDF / search / card / custom tab; no-op on mobile (use `openMobileFileById` there) |
| `openWindow` | `openWindow({doc?, width?, height?, alwaysOnTop?, …})` | Opens a new desktop window; no-op on mobile |
| `openMobileFileById` | `openMobileFileById(app, id, action?)` | Opens a document by block ID on mobile |
| `getActiveEditor` | `getActiveEditor(wndActive?)` | The current editor instance |
| `getActiveTab` | `getActiveTab(wndActive?)` | The current tab; desktop only |
| `getAllEditor` | `getAllEditor()` | Every editor instance |
| `getAllTabs` | `getAllTabs(type?)` | Every tab, optionally filtered by kind; desktop only |
| `getAllModels` | `getAllModels()` | Every tab model grouped by kind; desktop only |
| `getModelByDockType` | `getModelByDockType(type)` | Looks up a dock by type |
| `saveLayout` | `saveLayout(cb)` | Saves the current layout |

### 2.4 Docks and the document tree

| Name | Signature | Notes |
| --- | --- | --- |
| `toggleLeftDock` / `toggleRightDock` / `toggleBottomDock` | `toggleXxxDock(visible?)` | Shows / hides / toggles a dock bar; desktop only |
| `isLeftDockVisible` / `isRightDockVisible` / `isBottomDockVisible` | `isXxxDockVisible()` | Whether that dock bar is visible; desktop only |
| `expandDocTree` | `expandDocTree({id, isSetCurrent?})` | Expands and selects a notebook ID or document ID in the document tree |
| `openDocTreeMenu` | `openDocTreeMenu({items, position?})` | Opens the native document/notebook context menu for one or more targets; resolves to `boolean` |

### 2.5 Editor, hotkeys and export

| Name | Signature | Notes |
| --- | --- | --- |
| `insertContent` | `insertContent({data, dataType?, editor?, range?})` | Inserts Markdown or HTML at the current or remembered selection of a visible editor; returns `{status}` |
| `setEditorFontSize` | `setEditorFontSize(fontSize, options?)` | Sets the editor font size, returning the effective one |
| `adjustEditorFontSize` | `adjustEditorFontSize(action, options?)` | Steps the font size up / down / back to default, returning the effective one |
| `globalCommand` | `globalCommand(command, app, range?, openOnly?)` | Runs a global command (`globalSearch`, `fileTree`…); supported set differs per frontend |
| `adaptHotkey` | `adaptHotkey(hotkey)` | Adapts hotkey text to the current platform (`⌘` on macOS) |
| `saveExportFile` | `saveExportFile(uri, msgId?)` | Hands a kernel export to the user to save |

### 2.6 Platform

| Name | Signature | Notes |
| --- | --- | --- |
| `getFrontend` | `getFrontend()` | `"desktop"` / `"desktop-window"` / `"mobile"` / `"browser-desktop"` / `"browser-mobile"` |
| `getBackend` | `getBackend()` | `"windows"` / `"linux"` / `"darwin"` / `"docker"` / `"android"` / `"ios"` / `"harmony"` |

### 2.7 Quitting and locking

| Name | Signature | Notes |
| --- | --- | --- |
| `exitSiYuan` | `exitSiYuan(setCurrentWorkspace?)` | Quits SiYuan; `setCurrentWorkspace` defaults to `true`, remembering the current workspace |
| `lockScreen` | `lockScreen()` | Locks the screen; does nothing in read-only mode or on a publish service |

Neither can be undone — only use them when explicitly requested and always confirm first (§3.6).

### 2.8 Host objects, classes and constants

| Name | Notes |
| --- | --- |
| `app` | The SiYuan app object; `openTab`, `openSetting`, and friends need it |
| `plugin` | This plugin instance — see §2.10 |
| `siyuan` | `window.siyuan`: config, notebooks, current language |
| `Lute` | The Lute parser |
| `Constants` | SiYuan's constants (asset extensions, channel names) |
| `platformUtils` | Platform helpers: `copyPlainText` / `writeText` / `readText`, `getStorageVal` / `setStorageVal` / `getLocalStorage`, `isMac` / `isIPhone` / `isIPad` / `isInIOS` / `isInAndroid` / `isHuawei` / `isOnlyMeta` / `isNotCtrl`, `openByMobile`, `sendNotification` / `cancelNotification`, `updateHotkeyTip` |
| `Protyle` / `ProtyleMethod` / `Plugin` | SiYuan's classes: editor, render helpers, plugin objects |

### 2.9 Context of this click (injected by this plugin)

| Name | Notes |
| --- | --- |
| `protyle` | The editor instance containing this button block; `undefined` for top bar quick actions, sidebar buttons, or when unavailable. For `buttonLink`, comes from the clicked source button. |
| `blockID` | Block ID of the clicked button block; empty string `""` for top bar quick actions and sidebar buttons. For `buttonLink`, comes from the clicked source button. |
| `isMobile` | Whether this is the mobile frontend |
| `i18n` | This plugin's strings (for example `i18n.copied`) |

### 2.10 What else `plugin.` gives you

- **Storage**: `plugin.saveData` / `loadData` / `removeData`, stored under
  `data/storage/petal/button-in-siyuan/storage/` (legacy files at the plugin root are migrated on next read).
  Names may include subdirectories but cannot escape with `..`. Always store an object, not a bare primitive (§3.4).
- **Secrets and variables**: `plugin.getSecret(name)` / `plugin.getVariable(name)` — see §3.5.
- **Settings and identity**: `plugin.openSetting()`, `plugin.name` / `displayName` / `i18n` / `app`.
- **Events**: `plugin.eventBus.on / once / off / emit(...)`.
- **Lookups**: `plugin.models` / `docks` / `commands` / `getOpenedTab()`.
- **Do not call registration methods** (`addTab` / `addDock` / `addCommand` / `addTopBar`, etc.): registrations
  persist until the plugin unloads and duplicate on every click.

## 3. Examples

Use any example in an inline `script` action or a `.js` file referenced by a `file` action.

### 3.1 Smallest example: return value + console

```javascript
console.log("the button was clicked");
return 1 + 1;   // the result window shows: return value: 2
```

### 3.2 Calling the kernel and handling errors

```javascript
try {
    const response = await fetchPost("/api/block/getBlockInfo", {id: blockID});
    if (response.code !== 0) {
        showMessage(response.msg || "read failed", 7000, "error");
        return "read failed";
    }
    console.log("in document:", response.data.rootTitle);
    return response.data.rootTitle;
} catch (error) {
    console.error("kernel call failed", error);
    return `error: ${error.message}`;
}
```

### 3.3 Appending a paragraph to the current document

```javascript
const editor = protyle || getActiveEditor();
const rootID = editor?.protyle?.block?.rootID;
if (!rootID) {
    return "no current document";
}
const response = await fetchPost("/api/block/appendBlock", {
    dataType: "markdown",
    data: `> appended by a button at ${new Date().toLocaleString()}`,
    parentID: rootID,   // the document itself is the parent block, so this lands at the end
});
if (response.code !== 0) {
    return `append failed: ${response.msg}`;
}
showMessage("appended to the end of the document");
return "appended";
```

### 3.4 Remembering how often the button was clicked (plugin data)

```javascript
// Store an object: storage files have no extension, so a bare number is served as text and loadData
// resolves with a string ("1" + 1 gives "11").
const saved = (await plugin.loadData("click-count")) || {};
const next = (Number(saved.count) || 0) + 1;
await plugin.saveData("click-count", {count: next});
showMessage(`this button was clicked ${next} times`);
return next;
```

### 3.5 Reading a SiYuan secret or variable

Secrets and variables are readable from a script; an unconfigured name or a non-administrator role returns `""`.
SiYuan stores secrets encrypted on disk, but the frontend receives plain text, and a secret's host allow-list only
restricts kernel-issued HTTP requests.

```javascript
const token = plugin.getSecret("api_token");
const host = plugin.getVariable("api_host");
if (!token || !host) {
    return "configure api_token and api_host in Settings - Secrets and Variables";
}
const response = await fetch(`https://${host}/ping`, {headers: {Authorization: `Bearer ${token}`}});
return response.status;
```

### 3.6 Quitting SiYuan or locking the screen

```javascript
confirm("Quit SiYuan?", "Unsaved input may be lost.", () => exitSiYuan());
// locking works the same way: confirm("Lock the screen?", "", () => lockScreen());
return "waiting for confirmation";
```

### 3.7 Building a window

When a click needs user input before acting, build a window with `new Dialog({…})`. Close it with
`dialog.destroy()`, and mark your elements with `data-bis` so queries never collide with SiYuan's own `data-type`
event dispatch.

```javascript
const dialog = new Dialog({
    title: "Append a line",
    width: "520px",
    content: `<div class="b3-dialog__content">
    <div class="ft__on-surface">Text to append</div>
    <div class="fn__hr--small"></div>
    <input class="b3-text-field fn__block" data-bis="text" value="from the button">
    <div class="fn__hr"></div>
    <label class="fn__flex">
        <span class="fn__flex-1 ft__on-surface">Show a toast when it is done</span>
        <input type="checkbox" class="b3-switch fn__flex-center" data-bis="toast" checked>
    </label>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-bis="cancel">Cancel</button>
    <div class="fn__space"></div>
    <button class="b3-button b3-button--text" data-bis="confirm">Append</button>
</div>`,
});
const field = (type) => dialog.element.querySelector(`[data-bis="${type}"]`);
field("cancel").addEventListener("click", () => dialog.destroy());
field("confirm").addEventListener("click", async () => {
    const rootID = (protyle || getActiveEditor())?.protyle?.block?.rootID;
    if (!rootID) {
        showMessage("no current document", 7000, "error");
        return;
    }
    const response = await fetchPost("/api/block/appendBlock", {
        dataType: "markdown",
        data: field("text").value,
        parentID: rootID,
    });
    dialog.destroy();
    if (response.code !== 0) {
        showMessage(response.msg, 7000, "error");
        return;
    }
    if (field("toast").checked) {
        showMessage("appended");
    }
});
```

The script returns before the user answers because the window itself is the click's result; `@bis-output` does not
affect custom dialogs.

## 4. Caveats and verification

- **Keep writes idempotent**: scripts execute on every click; guard appends/creates with a check or timestamp, and
  remind the user to back up before running scripts that create or delete notes.
- **Destructive and irreversible calls**: `/api/block/deleteBlock` and `/api/filetree/removeDoc` cannot be undone;
  guard them with `@bis-confirm-danger` or `confirm(...)`. Only use `exitSiYuan()` / `lockScreen()` when
  explicitly asked, and always wrap them in `confirm(...)` (`lockScreen` does nothing in read-only mode or on a
  publish service).
- **Output channel hygiene**: decide between result window, `showMessage`, and `new Dialog` per button (§1.2) —
  do not leave debug `console.log` or `return` statements on a permanent button meant to only show a toast. Remember
  that `@bis-output console` and `never` suppress the result window even on thrown errors.
- **Script file verification**: for `file` actions, confirm the path starts with `data/assets/` or
  `data/storage/petal/button-in-siyuan/scripts/` (or `https://`), ends in `.js`, and is actually readable.
- **Plugin storage**: always pass an object to `plugin.saveData(...)` (e.g. `{count: n}`), never a bare number or
  string — storage files have no extension and primitives come back as strings from `plugin.loadData` (§3.4).
- **`fetchPost` calling styles**: `await fetchPost(url, data)` always resolves with `{code, msg, data}`; the
  callback form `fetchPost(url, data, cb)` only invokes `cb` when `code >= 0`.
- **Read-only / locked state**: write endpoints fail with `code !== 0` in read-only mode, publish services, or
  locked documents; declare `// @bis-readonly deny` or check `window.siyuan.config.readonly`.
- **Cross-origin**: desktop with a local kernel allows direct `fetch("https://…")`; remote kernels enforce browser
  same-origin rules.
- **Mobile differences**: `openTab` and `openWindow` are no-ops; `getActiveTab` / `getAllModels` / `getAllTabs`
  are `undefined`; dock helpers (§2.4) return `false`.
- **Debugging**: every `console` call is forwarded to SiYuan's console as well as captured for the result window.
  Add a `debugger` statement when you need DevTools breakpoints.
