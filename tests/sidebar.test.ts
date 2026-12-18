import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {SIDEBAR_BUTTONS_DIR, SIDEBAR_GROUPS_PATH} from "../src/core/pluginPaths";
import {SidebarController} from "../src/ui/managers/sidebar";
import {setMobileSafeMode} from "../src/ui/safeMode";
import type {ISidebarData} from "../src/ui/managers/sidebarStore";
import {serializeSidebarButtonFile, serializeSidebarGroups} from "../src/ui/managers/sidebarStore";
import {flushPromises, jsonResponse, makeContext, readFileText, textResponse, touchEvent} from "./helpers";
import {Dialog, fetchSyncPost, getActiveEditor, Menu, platformUtils} from "./mocks/siyuan";

const sampleData = (): ISidebarData => ({
    groups: [
        {
            id: "g-global",
            name: "Global",
            scope: {type: "global"},
            buttons: [
                {id: "b1", config: {text: "Alpha", icon: "iconStar", color: 2, action: {type: "link", link: "https://a.test"}}},
                {id: "b2", config: {text: "Beta", icon: ""}},
            ],
        },
        {
            id: "g-work",
            name: "Work",
            scope: {type: "notebook", notebookId: "box-work"},
            buttons: [{id: "b3", config: {text: "Standup", icon: ""}}],
        },
        {
            id: "g-missing",
            name: "Orphan",
            scope: {type: "notebook", notebookId: "box-gone"},
            buttons: [],
        },
    ],
    ungrouped: [
        {id: "u1", config: {text: "Loose", icon: ""}},
    ],
});

const seedStorage = (target: Map<string, string>, data: ISidebarData) => {
    target.clear();
    target.set(SIDEBAR_GROUPS_PATH, serializeSidebarGroups(data.groups));
    data.groups.forEach((group) => {
        group.buttons.forEach((button, index) => {
            target.set(
                `${SIDEBAR_BUTTONS_DIR}/${button.id}.json`,
                serializeSidebarButtonFile({groupId: group.id, order: index, config: button.config}),
            );
        });
    });
    data.ungrouped.forEach((button, index) => {
        target.set(
            `${SIDEBAR_BUTTONS_DIR}/${button.id}.json`,
            serializeSidebarButtonFile({order: index, config: button.config}),
        );
    });
};

let storedFiles = new Map<string, string>();
let currentNoteSql: Array<{id: string; content: string}> = [];
let currentNoteOrders: string[] | null = null;
let controller: SidebarController | undefined;

beforeEach(() => {
    window.localStorage.clear();
    setMobileSafeMode(false);
    storedFiles = new Map();
    seedStorage(storedFiles, sampleData());
    currentNoteSql = [];
    currentNoteOrders = null;
    window.siyuan = {
        ...window.siyuan,
        notebooks: [
            {id: "box-home", name: "Home", closed: false},
            {id: "box-work", name: "Work", closed: false},
        ],
        languages: {min: "Minimize"},
    } as never;
    getActiveEditor.mockReturnValue(undefined);

    vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (input === "/api/file/getFile") {
            const path = JSON.parse(String((init as RequestInit).body)).path as string;
            if (!storedFiles.has(path)) {
                return jsonResponse({code: 404, msg: "not found"}, {status: 202});
            }
            return textResponse(storedFiles.get(path)!);
        }
        return textResponse("{}");
    });

    fetchSyncPost.mockImplementation(async (url, body) => {
        if (url === "/api/file/readDir") {
            const dir = (body as {path: string}).path;
            const prefix = `${dir}/`;
            const entries = Array.from(storedFiles.keys())
                .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
                .map((path) => ({name: path.slice(prefix.length), isDir: false}));
            if (entries.length === 0) {
                return {code: 404, msg: "not found", data: null};
            }
            return {code: 0, data: entries};
        }
        if (url === "/api/file/putFile") {
            const form = body as FormData;
            const path = String(form.get("path"));
            storedFiles.set(path, await readFileText(form.get("file") as File));
            return {code: 0, data: null};
        }
        if (url === "/api/file/removeFile") {
            const path = (body as {path: string}).path;
            if (!storedFiles.has(path)) {
                return {code: 404, msg: "not found", data: null};
            }
            storedFiles.delete(path);
            return {code: 0, data: null};
        }
        if (url === "/api/query/sql") {
            return {code: 0, data: currentNoteSql};
        }
        if (url === "/api/block/getDocBlocksOrders") {
            return currentNoteOrders
                ? {code: 0, data: currentNoteOrders}
                : {code: -1, data: null};
        }
        if (url === "/api/block/getDocsInfo") {
            return {code: 0, data: []};
        }
        if (url === "/api/block/deleteBlock") {
            const id = (body as {id: string}).id;
            currentNoteSql = currentNoteSql.filter((row) => row.id !== id);
            if (currentNoteOrders) {
                currentNoteOrders = currentNoteOrders.filter((item) => item !== id);
            }
            return {code: 0, data: null};
        }
        return {code: 0, data: null};
    });
});

afterEach(() => {
    controller?.dispose();
    controller = undefined;
    document.body.innerHTML = "";
    vi.useRealTimers();
});

const mountPanel = async (isMobile = false) => {
    const context = makeContext({isMobile});
    const host = document.createElement("div");
    if (isMobile) {
        host.className = "side-panel";
    }
    const container = document.createElement("div");
    host.append(container);
    document.body.append(host);
    controller = new SidebarController(() => context);
    controller.mount(container);
    await flushPromises();
    await flushPromises();
    return {context, host, container};
};

describe("SidebarController", () => {
    it("renders scoped groups, ungrouped section and hides current note when empty", async () => {
        const {container} = await mountPanel();
        expect(container.querySelector('[data-bis-section="current"]')).toBeNull();
        expect(container.querySelector('[data-bis-group-id="g-global"]')).not.toBeNull();
        expect(container.querySelector('[data-bis-group-id="g-work"]')).toBeNull();
        expect(container.querySelector('[data-bis-group-id="g-missing"]')).toBeNull();
        expect(container.querySelector('[data-bis-section="ungrouped"]')).not.toBeNull();

        // 开启「显示全部分组」后展示未命中与目标已失效的分组并区分视觉状态
        container.querySelector<HTMLButtonElement>('[data-bis="toggle-show-all"]')!.click();
        expect(container.querySelector('[data-bis-group-id="g-work"]')?.classList.contains("bis-sidebar__group--unmatched")).toBe(true);
        const missingGroup = container.querySelector('[data-bis-group-id="g-missing"]');
        expect(missingGroup?.classList.contains("bis-sidebar__group--invalid")).toBe(true);
        // 空分组展开时提示无按钮，非空分组不显示该提示
        expect(missingGroup?.querySelector('[data-bis="group-empty"]')?.textContent).toBe("sidebarGroupEmpty");
        expect(container.querySelector('[data-bis-group-id="g-global"] [data-bis="group-empty"]')).toBeNull();
    });

    it("pins current note button blocks in exact document order and locates on menu click", async () => {
        currentNoteSql = [
            {id: "blk-2", content: JSON.stringify({text: "Second", icon: ""})},
            {id: "blk-1", content: JSON.stringify({text: "First", icon: ""})},
        ];
        currentNoteOrders = ["blk-1", "blk-2"];
        getActiveEditor.mockReturnValue({
            protyle: {
                block: {rootID: "doc1"},
                notebookId: "box-work",
                path: "/doc1.sy",
                element: document.createElement("div"),
                title: {editElement: Object.assign(document.createElement("div"), {textContent: "My Doc"})},
            },
        });
        const {container} = await mountPanel();
        const sections = Array.from(container.querySelectorAll<HTMLElement>(".bis-sidebar__group"));
        expect(sections[0].dataset.bisSection).toBe("current");
        const labels = Array.from(sections[0].querySelectorAll(".bis-sidebar__button-text")).map((el) => el.textContent);
        expect(labels).toEqual(["First", "Second"]);
        // 工作笔记本分组已命中
        expect(container.querySelector('[data-bis-group-id="g-work"]')).not.toBeNull();

        // 右键菜单支持定位到文档
        const firstBtn = sections[0].querySelector<HTMLButtonElement>('[data-bis-block-id="blk-1"]')!;
        firstBtn.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, cancelable: true, clientX: 10, clientY: 10}));
        const menu = Menu.instances.at(-1)!;
        const locateItem = menu.items.find((item) => item.label === "managerLocate");
        locateItem.click();
        expect(platformUtils.openByMobile).toHaveBeenCalledWith("siyuan://blocks/blk-1");
    });

    it("temporarily expands collapsed groups during search and restores collapse state when cleared", async () => {
        const {container} = await mountPanel();
        const globalSection = container.querySelector<HTMLElement>('[data-bis-group-id="g-global"]')!;
        const globalHeader = globalSection.querySelector<HTMLElement>('[data-bis="group-header"]')!;
        globalHeader.click();
        // 折叠原地切换以保留 DOM 节点触发 CSS 过渡
        expect(container.querySelector('[data-bis-group-id="g-global"]')).toBe(globalSection);
        expect(globalSection.classList.contains("bis-sidebar__group--collapsed")).toBe(true);
        expect(globalHeader.getAttribute("aria-expanded")).toBe("false");
        expect(globalSection.querySelector<HTMLElement>('[data-bis="group-collapse"]')?.getAttribute("aria-hidden")).toBe("true");

        const search = container.querySelector<HTMLInputElement>('[data-bis="search"]')!;
        const clearBtn = container.querySelector<HTMLButtonElement>('[data-bis="clear-search"]')!;
        expect(clearBtn.classList.contains("bis-sidebar__search-clear--visible")).toBe(false);
        search.value = "Alpha";
        search.dispatchEvent(new Event("input"));
        expect(clearBtn.classList.contains("bis-sidebar__search-clear--visible")).toBe(true);
        const expandedGlobal = container.querySelector<HTMLElement>('[data-bis-group-id="g-global"]')!;
        expect(expandedGlobal.classList.contains("bis-sidebar__group--collapsed")).toBe(false);
        expect(expandedGlobal.querySelectorAll(".bis-sidebar__button")).toHaveLength(1);
        expect(container.querySelector('[data-bis-section="ungrouped"]')).toBeNull();

        clearBtn.click();
        // 清空后恢复折叠状态且隐藏清空按钮
        expect(clearBtn.classList.contains("bis-sidebar__search-clear--visible")).toBe(false);
        const restoredGlobal = container.querySelector<HTMLElement>('[data-bis-group-id="g-global"]')!;
        expect(restoredGlobal.classList.contains("bis-sidebar__group--collapsed")).toBe(true);
        expect(restoredGlobal.querySelector('[data-bis="group-header"]')?.getAttribute("aria-expanded")).toBe("false");
        expect(container.querySelector('[data-bis-section="ungrouped"]')).not.toBeNull();
    });

    it("offers group-only vs delete-with-buttons when deleting a non-empty group", async () => {
        const {container} = await mountPanel();
        const more = container.querySelector<HTMLButtonElement>('[data-bis-group-id="g-global"] [data-bis="group-more"]')!;
        more.click();
        const menu = Menu.instances.at(-1)!;
        menu.items.find((item) => item.label === "sidebarDeleteGroupTitle").click();

        const dialog = Dialog.instances.at(-1)!;
        expect(dialog.options.title).toBe("sidebarDeleteGroupTitle");
        dialog.element.querySelector<HTMLButtonElement>('[data-bis="keep-buttons"]')!.click();
        await vi.waitFor(() => {
            expect(container.querySelector('[data-bis-group-id="g-global"]')).toBeNull();
        });
        const ungroupedLabels = Array.from(container.querySelectorAll('[data-bis-section="ungrouped"] .bis-sidebar__button-text'))
            .map((el) => el.textContent);
        expect(ungroupedLabels).toEqual(["Loose", "Alpha", "Beta"]);
        // 仅删除分组时，原按钮文件保留且 groupId 已移除
        expect(JSON.parse(storedFiles.get(`${SIDEBAR_BUTTONS_DIR}/b1.json`)!)).not.toHaveProperty("groupId");
    });

    it("lists only group names (without scope) in move-to-group submenu and runs custom button", async () => {
        const {container} = await mountPanel();
        const alpha = container.querySelector<HTMLButtonElement>('[data-bis-button-id="b1"]')!;
        alpha.click();
        expect(platformUtils.openByMobile).toHaveBeenCalledWith("https://a.test");

        alpha.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, cancelable: true, clientX: 20, clientY: 20}));
        const menu = Menu.instances.at(-1)!;
        const moveItem = menu.items.find((item) => item.label === "sidebarMenuMoveToGroup");
        expect(moveItem.submenu.map((item: {label: string}) => item.label)).toEqual([
            "Global",
            "Work",
            "Orphan",
            "sidebarUngrouped",
        ]);
    });

    it("supports mobile long-press menu and hides the side panel under mobile safe mode", async () => {
        setMobileSafeMode(true);
        const {host, container} = await mountPanel(true);

        vi.useFakeTimers();
        const alpha = container.querySelector<HTMLButtonElement>('[data-bis-button-id="b1"]')!;
        const groupHeader = container.querySelector<HTMLElement>('[data-bis-group-id="g-global"] [data-bis="group-header"]')!;
        // 移动端使用原生 .toolbar.toolbar--dark + .toolbar__icon 顶栏，且禁用按钮与分组拖拽
        expect(container.querySelector(".toolbar.toolbar--dark")).not.toBeNull();
        expect(container.querySelectorAll(".toolbar .toolbar__icon")).toHaveLength(3);
        expect(alpha.draggable).toBe(false);
        expect(groupHeader.draggable).toBe(false);
        alpha.dispatchEvent(touchEvent("touchstart", [{clientX: 10, clientY: 10}]));
        vi.advanceTimersByTime(520);
        const menu = Menu.instances.at(-1)!;
        expect(menu).toBeDefined();
        // 长按后的补发 click 不应执行按钮
        alpha.click();
        expect(platformUtils.openByMobile).not.toHaveBeenCalled();

        // 打开编辑弹窗时安全模式应隐藏下层 side-panel，关闭后恢复
        menu.items.find((item) => item.label === "sidebarMenuEdit").click();
        expect(host.style.display).toBe("none");
        const editorDialog = Dialog.instances.at(-1)!;
        editorDialog.destroy();
        expect(host.style.display).toBe("");
    });

    it("shows empty state with hidden group hint when all groups are outside current scope", async () => {
        seedStorage(storedFiles, {
            groups: [{id: "g-work", name: "Work", scope: {type: "notebook", notebookId: "box-work"}, buttons: []}],
            ungrouped: [],
        });
        const {container} = await mountPanel();
        const empty = container.querySelector('[data-bis="empty"]')!;
        expect(empty).not.toBeNull();
        expect(empty.textContent).toContain("sidebarEmptyHiddenHint");
    });

    it("reloads config when external file changes arrive via reloadConfig and isolates broken button files", async () => {
        storedFiles.set(`${SIDEBAR_BUTTONS_DIR}/broken.json`, "{bad json");
        const {container} = await mountPanel();
        // 单个损坏按钮文件不影响其余分组与按钮渲染
        expect(container.querySelector('[data-bis-group-id="g-global"]')).not.toBeNull();
        expect(container.querySelector('[data-bis-group-id="g-agent"]')).toBeNull();

        storedFiles.set(SIDEBAR_GROUPS_PATH, serializeSidebarGroups([
            {id: "g-agent", name: "Agent Added", scope: {type: "global"}},
        ]));
        storedFiles.set(
            `${SIDEBAR_BUTTONS_DIR}/agent-btn.json`,
            serializeSidebarButtonFile({groupId: "g-agent", config: {text: "From Agent", icon: ""}}),
        );
        await controller!.reloadConfig();
        expect(container.querySelector('[data-bis-group-id="g-agent"]')).not.toBeNull();
        expect(container.querySelector('[data-bis-button-id="agent-btn"]')?.textContent).toContain("From Agent");
        // 原来属于 g-global 的 b1/b2 未丢失，因分组已不存在回落到未分组展示
        expect(container.querySelector('[data-bis-section="ungrouped"] [data-bis-button-id="b1"]')).not.toBeNull();
        // 损坏文件仍被保留在盘上
        expect(storedFiles.get(`${SIDEBAR_BUTTONS_DIR}/broken.json`)).toBe("{bad json");
    });

    it("keeps dragging class intact across dragover and only adds enter animation to newly revealed groups", async () => {
        const {container} = await mountPanel();
        const alpha = container.querySelector<HTMLButtonElement>('[data-bis-button-id="b1"]')!;
        const beta = container.querySelector<HTMLButtonElement>('[data-bis-button-id="b2"]')!;
        vi.spyOn(beta, "getBoundingClientRect").mockReturnValue({
            left: 100, right: 200, top: 0, bottom: 30, width: 100, height: 30, x: 100, y: 0, toJSON: () => ({}),
        });

        alpha.dispatchEvent(new Event("dragstart", {bubbles: true}));
        expect(alpha.classList.contains("bis-sidebar__button--dragging")).toBe(true);

        const dragOver = new MouseEvent("dragover", {bubbles: true, cancelable: true, clientX: 110});
        beta.dispatchEvent(dragOver);
        expect(alpha.classList.contains("bis-sidebar__button--dragging")).toBe(true);
        expect(beta.classList.contains("bis-sidebar__button--drop-before")).toBe(true);

        // 离开面板时清除放置指示，保留拖拽源状态直到 dragend
        const body = container.querySelector<HTMLElement>('[data-bis="body"]')!;
        body.dispatchEvent(new MouseEvent("dragleave", {bubbles: false, relatedTarget: document.body}));
        expect(beta.classList.contains("bis-sidebar__button--drop-before")).toBe(false);
        expect(alpha.classList.contains("bis-sidebar__button--dragging")).toBe(true);

        alpha.dispatchEvent(new Event("dragend", {bubbles: true}));
        expect(alpha.classList.contains("bis-sidebar__button--dragging")).toBe(false);

        // 切换「显示全部分组」时，已有分组不重复入场，仅新出现的分组带入场动画类
        container.querySelector<HTMLButtonElement>('[data-bis="toggle-show-all"]')!.click();
        expect(container.querySelector('[data-bis-group-id="g-global"]')?.classList.contains("bis-sidebar__group--enter")).toBe(false);
        expect(container.querySelector('[data-bis-group-id="g-work"]')?.classList.contains("bis-sidebar__group--enter")).toBe(true);

        // 搜索框复用原生类名与无圆底清除图标，桌面端顶栏严格复用原生 .file-tree / .block__icons / .fn__space
        const search = container.querySelector<HTMLInputElement>('[data-bis="search"]')!;
        expect(search.classList.contains("b3-form__icon-input")).toBe(true);
        expect(search.classList.contains("b3-form__icona")).toBe(false);
        expect(container.querySelector('[data-bis="clear-search"] use')?.getAttribute("xlink:href")).toBe("#iconClose");
        expect(container.classList.contains("file-tree")).toBe(true);
        expect(container.querySelectorAll(".block__icons > span.block__icon")).toHaveLength(4);
        expect(container.querySelectorAll(".block__icons > .fn__space")).toHaveLength(3);
    });
});
