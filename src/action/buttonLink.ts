import {fetchSyncPost} from "siyuan";
import type {IButtonConfig} from "../button/buttonBlock";
import {createLogger} from "../core/logger";
import {
    PLUGIN_NAME,
    SIDEBAR_BUTTONS_DIR,
    TOPBAR_DIR,
    isSafeJsonFileName,
} from "../core/pluginPaths";
import type {II18n} from "../i18nKeys";

const log = createLogger("buttonLink");

const BUTTON_BLOCK_TYPE = "button";
const SIYUAN_BLOCK_URI_RE = /^siyuan:\/\/blocks\/([^/?#\s]+)/i;

/** 按钮块链接指向的目标来源。 */
export type TButtonLinkTargetType = "block" | "topbar" | "sidebar";

/** 指向某个按钮（文档块、顶栏快捷操作或侧边栏按钮）的唯一标识。 */
export interface IButtonLinkRef {
    targetType: TButtonLinkTargetType;
    /** 文档块为块 ID；顶栏与侧边栏为对应目录下的完整文件名（含 `.json`）。 */
    target: string;
}

/** 解析按钮块链接失败的原因。 */
export type TButtonLinkErrorReason = "self" | "missing" | "invalid" | "nested" | "empty";

/** 解析按钮块链接的结果。`empty` 额外携带目标按钮标签，供编辑窗口预览使用。 */
export type TButtonLinkResolveResult =
    | {ok: true; config: IButtonConfig; label: string}
    | {ok: false; reason: "self" | "missing" | "invalid" | "nested"}
    | {ok: false; reason: "empty"; label: string};

/** 编辑窗口下拉列表中的单个候选按钮。 */
export interface IButtonLinkOption {
    value: string;
    label: string;
    isLink: boolean;
}

export type TParseButtonConfig = (content: string, defaultText: string) => IButtonConfig | undefined;

export const isButtonLinkTargetType = (value: unknown): value is TButtonLinkTargetType =>
    value === "block" || value === "topbar" || value === "sidebar";

/**
 * 规范化文档块 ID 输入：兼容直接粘贴 `siyuan://blocks/<id>`（含可选查询串或锚点），
 * 并去掉首尾空白。
 */
export const normalizeButtonLinkBlockID = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) {
        return "";
    }
    const match = trimmed.match(SIYUAN_BLOCK_URI_RE);
    if (!match) {
        return trimmed;
    }
    try {
        return decodeURIComponent(match[1]).trim();
    } catch {
        return match[1].trim();
    }
};

/** 按目标类型规范化标识。 */
export const normalizeButtonLinkTarget = (targetType: TButtonLinkTargetType, raw: string): string =>
    targetType === "block" ? normalizeButtonLinkBlockID(raw) : raw.trim();

export const isSameButtonLinkRef = (a: IButtonLinkRef | undefined, b: IButtonLinkRef): boolean =>
    Boolean(a && a.targetType === b.targetType && a.target === b.target);

/** 当多个候选项的显示文本相同时，给重名项附带 `(<value>)` 以便区分。 */
export const formatButtonLinkLabels = <T extends {value: string; label: string}>(items: ReadonlyArray<T>): T[] => {
    const counts = new Map<string, number>();
    for (const item of items) {
        counts.set(item.label, (counts.get(item.label) || 0) + 1);
    }
    return items.map((item) => (
        (counts.get(item.label) || 0) > 1
            ? {...item, label: `${item.label} (${item.value})`}
            : item
    ));
};

export const buttonLinkTargetTypeLabel = (i18n: II18n, targetType: TButtonLinkTargetType): string => {
    if (targetType === "block") {
        return i18n.buttonLinkTypeBlock;
    }
    if (targetType === "topbar") {
        return i18n.buttonLinkTypeTopBar;
    }
    return i18n.buttonLinkTypeSidebar;
};

export const buttonLinkErrorMessage = (i18n: II18n, reason: TButtonLinkErrorReason): string => {
    if (reason === "self") {
        return i18n.buttonLinkSelf;
    }
    if (reason === "invalid") {
        return i18n.buttonLinkInvalid;
    }
    if (reason === "nested") {
        return i18n.buttonLinkNested;
    }
    if (reason === "empty") {
        return i18n.buttonLinkEmpty;
    }
    return i18n.buttonLinkMissing;
};

const isPluginButtonInfo = (info: string) => {
    const separator = info.indexOf("/");
    if (separator < 1 || separator !== info.lastIndexOf("/") || separator === info.length - 1) {
        return false;
    }
    try {
        return decodeURIComponent(info.slice(0, separator)) === PLUGIN_NAME &&
            decodeURIComponent(info.slice(separator + 1)) === BUTTON_BLOCK_TYPE;
    } catch {
        return false;
    }
};

type TReadFileResult = {exists: true; content: string} | {exists: false};

/** 读取单个工作空间文本文件；404 返回 `{exists: false}`，其余失败抛出错误。 */
const readWorkspaceTextFile = async (path: string): Promise<TReadFileResult> => {
    const response = await fetch("/api/file/getFile", {
        method: "POST",
        body: JSON.stringify({path}),
    });
    if (response.status === 202 || !response.ok) {
        let code: number | undefined;
        let message = `${response.status} ${response.statusText}`;
        try {
            const payload = JSON.parse(await response.text()) as {code?: number; msg?: string};
            if (typeof payload.code === "number") {
                code = payload.code;
            }
            message = payload.msg || message;
        } catch (error) {
            log.debug("button link getFile error body is not JSON", {path, status: response.status, error});
        }
        if (code === 404 || response.status === 404) {
            return {exists: false};
        }
        throw new Error(message);
    }
    return {exists: true, content: await response.text()};
};

/** 解析顶栏或侧边栏的 JSON 按钮文件：必须是对象且至少含有一个合法字段。 */
const parseStoredButtonConfig = (
    content: string,
    defaultText: string,
    parseConfig: TParseButtonConfig,
    stripColor: boolean,
): IButtonConfig | undefined => {
    let source: unknown;
    try {
        source = JSON.parse(content);
    } catch {
        return undefined;
    }
    if (typeof source !== "object" || source === null || Array.isArray(source)) {
        return undefined;
    }
    if (stripColor) {
        const record = source as {text?: unknown; icon?: unknown; action?: unknown};
        if (typeof record.text !== "string" && typeof record.icon !== "string" && !record.action) {
            return undefined;
        }
    }
    const config = parseConfig(content, defaultText);
    if (!config) {
        return undefined;
    }
    return stripColor ? {text: config.text, icon: config.icon, action: config.action} : config;
};

type TTargetLoadResult =
    | {status: "ok"; config: IButtonConfig; label: string}
    | {status: "missing" | "invalid"};

const readRenderedBlockButton = (
    blockID: string,
    defaultText: string,
    parseConfig: TParseButtonConfig,
): {status: "ok"; config: IButtonConfig; label: string} | undefined => {
    if (typeof document === "undefined") {
        return undefined;
    }
    // 仅在编辑器正文 .protyle-wysiwyg 中查找自定义块：面包屑、文档树、大纲、反链等区域也有 data-node-id，
    // 不能把它们误判为「非按钮块」；未命中有效按钮块时一律返回 undefined，交给 SQL 精确判定。
    const nodes = document.querySelectorAll<HTMLElement>('.protyle-wysiwyg [data-type="NodeCustomBlock"][data-node-id]');
    for (const node of nodes) {
        if (node.getAttribute("data-node-id") !== blockID) {
            continue;
        }
        if (node.closest('[data-type="NodeBlockQueryEmbed"]')) {
            continue;
        }
        if (!isPluginButtonInfo(node.getAttribute("data-info") || "")) {
            continue;
        }
        const config = parseConfig(node.getAttribute("data-content") || "", defaultText);
        if (!config) {
            continue;
        }
        return {status: "ok", config, label: config.text || defaultText};
    }
    return undefined;
};

const isPluginButtonMarkdown = (markdown: string) => {
    const firstLine = markdown.trimStart().split(/\r?\n/, 1)[0].trim();
    return firstLine.startsWith(";;;") && isPluginButtonInfo(firstLine.slice(3).trim());
};

const readBlockButton = async (
    blockID: string,
    defaultText: string,
    parseConfig: TParseButtonConfig,
): Promise<TTargetLoadResult> => {
    // 优先读取当前已渲染 DOM，避免刚修改或刚插入的按钮块尚未刷新进 SQL 索引
    const fromDom = readRenderedBlockButton(blockID, defaultText, parseConfig);
    if (fromDom) {
        return fromDom;
    }
    const escapedID = blockID.replace(/'/g, "''");
    const response = await fetchSyncPost("/api/query/sql", {
        stmt: `SELECT type, content, markdown FROM blocks WHERE id = '${escapedID}' LIMIT 1`,
    }, undefined, false);
    if (response.code !== 0) {
        log.warn("failed to query target button block", {blockID, code: response.code, msg: response.msg});
        return {status: "missing"};
    }
    const rows = Array.isArray(response.data) ? response.data as Array<{
        type?: string;
        content?: string;
        markdown?: string;
    }> : [];
    const row = rows[0];
    if (!row) {
        return {status: "missing"};
    }
    if (row.type !== "custom" || typeof row.markdown !== "string" || !isPluginButtonMarkdown(row.markdown)) {
        log.debug("target block is not a button block", {
            blockID,
            type: row.type,
            markdownHead: typeof row.markdown === "string" ? row.markdown.trimStart().split(/\r?\n/, 1)[0].trim() : "",
        });
        return {status: "invalid"};
    }
    const config = parseConfig(row.content || "", defaultText);
    if (!config) {
        log.debug("target button block content cannot be parsed as button config", {blockID});
        return {status: "invalid"};
    }
    return {status: "ok", config, label: config.text || defaultText};
};

const readFileButton = async (
    targetType: "topbar" | "sidebar",
    fileName: string,
    defaultText: string,
    parseConfig: TParseButtonConfig,
): Promise<TTargetLoadResult> => {
    if (!isSafeJsonFileName(fileName)) {
        return {status: "invalid"};
    }
    const dir = targetType === "topbar" ? TOPBAR_DIR : SIDEBAR_BUTTONS_DIR;
    const result = await readWorkspaceTextFile(`${dir}/${fileName}`);
    if (!result.exists) {
        return {status: "missing"};
    }
    const config = parseStoredButtonConfig(result.content, defaultText, parseConfig, targetType === "topbar");
    if (!config) {
        return {status: "invalid"};
    }
    return {status: "ok", config, label: config.text || defaultText};
};

/**
 * 解析一个按钮块链接目标：仅允许单层链接，禁止指向自身或另一个按钮块链接。
 */
export const resolveButtonLink = async (
    targetType: TButtonLinkTargetType,
    target: string,
    options: {
        defaultText: string;
        topBarDefaultText: string;
        self?: IButtonLinkRef;
        parseConfig: TParseButtonConfig;
    },
): Promise<TButtonLinkResolveResult> => {
    const normalized = normalizeButtonLinkTarget(targetType, target);
    if (!normalized) {
        return {ok: false, reason: "missing"};
    }
    if (isSameButtonLinkRef(options.self, {targetType, target: normalized})) {
        return {ok: false, reason: "self"};
    }
    let loaded: TTargetLoadResult;
    try {
        loaded = targetType === "block"
            ? await readBlockButton(normalized, options.defaultText, options.parseConfig)
            : await readFileButton(
                targetType,
                normalized,
                targetType === "topbar" ? options.topBarDefaultText : options.defaultText,
                options.parseConfig,
            );
    } catch (error) {
        log.warn("failed to read button link target", {targetType, target: normalized, error});
        return {ok: false, reason: "missing"};
    }
    if (loaded.status !== "ok") {
        return {ok: false, reason: loaded.status};
    }
    if (loaded.config.action?.type === "buttonLink") {
        return {ok: false, reason: "nested"};
    }
    if (!loaded.config.action) {
        return {ok: false, reason: "empty", label: loaded.label};
    }
    return {ok: true, config: loaded.config, label: loaded.label};
};

/**
 * 读取顶栏快捷操作列表，供编辑窗口下拉选择（避免 editDialog 与 topBar 形成循环依赖）。
 */
export const loadTopBarLinkOptions = async (
    topBarDefaultText: string,
    parseConfig: TParseButtonConfig,
): Promise<IButtonLinkOption[]> => {
    const response = await fetchSyncPost("/api/file/readDir", {path: TOPBAR_DIR}, undefined, false);
    if (response.code !== 0) {
        log.debug("cannot list top bar directory for link options", {code: response.code, msg: response.msg});
        return [];
    }
    const entries = Array.isArray(response.data) ? response.data as Array<{name?: unknown; isDir?: unknown}> : [];
    const files = entries
        .filter((entry) => entry && !entry.isDir && typeof entry.name === "string" && isSafeJsonFileName(entry.name))
        .map((entry) => entry.name as string)
        .sort((a, b) => a.localeCompare(b));
    const options: IButtonLinkOption[] = [];
    for (const fileName of files) {
        try {
            const result = await readWorkspaceTextFile(`${TOPBAR_DIR}/${fileName}`);
            if (!result.exists) {
                continue;
            }
            const config = parseStoredButtonConfig(result.content, topBarDefaultText, parseConfig, true);
            if (!config) {
                continue;
            }
            options.push({
                value: fileName,
                label: config.text || topBarDefaultText,
                isLink: config.action?.type === "buttonLink",
            });
        } catch (error) {
            log.warn("cannot read top bar file for link options", {fileName, error});
        }
    }
    return options;
};
