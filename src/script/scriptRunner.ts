import {getActiveEditor, getAllEditor, getBackend, getFrontend, showMessage} from "siyuan";
import type {IProtyle} from "siyuan";
import type {IContext} from "../core/context";
import {createLogger, isDebugEnabled} from "../core/logger";
import {readPluginVersion} from "../core/pluginVersion";
import {resolveSiyuanVersion} from "../core/siyuanRef";
import type {TOutputMode} from "../core/settings";
import {confirmAction} from "../ui/confirmDanger";
import {createScriptScope} from "./scriptApi";
import {
    findMissingPlugins,
    formatDuration,
    formatVersionRequirement,
    isScriptEnvironmentSupported,
    isVersionInRange,
    parseScriptMeta,
    UNSUPPORTED_VALUE,
    type TScriptContextMode,
} from "./scriptMeta";
import type {IScriptEntry, TScriptLevel} from "./scriptOutput";
import {showScriptOutput} from "./scriptOutput";

const log = createLogger("scriptRunner");

/** 会被捕获的 console 方法：执行期间临时接管，输出进结果弹窗。 */
const CONSOLE_LEVELS: TScriptLevel[] = ["log", "info", "debug", "warn", "error", "table", "dir"];

/** 全局互斥锁占位键（`@bis-lock global`）。 */
const GLOBAL_LOCK_KEY = "__global__";

/** 正在占用中的执行锁（含等待用户确认阶段，防止叠加确认窗与并发重入）。 */
const activeLocks = new Set<string>();

/** 按运行键记录上次正式开始执行的时间戳（毫秒），供 `@bis-cooldown` 判断。 */
const lastRunTimes = new Map<string, number>();

/** 卸载/重载插件或测试隔离时清理防重入锁与冷却记录。 */
export const resetScriptRuntimeState = () => {
    activeLocks.clear();
    lastRunTimes.clear();
};

/** 简单的 FNV-1a 32 位哈希：无 blockID/runKey 的内联脚本用它派生稳定的运行键，不在 Map 里保留源码全文。 */
const hashCode = (value: string): string => {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16);
};

const resolveRunKey = (options: {blockID: string; code: string; runKey?: string}): string => {
    if (options.runKey) {
        return options.runKey;
    }
    if (options.blockID) {
        return `block:${options.blockID}`;
    }
    return `inline:${hashCode(options.code)}:${options.code.length}`;
};

/** 检查指定编辑器实例是否处于只读或锁定状态。 */
const isEditorReadonly = (editor: {protyle?: Partial<IProtyle>} | undefined): boolean => {
    if (!editor?.protyle) {
        return false;
    }
    if (editor.protyle.disabled === true) {
        return true;
    }
    return editor.protyle.wysiwyg?.element?.getAttribute("data-readonly") === "true";
};

/**
 * 判定当前环境或目标文档是否处于只读/锁定状态（供 `@bis-readonly deny` 使用）：
 * 1. 全局只读（发布服务 / 只读模式 / 编辑器全局只读）一律视为只读；
 * 2. 按钮在文档内时，检查按钮块所在编辑器与 `data-readonly` 属性；
 * 3. 无按钮块元素且声明了 `@bis-context doc` 时，检查当前活跃编辑器是否锁定。
 */
const isScriptReadonly = (
    blockElement: HTMLElement | undefined,
    blockEditor: {protyle?: Partial<IProtyle>} | undefined,
    contextMode: TScriptContextMode | undefined,
): boolean => {
    if (window.siyuan?.config?.readonly === true || window.siyuan?.config?.editor?.readOnly === true) {
        return true;
    }
    if (blockElement) {
        if (blockElement.closest(".protyle-wysiwyg")?.getAttribute("data-readonly") === "true") {
            return true;
        }
        return isEditorReadonly(blockEditor || (contextMode === "doc" ? getActiveEditor() : undefined));
    }
    if (contextMode === "doc") {
        return isEditorReadonly(getActiveEditor());
    }
    return false;
};

/**
 * 按设置里的输出弹窗策略判断这次执行要不要弹结果弹窗。
 *
 * `output` 是插件一直以来的行为（有 console 输出、有返回值或出错才弹，都没有就静默）；
 * 其余策略是用户在设置面板里显式选的，所以即使把错误也关掉也照办，只是日志里会记下判定结果。
 */
export const shouldShowOutput = (mode: TOutputMode, options: {
    entries: IScriptEntry[];
    hasResult: boolean;
    hasFailure: boolean;
}) => {
    switch (mode) {
        case "always":
            return true;
        case "never":
            return false;
        case "console":
            return options.entries.length > 0;
        case "warn":
            return options.hasFailure ||
                options.entries.some((entry) => entry.level === "warn" || entry.level === "error");
        case "error":
            return options.hasFailure || options.entries.some((entry) => entry.level === "error");
        default:
            return options.entries.length > 0 || options.hasResult || options.hasFailure;
    }
};

export const formatValue = (value: unknown): string => {
    if (typeof value === "string") {
        return value;
    }
    if (value instanceof Error) {
        return value.stack || `${value.name}: ${value.message}`;
    }
    if (typeof value === "undefined") {
        return "undefined";
    }
    try {
        return JSON.stringify(value) || String(value);
    } catch (error) {
        return String(value);
    }
};

type TConsoleMethod = (...args: unknown[]) => void;

/**
 * 接管 console：执行期间所有输出按级别记到 entries，并把原始调用放回思源控制台（关掉调试模式时，
 * 控制台里就只有脚本自己写下的东西），返回恢复函数。`console.debug` 一档受调试模式控制：
 * 没开就整条丢掉，弹窗与控制台都不出现。
 */
const captureConsole = (entries: IScriptEntry[]) => {
    const target = console as unknown as Record<TScriptLevel, TConsoleMethod>;
    const originals = new Map<TScriptLevel, TConsoleMethod>();
    CONSOLE_LEVELS.forEach((level) => {
        const original = target[level];
        if (typeof original !== "function") {
            return;
        }
        originals.set(level, original.bind(console));
        target[level] = (...args: unknown[]) => {
            if (level === "debug" && !isDebugEnabled()) {
                return;
            }
            entries.push({level, text: args.map(formatValue).join(" ")});
            // 原样转回宿主控制台：参数不动，对象照旧可展开，table / dir 也保持各自的呈现
            originals.get(level)?.(...args);
        };
    });
    return () => {
        originals.forEach((method, level) => {
            target[level] = method;
        });
    };
};

/**
 * 执行按钮的 JavaScript 操作：解析 `@bis-*` 声明完成门禁/确认/锁/冷却/超时控制，
 * 注入思源接口（见 scriptApi.ts）、捕获 console 输出与返回值，连同错误一起显示在结果弹窗里（见 scriptOutput.ts）。
 */
export const runScript = async (context: IContext, options: {
    blockID: string;
    blockElement?: HTMLElement;
    code: string;
    /** 无 blockID 时（顶栏、侧边栏或脚本文件）用于 `@bis-lock` 与 `@bis-cooldown` 的稳定标识。 */
    runKey?: string;
}) => {
    // 1. 解析脚本开头的 @bis-* 声明
    const meta = parseScriptMeta(options.code);

    // 2. 前端 / 后端环境门禁
    if (!isScriptEnvironmentSupported(meta)) {
        log.info("the script is not available in this environment", {
            blockID: options.blockID,
            frontend: getFrontend(),
            backend: getBackend(),
            frontends: meta.frontends,
            backends: meta.backends,
        });
        showMessage(context.i18n.scriptUnavailable, 7000, "error");
        return;
    }

    // 3. 思源版本门禁（按需解析内核版本，未声明时不产生额外开销）
    if (meta.minVersion || meta.maxVersion) {
        const siyuanVersion = await resolveSiyuanVersion();
        const bounds = {min: meta.minVersion, max: meta.maxVersion};
        if (!isVersionInRange(siyuanVersion, bounds)) {
            log.info("the current SiYuan version does not satisfy script declaration", {
                blockID: options.blockID,
                siyuanVersion,
                ...bounds,
            });
            const requirement = formatVersionRequirement(bounds);
            const message = requirement
                ? context.i18n.scriptVersionUnsupported.replace("{{requirement}}", requirement)
                : context.i18n.scriptUnavailable;
            showMessage(message, 7000, "error");
            return;
        }
    }

    // 4. 本插件版本门禁（按需读取并缓存 plugin.json 中的 version）
    if (meta.minPluginVersion || meta.maxPluginVersion) {
        const pluginVersion = await readPluginVersion(context.plugin.name);
        const bounds = {min: meta.minPluginVersion, max: meta.maxPluginVersion};
        if (!isVersionInRange(pluginVersion, bounds)) {
            log.info("the current plugin version does not satisfy script declaration", {
                blockID: options.blockID,
                pluginVersion,
                ...bounds,
            });
            const requirement = formatVersionRequirement(bounds);
            const message = requirement
                ? context.i18n.scriptPluginVersionUnsupported.replace("{{requirement}}", requirement)
                : context.i18n.scriptUnavailable;
            showMessage(message, 7000, "error");
            return;
        }
    }

    // 5. 上下文门禁
    const blockEditor = options.blockElement
        ? getAllEditor().find((item) => item.protyle?.element?.contains(options.blockElement as Node))
        : undefined;
    if (meta.context === UNSUPPORTED_VALUE) {
        log.info("the script declared an unsupported context", {blockID: options.blockID});
        showMessage(context.i18n.scriptUnavailable, 7000, "error");
        return;
    }
    if (meta.context === "block" && !options.blockID) {
        log.info("the script requires a button block context");
        showMessage(context.i18n.scriptBlockRequired, 7000, "error");
        return;
    }
    if (meta.context === "doc") {
        const activeEditor = blockEditor || getActiveEditor();
        if (!activeEditor?.protyle?.block?.rootID) {
            log.info("the script requires an active document", {blockID: options.blockID});
            showMessage(context.i18n.scriptDocRequired, 7000, "error");
            return;
        }
    }

    // 6. 只读 / 文档锁定门禁
    if (meta.readonly === "deny" && isScriptReadonly(options.blockElement, blockEditor, meta.context)) {
        log.info("the script cannot run in read-only or locked state", {blockID: options.blockID});
        showMessage(context.i18n.scriptReadonlyBlocked, 7000, "error");
        return;
    }

    // 7. 依赖插件门禁
    if (meta.plugins.length > 0) {
        const missing = findMissingPlugins(meta.plugins, context.app?.plugins);
        if (missing.length > 0) {
            log.info("the script is missing required enabled plugins", {blockID: options.blockID, missing});
            showMessage(context.i18n.scriptMissingPlugins.replace("{{plugins}}", missing.join(", ")), 7000, "error");
            return;
        }
    }

    // 8. 冷却检查（只读判断，真正通过确认并开始执行时再写时间戳）
    const runKey = resolveRunKey(options);
    if (meta.cooldownMs) {
        const lastRun = lastRunTimes.get(runKey);
        if (lastRun !== undefined) {
            const remainingMs = meta.cooldownMs - (Date.now() - lastRun);
            if (remainingMs > 0) {
                const seconds = String(Math.ceil(remainingMs / 1000));
                log.info("the script is in cooldown", {blockID: options.blockID, runKey, remainingMs});
                showMessage(context.i18n.scriptCooldownActive.replace("{{seconds}}", seconds));
                return;
            }
        }
    }

    // 9. 防重入锁（在弹确认窗之前占锁，避免重复点击叠加多个确认框；取消或结束后在 finally 释放）
    const lockKey = meta.lock === "global"
        ? GLOBAL_LOCK_KEY
        : meta.lock === "self"
            ? runKey
            : undefined;
    if (lockKey) {
        if (activeLocks.has(lockKey)) {
            log.info("the script is already running", {blockID: options.blockID, lockMode: meta.lock, lockKey});
            showMessage(context.i18n.scriptAlreadyRunning);
            return;
        }
        activeLocks.add(lockKey);
    }

    try {
        // 10. 执行前二次确认
        if (meta.confirm) {
            const accepted = await confirmAction(context, {
                title: context.i18n.scriptConfirmTitle,
                tip: meta.confirm.message || context.i18n.scriptConfirmTip,
                confirm: context.i18n.scriptConfirmAction,
                danger: meta.confirm.danger,
            });
            if (!accepted) {
                log.info("script execution cancelled by user", {blockID: options.blockID, danger: meta.confirm.danger});
                return;
            }
        }

        if (meta.cooldownMs) {
            lastRunTimes.set(runKey, Date.now());
        }

        const entries: IScriptEntry[] = [];
        const scope = createScriptScope({
            plugin: context.plugin,
            app: context.app,
            i18n: context.i18n,
            isMobile: context.isMobile,
            blockID: options.blockID,
            blockElement: options.blockElement,
        });
        log.info("running the JavaScript action", {blockID: options.blockID, chars: options.code.length, api: scope.names.length});
        const restoreConsole = captureConsole(entries);
        const startedAt = Date.now();
        let result: unknown;
        let failure: unknown;
        try {
            // 用 async 包装，代码里既可以直接 return，也可以使用 await；
            // 思源接口作为形参注入，脚本里直接写 fetchPost(...)、protyle.insert(...) 即可
            const runner = new Function(...scope.names, `return (async () => {\n${options.code}\n})()`);
            if (meta.timeoutMs) {
                const timeoutMs = meta.timeoutMs;
                let timer: ReturnType<typeof setTimeout> | undefined;
                const execution = Promise.resolve().then(() => runner(...scope.values));
                // 若超时先触发且原脚本稍后 reject，静默吸收晚到的异常，避免产生 UnhandledPromiseRejection
                execution.catch(() => undefined);
                try {
                    result = await Promise.race([
                        execution,
                        new Promise<never>((_, reject) => {
                            timer = setTimeout(() => {
                                reject(new Error(context.i18n.scriptTimedOut.replace("{{timeout}}", formatDuration(timeoutMs))));
                            }, timeoutMs);
                        }),
                    ]);
                } finally {
                    if (timer !== undefined) {
                        clearTimeout(timer);
                    }
                }
            } else {
                result = await runner(...scope.values);
            }
        } catch (error) {
            failure = error;
        } finally {
            restoreConsole();
        }
        const detail = {
            blockID: options.blockID,
            ms: Date.now() - startedAt,
            consoleLines: entries.length,
            hasResult: typeof result !== "undefined",
        };
        if (typeof failure === "undefined") {
            log.info("JavaScript action finished", detail);
        } else {
            log.error("JavaScript action failed", {failure, ...detail});
        }
        // 弹不弹窗由设置里的策略决定；默认策略下「没有 return、没有 console 输出、也没有报错」保持静默 ——
        // 这种「点一下做件事」的按钮不该每次都被一个空弹窗挡住。
        const outputMode = meta.outputMode || context.getSettings().outputMode;
        if (!shouldShowOutput(outputMode, {
            entries,
            hasResult: typeof result !== "undefined",
            hasFailure: typeof failure !== "undefined",
        })) {
            log.debug("the output mode keeps the result dialog closed", {...detail, outputMode});
            return;
        }
        log.debug("showing the result dialog", {...detail, outputMode});
        showScriptOutput(context, {
            entries,
            result: typeof result === "undefined" ? undefined : formatValue(result),
            failure: typeof failure === "undefined" ? undefined : formatValue(failure),
        });
    } finally {
        if (lockKey) {
            activeLocks.delete(lockKey);
        }
    }
};
