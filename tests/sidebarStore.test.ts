import {beforeEach, describe, expect, it, vi} from "vitest";
import {SIDEBAR_BUTTONS_DIR, SIDEBAR_GROUPS_PATH} from "../src/core/pluginPaths";
import {
    addButton,
    addGroup,
    duplicateButton,
    emptySidebarData,
    evaluateGroupScope,
    extractAncestorIds,
    isSafeButtonFileName,
    loadCollapsedSections,
    loadSidebarData,
    moveButton,
    moveGroup,
    parseSidebarButtonFile,
    parseSidebarGroups,
    removeButton,
    removeGroup,
    saveCollapsedSections,
    saveSidebarData,
    serializeSidebarButtonFile,
    serializeSidebarGroups,
    SIDEBAR_COLLAPSED_KEY,
    sidebarButtonPath,
    SidebarSaveError,
    updateButton,
    updateGroup,
} from "../src/ui/managers/sidebarStore";
import {jsonResponse, kernelErrorResponse, readFileText, textResponse} from "./helpers";
import {fetchSyncPost} from "./mocks/siyuan";

const createMemoryFs = (initial: Record<string, string> = {}) => {
    const files = new Map<string, string>(Object.entries(initial));
    const putPaths: string[] = [];
    const removePaths: string[] = [];
    const extraDirEntries: Array<{name: string; isDir?: boolean}> = [];
    const unreadablePaths = new Set<string>();
    let failPutOnPath: string | undefined;
    let failPutOnCall = -1;
    let putCount = 0;

    const install = () => {
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            if (input !== "/api/file/getFile") {
                throw new Error(`unexpected fetch: ${String(input)}`);
            }
            const path = JSON.parse(String((init as RequestInit).body)).path as string;
            if (unreadablePaths.has(path)) {
                return kernelErrorResponse("read failed");
            }
            if (!files.has(path)) {
                return jsonResponse({code: 404, msg: "not found"}, {status: 202});
            }
            return textResponse(files.get(path)!);
        });

        fetchSyncPost.mockImplementation(async (url, body) => {
            if (url === "/api/file/readDir") {
                const dir = (body as {path: string}).path;
                const prefix = `${dir}/`;
                const matched = Array.from(files.keys())
                    .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
                    .map((path) => ({name: path.slice(prefix.length), isDir: false}));
                if (dir === SIDEBAR_BUTTONS_DIR) {
                    matched.push(...extraDirEntries.map((entry) => ({name: entry.name, isDir: Boolean(entry.isDir)})));
                }
                if (matched.length === 0) {
                    return {code: 404, msg: "path does not exist", data: null};
                }
                return {code: 0, msg: "", data: matched};
            }
            if (url === "/api/file/putFile") {
                const form = body as FormData;
                const path = String(form.get("path"));
                putCount++;
                putPaths.push(path);
                if (path === failPutOnPath || putCount === failPutOnCall) {
                    return {code: 500, msg: `write error on ${path}`, data: null};
                }
                const content = await readFileText(form.get("file") as File);
                files.set(path, content);
                return {code: 0, msg: "", data: null};
            }
            if (url === "/api/file/removeFile") {
                const path = (body as {path: string}).path;
                removePaths.push(path);
                if (!files.has(path)) {
                    return {code: 404, msg: "path does not exist", data: null};
                }
                files.delete(path);
                return {code: 0, msg: "", data: null};
            }
            throw new Error(`unexpected fetchSyncPost: ${url}`);
        });
    };

    const resetLogs = () => {
        putPaths.length = 0;
        removePaths.length = 0;
        putCount = 0;
        failPutOnPath = undefined;
        failPutOnCall = -1;
    };

    return {
        files,
        putPaths,
        removePaths,
        extraDirEntries,
        unreadablePaths,
        setFailPutOnPath: (path?: string) => {
            failPutOnPath = path;
        },
        setFailPutOnCall: (n: number) => {
            failPutOnCall = n;
        },
        install,
        resetLogs,
    };
};

beforeEach(() => {
    window.localStorage.clear();
});

describe("parseSidebarGroups / serializeSidebarGroups", () => {
    it("returns empty list for blank text, empty object, or empty groups array", () => {
        expect(parseSidebarGroups("   ")).toEqual([]);
        expect(parseSidebarGroups("{}")).toEqual([]);
        expect(parseSidebarGroups(JSON.stringify({groups: []}))).toEqual([]);
    });

    it("returns undefined for invalid JSON, non-object/non-array root, or malformed groups field", () => {
        expect(parseSidebarGroups("{bad")).toBeUndefined();
        expect(parseSidebarGroups('"hello"')).toBeUndefined();
        expect(parseSidebarGroups("123")).toBeUndefined();
        expect(parseSidebarGroups("null")).toBeUndefined();
        expect(parseSidebarGroups(JSON.stringify({groups: "oops"}))).toBeUndefined();
        // Agent 把键名拼错时按损坏处理，避免后续写入覆盖原文件
        expect(parseSidebarGroups(JSON.stringify({group: [{id: "g1", name: "Work"}]}))).toBeUndefined();
    });

    it("parses canonical object and bare array roots, skipping invalid entries and deduplicating IDs", () => {
        const canonical = JSON.stringify({
            groups: [
                {id: "g1", name: "Work", scope: {type: "notebook", notebookId: "box1"}},
                {id: "g1", name: "Dup", scope: {type: "unknown"}},
                {id: "empty-name", name: "   "},
                "not-an-object",
                {name: "No ID", scope: {type: "documentTree", documentId: "doc1"}},
            ],
        });
        const parsed = parseSidebarGroups(canonical)!;
        expect(parsed).toHaveLength(3);
        expect(parsed[0]).toEqual({id: "g1", name: "Work", scope: {type: "notebook", notebookId: "box1"}});
        expect(parsed[1].id).not.toBe("g1");
        expect(parsed[1].scope).toEqual({type: "global"});
        expect(parsed[2].id).toBeTruthy();
        expect(parsed[2].scope).toEqual({type: "documentTree", documentId: "doc1"});

        expect(parseSidebarGroups(serializeSidebarGroups(parsed))).toEqual(parsed);

        const bare = parseSidebarGroups(JSON.stringify([{id: "b", name: "Bare"}]))!;
        expect(bare).toEqual([{id: "b", name: "Bare", scope: {type: "global"}}]);
    });
});

describe("parseSidebarButtonFile / serializeSidebarButtonFile", () => {
    it("rejects empty files, invalid JSON, non-objects, and objects with no known button fields", () => {
        expect(parseSidebarButtonFile("", "Btn")).toBeUndefined();
        expect(parseSidebarButtonFile("   ", "Btn")).toBeUndefined();
        expect(parseSidebarButtonFile("{bad", "Btn")).toBeUndefined();
        expect(parseSidebarButtonFile("[]", "Btn")).toBeUndefined();
        expect(parseSidebarButtonFile("null", "Btn")).toBeUndefined();
        expect(parseSidebarButtonFile(JSON.stringify({groupId: "g1"}), "Btn")).toBeUndefined();
        expect(parseSidebarButtonFile(JSON.stringify({foo: "bar"}), "Btn")).toBeUndefined();
    });

    it("parses and serializes groupId, order and button config fields", () => {
        const raw = JSON.stringify({
            groupId: " g1 ",
            order: 2,
            text: "Daily",
            icon: "iconCalendar",
            color: 3,
            action: {type: "command", command: "dailyNote"},
        });
        const parsed = parseSidebarButtonFile(raw, "Btn")!;
        expect(parsed).toEqual({
            groupId: "g1",
            order: 2,
            config: {
                text: "Daily",
                icon: "iconCalendar",
                color: 3,
                action: {type: "command", command: "dailyNote"},
            },
        });
        expect(parseSidebarButtonFile(serializeSidebarButtonFile(parsed), "Btn")).toEqual(parsed);

        // 非法 order 被忽略，未分组时省略 groupId
        const ungrouped = parseSidebarButtonFile(JSON.stringify({order: "abc", text: "Hi"}), "Btn")!;
        expect(ungrouped.groupId).toBe("");
        expect(ungrouped.order).toBeUndefined();
        const serialized = JSON.parse(serializeSidebarButtonFile(ungrouped)) as Record<string, unknown>;
        expect(serialized).not.toHaveProperty("groupId");
        expect(serialized).not.toHaveProperty("order");
    });
});

describe("isSafeButtonFileName / sidebarButtonPath", () => {
    it("allows safe .json names and rejects traversal or invalid names", () => {
        expect(isSafeButtonFileName("a.json")).toBe(true);
        expect(isSafeButtonFileName("01-Daily.JSON")).toBe(true);
        expect(isSafeButtonFileName("常用.json")).toBe(true);
        expect(sidebarButtonPath("a.json")).toBe(`${SIDEBAR_BUTTONS_DIR}/a.json`);

        for (const bad of ["", ".json", "a.txt", ".", "..", "../a.json", "a/b.json", "a\\b.json", "a\0.json"]) {
            expect(isSafeButtonFileName(bad)).toBe(false);
            expect(() => sidebarButtonPath(bad)).toThrow();
        }
    });
});

describe("loadSidebarData / saveSidebarData", () => {
    it("returns empty data when groups.json and buttons/ do not exist (404)", async () => {
        const fs = createMemoryFs();
        fs.install();
        const loaded = await loadSidebarData("Btn");
        expect(loaded.data).toEqual(emptySidebarData());
        expect(loaded.snapshot.groupsCorrupted).toBe(false);
    });

    it("throws on non-404 kernel error for groups.json or readDir", async () => {
        vi.mocked(fetch).mockResolvedValue(kernelErrorResponse("permission denied"));
        fetchSyncPost.mockResolvedValue({code: 404, msg: "not found", data: null});
        await expect(loadSidebarData("Btn")).rejects.toThrow("permission denied");

        vi.mocked(fetch).mockResolvedValue(jsonResponse({code: 404, msg: "not found"}, {status: 202}));
        fetchSyncPost.mockResolvedValue({code: 500, msg: "disk failure", data: null});
        await expect(loadSidebarData("Btn")).rejects.toThrow("disk failure");
    });

    it("loads split files, ignores non-json/dir/unsafe entries, and sorts by order then fileName", async () => {
        const fs = createMemoryFs({
            [SIDEBAR_GROUPS_PATH]: serializeSidebarGroups([
                {id: "g1", name: "Work", scope: {type: "global"}},
            ]),
            [`${SIDEBAR_BUTTONS_DIR}/z-no-order.json`]: JSON.stringify({groupId: "g1", text: "Z"}),
            [`${SIDEBAR_BUTTONS_DIR}/a-no-order.json`]: JSON.stringify({groupId: "g1", text: "A"}),
            [`${SIDEBAR_BUTTONS_DIR}/b-order-2.json`]: JSON.stringify({groupId: "g1", order: 2, text: "O2"}),
            [`${SIDEBAR_BUTTONS_DIR}/c-order-1.JSON`]: JSON.stringify({groupId: "g1", order: 1, text: "O1"}),
        });
        fs.extraDirEntries.push(
            {name: "subfolder", isDir: true},
            {name: "readme.md", isDir: false},
            {name: "../escape.json", isDir: false},
            {name: ".json", isDir: false},
        );
        fs.install();

        const {data} = await loadSidebarData("Btn");
        expect(data.groups[0].buttons.map((b) => b.config.text)).toEqual(["O1", "O2", "A", "Z"]);
        expect(data.groups[0].buttons[0].fileName).toBe("c-order-1.JSON");
        expect(data.groups[0].buttons[0].id).toBe("c-order-1");
    });

    it("performs incremental saves without touching unrelated files or reformatting Agent files", async () => {
        const agentCompact = "{\"groupId\":\"g1\",\"order\":0,\"text\":\"Agent\",\"icon\":\"\"}";
        const fs = createMemoryFs({
            [SIDEBAR_GROUPS_PATH]: serializeSidebarGroups([{id: "g1", name: "Work", scope: {type: "global"}}]),
            [`${SIDEBAR_BUTTONS_DIR}/agent.json`]: agentCompact,
            [`${SIDEBAR_BUTTONS_DIR}/Custom.JSON`]: JSON.stringify({groupId: "g1", order: 1, text: "Custom", icon: ""}, null, 2),
        });
        fs.install();

        const loaded = await loadSidebarData("Btn");
        fs.resetLogs();

        // 只编辑 Custom.JSON：不得重写 groups.json 或 agent.json，且保留 .JSON 大小写文件名
        const edited = updateButton(loaded.data, "Custom", {text: "Custom 2", icon: "iconStar"}, "g1");
        const saved = await saveSidebarData(edited, loaded.snapshot);
        expect(fs.putPaths).toEqual([`${SIDEBAR_BUTTONS_DIR}/Custom.JSON`]);
        expect(fs.removePaths).toEqual([]);
        expect(fs.files.get(`${SIDEBAR_BUTTONS_DIR}/agent.json`)).toBe(agentCompact);

        // 外部提前删掉了 Custom.JSON 时，removeFile 404 视为幂等成功
        fs.resetLogs();
        fs.files.delete(`${SIDEBAR_BUTTONS_DIR}/Custom.JSON`);
        const removed = removeButton(saved.data, "Custom");
        await saveSidebarData(removed, saved.snapshot);
        expect(fs.putPaths).toEqual([]);
        expect(fs.removePaths).toEqual([`${SIDEBAR_BUTTONS_DIR}/Custom.JSON`]);
    });

    it("skips corrupted/unreadable button files without deleting or overwriting them on save", async () => {
        const fs = createMemoryFs({
            [`${SIDEBAR_BUTTONS_DIR}/broken.json`]: "{not valid json",
            [`${SIDEBAR_BUTTONS_DIR}/empty.json`]: "",
            [`${SIDEBAR_BUTTONS_DIR}/unreadable.json`]: JSON.stringify({text: "Hidden"}),
            [`${SIDEBAR_BUTTONS_DIR}/good.json`]: JSON.stringify({text: "Good", icon: ""}),
        });
        fs.unreadablePaths.add(`${SIDEBAR_BUTTONS_DIR}/unreadable.json`);
        fs.install();

        const loaded = await loadSidebarData("Btn");
        expect(loaded.data.ungrouped.map((b) => b.config.text)).toEqual(["Good"]);
        expect(Object.keys(loaded.snapshot.skippedFiles).sort()).toEqual(["broken.json", "empty.json", "unreadable.json"]);

        // 即使新建按钮的 ID 与 broken.json 同名，也不得覆盖损坏文件，应自动追加 -2
        fs.resetLogs();
        const next = {
            groups: [],
            ungrouped: [
                ...loaded.data.ungrouped,
                {id: "broken", fileName: "broken.json", config: {text: "New", icon: ""}},
            ],
        };
        const saved = await saveSidebarData(next, loaded.snapshot);
        expect(fs.files.get(`${SIDEBAR_BUTTONS_DIR}/broken.json`)).toBe("{not valid json");
        expect(fs.files.get(`${SIDEBAR_BUTTONS_DIR}/empty.json`)).toBe("");
        expect(fs.removePaths).toEqual([]);
        expect(saved.data.ungrouped.some((b) => b.fileName === "broken-2.json")).toBe(true);
        // 无分组且原本无 groups.json 时，不创建多余的 groups.json
        expect(fs.files.has(SIDEBAR_GROUPS_PATH)).toBe(false);
    });

    it("preserves buttons and refuses overwriting corrupted groups.json until fixed", async () => {
        const brokenGroups = "{broken";
        const fs = createMemoryFs({
            [SIDEBAR_GROUPS_PATH]: brokenGroups,
            [`${SIDEBAR_BUTTONS_DIR}/b1.json`]: JSON.stringify({groupId: "g1", order: 0, text: "WorkBtn", icon: ""}, null, 4),
        });
        fs.install();

        const loaded = await loadSidebarData("Btn");
        expect(loaded.snapshot.groupsCorrupted).toBe(true);
        expect(loaded.data.groups).toEqual([]);
        expect(loaded.data.ungrouped).toHaveLength(1);
        expect(loaded.data.ungrouped[0].missingGroupId).toBe("g1");

        // 仍可新增未分组按钮，且不覆写损坏的 groups.json，也不抹掉 b1.json 的 groupId
        fs.resetLogs();
        const withNew = addButton(loaded.data, {text: "Loose", icon: ""}, "").data;
        const saved = await saveSidebarData(withNew, loaded.snapshot);
        expect(fs.files.get(SIDEBAR_GROUPS_PATH)).toBe(brokenGroups);
        expect(fs.putPaths).not.toContain(SIDEBAR_GROUPS_PATH);
        expect(fs.putPaths).not.toContain(`${SIDEBAR_BUTTONS_DIR}/b1.json`);
        expect(JSON.parse(fs.files.get(`${SIDEBAR_BUTTONS_DIR}/b1.json`)!).groupId).toBe("g1");

        // 尝试修改分组时抛出 SidebarSaveError，拒绝覆写损坏文件
        const withGroup = addGroup(saved.data, "NewGroup", {type: "global"}).data;
        await expect(saveSidebarData(withGroup, saved.snapshot)).rejects.toBeInstanceOf(SidebarSaveError);
        expect(fs.files.get(SIDEBAR_GROUPS_PATH)).toBe(brokenGroups);

        // 外部修复 groups.json 后，b1 自动回到原分组
        fs.files.set(SIDEBAR_GROUPS_PATH, serializeSidebarGroups([{id: "g1", name: "Work", scope: {type: "global"}}]));
        const recovered = await loadSidebarData("Btn");
        expect(recovered.snapshot.groupsCorrupted).toBe(false);
        expect(recovered.data.groups[0].buttons.map((b) => b.id)).toEqual(["b1"]);
        expect(recovered.data.ungrouped.map((b) => b.config.text)).toEqual(["Loose"]);
    });

    it("clears dangling groupId only when explicitly moved or edited", async () => {
        const fs = createMemoryFs({
            [SIDEBAR_GROUPS_PATH]: serializeSidebarGroups([]),
            [`${SIDEBAR_BUTTONS_DIR}/orphan.json`]: JSON.stringify({groupId: "gone", text: "Orphan", icon: ""}, null, 4),
        });
        fs.install();

        const loaded = await loadSidebarData("Btn");
        expect(loaded.data.ungrouped[0].missingGroupId).toBe("gone");

        const moved = moveButton(loaded.data, "orphan", "");
        await saveSidebarData(moved, loaded.snapshot);
        const written = JSON.parse(fs.files.get(`${SIDEBAR_BUTTONS_DIR}/orphan.json`)!) as Record<string, unknown>;
        expect(written).not.toHaveProperty("groupId");
    });

    it("writes before deleting and returns applied snapshot on partial failure", async () => {
        const fs = createMemoryFs({
            [`${SIDEBAR_BUTTONS_DIR}/old.json`]: JSON.stringify({text: "Old", icon: ""}, null, 4),
        });
        fs.install();
        const loaded = await loadSidebarData("Btn");

        fs.resetLogs();
        fs.setFailPutOnPath(`${SIDEBAR_BUTTONS_DIR}/b2.json`);
        const next = {
            groups: [],
            ungrouped: [
                {id: "b1", fileName: "b1.json", order: 0, config: {text: "One", icon: ""}},
                {id: "b2", fileName: "b2.json", order: 1, config: {text: "Two", icon: ""}},
            ],
        };
        let caught: unknown;
        try {
            await saveSidebarData(next, loaded.snapshot);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(SidebarSaveError);
        const saveError = caught as SidebarSaveError;
        // 写入失败前不执行删除，old.json 仍在盘上，且 b1.json 已记入 applied snapshot
        expect(fs.files.has(`${SIDEBAR_BUTTONS_DIR}/old.json`)).toBe(true);
        expect(fs.files.has(`${SIDEBAR_BUTTONS_DIR}/b1.json`)).toBe(true);
        expect(saveError.snapshot.buttonFiles).toHaveProperty("old.json");
        expect(saveError.snapshot.buttonFiles).toHaveProperty("b1.json");
        expect(saveError.snapshot.buttonFiles).not.toHaveProperty("b2.json");
    });
});

describe("scope evaluation", () => {
    it("extracts ancestor document IDs from storage path", () => {
        expect(extractAncestorIds("/a.sy")).toEqual(["a"]);
        expect(extractAncestorIds("/a/b/c.sy")).toEqual(["a", "b", "c"]);
        expect(extractAncestorIds("")).toEqual([]);
    });

    it("evaluates global, notebook, document and documentTree scopes", () => {
        const notebooks = new Set(["box1"]);
        const docs = new Map([
            ["doc1", {id: "doc1", name: "Root"}],
            ["doc2", {id: "doc2", name: "Other"}],
            ["gone", null],
        ]);
        const childDoc = {rootID: "child1", notebookId: "box1", path: "/doc1/sub/child1.sy", title: "Child"};
        const otherDoc = {rootID: "doc2", notebookId: "box1", path: "/doc2.sy", title: "Other"};

        expect(evaluateGroupScope({type: "global"}, undefined, notebooks, docs)).toBe("matched");
        expect(evaluateGroupScope({type: "notebook", notebookId: "box1"}, childDoc, notebooks, docs)).toBe("matched");
        expect(evaluateGroupScope({type: "notebook", notebookId: "box1"}, undefined, notebooks, docs)).toBe("unmatched");
        expect(evaluateGroupScope({type: "notebook", notebookId: "deleted"}, childDoc, notebooks, docs)).toBe("invalid");

        expect(evaluateGroupScope({type: "document", documentId: "child1"}, childDoc, notebooks, docs)).toBe("matched");
        expect(evaluateGroupScope({type: "document", documentId: "doc1"}, childDoc, notebooks, docs)).toBe("unmatched");
        expect(evaluateGroupScope({type: "document", documentId: "gone"}, childDoc, notebooks, docs)).toBe("invalid");
        expect(evaluateGroupScope({type: "document", documentId: ""}, childDoc, notebooks, docs)).toBe("invalid");

        expect(evaluateGroupScope({type: "documentTree", documentId: "doc1"}, childDoc, notebooks, docs)).toBe("matched");
        expect(evaluateGroupScope({type: "documentTree", documentId: "child1"}, childDoc, notebooks, docs)).toBe("matched");
        expect(evaluateGroupScope({type: "documentTree", documentId: "doc1"}, otherDoc, notebooks, docs)).toBe("unmatched");
        expect(evaluateGroupScope({type: "documentTree", documentId: "gone"}, childDoc, notebooks, docs)).toBe("invalid");
    });
});

describe("mutations", () => {
    it("adds, updates, moves and removes groups (with and without keeping buttons)", () => {
        let state = emptySidebarData();
        const r1 = addGroup(state, "A", {type: "global"});
        state = r1.data;
        const r2 = addGroup(state, "B", {type: "global"});
        state = r2.data;
        state = updateGroup(state, r1.group.id, "A1", {type: "notebook", notebookId: "box1"});
        expect(state.groups[0].name).toBe("A1");
        expect(state.groups[0].scope).toEqual({type: "notebook", notebookId: "box1"});

        state = moveGroup(state, r2.group.id, r1.group.id, "before");
        expect(state.groups.map((g) => g.name)).toEqual(["B", "A1"]);

        state = addButton(state, {text: "Keep me", icon: ""}, r2.group.id).data;
        const kept = removeGroup(state, r2.group.id, true);
        expect(kept.groups.map((g) => g.name)).toEqual(["A1"]);
        expect(kept.ungrouped.map((b) => b.config.text)).toEqual(["Keep me"]);

        const dropped = removeGroup(state, r2.group.id, false);
        expect(dropped.groups.map((g) => g.name)).toEqual(["A1"]);
        expect(dropped.ungrouped).toHaveLength(0);
    });

    it("adds, updates, duplicates, moves and removes buttons", () => {
        const g1 = addGroup(emptySidebarData(), "G1", {type: "global"});
        const g2 = addGroup(g1.data, "G2", {type: "global"});
        let state = g2.data;
        const b1 = addButton(state, {text: "One", icon: ""}, g1.group.id);
        state = b1.data;
        const b2 = addButton(state, {text: "Two", icon: ""}, g1.group.id);
        state = b2.data;

        state = duplicateButton(state, b1.button.id);
        expect(state.groups[0].buttons.map((b) => b.config.text)).toEqual(["One", "One", "Two"]);

        state = moveButton(state, b2.button.id, g1.group.id, b1.button.id, "before");
        expect(state.groups[0].buttons.map((b) => b.config.text)).toEqual(["Two", "One", "One"]);

        state = moveButton(state, b2.button.id, g2.group.id);
        expect(state.groups[1].buttons.map((b) => b.config.text)).toEqual(["Two"]);

        state = updateButton(state, b2.button.id, {text: "Two-U", icon: "iconStar", color: 3}, "");
        expect(state.groups[1].buttons).toHaveLength(0);
        expect(state.ungrouped[0].config).toEqual({text: "Two-U", icon: "iconStar", color: 3});

        state = removeButton(state, b2.button.id);
        expect(state.ungrouped).toHaveLength(0);
    });
});

describe("collapse state", () => {
    it("persists collapsed section keys in localStorage only", () => {
        expect(loadCollapsedSections().size).toBe(0);
        saveCollapsedSections(new Set(["current", "group:g1"]));
        expect(Array.from(loadCollapsedSections()).sort()).toEqual(["current", "group:g1"]);

        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "{broken");
        expect(loadCollapsedSections().size).toBe(0);
    });
});
