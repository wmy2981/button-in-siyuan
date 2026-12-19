# 开发说明（button-in-siyuan）

面向本插件维护与二次开发。只记录「不说就会做错」的宿主限制、隐性契约与工程约定；`AGENTS.md` 已有的硬规则及代码里一眼可见的实现细节不再重复。

## 源码结构与依赖边界

```text
src/
├── index.ts            插件入口：生命周期、菜单、斜杠项、设置面板与顶栏
├── index.scss          插件全部自有样式（类名统一 bis- 前缀）
├── i18nKeys.ts         文案键类型，与 i18n/{en,zh-CN}.json 同键
├── types/              *.md、*.scss 与 siyuan 补充类型声明
├── core/               无界面基础设施：context、logger、settings、pluginPaths、pluginVersion、electron、siyuanRef
├── button/             按钮块本体：解析/渲染（buttonBlock）、自绘图标（buttonIcon）
├── action/             按钮执行动作：openLink、assetOpen、assetReference、commands、buttonLink
├── agent/              智能体：agentPrompt、agentSkill
├── script/             JavaScript 操作：执行、文件读写/信息、@bis-* 元数据、输出、存储、注入作用域、内置文档
├── editor/             CodeMirror 编辑器（codeEditor）与宿主 highlight.js 桥接（codeHighlight）
└── ui/                 窗口外壳与移动端行为：dialog、bottomSheet、mobileSwipe、safeMode、confirmDanger、discardChanges
    ├── dialogs/        业务对话框：editDialog、groupDialog、scriptFileDialog、commandPicker、icon
    └── managers/       管理窗与侧边栏：buttonManager、topBar、sidebar、sidebarStore
```

- `core/` 不依赖界面或 DOM；窗口与面板统一放 `ui/`（外壳在 `ui/` 根，业务弹窗在 `ui/dialogs/`，管理页与侧栏在 `ui/managers/`）。
- 跨模块调用走 `src/core/context.ts` 的 `IContext`（如 `openEditor` 由入口注入），避免渲染器与对话框循环引用。
- 文件名与模块同名（小驼峰）；文档、注释与日志中的路径引用写完整 `src/...`，不写裸文件名。
- 单元测试文件平铺在 `tests/<模块名>.test.ts`（不跟随 `src/` 子目录）。

## 文档、文案与日志

- **内置 JS 文档**：增删 `src/script/scriptApi.ts` 注入项必须同步 `docs/javascript.md` 与 `docs/javascript.zh-CN.md` 第 2 节；两份文档的代码块语言统一写 `javascript`，官方 API 链接保留 `{{siyuan-ref}}` 占位符（`scripts/check-docs.mjs` 强制校验）。
- **Agent 文档不写界面**：`docs/skill.md`、`docs/javascript.md` 及动态生成的 `references/icons.md` 会打包给 Agent，只写数据结构、工具调用与接口语义，不写插件菜单、对话框、设置项或编辑器界面（`docs/javascript.zh-CN.md` 面向用户，不在此限）。
- **i18n 与文案风格**：新增文案键须同步 `src/i18n/{en,zh-CN}.json` 与 `src/i18nKeys.ts`（`scripts/check-i18n.mjs` 校验）。文案客观简短，同类失败统一写成「…失败，详见控制台」。
- **日志**：模块内统一 `createLogger("<模块名>")`，日志文案用英文、源码注释用中文，不直接调 `console.log`。所有级别仅在调试模式开启时输出，启动日志须放在读完设置之后（`initSettings()`）。

## 宿主限制与实现约定

### 打包与构建

- `siyuan` 必须保持 external，bundle 必须保持 CommonJS（思源用 `eval` 执行插件，ESM 会直接 `SyntaxError`）。
- 集市图源改动后须重跑脚本：`assets/icon.svg` 用 `scripts/render-icon.mjs` 栅格化；`assets/preview.html` 的编辑器快照由 `scripts/snapshot-editor.mjs` 写入 `editor-css` / `editor-dom` 标记间（勿手改），再用 `scripts/render-preview.mjs` 渲染。
- 发版时 `plugin.json` 与 `package.json` 的 `version` 必须一致且高于最新 `v*` 标签（注意 `semver.Compare` 中 `3.8.6` > `3.8.6-alpha.5`）。

### 按钮块与内核接口

- **写回块内容**：渲染态下只能走宿主传入的 `setContent`（`updateButtonContent`），离线块才回落 `/api/block/updateBlock`。自行修改 `data-content` 提交事务会因 `data-editing` 标记被忽略而不刷新。
- **不破坏非本插件数据**：块内容无法识别为本插件配置时原样 `<pre>` 兜底，绝不覆写。
- **斜杠菜单项**：`id` 须借用宿主放行清单里的 `code`，否则主编辑器会过滤掉该项；桌面端表格单元格编辑器已关闭 `pluginExtensions`（宿主限制）。
- **SQL 必须写 `LIMIT`**：内核给 `/api/query/sql` 套了用户的搜索条数上限（默认 64），不写 `LIMIT` 会静默截断。
- **内核文件与 `fetchPost` 包装**：`src/script/scriptApi.ts` 对 `fetchPost` / `fetchGet` 做了 Promise 包装（不传回调时返回响应），勿删。脚本文件读写不走 `fetchPost`——`/api/file/getFile` 成功回裸字节、出错回 HTTP 202 JSON，而宿主对 `code < 0` 只弹提示不回调，拿不到 404；写接口须用 `fetchSyncPost(..., false)` 关掉 `processMessage`。
- **脚本路径与资源引用**：按钮 `file` 统一存工作空间完整路径（`data/assets/…` 或 `data/storage/petal/button-in-siyuan/scripts/…`），但内核 `IsAssetLinkDest` 只认 `assets/` 前缀，因此块属性 `custom-data-assets-button-in-siyuan` 存 `assets/…`；须在保存、渲染与插件加载三处对齐，避免被「清理未引用资源」误删。

### 按钮操作

- **链接与资源打开**：打开前必须向 `app.plugins` 的 `eventBus` 派发可取消的 `open-asset` / `open-link`（宿主未暴露），否则资源接管插件无法生效。非本地地址走 `platformUtils.openByMobile`，本地路径按 `isPreviewableAsset` 分流（禁用 `window.open`，`wnd.addTab(undefined)` 会破坏页签布局）；调用 `/api/asset/resolveAssetPath` 前须剥离 `#fragment` 与 `.pdf?page=`。
- **命令操作**：宿主无通用命令面板 API，仅覆盖 `keymap.general`（排除 `openContextMenu`、`commandPanel`、`agentChat`、`agentSend`）走 `globalCommand` 执行，以及 `app.plugins[].commands`；编辑器上下文类命令无公开入口，选择窗不展示宿主原始快捷键串。
- **智能体提示词**：宿主无填词 API，需通过 DOM 打开侧栏（已展开时勿重复点停靠栏图标，否则会收起）、用 Lute `Md2BlockDOM` 写入 protyle-lite（写纯文本会变字面量）且不主动聚焦输入框（避免移动端唤起软键盘重排）。新建对话与自动发送均为异步且可能静默失败，每步须确认 DOM 状态真的变化再继续。
- **脚本与 `@bis-*`**：每次执行前解析首个代码行前的 `//` 声明，门禁类取值非法一律 fail-closed，策略类回落默认；`@bis-timeout` 无法中断同步死循环。脚本的 `plugin.saveData/loadData/removeData` 经 `scriptStorage.ts` 代理到 `storage/` 子目录并绑定真实插件实例。

### 界面、对话框与移动端

- **按钮配色**：无自定义颜色时不加 `bis-button-color` 以与原生按钮一致；色板跳过 6（同主题主色）与 13（daylight 同底色）；颜色样式须同时覆盖不在 `.protyle-wysiwyg` 内的管理窗口预览。
- **关闭与确认**：关窗「放弃修改」确认须覆写实例 `dialog.destroy`（`disableClose` 挡不住 `Esc`），脏判断与保存共用 `currentConfig()`。危险确认统一用 `src/ui/confirmDanger.ts`（勿用宿主 `confirm`，其打开即 `focus()` 确认按钮且 `:focus` 与 `:hover` 同样式），用户数据一律走 `textContent`。
- **残留悬停与图标色**：编辑窗挂 `bis-editor-dialog`，在 `:focus:not(:focus-visible)` / `:focus-within:not(:focus-visible)` 下清除鼠标点击残留的悬停态与提示气泡；图标选择器悬浮/选中只换底色或描边，不改 `color`（以免覆盖 `currentColor` 图标）。
- **弹窗不抢焦点**：移动端宿主重写了 `HTMLElement.prototype.focus` 会直接拉起软键盘导致闪屏，设置面板须在 `open()` 同步期间临时按元素类型拦截（见 `src/index.ts`）。
- **文档定位**：跳转 `siyuan://blocks/<id>` 前须先关闭管理窗与设置面板（优先 `setting.close()`，旧宿主回落 `window.siyuan.dialogs`）。
- **图层预热、底部抽屉与安全模式**：
  - 对话框统一走 `createDialog()` 挂 `bis-dialog-warm` 预热合成层防闪旧帧；满屏页走 `makeFullscreenDialog()` 并在入场 400ms 后固定移除预热类（勿用 `transitionend`，双属性事件可能提前拆层）。
  - 移动端底部抽屉（`src/ui/bottomSheet.ts`）须等 `b3-dialog--open` 且视口/键盘稳定后再展示过渡，收起时清除行内 `transition`/`transform`；移动端侧栏横滑由 `src/ui/mobileSwipe.ts` 转发（宿主自定义块阻断冒泡，且移动端 `toggle*Dock` 恒返回 `false`）。
  - **安全模式（`src/ui/safeMode.ts`）**：移动端 App 在满屏窗口上叠开新对话框会卡死 WebView；开关默认关闭、仅存本机 `localStorage`（不随同步），开启时经 `hideWhileOpening()` 暂隐下层窗口，新增叠窗入口须接入。移动端抽屉与安全模式仅真机可复测。
- **CodeMirror 编辑器**：复用宿主 `window.hljs` 与代码主题样式表以与文档代码块颜色完全一致（`window.hljs` 缺席时离屏调 `ProtyleMethod.highlightRender` 触发加载）。组字与连打期间不重建着色装饰（停手 200ms 后在 `try/catch` 内重算，防吞字符）；容器从 `display: none` 切回可见时须调 `ICodeEditor.refresh()`。

### Agent 技能、设置与生命周期

- **Agent 技能**：冷启动 `plugin.onload` 早于宿主图标脚本，须等待 `iconDefaultScript`（第三方图标包还需 `iconScript`）就绪再生成 `references/icons.md`。`removeSkill` 依赖目录内存在 `SKILL.md`，正文被手删时须补写后再删；导出压缩包与文件须先落 `temp/export/` 供 `saveExportFile` 复制。
- **设置**：必须存成 JSON 对象（无扩展名文件由内核嗅探，裸数字会变字符串）；`confirmCallback` 返回 `saveSetting()` Promise 以适配 3.9+ `runPending`；下拉框不传 `direction`（交给宿主响应式布局）。
- **侧边栏与存储安全**：覆写 `onDataChanged` 刷新面板而不重载插件；`groups.json` 或按钮文件损坏时仅跳过，绝不自动覆盖或删除。
- **卸载与重载**：`onunload` 清理技能并调用 `resetScriptRuntimeState()` / `clearPluginVersionCache()` 保证重载幂等；`uninstall` 仅用 `plugin.removeData` 删除 `settings`（保留用户 `scripts/`、`storage/`、`topbar/`、`sidebar/`；裸调 `/api/file/removeFile` 会在卸载时触发本窗重载）。
