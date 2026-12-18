import {afterEach, describe, expect, it, vi} from "vitest";
import {
    buttonLinkErrorMessage,
    formatButtonLinkLabels,
    loadTopBarLinkOptions,
    normalizeButtonLinkBlockID,
    resolveButtonLink,
} from "../src/action/buttonLink";
import {parseButtonConfig} from "../src/button/buttonBlock";
import {SIDEBAR_BUTTONS_DIR, TOPBAR_DIR} from "../src/core/pluginPaths";
import {fetchSyncPost} from "./mocks/siyuan";
import {jsonResponse, makeI18n, textResponse} from "./helpers";

const baseOptions = {
    defaultText: "Button",
    topBarDefaultText: "Quick",
    parseConfig: parseButtonConfig,
};

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe("normalizeButtonLinkBlockID", () => {
    it("trims plain block IDs and extracts IDs from siyuan://blocks/ URIs", () => {
        expect(normalizeButtonLinkBlockID("  20240101000000-abcdefg  ")).toBe("20240101000000-abcdefg");
        expect(normalizeButtonLinkBlockID("siyuan://blocks/20240101000000-abcdefg?focus=1#top"))
            .toBe("20240101000000-abcdefg");
        expect(normalizeButtonLinkBlockID("SIYUAN://BLOCKS/20240101000000-xyz")).toBe("20240101000000-xyz");
        expect(normalizeButtonLinkBlockID("   ")).toBe("");
    });
});

describe("formatButtonLinkLabels", () => {
    it("appends the file name only for duplicate labels", () => {
        const result = formatButtonLinkLabels([
            {value: "a.json", label: "Sync"},
            {value: "b.json", label: "Unique"},
            {value: "c.json", label: "Sync"},
        ]);
        expect(result).toEqual([
            {value: "a.json", label: "Sync (a.json)"},
            {value: "b.json", label: "Unique"},
            {value: "c.json", label: "Sync (c.json)"},
        ]);
    });
});

describe("buttonLinkErrorMessage", () => {
    it("maps every error reason to its i18n key", () => {
        const i18n = makeI18n();
        expect(buttonLinkErrorMessage(i18n, "self")).toBe("buttonLinkSelf");
        expect(buttonLinkErrorMessage(i18n, "missing")).toBe("buttonLinkMissing");
        expect(buttonLinkErrorMessage(i18n, "invalid")).toBe("buttonLinkInvalid");
        expect(buttonLinkErrorMessage(i18n, "nested")).toBe("buttonLinkNested");
        expect(buttonLinkErrorMessage(i18n, "empty")).toBe("buttonLinkEmpty");
    });
});

describe("resolveButtonLink", () => {
    it("rejects empty targets and self references", async () => {
        expect(await resolveButtonLink("block", "  ", baseOptions)).toEqual({ok: false, reason: "missing"});
        expect(await resolveButtonLink("block", "siyuan://blocks/b1", {
            ...baseOptions,
            self: {targetType: "block", target: "b1"},
        })).toEqual({ok: false, reason: "self"});
        expect(await resolveButtonLink("topbar", "a.json", {
            ...baseOptions,
            self: {targetType: "topbar", target: "a.json"},
        })).toEqual({ok: false, reason: "self"});
    });

    it("resolves a rendered document button block inside .protyle-wysiwyg before querying SQL", async () => {
        // 面包屑等非正文区域可能排在前面且带有相同 data-node-id，必须忽略而不能误判为 invalid
        const breadcrumb = document.createElement("span");
        breadcrumb.className = "protyle-breadcrumb__item";
        breadcrumb.setAttribute("data-node-id", "b-dom");
        const wysiwyg = document.createElement("div");
        wysiwyg.className = "protyle-wysiwyg";
        const node = document.createElement("div");
        node.setAttribute("data-type", "NodeCustomBlock");
        node.setAttribute("data-node-id", "b-dom");
        node.setAttribute("data-info", "button-in-siyuan/button");
        node.setAttribute("data-content", JSON.stringify({text: "DOM Btn", action: {type: "command", command: "sync"}}));
        wysiwyg.append(node);
        document.body.append(breadcrumb, wysiwyg);

        const result = await resolveButtonLink("block", "b-dom", baseOptions);
        expect(fetchSyncPost).not.toHaveBeenCalled();
        expect(result).toEqual({
            ok: true,
            label: "DOM Btn",
            config: {text: "DOM Btn", icon: "", color: undefined, action: {type: "command", command: "sync"}},
        });
    });

    it("falls back to SQL when only non-wysiwyg nodes share the data-node-id", async () => {
        const listItem = document.createElement("li");
        listItem.className = "b3-list-item";
        listItem.setAttribute("data-node-id", "b-tree");
        document.body.append(listItem);

        fetchSyncPost.mockResolvedValue({
            code: 0,
            data: [{
                type: "custom",
                markdown: "  ;;;button-in-siyuan/button  \n{}\n;;;",
                content: JSON.stringify({text: "From SQL", action: {type: "command", command: "sync"}}),
            }],
        });

        const result = await resolveButtonLink("block", "b-tree", baseOptions);
        expect(fetchSyncPost).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            ok: true,
            label: "From SQL",
            config: {text: "From SQL", icon: "", color: undefined, action: {type: "command", command: "sync"}},
        });
    });

    it("ignores embedded query blocks and falls back to SQL", async () => {
        const wysiwyg = document.createElement("div");
        wysiwyg.className = "protyle-wysiwyg";
        const embed = document.createElement("div");
        embed.setAttribute("data-type", "NodeBlockQueryEmbed");
        const node = document.createElement("div");
        node.setAttribute("data-type", "NodeCustomBlock");
        node.setAttribute("data-node-id", "b-sql");
        node.setAttribute("data-info", "button-in-siyuan/button");
        node.setAttribute("data-content", JSON.stringify({text: "Embed", action: {type: "link", link: "https://old"}}));
        embed.append(node);
        wysiwyg.append(embed);
        document.body.append(wysiwyg);

        fetchSyncPost.mockResolvedValue({
            code: 0,
            data: [{
                type: "custom",
                markdown: ";;;button-in-siyuan/button\n{}\n;;;",
                content: JSON.stringify({text: "SQL Btn", action: {type: "link", link: "https://new"}}),
            }],
        });

        const result = await resolveButtonLink("block", "b-sql", baseOptions);
        expect(fetchSyncPost).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            ok: true,
            label: "SQL Btn",
            config: {text: "SQL Btn", icon: "", color: undefined, action: {type: "link", link: "https://new"}},
        });
    });

    it("reports missing, invalid, nested and empty document blocks", async () => {
        fetchSyncPost.mockResolvedValueOnce({code: 0, data: []});
        expect(await resolveButtonLink("block", "gone", baseOptions)).toEqual({ok: false, reason: "missing"});

        fetchSyncPost.mockResolvedValueOnce({code: 0, data: [{type: "p", content: "hello", markdown: "hello"}]});
        expect(await resolveButtonLink("block", "para", baseOptions)).toEqual({ok: false, reason: "invalid"});

        fetchSyncPost.mockResolvedValueOnce({
            code: 0,
            data: [{
                type: "custom",
                markdown: ";;;button-in-siyuan/button-other\n{}\n;;;",
                content: JSON.stringify({text: "Other", action: {type: "command", command: "sync"}}),
            }],
        });
        expect(await resolveButtonLink("block", "other-custom", baseOptions)).toEqual({ok: false, reason: "invalid"});

        fetchSyncPost.mockResolvedValueOnce({
            code: 0,
            data: [{
                type: "custom",
                markdown: ";;;button-in-siyuan/button\n{}\n;;;",
                content: JSON.stringify({text: "Hop", action: {type: "buttonLink", targetType: "block", target: "c"}}),
            }],
        });
        expect(await resolveButtonLink("block", "hop", baseOptions)).toEqual({ok: false, reason: "nested"});

        fetchSyncPost.mockResolvedValueOnce({
            code: 0,
            data: [{
                type: "custom",
                markdown: ";;;button-in-siyuan/button\n{}\n;;;",
                content: JSON.stringify({text: "Idle"}),
            }],
        });
        expect(await resolveButtonLink("block", "idle", baseOptions)).toEqual({ok: false, reason: "empty", label: "Idle"});
    });

    it("resolves topbar and sidebar JSON files and rejects unsafe file names", async () => {
        expect(await resolveButtonLink("topbar", "../escape.json", baseOptions)).toEqual({ok: false, reason: "invalid"});
        expect(await resolveButtonLink("sidebar", "plain.txt", baseOptions)).toEqual({ok: false, reason: "invalid"});

        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
            const {path} = JSON.parse(String(init?.body)) as {path: string};
            if (path === `${TOPBAR_DIR}/sync.json`) {
                return textResponse(JSON.stringify({text: "Sync", color: 3, action: {type: "command", command: "sync"}}));
            }
            if (path === `${SIDEBAR_BUTTONS_DIR}/run.json`) {
                return textResponse(JSON.stringify({groupId: "g1", text: "Run JS", action: {type: "script", script: "1"}}));
            }
            if (path === `${SIDEBAR_BUTTONS_DIR}/broken.json`) {
                return textResponse("{not-json");
            }
            return jsonResponse({code: 404, msg: "not found"}, {status: 202});
        });

        const topBar = await resolveButtonLink("topbar", "sync.json", baseOptions);
        expect(topBar).toEqual({
            ok: true,
            label: "Sync",
            config: {text: "Sync", icon: "", action: {type: "command", command: "sync"}},
        });

        const sidebar = await resolveButtonLink("sidebar", "run.json", baseOptions);
        expect(sidebar).toEqual({
            ok: true,
            label: "Run JS",
            config: {text: "Run JS", icon: "", color: undefined, action: {type: "script", script: "1"}},
        });

        expect(await resolveButtonLink("sidebar", "broken.json", baseOptions)).toEqual({ok: false, reason: "invalid"});
        expect(await resolveButtonLink("topbar", "missing.json", baseOptions)).toEqual({ok: false, reason: "missing"});
        expect(fetchSpy).toHaveBeenCalledTimes(4);
    });
});

describe("loadTopBarLinkOptions", () => {
    it("loads valid topbar JSON files, skips broken ones and flags buttonLink items", async () => {
        fetchSyncPost.mockResolvedValue({
            code: 0,
            data: [
                {name: "02-link.json", isDir: false},
                {name: "01-sync.json", isDir: false},
                {name: "bad.json", isDir: false},
                {name: "sub", isDir: true},
                {name: "note.txt", isDir: false},
            ],
        });
        vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
            const {path} = JSON.parse(String(init?.body)) as {path: string};
            if (path.endsWith("01-sync.json")) {
                return textResponse(JSON.stringify({text: "Sync", action: {type: "command", command: "sync"}}));
            }
            if (path.endsWith("02-link.json")) {
                return textResponse(JSON.stringify({
                    text: "Alias",
                    action: {type: "buttonLink", targetType: "topbar", target: "01-sync.json"},
                }));
            }
            return textResponse("{oops");
        });

        const options = await loadTopBarLinkOptions("Quick", parseButtonConfig);
        expect(options).toEqual([
            {value: "01-sync.json", label: "Sync", isLink: false},
            {value: "02-link.json", label: "Alias", isLink: true},
        ]);
    });
});
