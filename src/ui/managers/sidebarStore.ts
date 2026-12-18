import {fetchSyncPost} from "siyuan";
import type {APIFormData, PutFileRequestInput} from "siyuan";
import type {IButtonConfig} from "../../button/buttonBlock";
import {parseButtonConfig} from "../../button/buttonBlock";
import {createLogger} from "../../core/logger";
import {SIDEBAR_CONFIG_PATH} from "../../core/pluginPaths";

const log = createLogger("sidebarStore");

/** 各区域折叠状态只存本机（localStorage），不跟随工作空间同步。 */
export const SIDEBAR_COLLAPSED_KEY = "button-in-siyuan/sidebar-collapsed";

/** 固定区域的折叠键（普通分组统一加 `group:` 前缀，避免与用户 ID 冲突）。 */
export const CURRENT_NOTE_SECTION_KEY = "current";
export const UNGROUPED_SECTION_KEY = "ungrouped";
export const groupSectionKey = (groupId: string) => `group:${groupId}`;

export type TSidebarScopeType = "global" | "notebook" | "document" | "documentTree";

export type TSidebarScope =
    | {type: "global"}
    | {type: "notebook"; notebookId: string}
    | {type: "document"; documentId: string}
    | {type: "documentTree"; documentId: string};

export const GLOBAL_SCOPE: TSidebarScope = {type: "global"};

export interface ISidebarButton {
    id: string;
    config: IButtonConfig;
}

export interface ISidebarGroup {
    id: string;
    name: string;
    scope: TSidebarScope;
    buttons: ISidebarButton[];
}

export interface ISidebarData {
    groups: ISidebarGroup[];
    ungrouped: ISidebarButton[];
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

export const cloneButtonConfig = (config: IButtonConfig): IButtonConfig => ({
    text: config.text,
    icon: config.icon,
    ...(typeof config.color === "number" ? {color: config.color} : {}),
    ...(config.action ? {action: {...config.action}} : {}),
});

export const cloneSidebarData = (data: ISidebarData): ISidebarData => ({
    groups: data.groups.map((group) => ({
        id: group.id,
        name: group.name,
        scope: {...group.scope},
        buttons: group.buttons.map((button) => ({id: button.id, config: cloneButtonConfig(button.config)})),
    })),
    ungrouped: data.ungrouped.map((button) => ({id: button.id, config: cloneButtonConfig(button.config)})),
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

const parseButtonList = (raw: unknown, defaultText: string, usedIds: Set<string>, prefix: string): ISidebarButton[] => {
    if (!Array.isArray(raw)) {
        return [];
    }
    const result: ISidebarButton[] = [];
    raw.forEach((entry, index) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
            log.warn("skipping a non-object sidebar button entry", {prefix, index});
            return;
        }
        const record = entry as Record<string, unknown>;
        const config = parseButtonConfig(JSON.stringify(record), defaultText);
        if (!config) {
            log.warn("skipping an invalid sidebar button entry", {prefix, index});
            return;
        }
        const id = resolveUniqueId(record.id, usedIds, `${prefix}-btn-${index + 1}`);
        result.push({id, config});
    });
    return result;
};

/**
 * 解析 `sidebar/config.json` 原文。
 *
 * 顶层不是 JSON 对象时返回 undefined（调用方保留空数据并记日志）；单个分组或按钮字段非法时跳过该项，
 * 避免一条手写/Agent 写入的脏数据毁掉整个面板。
 */
export const parseSidebarData = (content: string, defaultText: string): ISidebarData | undefined => {
    if (!content.trim()) {
        return emptySidebarData();
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    } catch (error) {
        log.warn("sidebar config is not valid JSON", {error});
        return undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        log.warn("sidebar config root is not a JSON object");
        return undefined;
    }
    const record = parsed as {groups?: unknown; ungrouped?: unknown};
    const usedGroupIds = new Set<string>();
    const usedButtonIds = new Set<string>();
    const groups: ISidebarGroup[] = [];
    if (Array.isArray(record.groups)) {
        record.groups.forEach((entry, index) => {
            if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
                log.warn("skipping a non-object sidebar group entry", {index});
                return;
            }
            const item = entry as {id?: unknown; name?: unknown; scope?: unknown; buttons?: unknown};
            const name = typeof item.name === "string" ? item.name.trim() : "";
            if (!name) {
                log.warn("skipping a sidebar group with an empty name", {index});
                return;
            }
            const id = resolveUniqueId(item.id, usedGroupIds, `group-${index + 1}`);
            groups.push({
                id,
                name,
                scope: parseScope(item.scope),
                buttons: parseButtonList(item.buttons, defaultText, usedButtonIds, id),
            });
        });
    }
    const ungrouped = parseButtonList(record.ungrouped, defaultText, usedButtonIds, "ungrouped");
    return {groups, ungrouped};
};

const serializeButton = (button: ISidebarButton) => {
    const payload: Record<string, unknown> = {
        id: button.id,
        text: button.config.text,
        icon: button.config.icon,
    };
    if (typeof button.config.color === "number") {
        payload.color = button.config.color;
    }
    if (button.config.action) {
        payload.action = button.config.action;
    }
    return payload;
};

/** 序列化为 4 空格缩进的 JSON，便于同步与人工 / Agent 读写。 */
export const serializeSidebarData = (data: ISidebarData) => JSON.stringify({
    groups: data.groups.map((group) => ({
        id: group.id,
        name: group.name,
        scope: group.scope,
        buttons: group.buttons.map(serializeButton),
    })),
    ungrouped: data.ungrouped.map(serializeButton),
}, null, 4);

/** 读取 `sidebar/config.json`；文件不存在时返回空结构，其他错误抛出给调用方。 */
export const loadSidebarData = async (defaultText: string): Promise<{data: ISidebarData; raw: string}> => {
    const response = await fetch("/api/file/getFile", {
        method: "POST",
        body: JSON.stringify({path: SIDEBAR_CONFIG_PATH}),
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
            log.debug("sidebar getFile error body is not JSON", {status: response.status, error});
        }
        if (code === 404 || response.status === 404) {
            log.debug("sidebar config file does not exist yet, returning empty data");
            return {data: emptySidebarData(), raw: ""};
        }
        throw new Error(message);
    }
    const raw = await response.text();
    const parsed = parseSidebarData(raw, defaultText);
    if (!parsed) {
        return {data: emptySidebarData(), raw};
    }
    log.debug("loaded sidebar config", {groups: parsed.groups.length, ungrouped: parsed.ungrouped.length});
    return {data: parsed, raw};
};

/** 写入 `sidebar/config.json`（父目录由内核自动创建），返回实际写入的 JSON 原文。 */
export const saveSidebarData = async (data: ISidebarData) => {
    const raw = serializeSidebarData(data);
    const form = new FormData() as APIFormData<PutFileRequestInput>;
    form.append("path", SIDEBAR_CONFIG_PATH);
    form.append("isDir", "false");
    form.append("file", new File([raw], "config.json", {type: "application/json"}));
    const response = await fetchSyncPost("/api/file/putFile", form, undefined, false);
    if (response.code !== 0) {
        throw new Error(response.msg || `/api/file/putFile code ${response.code}`);
    }
    log.debug("saved sidebar config", {groups: data.groups.length, ungrouped: data.ungrouped.length});
    return raw;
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

/** 判断分组是否已存在。 */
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
        next.ungrouped.push(...removed.buttons);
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
    const button: ISidebarButton = {
        id: createSidebarId(collectButtonIds(next)),
        config: cloneButtonConfig(config),
    };
    const list = findButtonList(next, groupId) || next.ungrouped;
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
    const resolvedTargetId = targetGroupId && next.groups.some((group) => group.id === targetGroupId) ? targetGroupId : "";
    const updated: ISidebarButton = {id: buttonId, config: cloneButtonConfig(config)};
    if (resolvedTargetId === currentGroupId) {
        currentList[index] = updated;
    } else {
        currentList.splice(index, 1);
        const dest = findButtonList(next, resolvedTargetId) || next.ungrouped;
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
            const copy: ISidebarButton = {
                id: createSidebarId(allIds),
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
    const resolvedTargetId = targetGroupId && next.groups.some((group) => group.id === targetGroupId) ? targetGroupId : "";
    const dest = findButtonList(next, resolvedTargetId) || next.ungrouped;
    if (targetButtonId) {
        const targetIndex = dest.findIndex((item) => item.id === targetButtonId);
        if (targetIndex >= 0) {
            dest.splice(position === "before" ? targetIndex : targetIndex + 1, 0, moving);
            return next;
        }
    }
    // 同组拖到空白区且原本就在末尾时，直接返回原引用免得无谓写盘
    if (!targetButtonId && resolvedTargetId === sourceGroupId) {
        const original = findButtonList(data, sourceGroupId);
        if (original && original[original.length - 1]?.id === buttonId) {
            return data;
        }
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
