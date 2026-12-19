import {getBackend, getFrontend} from "siyuan";
import {createLogger} from "../core/logger";
import {OUTPUT_MODES, type TOutputMode} from "../core/settings";

const log = createLogger("scriptMeta");

/** 只读/锁定状态下是否允许执行脚本。 */
export type TScriptReadonlyMode = "allow" | "deny";

/** 合法的 `@bis-readonly` 取值。 */
export const SCRIPT_READONLY_MODES: TScriptReadonlyMode[] = ["allow", "deny"];

/** 要求的执行上下文；非法值用占位符落入「拒绝执行」。 */
export type TScriptContextMode = "any" | "doc" | "block" | "__unsupported__";

/** 合法的 `@bis-context` 取值。 */
export const SCRIPT_CONTEXT_MODES: Array<"any" | "doc" | "block"> = ["any", "doc", "block"];

/** 防重入锁粒度。 */
export type TScriptLockMode = "none" | "self" | "global";

/** 合法的 `@bis-lock` 取值。 */
export const SCRIPT_LOCK_MODES: TScriptLockMode[] = ["none", "self", "global"];

/** 执行前二次确认声明。 */
export interface IScriptConfirm {
    /** true 使用危险操作确认样式（`b3-button--remove`） */
    danger: boolean;
    /** 自定义提示正文；空串表示使用默认提示文案 */
    message: string;
}

/**
 * 脚本可以在最前面用 `//` 注释声明运行行为（issue #21、issue #37）：
 *
 * ```javascript
 * // @bis-output error
 * // @bis-frontends desktop, mobile
 * // @bis-backends windows, linux
 * // @bis-min-version 3.8.6
 * // @bis-max-version 3.9.9
 * // @bis-min-plugin-version 0.5.0
 * // @bis-max-plugin-version 0.9.9
 * // @bis-readonly deny
 * // @bis-context doc
 * // @bis-plugins my-helper-plugin
 * // @bis-confirm-danger 确认要清空当前文档中的空块吗？
 * // @bis-lock self
 * // @bis-cooldown 2s
 * // @bis-timeout 15s
 * ```
 *
 * 只认脚本最前面的注释块（第一个非注释、非空行之前），写在代码中间不会被当成声明。
 * 门禁类声明遇到非法取值时按「拒绝执行」兜底，策略类声明遇到非法取值时记录警告并回落默认。
 */
export interface IScriptMeta {
    /** 未声明时 undefined，表示跟随插件设置。 */
    outputMode?: TOutputMode;
    /** 空数组表示没有限制（等同于 all）。 */
    frontends: string[];
    backends: string[];
    /** 最低/最高思源内核版本（含边界）；非法声明时为 `"__unsupported__"`。 */
    minVersion?: string;
    maxVersion?: string;
    /** 最低/最高本插件版本（含边界）；非法声明时为 `"__unsupported__"`。 */
    minPluginVersion?: string;
    maxPluginVersion?: string;
    /** 只读/锁定状态下是否允许执行；未声明等同于 `"allow"`。 */
    readonly?: TScriptReadonlyMode;
    /** 要求的执行上下文；未声明等同于 `"any"`，非法声明时为 `"__unsupported__"`。 */
    context?: TScriptContextMode;
    /** 依赖的已启用插件名列表（按原拼写保留、大小写不敏感去重）；空数组表示无依赖。 */
    plugins: string[];
    /** 执行前二次确认配置；未声明时为 undefined。 */
    confirm?: IScriptConfirm;
    /** 防重入锁粒度；未声明等同于 `"none"`。 */
    lock?: TScriptLockMode;
    /** 冷却时间（毫秒，正整数）；未声明表示无冷却限制。 */
    cooldownMs?: number;
    /** 异步执行超时时间（毫秒，正整数）；未声明表示无超时限制。 */
    timeoutMs?: number;
}

/** 思源集市包 `frontends` 字段的取值（见 plugin-sample 的 README 与宿主 loader）。 */
export const SCRIPT_FRONTENDS = [
    "all",
    "desktop",
    "desktop-window",
    "mobile",
    "browser-desktop",
    "browser-mobile",
];

/** 思源集市包 `backends` 字段的取值（与内核 bazaar.GetCurrentBackend 的返回值一致）。 */
export const SCRIPT_BACKENDS = [
    "all",
    "windows",
    "linux",
    "darwin",
    "docker",
    "android",
    "ios",
    "harmony",
];

/** 门禁声明出现非法取值时的占位符：匹配永远失败，避免写错条件反而绕过门禁。 */
export const UNSUPPORTED_VALUE = "__unsupported__";

/** 浏览器 `setTimeout` 的 32 位有符号毫秒上限（超过会溢出回 1ms）。 */
const MAX_DURATION_MS = 2_147_483_647;

/** 宽松匹配 SemVer 2.0.0（允许可选前导 `v` 与 `+build` 元数据）。 */
const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/i;

/** 时长字面量：正数 + 可选单位（ms / s / m，省略默认 ms）。 */
const DURATION_PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s|m)?$/i;

interface IParsedSemver {
    major: number;
    minor: number;
    patch: number;
    prerelease: string[];
    /** 规范化后的版本文本（不含前导 `v` 与构建元数据）。 */
    normalized: string;
}

const parseSemver = (raw: string): IParsedSemver | undefined => {
    const match = SEMVER_PATTERN.exec(raw.trim());
    if (!match) {
        return undefined;
    }
    const major = Number.parseInt(match[1], 10);
    const minor = Number.parseInt(match[2], 10);
    const patch = Number.parseInt(match[3], 10);
    const pre = match[4] ? match[4].split(".") : [];
    const normalized = pre.length ? `${major}.${minor}.${patch}-${pre.join(".")}` : `${major}.${minor}.${patch}`;
    return {major, minor, patch, prerelease: pre, normalized};
};

/**
 * 比较两个 SemVer 版本号（对齐 SemVer 2.0.0 与思源 `semver.Compare`）：
 * 返回 `-1` / `0` / `1`，任一侧非法时返回 `undefined`。
 *
 * 注意：`3.8.6` 大于 `3.8.6-alpha.5`；预发布段里纯数字按数值比、且小于含字母段。
 */
export const compareSemver = (left: string, right: string): number | undefined => {
    const a = parseSemver(left);
    const b = parseSemver(right);
    if (!a || !b) {
        return undefined;
    }
    if (a.major !== b.major) {
        return a.major < b.major ? -1 : 1;
    }
    if (a.minor !== b.minor) {
        return a.minor < b.minor ? -1 : 1;
    }
    if (a.patch !== b.patch) {
        return a.patch < b.patch ? -1 : 1;
    }
    if (a.prerelease.length === 0 && b.prerelease.length === 0) {
        return 0;
    }
    if (a.prerelease.length === 0) {
        return 1;
    }
    if (b.prerelease.length === 0) {
        return -1;
    }
    const count = Math.min(a.prerelease.length, b.prerelease.length);
    for (let i = 0; i < count; i++) {
        const segA = a.prerelease[i];
        const segB = b.prerelease[i];
        if (segA === segB) {
            continue;
        }
        const numA = /^\d+$/.test(segA);
        const numB = /^\d+$/.test(segB);
        if (numA && numB) {
            const diff = Number.parseInt(segA, 10) - Number.parseInt(segB, 10);
            if (diff !== 0) {
                return diff < 0 ? -1 : 1;
            }
            continue;
        }
        if (numA !== numB) {
            return numA ? -1 : 1;
        }
        return segA < segB ? -1 : 1;
    }
    if (a.prerelease.length === b.prerelease.length) {
        return 0;
    }
    return a.prerelease.length < b.prerelease.length ? -1 : 1;
};

/** 校验当前版本是否落在 `[min, max]` 闭区间内；无限制返回 true，非法声明或版本缺失返回 false。 */
export const isVersionInRange = (
    current: string | undefined,
    bounds: {min?: string; max?: string},
): boolean => {
    if (!bounds.min && !bounds.max) {
        return true;
    }
    if (bounds.min === UNSUPPORTED_VALUE || bounds.max === UNSUPPORTED_VALUE) {
        return false;
    }
    if (!current) {
        return false;
    }
    if (bounds.min) {
        const cmp = compareSemver(current, bounds.min);
        if (cmp === undefined || cmp < 0) {
            return false;
        }
    }
    if (bounds.max) {
        const cmp = compareSemver(current, bounds.max);
        if (cmp === undefined || cmp > 0) {
            return false;
        }
    }
    return true;
};

/** 格式化版本区间描述用于 Toast 提示；声明本身非法时返回 undefined。 */
export const formatVersionRequirement = (bounds: {min?: string; max?: string}): string | undefined => {
    if (bounds.min === UNSUPPORTED_VALUE || bounds.max === UNSUPPORTED_VALUE) {
        return undefined;
    }
    const parts: string[] = [];
    if (bounds.min) {
        parts.push(`>= ${bounds.min}`);
    }
    if (bounds.max) {
        parts.push(`<= ${bounds.max}`);
    }
    return parts.length ? parts.join(", ") : undefined;
};

/** 解析正时长（支持 `ms`、`s`、`m`，省略单位默认 `ms`）；非法、非正或溢出返回 undefined。 */
export const parseDurationMs = (raw: string): number | undefined => {
    const match = DURATION_PATTERN.exec(raw.trim());
    if (!match) {
        return undefined;
    }
    const amount = Number.parseFloat(match[1]);
    const unit = (match[2] || "ms").toLowerCase();
    const factor = unit === "m" ? 60_000 : unit === "s" ? 1000 : 1;
    const ms = Math.round(amount * factor);
    if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DURATION_MS) {
        return undefined;
    }
    return ms;
};

/** 把毫秒时长格式化成简短可读文本（用于超时报错信息）。 */
export const formatDuration = (ms: number): string => {
    if (ms >= 60_000 && ms % 60_000 === 0) {
        return `${ms / 60_000}m`;
    }
    if (ms >= 1000 && ms % 1000 === 0) {
        return `${ms / 1000}s`;
    }
    return `${ms}ms`;
};

const parseTargets = (value: string, allowed: string[]) => {
    const tokens = value.split(/[\s,，]+/).filter(Boolean).map((token) => token.toLowerCase());
    if (!tokens.length) {
        return [];
    }
    const valid = tokens.filter((token) => allowed.includes(token));
    return valid.length ? valid : [UNSUPPORTED_VALUE];
};

const parsePlugins = (value: string): string[] => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const token of value.split(/[\s,，]+/).filter(Boolean)) {
        const lower = token.toLowerCase();
        if (seen.has(lower)) {
            continue;
        }
        seen.add(lower);
        result.push(token);
    }
    return result;
};

const parseVersionBound = (key: string, value: string): string | undefined => {
    if (!value) {
        return undefined;
    }
    const parsed = parseSemver(value);
    if (parsed) {
        return parsed.normalized;
    }
    log.warn(`invalid @bis-${key} semver value, blocking execution`, {value});
    return UNSUPPORTED_VALUE;
};

/** 按照集市包的 `IsTargetSupported` 语义判断：空列表 = all，含 "all" 也 = all。 */
export const isTargetSupported = (targets: string[], current: string) =>
    targets.length === 0 || targets.includes("all") || targets.includes(current);

/** 找出脚本声明依赖但当前未启用的插件名（按大小写不敏感比对，保留声明中的原始拼写）。 */
export const findMissingPlugins = (
    required: readonly string[],
    loadedPlugins: ReadonlyArray<{name?: unknown}> | undefined,
): string[] => {
    if (!required.length) {
        return [];
    }
    const loaded = new Set<string>();
    for (const item of loadedPlugins || []) {
        if (typeof item?.name === "string" && item.name.trim()) {
            loaded.add(item.name.trim().toLowerCase());
        }
    }
    return required.filter((name) => !loaded.has(name.toLowerCase()));
};

/**
 * 从脚本开头的注释块里读声明。`//` 行、空行都跳过，遇到第一行真正的代码就停。
 */
export const parseScriptMeta = (code: string): IScriptMeta => {
    const meta: IScriptMeta = {frontends: [], backends: [], plugins: []};
    // 带 BOM 的文件（Windows 编辑器常见）第一行不是 `//`，先去掉 BOM 再找声明
    for (const line of code.replace(/^\uFEFF/, "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
            continue;
        }
        if (!trimmed.startsWith("//")) {
            break;
        }
        const match = /^\/\/\s*@bis-([a-z-]+)(?:\s+(.*))?$/i.exec(trimmed);
        if (!match) {
            continue;
        }
        const key = match[1].toLowerCase();
        const value = (match[2] || "").trim();
        switch (key) {
            case "output": {
                if (!value) {
                    continue;
                }
                const mode = value.toLowerCase() as TOutputMode;
                if (OUTPUT_MODES.includes(mode)) {
                    meta.outputMode = mode;
                } else {
                    log.warn("unknown @bis-output value, following the plugin setting", {value});
                }
                break;
            }
            case "frontends":
                meta.frontends = parseTargets(value, SCRIPT_FRONTENDS);
                break;
            case "backends":
                meta.backends = parseTargets(value, SCRIPT_BACKENDS);
                break;
            case "min-version":
                meta.minVersion = parseVersionBound(key, value);
                break;
            case "max-version":
                meta.maxVersion = parseVersionBound(key, value);
                break;
            case "min-plugin-version":
                meta.minPluginVersion = parseVersionBound(key, value);
                break;
            case "max-plugin-version":
                meta.maxPluginVersion = parseVersionBound(key, value);
                break;
            case "readonly": {
                if (!value) {
                    continue;
                }
                const mode = value.toLowerCase() as TScriptReadonlyMode;
                if (SCRIPT_READONLY_MODES.includes(mode)) {
                    meta.readonly = mode;
                } else {
                    log.warn("unknown @bis-readonly value, falling back to deny", {value});
                    meta.readonly = "deny";
                }
                break;
            }
            case "context": {
                if (!value) {
                    continue;
                }
                const mode = value.toLowerCase() as "any" | "doc" | "block";
                if (SCRIPT_CONTEXT_MODES.includes(mode)) {
                    meta.context = mode;
                } else {
                    log.warn("unknown @bis-context value, blocking execution", {value});
                    meta.context = UNSUPPORTED_VALUE;
                }
                break;
            }
            case "plugins":
                meta.plugins = parsePlugins(value);
                break;
            case "confirm":
                meta.confirm = {danger: false, message: value};
                break;
            case "confirm-danger":
                meta.confirm = {danger: true, message: value};
                break;
            case "lock": {
                if (!value) {
                    meta.lock = "self";
                    continue;
                }
                const mode = value.toLowerCase() as TScriptLockMode;
                if (SCRIPT_LOCK_MODES.includes(mode)) {
                    meta.lock = mode;
                } else {
                    log.warn("unknown @bis-lock value, ignoring", {value});
                }
                break;
            }
            case "cooldown": {
                if (!value) {
                    continue;
                }
                const ms = parseDurationMs(value);
                if (ms) {
                    meta.cooldownMs = ms;
                } else {
                    log.warn("invalid @bis-cooldown duration, ignoring", {value});
                }
                break;
            }
            case "timeout": {
                if (!value) {
                    continue;
                }
                const ms = parseDurationMs(value);
                if (ms) {
                    meta.timeoutMs = ms;
                } else {
                    log.warn("invalid @bis-timeout duration, ignoring", {value});
                }
                break;
            }
            default:
                log.debug("ignoring unknown @bis declaration", {key});
                break;
        }
    }
    return meta;
};

/** 当前前端/后端是否落在脚本声明的范围内。 */
export const isScriptEnvironmentSupported = (
    meta: Pick<IScriptMeta, "frontends" | "backends">,
    frontend = getFrontend(),
    backend = getBackend(),
) => isTargetSupported(meta.frontends, frontend) && isTargetSupported(meta.backends, backend);
