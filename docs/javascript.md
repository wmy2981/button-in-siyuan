# JavaScript actions in button blocks

A button block runs a piece of JavaScript in the SiYuan frontend page, and it can call every API SiYuan exposes
to plugins (petal). Section 1 explains how it runs, **section 2 is the complete list of injected APIs**, and
section 3 contains a few full examples.

---

## 1. How a script runs

- **When**: on every click of the button.
- **Where the code comes from**: written inline in the button, or the button's action points at a "JavaScript
  file" (a local `.js` file, or an http(s) URL). Local files live under `data/assets/` (the asset directory) or
  under the plugin's `data/storage/petal/button-in-siyuan/scripts/` directory, and their paths are always
  written from the workspace root. The latter re-reads the file on every click, so editing the file changes the
  button's behaviour.
- **async wrapper**: the whole script is wrapped in an async function, so `await` works and `return` ends it.
- **Output**: the `return` value, whatever `console.log / info / debug / warn / error / table / dir` writes, and
  any thrown error appear in one result window, whose text can be copied as plain text. With none of the three,
  **no window opens** (a silent run); `@bis-output` (1.1) decides when it opens. Two other channels exist — a
  toast (`showMessage`, 2.2) and a window you build yourself (3.7) — and which one a button should use is a
  decision per button: the result window is for seeing everything, a toast for a button that stays on the note,
  a window when the click has to ask something first.
- **Fresh on every click**: the script keeps no state; use `plugin.saveData()` or write into a note when you need
  to remember something.
- **Calling the kernel**: `const response = await fetchPost("/api/…", {…})`; `code === 0` means success.

### 1.1 Declaring script behaviour (`@bis-*`)

At the very top of a script (before the first line of code), `//` comments can declare guards, confirmation,
concurrency controls and output strategy. Declarations after the first code line are ignored; repeating a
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
  `@bis-readonly`, `@bis-context`, `@bis-plugins`) fail closed on invalid values: when a guard is not met or invalid,
  no code runs, no result window opens, and the user is told with a toast.
- **Policy declarations** (`@bis-output`, `@bis-lock`, `@bis-cooldown`, `@bis-timeout`) ignore invalid values and
  fall back to their defaults.
- Evaluation order: environment → versions → context → read-only → required plugins → cooldown → lock →
  confirmation → execution. Cancelling confirmation releases the lock immediately and does not start cooldown.
- `@bis-timeout` rejects with a timeout error (reported according to `@bis-output`), releases the lock and restores
  console capture. Because JavaScript is single-threaded, it only stops awaiting an async promise and cannot
  interrupt a synchronous infinite loop.

The output modes, and what the default `output` means:

| Mode | The result window opens when |
| --- | --- |
| `always` | on every run |
| `output` (default) | the script writes console output, returns a value, or throws |
| `console` | the script writes console output; a thrown error alone does **not** open it |
| `warn` | a console `warn` / `error` line is written, or the script throws |
| `error` | a console `error` line is written, or the script throws |
| `never` | never |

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

The names below are injected as the parameters of that async function, so they are directly usable; any SiYuan
API not listed here is out of reach. The signatures match SiYuan's `petal` plugin API declarations and the host
implementation. Entries marked "desktop only" exist there only — `getActiveTab` / `getAllModels` / `getAllTabs`
are `undefined` on mobile, and the dock helpers of 2.4 return `false` there.

### 2.1 Kernel HTTP API

The three functions below are the calling convention. **The endpoint catalogue itself is not maintained here**:
every route SiYuan serves is registered in the kernel's `kernel/api/router.go`, and the ones with a stable
contract are documented in its `docs/API.md`. Read those for the endpoint you are about to call — the plugin
writes the tag of the SiYuan version you are running into the addresses below, so they describe your build:

| What you need | Where to read it |
| --- | --- |
| An endpoint's path, parameters and response body | `https://gcore.jsdelivr.net/gh/siyuan-note/siyuan@{{siyuan-ref}}/docs/API.md` |
| Whether a route exists, and which method and middleware it carries | `https://gcore.jsdelivr.net/gh/siyuan-note/siyuan@{{siyuan-ref}}/kernel/api/router.go` |

When the jsdelivr CDN is unreachable or cannot serve the file, use the GitHub raw addresses instead: `https://raw.githubusercontent.com/siyuan-note/siyuan/{{siyuan-ref}}/` and leave the rest of the path unchanged.

Fetch them with `web_fetch` for a plain read, or with `http_request` — there `action` is the HTTP method and
`url` the address, so a plain read is `http_request(action: "get", url: "…")`.

| Name | Signature | Notes |
| --- | --- | --- |
| `fetchPost` | `fetchPost(url, data?, cb?, headers?)` | Without `cb` you can `await` the kernel response, with `cb` it uses SiYuan's own callback style |
| `fetchSyncPost` | `fetchSyncPost(url, data?, headers?)` | POST over a synchronous XHR; it still returns a promise, so `await` it like `fetchPost` |
| `fetchGet` | `fetchGet(url, cb?)` | GET; without `cb` it is awaitable too |

Responses have the shape `{code, msg, data}`, and `code === 0` means success.

### 2.2 Messages, dialogs and pickers

| Name | Signature | Notes |
| --- | --- | --- |
| `showMessage` | `showMessage(text, timeout?, type?, id?)` | Native toast; `type` is `"info"` or `"error"`, and it returns the message id |
| `hideMessage` | `hideMessage(id?)` | Hides a toast |
| `confirm` | `confirm(title, text, onConfirm?, onCancel?)` / `confirm({title, text, confirm?, cancel?, isDelete?, mobileSheet?, …})` | Confirmation dialog; options form supports async `confirm` and mobile bottom sheet |
| `openInputDialog` | `openInputDialog({title, value, label?, type?, mobileSheet?, awaitConfirm?, onConfirm, …})` | Asks the user for a piece of text |
| `openMobileSheetDialog` | `openMobileSheetDialog({title?, content, mobileSheet?, …})` | Opens a bottom sheet on mobile, or a normal `Dialog` on desktop |
| `Dialog` | class | Build your own window: `new Dialog({title, width, content, beforeClose?, containerClassName?})`, then use `dialog.element` |
| `Menu` | class | Build your own menu: `new Menu()`, `menu.addItem({...})`, `menu.open({x, y})`, or `Menu.toggle({target, build, show})` |
| `Setting` | class | The settings-panel component (`open(name)` / `close()`) |
| `openSetting` | `openSetting(app)` | Opens SiYuan's **Settings** (starting on the Editor tab); open **this plugin's** panel with `plugin.openSetting()` |
| `openEmoji` | `openEmoji({position, selectedCB?})` | Icon panel; `selectedCB(emoji)` receives the picked icon |
| `openColorPicker` | `openColorPicker({value, title?, ownerPlugin, ownerElement, onPreview?, onPreviewEnd?})` | Built-in sRGB color picker (HEX/RGB); returns `{result, destroy()}` |
| `openDatePicker` | `openDatePicker({type, value?, min?, max?, step?, required?, title?, locale?, ownerPlugin, ownerElement})` | Built-in date/datetime-local/time picker; returns `{result, destroy()}` |
| `openAssetPicker` | `openAssetPicker({exts?, match?})` | Asset picker; resolves with `{path}` or `null` when cancelled |
| `openAttributePanel` | `openAttributePanel({data?, nodeElement?, focusName, protyle?})` | Block attribute panel; pass either `data` or `nodeElement` |

### 2.3 Tabs, windows and layout

| Name | Signature | Notes |
| --- | --- | --- |
| `openTab` | `openTab({app, doc?, asset?, pdf?, search?, card?, custom?, position?, …})` | Opens a document / asset / PDF / search / card / custom tab; a no-op on mobile, where `openMobileFileById` is the way to open a document |
| `openWindow` | `openWindow({doc?, width?, height?, alwaysOnTop?, …})` | Opens a new desktop window; a no-op on mobile |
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
| `toggleLeftDock` / `toggleRightDock` / `toggleBottomDock` | `toggleXxxDock(visible?)` | Shows / hides / toggles a whole dock bar; desktop only |
| `isLeftDockVisible` / `isRightDockVisible` / `isBottomDockVisible` | `isXxxDockVisible()` | Whether that dock bar is visible; desktop only |
| `expandDocTree` | `expandDocTree({id, isSetCurrent?})` | Expands and selects in the document tree (a notebook ID or a document ID) |
| `openDocTreeMenu` | `openDocTreeMenu({items, position?})` | Opens the native document/notebook context menu for one or more targets; resolves to `boolean` |

### 2.5 Editor, hotkeys and export

| Name | Signature | Notes |
| --- | --- | --- |
| `insertContent` | `insertContent({data, dataType?, editor?, range?})` | Inserts Markdown or HTML at the current or remembered selection of a visible editor; returns `{status}` |
| `setEditorFontSize` | `setEditorFontSize(fontSize, options?)` | Sets the editor font size, returning the effective one |
| `adjustEditorFontSize` | `adjustEditorFontSize(action, options?)` | Steps the font size up / down / back to default, returning the effective one |
| `globalCommand` | `globalCommand(command, app, range?, openOnly?)` | Runs a global command (`globalSearch`, `fileTree`…); the supported set differs per frontend |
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

Neither can be undone, so ask with `confirm` first — see 3.6.

### 2.8 Host objects, classes and constants

| Name | Notes |
| --- | --- |
| `app` | The SiYuan app object; `openTab`, `openSetting` and friends need it |
| `plugin` | This plugin instance — see 2.10 |
| `siyuan` | `window.siyuan`: config, notebooks, current language |
| `Lute` | The Lute parser |
| `Constants` | SiYuan's constants (asset extensions, channel names) |
| `platformUtils` | Platform helpers: `copyPlainText` / `writeText` / `readText`, `getStorageVal` / `setStorageVal` / `getLocalStorage`, `isMac` / `isIPhone` / `isIPad` / `isInIOS` / `isInAndroid` / `isHuawei` / `isOnlyMeta` / `isNotCtrl`, `openByMobile`, `sendNotification` / `cancelNotification`, `updateHotkeyTip` |
| `Protyle` / `ProtyleMethod` / `Plugin` | SiYuan's classes: editor, render helpers, plugin objects |

### 2.9 Context of this click (injected by this plugin)

| Name | Notes |
| --- | --- |
| `protyle` | The editor instance that contains this button block, `undefined` when it cannot be found |
| `blockID` | The block ID of the button block itself; a top bar quick action has no block context, so this is an empty string |
| `isMobile` | Whether this is the mobile frontend |
| `i18n` | This plugin's strings (for example `i18n.copied`) |

### 2.10 What else `plugin.` gives you

- **Storage**: `plugin.saveData` / `loadData` / `removeData`, under
  `data/storage/petal/button-in-siyuan/storage/` (since issue #25; older versions wrote straight into the
  plugin directory and are migrated on the next read); names may contain subdirectories but cannot escape
  with `..`.
- **Secrets and variables**: `plugin.getSecret(name)` / `plugin.getVariable(name)` — see 3.5.
- **Settings and identity**: `plugin.openSetting()`, `plugin.name` / `displayName` / `i18n` / `app`.
- **Events**: `plugin.eventBus.on / once / off / emit(...)`.
- **Lookups**: `plugin.models` / `docks` / `commands` / `getOpenedTab()`.
- **Registration methods** (`addTab` / `addDock` / `addCommand` / `addTopBar` and friends): what they register
  lives until the plugin unloads, so a button script should not call them.

## 3. Examples

Paste any of these into the button's inline `script` action, or into the file that a `file` action points at.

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
// Store an object: the storage file has no extension, a bare number is served as text and loadData
// resolves with a string ("1" + 1 gives "11").
const saved = (await plugin.loadData("click-count")) || {};
const next = (Number(saved.count) || 0) + 1;
await plugin.saveData("click-count", {count: next});
showMessage(`this button was clicked ${next} times`);
return next;
```

### 3.5 Reading a SiYuan secret or variable

Secrets and variables are readable from a script; a name that is not configured, or a non-administrator role,
gives an empty string. SiYuan stores secrets encrypted, but the frontend receives them as plain text, and the
per-secret allow-list only limits the kernel's own HTTP requests.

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

A toast cannot carry a question and the result window is not an input: when a click needs more than a message,
build the window yourself out of SiYuan's own classes. `new Dialog({…})` returns an object whose `element` is
the dialog's DOM; close it with `dialog.destroy()`, and give your nodes `data-bis` attributes so the lookups
never collide with SiYuan's own `data-type` dispatch.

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

The click handler returns before the user has answered: the script's own "result" is the window, not a value.
This is the one case where a button legitimately leaves something on screen every time it is clicked; the
result-window rule does not apply to it.

## 4. Caveats

- **Keep writes idempotent**: the script runs on every click, so appending or creating should be guarded by a
  timestamp or a check.
- **`exitSiYuan` / `lockScreen` cannot be undone**: `confirm` first; `lockScreen` does nothing in read-only mode
  or on a publish service.
- **Result window**: with the default `output` mode it opens when there is console output, a return value or an
  error; the modes in 1.1 (`@bis-output`) change that per script — `console`, for example, ignores a thrown error.
- **Two ways to call `fetchPost`**: `await fetchPost(url, data)` resolves with the response; `fetchPost(url, data, cb)`
  uses the callback, which only fires when `code >= 0`.
- **Read-only state**: write APIs are rejected in publish mode and read-only documents (`code` is not 0); check
  `window.siyuan.config.readonly` first.
- **Cross-origin**: on desktop with a local kernel `fetch("https://…")` works directly; with a remote kernel the
  usual same-origin rules apply.
- **Mobile**: `openTab` and `openWindow` are no-ops; `getActiveTab` / `getAllModels` / `getAllTabs` are
  `undefined`, and the dock helpers of 2.4 return `false`.
- **Plugin storage**: `plugin.loadData` may resolve with a string instead of an object — see 3.4.
- **Destructive calls**: `/api/block/deleteBlock`, `/api/filetree/removeDoc` and friends cannot be undone.
- **Debugging**: every `console` line also reaches the SiYuan console. Add a `debugger` statement when you need
  DevTools itself.
