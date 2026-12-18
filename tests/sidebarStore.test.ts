import {beforeEach, describe, expect, it, vi} from "vitest";
import {SIDEBAR_CONFIG_PATH} from "../src/core/pluginPaths";
import {
    addButton,
    addGroup,
    duplicateButton,
    emptySidebarData,
    evaluateGroupScope,
    extractAncestorIds,
    loadCollapsedSections,
    loadSidebarData,
    moveButton,
    moveGroup,
    parseSidebarData,
    removeButton,
    removeGroup,
    saveCollapsedSections,
    saveSidebarData,
    serializeSidebarData,
    SIDEBAR_COLLAPSED_KEY,
    updateButton,
    updateGroup,
} from "../src/ui/managers/sidebarStore";
import {jsonResponse, kernelErrorResponse, readFileText, textResponse} from "./helpers";
import {fetchSyncPost} from "./mocks/siyuan";

beforeEach(() => {
    window.localStorage.clear();
});

describe("parseSidebarData / serializeSidebarData", () => {
    it("returns empty data for blank text", () => {
        expect(parseSidebarData("   ", "Btn")).toEqual(emptySidebarData());
    });

    it("returns undefined for invalid JSON or non-object root", () => {
        expect(parseSidebarData("{bad", "Btn")).toBeUndefined();
        expect(parseSidebarData("[]", "Btn")).toBeUndefined();
        expect(parseSidebarData('"hello"', "Btn")).toBeUndefined();
    });

    it("parses groups, scopes, colors, actions and ungrouped buttons while skipping invalid entries", () => {
        const raw = JSON.stringify({
            groups: [
                {
                    id: "g1",
                    name: "Work",
                    scope: {type: "notebook", notebookId: "box1"},
                    buttons: [
                        {id: "b1", text: "Daily", icon: "iconCalendar", color: 2, action: {type: "command", command: "dailyNote"}},
                        {id: "b2", unknownOnly: true},
                        "not-an-object",
                    ],
                },
                {id: "g-empty-name", name: "   "},
                {
                    id: "g2",
                    name: "Docs",
                    scope: {type: "documentTree", documentId: "doc1"},
                    buttons: [{text: "No ID"}],
                },
            ],
            ungrouped: [
                {id: "u1", text: "Ping", icon: "", action: {type: "link", link: "https://example.com"}},
            ],
        });
        const parsed = parseSidebarData(raw, "Btn");
        expect(parsed).toBeDefined();
        expect(parsed!.groups).toHaveLength(2);
        expect(parsed!.groups[0]).toEqual({
            id: "g1",
            name: "Work",
            scope: {type: "notebook", notebookId: "box1"},
            buttons: [
                {id: "b1", config: {text: "Daily", icon: "iconCalendar", color: 2, action: {type: "command", command: "dailyNote"}}},
            ],
        });
        expect(parsed!.groups[1].scope).toEqual({type: "documentTree", documentId: "doc1"});
        expect(parsed!.groups[1].buttons[0].id).toBeTruthy();
        expect(parsed!.ungrouped).toHaveLength(1);

        const roundTrip = parseSidebarData(serializeSidebarData(parsed!), "Btn");
        expect(roundTrip).toEqual(parsed);
    });

    it("deduplicates colliding group and button IDs", () => {
        const parsed = parseSidebarData(JSON.stringify({
            groups: [
                {id: "dup", name: "A", buttons: [{id: "b", text: "1"}]},
                {id: "dup", name: "B", buttons: [{id: "b", text: "2"}]},
            ],
            ungrouped: [{id: "b", text: "3"}],
        }), "Btn")!;
        expect(parsed.groups[0].id).not.toBe(parsed.groups[1].id);
        const buttonIds = [parsed.groups[0].buttons[0].id, parsed.groups[1].buttons[0].id, parsed.ungrouped[0].id];
        expect(new Set(buttonIds).size).toBe(3);
    });
});

describe("loadSidebarData / saveSidebarData", () => {
    it("returns empty data when the config file does not exist (HTTP 202 + code 404)", async () => {
        vi.mocked(fetch).mockResolvedValue(jsonResponse({code: 404, msg: "not found"}, {status: 202}));
        await expect(loadSidebarData("Btn")).resolves.toEqual({data: emptySidebarData(), raw: ""});
    });

    it("throws on non-404 kernel error", async () => {
        vi.mocked(fetch).mockResolvedValue(kernelErrorResponse("permission denied"));
        await expect(loadSidebarData("Btn")).rejects.toThrow("permission denied");
    });

    it("reads and writes config.json under sidebar/", async () => {
        const initial = addGroup(emptySidebarData(), "General", {type: "global"}).data;
        const written = await saveSidebarData(initial);
        expect(fetchSyncPost).toHaveBeenCalledWith("/api/file/putFile", expect.any(FormData), undefined, false);
        const form = fetchSyncPost.mock.calls[0][1] as FormData;
        expect(form.get("path")).toBe(SIDEBAR_CONFIG_PATH);
        expect(form.get("isDir")).toBe("false");
        expect(await readFileText(form.get("file") as File)).toBe(written);

        vi.mocked(fetch).mockResolvedValue(textResponse(written));
        const loaded = await loadSidebarData("Btn");
        expect(loaded.data).toEqual(initial);
        expect(loaded.raw).toBe(written);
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
