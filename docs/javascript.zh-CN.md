# 按钮块的 JavaScript 操作

按钮可以在思源前端页面里运行一段 JavaScript，并调用思源开放给插件（`petal`）的全部接口。编写、修改或排查任何内联脚本（`script`）与脚本文件（`file`）操作前，请先阅读本文。

## 目录

- **1. 脚本是怎么执行的** — 执行生命周期与点击上下文
  - **1.1** 内联脚本、`file` 操作与工作空间路径
  - **1.2** 选择输出通道（结果弹窗、Toast、自建窗口）
  - **1.3** 声明脚本行为（`@bis-*` 顶部注释）
- **2. 注入接口清单** — 内核 HTTP、弹窗与选择器、页签布局、侧栏、编辑器、平台、点击上下文、`plugin.*`
- **3. 示例** — 可直接运行的脚本片段（3.1–3.7）
- **4. 注意事项与检查清单** — 幂等性、安全、存储、移动端与远端限制

---

## 1. 脚本是怎么执行的

- **触发时机**：每次点击按钮都重新执行，内存状态不会在两次点击间保留；需要持久化数据时使用 `plugin.saveData()`（§2.10、§3.4）或写入笔记。
- **async 包装**：整段代码被包进 `async` 函数，可以直接使用顶层 `await`，也可以用 `return` 结束执行。
- **点击上下文**：文档按钮块会注入自身的 `blockID` 和所在编辑器 `protyle`。顶栏快捷操作与侧边栏按钮没有块上下文（`blockID` 为 `""`，`protyle` 为 `undefined`），需要当前文档时改用 `getActiveEditor()`。经由「按钮块链接」（`buttonLink`）转发执行时，脚本沿用被点击源按钮的 `blockID` 与 `protyle`。
- **调用内核接口**：`const response = await fetchPost("/api/…", {…})`，响应的 `response.code === 0` 才算成功。

### 1.1 内联脚本、`file` 操作与工作空间路径

按代码篇幅与复用需求选择操作类型：
- `{"type":"script","script":"…"}` — 直接存在按钮 JSON 里的内联代码，适合十几行以内的短脚本。
- `{"type":"file","file":"…"}` — 指向本地工作空间 `.js` 文件（或 `http(s)` 地址），每次点击都会重新读取，改文件即生效，适合多行或复用的脚本。

本地 `.js` 文件只允许放在**以下两个工作空间目录**里，且按钮的 `file` 字段必须写成**从工作空间根开始的完整相对路径**（与 `file` 工具、`/api/file/*` 口径一致）：

| 目录 | `file` 示例 | 适用场景 |
| --- | --- | --- |
| 资源目录 | `data/assets/my-script.js` | 作为思源资源索引并跟随资源同步。插件会自动维护块属性 `custom-data-assets-button-in-siyuan`（值写成内核资源扫描器识别的 `assets/my-script.js`），避免「清理未引用资源」误删，不要手动移除该属性。 |
| 插件 `scripts/` | `data/storage/petal/button-in-siyuan/scripts/my-script.js` | 不占用用户资源目录，但仍位于 `data/` 下、随工作空间同步。不算作资源，因此没有资源引用属性。 |

路径与文件规则：
- **不要再写短路径 `assets/…`**：旧按钮里的 `assets/my-script.js` 读取时会自动补全为 `data/assets/my-script.js`，但若把 `assets/my-script.js` 直接写给 `/api/file/putFile`，会在工作空间根目录建出一个多余的 `assets/` 目录，思源既不索引也不同步，按钮同样找不到它。脚本文件找不到时优先检查开头的 `data/`。
- **文件名限制**：必须以 `.js` 结尾，不能以 `.` 开头，不能包含 `..` 或 `/ \ : * ? " < > | ~ [ ] ( ) ! \` & { } = # % $ ; '`，且 UTF-8 字节长度不超过 180 字节。
- **远程 `http(s)` 地址**：每次点击都会重新下载（`cache: "no-store"`）。优先使用本地文件——远端内容可能被悄然修改，而脚本拥有读写当前工作空间笔记的完整权限。

### 1.2 选择输出通道

按钮会被反复点击，应按每个按钮的用途明确决定点击后向用户展示什么。三条通道各有分工、不能混用：

| 通道 | 用户看到什么 | 适用场景 |
| --- | --- | --- |
| `return <value>` 与 `console.log / info / debug / warn / error / table / dir` | 一个结果弹窗，汇总全部 console 输出、返回值与抛出的错误，支持一键复制纯文本；console 输出同时原样转交思源控制台（`console.debug` 仅在插件设置打开「调试模式」时输出）。 | 编写或调试脚本阶段，或输出结果较长需要复制。 |
| `showMessage(text, timeout?, type?, id?)` | 思源原生 Toast，自动消失（§2.2）。 | 长期留在笔记里的按钮，每次点击只需简短确认，无需手动关窗。 |
| `new Dialog({…})` | 自己构建的交互窗口（§3.7）。 | 点击后必须先向用户询问输入、选项或确认表单才能继续。 |

在默认 `@bis-output output` 策略下，只有产生 console 输出、返回非 `undefined` 值或抛出错误时才会弹出结果窗口，否则静默完成。Toast 与自建窗口不受 `@bis-output` 或插件输出弹窗设置影响。

```javascript
// 长期使用的按钮：每次点击弹一条 Toast，无需手动关闭结果窗口。
showMessage("已完成");

// 调试或需要复制长输出时，改用 console / return：
// console.log("已完成");
// return "已完成";
```

### 1.3 声明脚本行为（`@bis-*`）

脚本最前面（第一行代码之前）可以用 `//` 注释声明运行门禁、二次确认、并发控制与输出策略。写在代码中间不生效；同一声明重复出现时后者覆盖前者（`@bis-confirm` 与 `@bis-confirm-danger` 互相覆盖）：

| 声明 | 作用 | 取值 |
| --- | --- | --- |
| `// @bis-output <策略>` | 覆盖插件设置里的「JavaScript 输出弹窗」（策略见下表） | `always` / `output` / `console` / `warn` / `error` / `never` |
| `// @bis-frontends <列表>` | 允许运行的前端 | `all`、`desktop`、`desktop-window`、`mobile`、`browser-desktop`、`browser-mobile` |
| `// @bis-backends <列表>` | 允许运行的后端 | `all`、`windows`、`linux`、`darwin`、`docker`、`android`、`ios`、`harmony` |
| `// @bis-min-version <版本>` | 最低思源内核版本（含） | SemVer，如 `3.8.6`、`3.9.0-alpha.1`（允许前导 `v`） |
| `// @bis-max-version <版本>` | 最高思源内核版本（含） | SemVer |
| `// @bis-min-plugin-version <版本>` | 最低 `button-in-siyuan` 插件版本（含） | SemVer，如 `0.5.0` |
| `// @bis-max-plugin-version <版本>` | 最高 `button-in-siyuan` 插件版本（含） | SemVer |
| `// @bis-readonly <模式>` | 是否允许在只读模式或锁定文档下运行 | `allow`（默认）/ `deny` |
| `// @bis-context <模式>` | 要求的执行上下文 | `any`（默认）/ `doc`（需有当前文档）/ `block`（需为按钮块上下文） |
| `// @bis-plugins <列表>` | 依赖的已启用思源插件名（须全部加载） | 逗号或空格分隔的插件名，如 `sy-foo, sy-bar` |
| `// @bis-confirm [文案]` | 执行前弹出确认对话框 | 可选纯文本提示；留空使用默认提示 |
| `// @bis-confirm-danger [文案]` | 执行前弹出危险操作确认框（红色确认按钮） | 可选纯文本提示；留空使用默认提示 |
| `// @bis-lock [粒度]` | 防止上次未结束时重复触发 | `none`（默认）/ `self`（省略参数时默认）/ `global` |
| `// @bis-cooldown <时长>` | 同一按钮/脚本的冷却间隔 | 正时长，支持 `ms` / `s` / `m`（省略单位按 `ms`），如 `500ms`、`2s`、`1m` |
| `// @bis-timeout <时长>` | 异步执行超时时间 | 同 `@bis-cooldown` |

规则与限制：

- 列表类声明（`@bis-frontends`、`@bis-backends`、`@bis-plugins`）用逗号或空格分隔；不声明或写了 `all` 表示不限制。`@bis-frontends` / `@bis-backends` 与思源集市包同名字段一致。
- **门禁类声明**（`@bis-frontends`、`@bis-backends`、`@bis-min/max-version`、`@bis-min/max-plugin-version`、`@bis-readonly`、`@bis-context`、`@bis-plugins`）取值非法时一律按**拒绝执行**兜底（fail-closed）：不满足或非法时不执行代码、不弹结果弹窗，仅以 Toast 提示用户。
- **策略类声明**（`@bis-output`、`@bis-lock`、`@bis-cooldown`、`@bis-timeout`）取值非法时忽略并回落默认行为。
- **校验顺序**：环境 → 版本 → 上下文 → 只读 → 依赖插件 → 冷却 → 防重入锁 → 二次确认 → 执行。用户在确认框里取消时，立即释放锁且不记录冷却时间。
- **`@bis-timeout`** 超时会抛出超时错误（按 `@bis-output` 策略展示），同时释放锁并恢复 `console` 捕获。受 JavaScript 单线程限制，它只能中止对异步 Promise 的等待，无法打断同步死循环。

`@bis-output` 输出策略：

| 策略 | 弹出结果窗口的条件 |
| --- | --- |
| `always` | 每次执行都弹出 |
| `output`（默认） | 产生 console 输出、返回值或抛出错误 |
| `console` | 仅在产生 console 输出时弹出；单独抛出错误**不会**弹出 |
| `warn` | 产生 console `warn` / `error` 输出，或抛出错误 |
| `error` | 产生 console `error` 输出，或抛出错误 |
| `never` | 从不弹出 |

```javascript
// @bis-output error
// @bis-frontends desktop, mobile
// @bis-backends windows, linux, darwin
// @bis-min-version 3.8.6
// @bis-min-plugin-version 0.5.0
// @bis-readonly deny
// @bis-context doc
// @bis-confirm-danger 确认要对当前文档执行批处理吗？
// @bis-lock self
// @bis-cooldown 2s
// @bis-timeout 15s
return 1 + 1;
```

## 2. 注入接口清单

这些名字被注入成 async 函数的形参，脚本里直接可写；没列出的思源接口拿不到。签名与思源 `petal`（插件 API
声明）及宿主实现一致；标「桌面端」的只在桌面端可用 —— `getActiveTab` / `getAllModels` / `getAllTabs`
在移动端不存在（值为 `undefined`），§2.4 的停靠栏接口返回 `false`。

### 2.1 内核 HTTP 接口

下面三个函数是调用方式。**端点目录不在本文维护**：思源提供的每条路由都注册在内核的 `kernel/api/router.go`，
其中契约稳定的一批写在它的 `docs/API.zh-CN.md` 里。要查某个端点，读这两份 —— 插件会把链接里的标签换成你
正在用的思源版本，所以它们描述的就是本机这一版：

| 要查什么 | 读哪份 |
| --- | --- |
| 端点的路径、参数与返回体 | `https://gcore.jsdelivr.net/gh/siyuan-note/siyuan@{{siyuan-ref}}/docs/API.zh-CN.md` |
| 某条路由是否存在、用什么方法、挂了哪些中间件 | `https://gcore.jsdelivr.net/gh/siyuan-note/siyuan@{{siyuan-ref}}/kernel/api/router.go` |

jsdelivr CDN 连不上或取不到文件时，改用 GitHub 原文件地址：`https://raw.githubusercontent.com/siyuan-note/siyuan/{{siyuan-ref}}/`，路径其余部分不变。读取时可使用 `web_fetch` 或 `http_request(action: "get", url: "…")`。

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `fetchPost` | `fetchPost(url, data?, cb?, headers?)` | 不传 `cb` 时可 `await` 到内核响应；传了则按思源回调方式执行（仅在 `code >= 0` 时调用 `cb`） |
| `fetchSyncPost` | `fetchSyncPost(url, data?, headers?)` | 同步 XHR 的 POST，仍返回 Promise，按 `await` 使用即可 |
| `fetchGet` | `fetchGet(url, cb?)` | GET，不传 `cb` 时同样可 `await` |

响应格式为 `{code, msg, data}`，`code === 0` 才算成功。

### 2.2 提示、确认与对话框

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `showMessage` | `showMessage(text, timeout?, type?, id?)` | 原生 Toast；`type` 取 `"info"` 或 `"error"`，返回消息 id |
| `hideMessage` | `hideMessage(id?)` | 收起 Toast |
| `confirm` | `confirm(title, text, onConfirm?, onCancel?)` / `confirm({title, text, confirm?, cancel?, isDelete?, mobileSheet?, …})` | 确认对话框；对象形式支持异步 `confirm` 与移动端底部抽屉 |
| `openInputDialog` | `openInputDialog({title, value, label?, type?, mobileSheet?, awaitConfirm?, onConfirm, …})` | 让用户输入一段文本 |
| `openMobileSheetDialog` | `openMobileSheetDialog({title?, content, mobileSheet?, …})` | 移动端打开底部抽屉，桌面端以相同配置打开普通 `Dialog` |
| `Dialog` | 类 | 自建窗口：`new Dialog({title, width, content, beforeClose?, containerClassName?})`，用 `dialog.element` 取 DOM |
| `Menu` | 类 | 自建菜单：`new Menu()`、`menu.addItem({...})`、`menu.open({x, y})` 或 `Menu.toggle({target, build, show})` |
| `Setting` | 类 | 设置面板组件（`open(name)` / `close()`） |
| `openSetting` | `openSetting(app)` | 打开思源「设置」（默认「编辑器」页）；**本插件**的设置面板用 `plugin.openSetting()` |
| `openEmoji` | `openEmoji({position, selectedCB?})` | 图标面板，`selectedCB(emoji)` 拿选中图标 |
| `openColorPicker` | `openColorPicker({value, title?, ownerPlugin, ownerElement, onPreview?, onPreviewEnd?})` | 内置 sRGB 颜色选择器（HEX/RGB），返回 `{result, destroy()}` |
| `openDatePicker` | `openDatePicker({type, value?, min?, max?, step?, required?, title?, locale?, ownerPlugin, ownerElement})` | 内置日期/时间选择器，返回 `{result, destroy()}` |
| `openAssetPicker` | `openAssetPicker({exts?, match?})` | 资源选择器；选中给 `{path}`，取消给 `null` |
| `openAttributePanel` | `openAttributePanel({data?, nodeElement?, focusName, protyle?})` | 块属性面板；`data` 与 `nodeElement` 二选一 |

### 2.3 页签、窗口与布局

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `openTab` | `openTab({app, doc?, asset?, pdf?, search?, card?, custom?, position?, …})` | 打开文档 / 资源 / PDF / 搜索 / 卡片 / 自定义页签；移动端不生效（改用 `openMobileFileById`） |
| `openWindow` | `openWindow({doc?, width?, height?, alwaysOnTop?, …})` | 桌面端新开窗口；移动端不生效 |
| `openMobileFileById` | `openMobileFileById(app, id, action?)` | 移动端按块 ID 打开文档 |
| `getActiveEditor` | `getActiveEditor(wndActive?)` | 当前编辑器实例 |
| `getActiveTab` | `getActiveTab(wndActive?)` | 当前页签｜桌面端 |
| `getAllEditor` | `getAllEditor()` | 所有编辑器实例 |
| `getAllTabs` | `getAllTabs(type?)` | 所有页签，可按类型筛｜桌面端 |
| `getAllModels` | `getAllModels()` | 按类型分组的页签模型｜桌面端 |
| `getModelByDockType` | `getModelByDockType(type)` | 按类型取停靠栏实例 |
| `saveLayout` | `saveLayout(cb)` | 保存当前布局 |

### 2.4 侧栏与文档树

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `toggleLeftDock` / `toggleRightDock` / `toggleBottomDock` | `toggleXxxDock(visible?)` | 显示 / 隐藏 / 切换整条侧栏｜桌面端 |
| `isLeftDockVisible` / `isRightDockVisible` / `isBottomDockVisible` | `isXxxDockVisible()` | 该侧栏是否可见｜桌面端 |
| `expandDocTree` | `expandDocTree({id, isSetCurrent?})` | 在文档树里展开并定位（笔记本 ID 或文档 ID） |
| `openDocTreeMenu` | `openDocTreeMenu({items, position?})` | 打开文档树原生的文档/笔记本右键菜单，返回 `Promise<boolean>` |

### 2.5 编辑器、快捷键与导出

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `insertContent` | `insertContent({data, dataType?, editor?, range?})` | 在可见编辑器的当前或记忆选区插入 Markdown 或 HTML，返回 `{status}` |
| `setEditorFontSize` | `setEditorFontSize(fontSize, options?)` | 设置编辑器字号，返回生效值 |
| `adjustEditorFontSize` | `adjustEditorFontSize(action, options?)` | 放大 / 缩小 / 复位字号，返回生效值 |
| `globalCommand` | `globalCommand(command, app, range?, openOnly?)` | 执行全局命令（`globalSearch`、`fileTree` 等，各前端支持的命令不同） |
| `adaptHotkey` | `adaptHotkey(hotkey)` | 把快捷键文本适配到当前平台（macOS 变 `⌘`） |
| `saveExportFile` | `saveExportFile(uri, msgId?)` | 把内核导出的文件交给用户保存 |

### 2.6 运行平台

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `getFrontend` | `getFrontend()` | `"desktop"` / `"desktop-window"` / `"mobile"` / `"browser-desktop"` / `"browser-mobile"` |
| `getBackend` | `getBackend()` | `"windows"` / `"linux"` / `"darwin"` / `"docker"` / `"android"` / `"ios"` / `"harmony"` |

### 2.7 退出与锁屏

| 名字 | 签名 | 说明 |
| --- | --- | --- |
| `exitSiYuan` | `exitSiYuan(setCurrentWorkspace?)` | 退出思源；`setCurrentWorkspace` 默认 `true`，表示记住当前工作区 |
| `lockScreen` | `lockScreen()` | 锁屏；只读模式与发布服务下不生效 |

两项都不可撤销，只在明确需要时使用，且调用前先 `confirm`（示例见 §3.6）。

### 2.8 宿主的对象、类与常量

| 名字 | 说明 |
| --- | --- |
| `app` | 思源应用对象；`openTab`、`openSetting` 等接口需要它 |
| `plugin` | 本插件实例，见 §2.10 |
| `siyuan` | `window.siyuan`：配置、笔记本列表、当前语言 |
| `Lute` | Lute 解析器 |
| `Constants` | 思源常量表（扩展名、通道名等） |
| `platformUtils` | 平台工具：`copyPlainText` / `writeText` / `readText`、`getStorageVal` / `setStorageVal` / `getLocalStorage`、`isMac` / `isIPhone` / `isIPad` / `isInIOS` / `isInAndroid` / `isHuawei` / `isOnlyMeta` / `isNotCtrl`、`openByMobile`、`sendNotification` / `cancelNotification`、`updateHotkeyTip` |
| `Protyle` / `ProtyleMethod` / `Plugin` | 思源的类：编辑器、渲染方法、插件对象 |

### 2.9 本次点击的上下文（本插件注入）

| 名字 | 说明 |
| --- | --- |
| `protyle` | 当前按钮块所在的编辑器实例；顶栏快捷操作、侧边栏按钮或取不到时为 `undefined`。通过 `buttonLink` 转发时来自被点击的源按钮。 |
| `blockID` | 当前按钮块自己的块 ID；顶栏快捷操作与侧边栏按钮没有块上下文，此处为空串 `""`。通过 `buttonLink` 转发时来自被点击的源按钮。 |
| `isMobile` | 是否移动端 |
| `i18n` | 本插件的文案（例如 `i18n.copied`） |

### 2.10 插件实例上还能用的

- **存储**：`plugin.saveData` / `loadData` / `removeData`，落在
  `data/storage/petal/button-in-siyuan/storage/`（旧版本直接放在插件目录根，读取时会自动迁移）；名字可带子目录，但不能用 `..` 穿越出去。务必存成对象而不是裸值（§3.4）。
- **密钥与变量**：`plugin.getSecret(name)` / `plugin.getVariable(name)`，见 §3.5。
- **设置与身份**：`plugin.openSetting()`、`plugin.name` / `displayName` / `i18n` / `app`。
- **事件**：`plugin.eventBus.on / once / off / emit(...)`。
- **查询**：`plugin.models` / `docks` / `commands` / `getOpenedTab()`。
- **不要调用注册接口**（`addTab` / `addDock` / `addCommand` / `addTopBar` 等）：注册的 UI 要等插件卸载才消失，每次点击都会重复注册。

## 3. 示例

下面几段都可以直接粘贴到「编辑按钮块 → 按钮操作 → JavaScript」里，或写入 `file` 操作指向的 `.js` 文件。

### 3.1 最小示例：返回值 + console

```javascript
console.log("按钮被点了");
return 1 + 1;   // 弹窗里会显示：返回值: 2
```

### 3.2 调用内核接口并处理错误

```javascript
try {
    const response = await fetchPost("/api/block/getBlockInfo", {id: blockID});
    if (response.code !== 0) {
        showMessage(response.msg || "读取失败", 7000, "error");
        return "读取失败";
    }
    console.log("所在文档：", response.data.rootTitle);
    return response.data.rootTitle;
} catch (error) {
    console.error("接口调用异常", error);
    return `异常：${error.message}`;
}
```

### 3.3 在当前文档末尾追加一段内容

```javascript
const editor = protyle || getActiveEditor();
const rootID = editor?.protyle?.block?.rootID;
if (!rootID) {
    return "没有找到当前文档";
}
const response = await fetchPost("/api/block/appendBlock", {
    dataType: "markdown",
    data: `> 由按钮追加于 ${new Date().toLocaleString()}`,
    parentID: rootID,   // 文档本身就是父块，内容会加在它最后
});
if (response.code !== 0) {
    return `追加失败：${response.msg}`;
}
showMessage("已追加到文档末尾");
return "已追加";
```

### 3.4 记住点击次数（插件私有数据）

```javascript
// 存成对象：存储文件没有扩展名，裸数字会被当成文本，loadData 回来的是字符串（"1" + 1 = "11"）。
const saved = (await plugin.loadData("click-count")) || {};
const next = (Number(saved.count) || 0) + 1;
await plugin.saveData("click-count", {count: next});
showMessage(`这个按钮被点了 ${next} 次`);
return next;
```

### 3.5 读取思源的密钥与变量

<kbd>设置</kbd> > <kbd>密钥和变量</kbd> 里的条目可以直接读；名字没配置、或当前不是管理员角色时返回空字符串。
密钥在内核侧加密存储，前端收到的是明文，「允许主机」只约束内核自己发出的 HTTP 请求。

```javascript
const token = plugin.getSecret("api_token");
const host = plugin.getVariable("api_host");
if (!token || !host) {
    return "请先在 设置 - 密钥和变量 里配置 api_token 与 api_host";
}
const response = await fetch(`https://${host}/ping`, {headers: {Authorization: `Bearer ${token}`}});
return response.status;
```

### 3.6 退出思源或锁屏

```javascript
confirm("退出思源？", "未保存的输入可能丢失。", () => exitSiYuan());
// 锁屏同理：confirm("锁屏？", "", () => lockScreen());
return "等待确认";
```

### 3.7 自建窗口

点击后需要先获取用户输入时，用 `new Dialog({…})` 自建窗口；用 `dialog.destroy()` 关闭，并给自己的节点加上
`data-bis` 属性，避免与思源自身的 `data-type` 事件派发键冲突。

```javascript
const dialog = new Dialog({
    title: "追加一行",
    width: "520px",
    content: `<div class="b3-dialog__content">
    <div class="ft__on-surface">要追加的文本</div>
    <div class="fn__hr--small"></div>
    <input class="b3-text-field fn__block" data-bis="text" value="来自按钮">
    <div class="fn__hr"></div>
    <label class="fn__flex">
        <span class="fn__flex-1 ft__on-surface">完成后弹一条 Toast</span>
        <input type="checkbox" class="b3-switch fn__flex-center" data-bis="toast" checked>
    </label>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-bis="cancel">取消</button>
    <div class="fn__space"></div>
    <button class="b3-button b3-button--text" data-bis="confirm">追加</button>
</div>`,
});
const field = (type) => dialog.element.querySelector(`[data-bis="${type}"]`);
field("cancel").addEventListener("click", () => dialog.destroy());
field("confirm").addEventListener("click", async () => {
    const rootID = (protyle || getActiveEditor())?.protyle?.block?.rootID;
    if (!rootID) {
        showMessage("没有找到当前文档", 7000, "error");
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
        showMessage("已追加");
    }
});
```

点击处理函数在用户作答之前就返回了：此时窗口本身就是本次点击的「结果」，`@bis-output` 与插件设置里的「JavaScript 输出弹窗」都不会影响自建窗口。

## 4. 注意事项与检查清单

- **写操作要幂等**：脚本在每次点击时都会执行，追加、新建类逻辑应先检查或附带时间戳；会创建或删除笔记的脚本，提前提醒用户备份。
- **破坏性与不可逆接口**：`/api/block/deleteBlock`、`/api/filetree/removeDoc` 无法撤销，请配合 `@bis-confirm-danger` 或 `confirm(...)`；`exitSiYuan()` 与 `lockScreen()` 仅在明确要求时使用并务必先 `confirm(...)`（只读与发布服务下 `lockScreen` 不生效）。
- **输出通道卫生**：按按钮用途选择结果弹窗、`showMessage` 或 `new Dialog`（§1.2），不要在只需 Toast 的长期按钮里残留调试用的 `console.log` 或 `return`。注意 `@bis-output console` 与 `never`（以及对应的插件设置）在脚本抛错时也不会弹出结果窗口。
- **脚本文件核对**：`file` 操作应确认路径以 `data/assets/` 或 `data/storage/petal/button-in-siyuan/scripts/`（或 `https://`）开头、以 `.js` 结尾且实际可读。
- **插件存储**：调用 `plugin.saveData(...)` 时务必传对象（如 `{count: n}`），不要存裸数字或字符串——存储文件没有扩展名，裸值经 `plugin.loadData` 读回时会变成字符串（§3.4）。
- **`fetchPost` 的两种写法**：`await fetchPost(url, data)` 总是解析为 `{code, msg, data}`；回调写法 `fetchPost(url, data, cb)` 仅在 `code >= 0` 时调用 `cb`。
- **只读与锁定状态**：发布服务、全局只读与锁定文档下写接口会返回非 `0` 的 `code`；可声明 `// @bis-readonly deny` 或先检查 `window.siyuan.config.readonly`。
- **跨域**：桌面端连本地内核时可直接 `fetch("https://…")`；连远程内核时受浏览器同源策略限制。
- **移动端差异**：`openTab`、`openWindow` 是空实现，`getActiveTab` / `getAllModels` / `getAllTabs` 为 `undefined`，§2.4 的停靠栏接口返回 `false`。
- **调试**：所有 `console` 输出都会同时原样转交到思源控制台并记录到结果弹窗（`console.debug` 仅在插件设置打开「调试模式」后输出）；需要在开发者工具中断点调试时加入 `debugger`。
