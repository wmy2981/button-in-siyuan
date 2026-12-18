import {fetchSyncPost} from "siyuan";
import type {APIFormData, PutFileRequestInput} from "siyuan";
import type {IButtonConfig} from "../../button/buttonBlock";
import {parseButtonConfig} from "../../button/buttonBlock";
import {createLogger} from "../../core/logger";
import {SIDEBAR_BUTTONS_DIR, SIDEBAR_GROUPS_PATH} from "../../core/pluginPaths";

const log = createLogger("sidebarStore");

/** 各区域折叠状态只存本机（localStorage），不跟随工作空间同步。 */
export const SIDEBAR_COLLAPSED_KEY = "button-in-siyuan/sidebar-collapsed";

/** 固定区域的折叠键（普通分组统一加 `group:` 前缀，避免与用户 ID 冲突）。 */
export const CURRENT_NOTE_SECTION_KEY = "current";
export const UNGROUPED_SECTION_KEY = "ungrouped";
export const groupSectionKey = (groupId: string) => `group:${groupId}`;

const SIDEBAR_BUTTON_EXT = ".json";
const SIDEBAR_GROUPS_FILE_NAME = "groups.json";

export type TSidebarScopeType = "global" | "notebook" | "document" | "documentTree";

export type TSidebarScope =
    | {type: "global"}
    | {type: "notebook"; notebookId: string}
    | {type: "document"; documentId: string}
    | {type: "documentTree"; documentId: string};

export const GLOBAL_SCOPE: TSidebarScope = {type: "global"};

export interface ISidebarButton {
    id: string;
    /** 位于 `sidebar/buttons/` 下的完整文件名（含 `.json`）；保留大小写与自定义文件名。 */
    fileName?: string;
    /** 同分组（或未分组）内的可选排序权重，越小越靠前；缺省按文件名排序。 */
    order?: number;
    /**
     * 读取时文件声明了 `groupId`，但 `groups.json` 中不存在该分组（例如 `groups.json` 损坏或分组被删）。
     * 运行时回落到「未分组」展示，同时保留原 `groupId`：只要用户未主动编辑或移动该按钮，落盘时不改写它。
     */
    missingGroupId?: string;
    config: IButtonConfig;
}

export interface ISidebarGroupMeta {
    id: string;
    name: string;
    scope: TSidebarScope;
}

export interface ISidebarGroup extends ISidebarGroupMeta {
    buttons: ISidebarButton[];
}

export interface ISidebarData {
    groups: ISidebarGroup[];
    ungrouped: ISidebarButton[];
}

export interface IParsedSidebarButtonFile {
    groupId: string;
    order?: number;
    config: IButtonConfig;
}

export interface ISidebarStoredFile {
    /** 盘上实际读到或上次写入的原文，用于计算整目录签名。 */
    raw: string;
    /** 规范化序列化结果，用于增量保存比对（避免仅因 Agent 缩进不同而重写未改动文件）。 */
    canonical: string;
}

/** 侧边栏存储目录的最近一次同步快照，用于变更检测、增量写入与损坏文件保护。 */
export interface ISidebarStorageSnapshot {
    signature: string;
    /** `groups.json` 的原文；文件尚不存在时为 `undefined`。 */
    groupsRaw?: string;
    /** `groups.json` 的规范化序列化结果；损坏或不存在时为 `undefined`。 */
    groupsCanonical?: string;
    /** 上次读取时 `groups.json` 是否损坏；损坏时拒绝覆写，避免冲掉可恢复的分组配置。 */
    groupsCorrupted: boolean;
    /** 成功解析、归插件管理的按钮文件（key 为 `sidebar/buttons/` 下的文件名）。 */
    buttonFiles: Record<string, ISidebarStoredFile>;
    /** 读取失败或内容非法的 `.json` 文件（key 为文件名，value 为原文或错误标记）；永不自动删除或覆盖。 */
    skippedFiles: Record<string, string>;
}

export interface ISidebarLoadResult {
    data: ISidebarData;
    snapshot: ISidebarStorageSnapshot;
}

export interface ISidebarSaveResult {
    data: ISidebarData;
    snapshot: ISidebarStorageSnapshot;
}

/** 部分写盘/删盘失败时抛出，附带已成功落盘部分的快照以便调用方保持与磁盘一致。 */
export class SidebarSaveError extends Error {
    readonly snapshot: ISidebarStorageSnapshot;

    constructor(message: string, snapshot: ISidebarStorageSnapshot, cause?: unknown) {
        super(message);
        this.name = "SidebarSaveError";
        this.snapshot = snapshot;
        if (cause !== undefined) {
            (this as Error & {cause?: unknown}).cause = cause;
        }
    }
}

export interface IActiveDoc {
    rootID: string;
    notebookId: string;
    /** 文档在笔记本内的存储路径，例如 `/20240101-a/20240102-b.sy`。 */
    path: string;
    title: string;
}

export interface IDocTargetInfo {
    id: string;
    name: string;
}

export type TScopeMatchStatus = "matched" | "unmatched" | "invalid";

export const emptySidebarData = (): ISidebarData => ({groups: [], ungrouped: []});

const computeSnapshotSignature = (snapshot: Omit<ISidebarStorageSnapshot, "signature">): string => {
    const buttons = Object.keys(snapshot.buttonFiles)
        .sort((a, b) => a.localeCompare(b))
        .map((fileName) => [fileName, snapshot.buttonFiles[fileName].raw]);
    const skipped = Object.keys(snapshot.skippedFiles)
        .sort((a, b) => a.localeCompare(b))
        .map((fileName) => [fileName, snapshot.skippedFiles[fileName]]);
    return JSON.stringify({
        groupsRaw: snapshot.groupsRaw ?? null,
        groupsCorrupted: snapshot.groupsCorrupted,
        buttons,
        skipped,
    });
};

const finalizeSnapshot = (base: Omit<ISidebarStorageSnapshot, "signature">): ISidebarStorageSnapshot => ({
    ...base,
    signature: computeSnapshotSignature(base),
});

export const emptySidebarSnapshot = (): ISidebarStorageSnapshot => finalizeSnapshot({
    groupsRaw: undefined,
    groupsCanonical: undefined,
    groupsCorrupted: false,
    buttonFiles: {},
    skippedFiles: {},
});

const cloneSnapshot = (snapshot: ISidebarStorageSnapshot): Omit<ISidebarStorageSnapshot, "signature"> => ({
    groupsRaw: snapshot.groupsRaw,
    groupsCanonical: snapshot.groupsCanonical,
    groupsCorrupted: snapshot.groupsCorrupted,
    buttonFiles: {...snapshot.buttonFiles},
    skippedFiles: {...snapshot.skippedFiles},
});

/** 校验 `sidebar/buttons/` 下的单层 `.json` 文件名，拒绝路径穿越与空主名。 */
export const isSafeButtonFileName = (name: string) =>
    name.length > SIDEBAR_BUTTON_EXT.length
    && name.toLowerCase().endsWith(SIDEBAR_BUTTON_EXT)
    && !name.includes("/")
    && !name.includes("\\")
    && !name.includes("\0")
    && name !== "."
    && name !== "..";

const buttonStemFromFileName = (fileName: string) => fileName.slice(0, -SIDEBAR_BUTTON_EXT.length);

export const sidebarButtonPath = (fileName: string) => {
    if (!isSafeButtonFileName(fileName)) {
        throw new Error(`unsafe sidebar button file name: ${fileName}`);
    }
    return `${SIDEBAR_BUTTONS_DIR}/${fileName}`;
};

export const cloneButtonConfig = (config: IButtonConfig): IButtonConfig => ({
    text: config.text,
    icon: config.icon,
    ...(typeof config.color === "number" ? {color: config.color} : {}),
    ...(config.action ? {action: {...config.action}} : {}),
});

const cloneSidebarButton = (button: ISidebarButton): ISidebarButton => ({
    id: button.id,
    ...(button.fileName ? {fileName: button.fileName} : {}),
    ...(typeof button.order === "number" && Number.isFinite(button.order) ? {order: button.order} : {}),
    ...(button.missingGroupId ? {missingGroupId: button.missingGroupId} : {}),
    config: cloneButtonConfig(button.config),
});

export const cloneSidebarData = (data: ISidebarData): ISidebarData => ({
    groups: data.groups.map((group) => ({
        id: group.id,
        name: group.name,
        scope: {...group.scope},
        buttons: group.buttons.map(cloneSidebarButton),
    })),
    ungrouped: data.ungrouped.map(cloneSidebarButton),
});

let fallbackCounter = 0;

/** 生成不与已有集合重复的 ID；优先用思源按时间有序的 `Lute.NewNodeID`。 */
export const createSidebarId = (existing: Set<string> = new Set()) => {
    const base = window.Lute?.NewNodeID?.() || `${Date.now()}-${++fallbackCounter}`;
    let candidate = base;
    let suffix = 2;
    while (existing.has(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix++;
    }
    return candidate;
};

const collectGroupIds = (data: ISidebarData) => new Set(data.groups.map((group) => group.id));

const collectButtonIds = (data: ISidebarData) => {
    const ids = new Set<string>();
    data.groups.forEach((group) => group.buttons.forEach((button) => ids.add(button.id)));
    data.ungrouped.forEach((button) => ids.add(button.id));
    return ids;
};

/** 生成唯一且合法的 ID；原始值为空或重复时回落到确定性兜底值。 */
const resolveUniqueId = (raw: unknown, used: Set<string>, fallbackPrefix: string) => {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    let candidate = trimmed || fallbackPrefix;
    let suffix = 2;
    while (used.has(candidate)) {
        candidate = `${trimmed || fallbackPrefix}-${suffix}`;
        suffix++;
    }
    used.add(candidate);
    return candidate;
};

const sanitizeFileStem = (raw: string) => {
    const cleaned = raw.trim().replace(/[/\\\0]+/g, "-").replace(/^\.+$/, "");
    return cleaned || "button";
};

const allocateFileName = (preferredStem: string, preferredFileName: string | undefined, claimedLower: Set<string>) => {
    if (preferredFileName && isSafeButtonFileName(preferredFileName) && !claimedLower.has(preferredFileName.toLowerCase())) {
        claimedLower.add(preferredFileName.toLowerCase());
        return preferredFileName;
    }
    const stem = sanitizeFileStem(preferredStem);
    let candidate = `${stem}${SIDEBAR_BUTTON_EXT}`;
    let suffix = 2;
    while (claimedLower.has(candidate.toLowerCase())) {
        candidate = `${stem}-${suffix}${SIDEBAR_BUTTON_EXT}`;
        suffix++;
    }
    claimedLower.add(candidate.toLowerCase());
    return candidate;
};

const parseScope = (raw: unknown): TSidebarScope => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return {type: "global"};
    }
    const record = raw as {type?: unknown; notebookId?: unknown; documentId?: unknown};
    if (record.type === "notebook") {
        return {type: "notebook", notebookId: typeof record.notebookId === "string" ? record.notebookId.trim() : ""};
    }
    if (record.type === "document") {
        return {type: "document", documentId: typeof record.documentId === "string" ? record.documentId.trim() : ""};
    }
    if (record.type === "documentTree") {
        return {type: "documentTree", documentId: typeof record.documentId === "string" ? record.documentId.trim() : ""};
    }
    return {type: "global"};
};

const parseOrder = (raw: unknown): number | undefined =>
    typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;

/**
 * 解析 `sidebar/groups.json` 原文。
 *
 * 规范形态为 `{"groups": [...]}`，也兼容 Agent 直接写入的顶层数组 `[...]`。
 * 顶层不是合法 JSON / 非对象且非数组 / `groups` 非数组时返回 `undefined`（调用方标记损坏且不覆写）；
 * 单条分组非法时跳过该条，保留其余分组。
 */
export const parseSidebarGroups = (content: string): ISidebarGroupMeta[] | undefined => {
    if (!content.trim()) {
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch (error) {
        log.warn("sidebar groups.json is not valid JSON", {error});
        return undefined;
    }
    let rawGroups: unknown;
    if (Array.isArray(parsed)) {
        rawGroups = parsed;
    } else if (typeof parsed === "object" && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        if (record.groups === undefined) {
            if (Object.keys(record).length === 0) {
                return [];
            }
            log.warn("sidebar groups.json object is missing required 'groups' field");
            return undefined;
        }
        if (!Array.isArray(record.groups)) {
            log.warn("sidebar groups.json field 'groups' is not an array");
            return undefined;
        }
        rawGroups = record.groups;
    } else {
        log.warn("sidebar groups.json root is neither a JSON object nor an array");
        return undefined;
    }
    const usedIds = new Set<string>();
    const groups: ISidebarGroupMeta[] = [];
    (rawGroups as unknown[]).forEach((entry, index) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
            log.warn("skipping a non-object sidebar group entry", {index});
            return;
        }
        const item = entry as {id?: unknown; name?: unknown; scope?: unknown};
        const name = typeof item.name === "string" ? item.name.trim() : "";
        if (!name) {
            log.warn("skipping a sidebar group with an empty name", {index});
            return;
        }
        const rawId = typeof item.id === "string" ? item.id.trim() : "";
        const id = resolveUniqueId(rawId, usedIds, `group-${index + 1}`);
        if (!rawId || id !== rawId) {
            log.warn("normalized a missing or duplicate sidebar group id", {index, rawId, id});
        }
        groups.push({id, name, scope: parseScope(item.scope)});
    });
    return groups;
};

/** 序列化 `sidebar/groups.json`（4 空格缩进，便于同步与人工 / Agent 读写）。 */
export const serializeSidebarGroups = (groups: ReadonlyArray<ISidebarGroupMeta>) => JSON.stringify({
    groups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        scope: group.scope,
    })),
}, null, 4);

/**
 * 解析单个按钮文件 `sidebar/buttons/<name>.json`。
 *
 * 与顶栏快捷操作一致：空文件、非法 JSON、非对象或缺少全部已知按钮字段（`text` / `icon` / `color` / `action`）
 * 时返回 `undefined`，由调用方跳过并保留原文件（不删不覆盖）。
 */
export const parseSidebarButtonFile = (content: string, defaultText: string): IParsedSidebarButtonFile | undefined => {
    if (!content.trim()) {
        return undefined;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch (error) {
        log.warn("sidebar button file is not valid JSON", {error});
        return undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return undefined;
    }
    const config = parseButtonConfig(content, defaultText);
    if (!config) {
        return undefined;
    }
    const record = parsed as {groupId?: unknown; order?: unknown};
    const groupId = typeof record.groupId === "string" ? record.groupId.trim() : "";
    const order = parseOrder(record.order);
    return {
        groupId,
        ...(order !== undefined ? {order} : {}),
        config,
    };
};

/** 序列化单个按钮文件（4 空格缩进）；未分组时省略 `groupId`，未指定排序时省略 `order`。 */
export const serializeSidebarButtonFile = (input: {
    groupId?: string;
    order?: number;
    config: IButtonConfig;
}) => {
    const payload: Record<string, unknown> = {};
    const groupId = input.groupId?.trim() || "";
    if (groupId) {
        payload.groupId = groupId;
    }
    if (typeof input.order === "number" && Number.isFinite(input.order)) {
        payload.order = input.order;
    }
    payload.text = input.config.text;
    payload.icon = input.config.icon;
    if (typeof input.config.color === "number") {
        payload.color = input.config.color;
    }
    if (input.config.action) {
        payload.action = input.config.action;
    }
    return JSON.stringify(payload, null, 4);
};

const compareButtonOrder = (
    a: {order?: number; fileName: string},
    b: {order?: number; fileName: string},
) => {
    const aHas = typeof a.order === "number" && Number.isFinite(a.order);
    const bHas = typeof b.order === "number" && Number.isFinite(b.order);
    if (aHas && bHas && a.order !== b.order) {
        return (a.order as number) - (b.order as number);
    }
    if (aHas !== bHas) {
        return aHas ? -1 : 1;
    }
    return a.fileName.localeCompare(b.fileName);
};

/** 追加到列表末尾时的默认 `order`：仅当已有项全部带有有限 `order` 时返回 `max + 1`。 */
const nextAppendOrder = (list: ReadonlyArray<ISidebarButton>): number | undefined => {
    if (!list.length) {
        return 0;
    }
    let max = -Infinity;
    for (const item of list) {
        if (typeof item.order !== "number" || !Number.isFinite(item.order)) {
            return undefined;
        }
        if (item.order > max) {
            max = item.order;
        }
    }
    return max + 1;
};

/**
 * 若列表当前已满足 `compareButtonOrder` 非递减，则保持每项原有 `order`（避免无谓重写未改动文件）；
 * 否则将该列表重排为紧凑的 `0, 1, 2, ...`。
 */
const normalizeListOrders = (list: ISidebarButton[]) => {
    let consistent = true;
    for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1];
        const curr = list[i];
        if (compareButtonOrder(
            {order: prev.order, fileName: prev.fileName || `${prev.id}${SIDEBAR_BUTTON_EXT}`},
            {order: curr.order, fileName: curr.fileName || `${curr.id}${SIDEBAR_BUTTON_EXT}`},
        ) > 0) {
            consistent = false;
            break;
        }
    }
    if (consistent) {
        return;
    }
    list.forEach((button, index) => {
        button.order = index;
    });
};

const readFileOptional = async (path: string): Promise<{exists: true; content: string} | {exists: false}> => {
    const response = await fetch("/api/file/getFile", {
        method: "POST",
        body: JSON.stringify({path}),
    });
    if (response.status === 202 || !response.ok) {
        let code = response.status;
        let message = `${response.status} ${response.statusText}`;
        try {
            const payload = JSON.parse(await response.text()) as {code?: number; msg?: string};
            if (typeof payload.code === "number") {
                code = payload.code;
            }
            message = payload.msg || message;
        } catch (error) {
            log.debug("sidebar getFile error body is not JSON", {path, status: response.status, error});
        }
        if (code === 404 || response.status === 404) {
            return {exists: false};
        }
        throw new Error(message);
    }
    return {exists: true, content: await response.text()};
};

const listButtonFileNames = async (): Promise<string[]> => {
    const response = await fetchSyncPost("/api/file/readDir", {path: SIDEBAR_BUTTONS_DIR}, undefined, false);
    if (response.code === 404) {
        return [];
    }
    if (response.code !== 0) {
        throw new Error(response.msg || `/api/file/readDir code ${response.code}`);
    }
    const entries = Array.isArray(response.data) ? response.data as Array<{name?: unknown; isDir?: unknown}> : [];
    const names: string[] = [];
    for (const entry of entries) {
        if (!entry || entry.isDir || typeof entry.name !== "string") {
            continue;
        }
        if (!entry.name.toLowerCase().endsWith(SIDEBAR_BUTTON_EXT)) {
            continue;
        }
        if (!isSafeButtonFileName(entry.name)) {
            log.warn("skipping an unsafe sidebar button file name", {name: entry.name});
            continue;
        }
        names.push(entry.name);
    }
    return names.sort((a, b) => a.localeCompare(b));
};

const writeJsonFile = async (path: string, fileName: string, content: string) => {
    const form = new FormData() as APIFormData<PutFileRequestInput>;
    form.append("path", path);
    form.append("isDir", "false");
    form.append("file", new File([content], fileName, {type: "application/json"}));
    const response = await fetchSyncPost("/api/file/putFile", form, undefined, false);
    if (response.code !== 0) {
        throw new Error(response.msg || `/api/file/putFile code ${response.code}`);
    }
};

const removeJsonFile = async (path: string) => {
    const response = await fetchSyncPost("/api/file/removeFile", {path}, undefined, false);
    // 目标已被外部删掉时视为幂等成功
    if (response.code !== 0 && response.code !== 404) {
        throw new Error(response.msg || `/api/file/removeFile code ${response.code}`);
    }
};

/**
 * 读取 `sidebar/groups.json` 与 `sidebar/buttons/*.json`。
 *
 * - `groups.json` 缺失按空分组处理；损坏时标记 `groupsCorrupted` 并回落空分组，所有有效按钮仍在「未分组」可见；
 * - 单个按钮文件损坏或读取失败时跳过并记入 `skippedFiles`，不影响其余按钮，后续保存也不会删除或覆盖它；
 * - 顶层非 404 内核/网络错误（`groups.json` 或 `readDir`）抛出给调用方，避免误清内存状态。
 */
export const loadSidebarData = async (defaultText: string): Promise<ISidebarLoadResult> => {
    const [groupsResult, fileNames] = await Promise.all([
        readFileOptional(SIDEBAR_GROUPS_PATH),
        listButtonFileNames(),
    ]);

    let groupMetas: ISidebarGroupMeta[] = [];
    let groupsRaw: string | undefined;
    let groupsCanonical: string | undefined;
    let groupsCorrupted = false;

    if (groupsResult.exists) {
        groupsRaw = groupsResult.content;
        const parsedGroups = parseSidebarGroups(groupsResult.content);
        if (parsedGroups) {
            groupMetas = parsedGroups;
            groupsCanonical = serializeSidebarGroups(parsedGroups);
        } else {
            groupsCorrupted = true;
        }
    }

    const buttonFiles: Record<string, ISidebarStoredFile> = {};
    const skippedFiles: Record<string, string> = {};

    type TLoadedEntry =
        | {kind: "ok"; fileName: string; raw: string; parsed: IParsedSidebarButtonFile}
        | {kind: "skipped"; fileName: string; marker: string}
        | {kind: "missing"};

    const loadedEntries = await Promise.all(fileNames.map(async (fileName): Promise<TLoadedEntry> => {
        try {
            const result = await readFileOptional(sidebarButtonPath(fileName));
            if (!result.exists) {
                return {kind: "missing"};
            }
            const parsed = parseSidebarButtonFile(result.content, defaultText);
            if (!parsed) {
                log.warn("skipping an invalid sidebar button file", {fileName});
                return {kind: "skipped", fileName, marker: result.content};
            }
            return {kind: "ok", fileName, raw: result.content, parsed};
        } catch (error) {
            log.warn("cannot read sidebar button file, skipping it", {fileName, error});
            return {kind: "skipped", fileName, marker: "<read-error>"};
        }
    }));

    const groups: ISidebarGroup[] = groupMetas.map((meta) => ({...meta, buttons: []}));
    const groupMap = new Map(groups.map((group) => [group.id, group]));
    const ungrouped: ISidebarButton[] = [];
    const usedButtonIds = new Set<string>();

    for (const entry of loadedEntries) {
        if (entry.kind === "missing") {
            continue;
        }
        if (entry.kind === "skipped") {
            skippedFiles[entry.fileName] = entry.marker;
            continue;
        }
        const {fileName, raw, parsed} = entry;
        const id = resolveUniqueId(buttonStemFromFileName(fileName), usedButtonIds, "button");
        const targetGroup = parsed.groupId ? groupMap.get(parsed.groupId) : undefined;
        const missingGroupId = parsed.groupId && !targetGroup ? parsed.groupId : undefined;
        if (missingGroupId) {
            log.warn("sidebar button references a missing group, showing in ungrouped", {
                fileName,
                groupId: missingGroupId,
            });
        }
        const button: ISidebarButton = {
            id,
            fileName,
            ...(parsed.order !== undefined ? {order: parsed.order} : {}),
            ...(missingGroupId ? {missingGroupId} : {}),
            config: parsed.config,
        };
        const canonical = serializeSidebarButtonFile({
            groupId: parsed.groupId,
            order: parsed.order,
            config: parsed.config,
        });
        buttonFiles[fileName] = {raw, canonical};
        if (targetGroup) {
            targetGroup.buttons.push(button);
        } else {
            ungrouped.push(button);
        }
    }

    const sortButtons = (list: ISidebarButton[]) => {
        list.sort((a, b) => compareButtonOrder(
            {order: a.order, fileName: a.fileName || ""},
            {order: b.order, fileName: b.fileName || ""},
        ));
    };
    groups.forEach((group) => sortButtons(group.buttons));
    sortButtons(ungrouped);

    const snapshot = finalizeSnapshot({
        groupsRaw,
        groupsCanonical,
        groupsCorrupted,
        buttonFiles,
        skippedFiles,
    });
    log.debug("loaded sidebar storage", {
        groups: groups.length,
        groupsCorrupted,
        buttons: Object.keys(buttonFiles).length,
        skipped: Object.keys(skippedFiles).length,
    });
    return {data: {groups, ungrouped}, snapshot};
};

/**
 * 增量保存侧边栏数据到 `sidebar/groups.json` 与 `sidebar/buttons/*.json`。
 *
 * - 仅写入内容真正变化的文件，不重写未改动的按钮文件或分组文件；
 * - 先写后删，且不删除 / 不覆盖 `skippedFiles` 中读取失败或非法的 `.json` 文件；
 * - `groups.json` 处于损坏状态时允许继续增删改按钮，但拒绝覆写 `groups.json`；
 * - 途中出错抛出 `SidebarSaveError`，携带已成功落盘部分的快照。
 */
export const saveSidebarData = async (
    data: ISidebarData,
    previousSnapshot: ISidebarStorageSnapshot = emptySidebarSnapshot(),
): Promise<ISidebarSaveResult> => {
    const next = cloneSidebarData(data);
    const applied = cloneSnapshot(previousSnapshot);

    const nextGroupsCanonical = serializeSidebarGroups(next.groups);
    const emptyGroupsCanonical = serializeSidebarGroups([]);
    const shouldWriteGroups = nextGroupsCanonical !== (previousSnapshot.groupsCanonical ?? emptyGroupsCanonical);

    if (previousSnapshot.groupsCorrupted && shouldWriteGroups) {
        throw new SidebarSaveError(
            "sidebar groups.json is corrupted; refusing to overwrite it",
            finalizeSnapshot(applied),
        );
    }

    // 预占已有损坏/不可读文件名，防止新建按钮覆盖用户或 Agent 的文件；
    // 已有受管文件按精确文件名保留（兼容大小写敏感文件系统），新建文件再按小写去重避免跨端碰撞
    const claimedExact = new Set<string>(Object.keys(previousSnapshot.skippedFiles));
    const claimedLower = new Set<string>(Object.keys(previousSnapshot.skippedFiles).map((name) => name.toLowerCase()));
    const allButtons: Array<{button: ISidebarButton; groupId: string}> = [];
    next.groups.forEach((group) => group.buttons.forEach((button) => allButtons.push({button, groupId: group.id})));
    next.ungrouped.forEach((button) => allButtons.push({button, groupId: ""}));

    // 先为已在快照中存在的按钮保留原文件名，再为新建按钮分配文件名
    const resolved = new WeakSet<ISidebarButton>();
    for (const {button} of allButtons) {
        if (
            button.fileName
            && Object.prototype.hasOwnProperty.call(previousSnapshot.buttonFiles, button.fileName)
            && !claimedExact.has(button.fileName)
        ) {
            claimedExact.add(button.fileName);
            claimedLower.add(button.fileName.toLowerCase());
            resolved.add(button);
        }
    }
    for (const {button} of allButtons) {
        if (resolved.has(button)) {
            continue;
        }
        const allocated = allocateFileName(button.id, button.fileName, claimedLower);
        claimedExact.add(allocated);
        button.fileName = allocated;
    }

    next.groups.forEach((group) => normalizeListOrders(group.buttons));
    normalizeListOrders(next.ungrouped);

    const desiredButtons = new Map<string, string>();
    for (const {button, groupId} of allButtons) {
        const fileName = button.fileName as string;
        // 未分组按钮若仍带着 missingGroupId，说明用户未主动修改其归属，保持磁盘原 groupId
        const persistedGroupId = groupId || button.missingGroupId || "";
        const canonical = serializeSidebarButtonFile({
            groupId: persistedGroupId,
            order: button.order,
            config: button.config,
        });
        desiredButtons.set(fileName, canonical);
    }

    const toWrite: Array<{fileName: string; canonical: string}> = [];
    for (const [fileName, canonical] of desiredButtons.entries()) {
        if (previousSnapshot.buttonFiles[fileName]?.canonical !== canonical) {
            toWrite.push({fileName, canonical});
        }
    }
    const toRemove = Object.keys(previousSnapshot.buttonFiles).filter((fileName) => !desiredButtons.has(fileName));

    try {
        if (shouldWriteGroups) {
            await writeJsonFile(SIDEBAR_GROUPS_PATH, SIDEBAR_GROUPS_FILE_NAME, nextGroupsCanonical);
            applied.groupsRaw = nextGroupsCanonical;
            applied.groupsCanonical = nextGroupsCanonical;
            applied.groupsCorrupted = false;
        }
        for (const {fileName, canonical} of toWrite) {
            await writeJsonFile(sidebarButtonPath(fileName), fileName, canonical);
            applied.buttonFiles[fileName] = {raw: canonical, canonical};
        }
        for (const fileName of toRemove) {
            await removeJsonFile(sidebarButtonPath(fileName));
            delete applied.buttonFiles[fileName];
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new SidebarSaveError(message, finalizeSnapshot(applied), error);
    }

    const snapshot = finalizeSnapshot(applied);
    log.debug("saved sidebar storage", {
        groupsWritten: shouldWriteGroups,
        buttonsWritten: toWrite.length,
        buttonsRemoved: toRemove.length,
    });
    return {data: next, snapshot};
};

/** 从文档存储路径（如 `/a/b/c.sy`）提取自顶向下的全部祖先与自身文档 ID。 */
export const extractAncestorIds = (path: string) =>
    path.replace(/\.sy$/i, "").split("/").filter(Boolean);

/**
 * 判断普通分组在当前上下文下的匹配状态：
 * - `matched`：命中当前作用域，正常模式可见；
 * - `unmatched`：绑定目标有效，但当前未命中；
 * - `invalid`：绑定的笔记本或文档 ID 缺失或已删除。
 */
export const evaluateGroupScope = (
    scope: TSidebarScope,
    activeDoc: IActiveDoc | undefined,
    notebookIds: ReadonlySet<string>,
    docInfoMap: ReadonlyMap<string, IDocTargetInfo | null>,
): TScopeMatchStatus => {
    if (scope.type === "global") {
        return "matched";
    }
    if (scope.type === "notebook") {
        if (!scope.notebookId || !notebookIds.has(scope.notebookId)) {
            return "invalid";
        }
        return activeDoc?.notebookId === scope.notebookId ? "matched" : "unmatched";
    }
    if (!scope.documentId) {
        return "invalid";
    }
    if (activeDoc?.rootID === scope.documentId) {
        return "matched";
    }
    if (docInfoMap.get(scope.documentId) === null) {
        return "invalid";
    }
    if (scope.type === "documentTree" && activeDoc) {
        if (extractAncestorIds(activeDoc.path).includes(scope.documentId)) {
            return "matched";
        }
    }
    return "unmatched";
};

const findButtonList = (data: ISidebarData, groupId: string) =>
    groupId ? data.groups.find((group) => group.id === groupId)?.buttons : data.ungrouped;

export const addGroup = (data: ISidebarData, name: string, scope: TSidebarScope): {data: ISidebarData; group: ISidebarGroup} => {
    const next = cloneSidebarData(data);
    const group: ISidebarGroup = {
        id: createSidebarId(collectGroupIds(next)),
        name: name.trim(),
        scope: {...scope},
        buttons: [],
    };
    next.groups.push(group);
    return {data: next, group};
};

export const updateGroup = (data: ISidebarData, groupId: string, name: string, scope: TSidebarScope): ISidebarData => {
    const next = cloneSidebarData(data);
    const target = next.groups.find((group) => group.id === groupId);
    if (target) {
        target.name = name.trim();
        target.scope = {...scope};
    }
    return next;
};

/**
 * 删除分组：`keepButtons` 为 true 时把组内按钮按原顺序追加到「未分组」，否则连同按钮一起移除。
 */
export const removeGroup = (data: ISidebarData, groupId: string, keepButtons: boolean): ISidebarData => {
    const next = cloneSidebarData(data);
    const index = next.groups.findIndex((group) => group.id === groupId);
    if (index < 0) {
        return next;
    }
    const [removed] = next.groups.splice(index, 1);
    if (keepButtons && removed.buttons.length) {
        for (const button of removed.buttons) {
            delete button.missingGroupId;
            const order = nextAppendOrder(next.ungrouped);
            if (order !== undefined) {
                button.order = order;
            } else {
                delete button.order;
            }
            next.ungrouped.push(button);
        }
    }
    return next;
};

/** 将 `groupId` 移动到 `targetGroupId` 的前面或后面。 */
export const moveGroup = (data: ISidebarData, groupId: string, targetGroupId: string, position: "before" | "after"): ISidebarData => {
    if (groupId === targetGroupId) {
        return data;
    }
    const next = cloneSidebarData(data);
    const fromIndex = next.groups.findIndex((group) => group.id === groupId);
    if (fromIndex < 0) {
        return data;
    }
    const [moving] = next.groups.splice(fromIndex, 1);
    const targetIndex = next.groups.findIndex((group) => group.id === targetGroupId);
    if (targetIndex < 0) {
        next.groups.splice(fromIndex, 0, moving);
        return data;
    }
    next.groups.splice(position === "before" ? targetIndex : targetIndex + 1, 0, moving);
    return next;
};

export const addButton = (data: ISidebarData, config: IButtonConfig, groupId = ""): {data: ISidebarData; button: ISidebarButton} => {
    const next = cloneSidebarData(data);
    const id = createSidebarId(collectButtonIds(next));
    const list = findButtonList(next, groupId) || next.ungrouped;
    const order = nextAppendOrder(list);
    const button: ISidebarButton = {
        id,
        fileName: `${sanitizeFileStem(id)}${SIDEBAR_BUTTON_EXT}`,
        ...(order !== undefined ? {order} : {}),
        config: cloneButtonConfig(config),
    };
    list.push(button);
    return {data: next, button};
};

/** 更新按钮配置；`targetGroupId` 与当前分组不同时，将按钮移至目标分组末尾。 */
export const updateButton = (data: ISidebarData, buttonId: string, config: IButtonConfig, targetGroupId: string): ISidebarData => {
    const next = cloneSidebarData(data);
    let currentGroupId = "";
    let currentList: ISidebarButton[] | undefined;
    let index = next.ungrouped.findIndex((item) => item.id === buttonId);
    if (index >= 0) {
        currentList = next.ungrouped;
    } else {
        for (const group of next.groups) {
            const found = group.buttons.findIndex((item) => item.id === buttonId);
            if (found >= 0) {
                currentGroupId = group.id;
                currentList = group.buttons;
                index = found;
                break;
            }
        }
    }
    if (!currentList || index < 0) {
        return data;
    }
    const existing = currentList[index];
    const resolvedTargetId = targetGroupId && next.groups.some((group) => group.id === targetGroupId) ? targetGroupId : "";
    const updated: ISidebarButton = {
        id: existing.id,
        ...(existing.fileName ? {fileName: existing.fileName} : {}),
        ...(typeof existing.order === "number" ? {order: existing.order} : {}),
        config: cloneButtonConfig(config),
    };
    if (resolvedTargetId === currentGroupId) {
        currentList[index] = updated;
    } else {
        currentList.splice(index, 1);
        const dest = findButtonList(next, resolvedTargetId) || next.ungrouped;
        const order = nextAppendOrder(dest);
        if (order !== undefined) {
            updated.order = order;
        } else {
            delete updated.order;
        }
        dest.push(updated);
    }
    return next;
};

export const removeButton = (data: ISidebarData, buttonId: string): ISidebarData => {
    const next = cloneSidebarData(data);
    const ungroupedIndex = next.ungrouped.findIndex((item) => item.id === buttonId);
    if (ungroupedIndex >= 0) {
        next.ungrouped.splice(ungroupedIndex, 1);
        return next;
    }
    for (const group of next.groups) {
        const index = group.buttons.findIndex((item) => item.id === buttonId);
        if (index >= 0) {
            group.buttons.splice(index, 1);
            return next;
        }
    }
    return data;
};

/** 在同分组内复制按钮，新副本插在原按钮紧后面。 */
export const duplicateButton = (data: ISidebarData, buttonId: string): ISidebarData => {
    const next = cloneSidebarData(data);
    const allIds = collectButtonIds(next);
    const lists = [...next.groups.map((group) => group.buttons), next.ungrouped];
    for (const list of lists) {
        const index = list.findIndex((item) => item.id === buttonId);
        if (index >= 0) {
            const id = createSidebarId(allIds);
            const copy: ISidebarButton = {
                id,
                fileName: `${sanitizeFileStem(id)}${SIDEBAR_BUTTON_EXT}`,
                config: cloneButtonConfig(list[index].config),
            };
            list.splice(index + 1, 0, copy);
            return next;
        }
    }
    return data;
};

/**
 * 移动自定义按钮到目标分组（`""` 表示「未分组」）。
 * 传入 `targetButtonId` 与 `position` 时插在该按钮之前或之后，否则追加到目标分组末尾。
 */
export const moveButton = (
    data: ISidebarData,
    buttonId: string,
    targetGroupId: string,
    targetButtonId?: string,
    position: "before" | "after" = "after",
): ISidebarData => {
    if (targetButtonId && buttonId === targetButtonId) {
        return data;
    }
    const next = cloneSidebarData(data);
    let moving: ISidebarButton | undefined;
    let sourceGroupId = "";
    const ungroupedIndex = next.ungrouped.findIndex((item) => item.id === buttonId);
    if (ungroupedIndex >= 0) {
        [moving] = next.ungrouped.splice(ungroupedIndex, 1);
    } else {
        for (const group of next.groups) {
            const index = group.buttons.findIndex((item) => item.id === buttonId);
            if (index >= 0) {
                sourceGroupId = group.id;
                [moving] = group.buttons.splice(index, 1);
                break;
            }
        }
    }
    if (!moving) {
        return data;
    }
    const hadMissingGroup = Boolean(moving.missingGroupId);
    delete moving.missingGroupId;
    const resolvedTargetId = targetGroupId && next.groups.some((group) => group.id === targetGroupId) ? targetGroupId : "";
    const dest = findButtonList(next, resolvedTargetId) || next.ungrouped;
    if (targetButtonId) {
        const targetIndex = dest.findIndex((item) => item.id === targetButtonId);
        if (targetIndex >= 0) {
            delete moving.order;
            dest.splice(position === "before" ? targetIndex : targetIndex + 1, 0, moving);
            return next;
        }
    }
    // 同组拖到空白区且原本就在末尾时，直接返回原引用免得无谓写盘（但悬空 groupId 按钮仍要落盘解除归属）
    if (!targetButtonId && resolvedTargetId === sourceGroupId && !hadMissingGroup) {
        const original = findButtonList(data, sourceGroupId);
        if (original && original[original.length - 1]?.id === buttonId) {
            return data;
        }
    }
    const order = nextAppendOrder(dest);
    if (order !== undefined) {
        moving.order = order;
    } else {
        delete moving.order;
    }
    dest.push(moving);
    return next;
};

/** 读本机记住的折叠区域键集合；隐私模式或内容损坏时返回空集合。 */
export const loadCollapsedSections = (): Set<string> => {
    try {
        const raw = window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
        if (!raw) {
            return new Set();
        }
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return new Set();
        }
        return new Set(parsed.filter((item): item is string => typeof item === "string"));
    } catch {
        return new Set();
    }
};

/** 保存本机折叠区域键集合；写不进去时静默忽略。 */
export const saveCollapsedSections = (collapsed: ReadonlySet<string>) => {
    try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, JSON.stringify(Array.from(collapsed)));
    } catch {
        // 隐私模式等写不进去的场景：本次照常生效，下次启动回落全部展开
    }
};
