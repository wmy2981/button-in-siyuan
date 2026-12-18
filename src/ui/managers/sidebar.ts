import {fetchSyncPost, getActiveEditor, getAllEditor, Menu, showMessage} from "siyuan";
import type {IEventBusMap, IMenu, IProtyle} from "siyuan";
import {openLink} from "../../action/openLink";
import type {IButtonConfig} from "../../button/buttonBlock";
import {
    BUTTON_BLOCK_TYPE,
    createButtonElement,
    DEFAULT_BUTTON_ICON,
    isBlockEditable,
    parseButtonConfig,
    runAction,
} from "../../button/buttonBlock";
import type {IContext} from "../../core/context";
import {createLogger} from "../../core/logger";
import {PLUGIN_NAME} from "../../core/pluginPaths";
import {confirmDanger} from "../confirmDanger";
import {createDialog, hideWhileOpening} from "../dialog";
import {openButtonBlockEditor} from "../dialogs/editDialog";
import {openGroupDialog} from "../dialogs/groupDialog";
import {getMobileSafeMode} from "../safeMode";
import {describeButtonAction} from "./buttonManager";
import type {
    IActiveDoc,
    IDocTargetInfo,
    ISidebarButton,
    ISidebarData,
    ISidebarGroup,
    ISidebarStorageSnapshot,
    TSidebarScope,
    TScopeMatchStatus,
} from "./sidebarStore";
import {
    addButton,
    addGroup,
    CURRENT_NOTE_SECTION_KEY,
    duplicateButton,
    emptySidebarData,
    emptySidebarSnapshot,
    evaluateGroupScope,
    groupSectionKey,
    loadCollapsedSections,
    loadSidebarData,
    moveButton,
    moveGroup,
    removeButton,
    removeGroup,
    saveCollapsedSections,
    saveSidebarData,
    SidebarSaveError,
    UNGROUPED_SECTION_KEY,
    updateButton,
    updateGroup,
} from "./sidebarStore";

const log = createLogger("sidebar");

export const SIDEBAR_DOCK_ID = "button-in-siyuan-sidebar";
export const SIDEBAR_DOCK_TYPE = "sidebar";
export const SIDEBAR_ICON = "iconBisSidebar";

const CURRENT_NOTE_QUERY_LIMIT = 5000;
const REFRESH_DEBOUNCE_MS = 180;
const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 8;

const DOC_CONTENT_CMDS = new Set(["transactions", "reloadProtyle", "reload", "setAttr"]);
const DOC_TREE_CMDS = new Set(["moveDoc", "removeDoc", "rename", "reloadFiletree", "createDoc", "remove"]);

const MOTION_EASING = "cubic-bezier(0, 0, .2, 1)";
const FLIP_MAX_DISTANCE = 600;
const DROP_INDICATOR_CLASSES = [
    "bis-sidebar__button--drop-before",
    "bis-sidebar__button--drop-after",
    "bis-sidebar__group--drop-before",
    "bis-sidebar__group--drop-after",
    "bis-sidebar__group--drop-target",
] as const;
const DROP_INDICATOR_SELECTOR = DROP_INDICATOR_CLASSES.map((name) => `.${name}`).join(", ");
const DRAGGING_CLASSES = [
    "bis-sidebar__button--dragging",
    "bis-sidebar__group--dragging",
] as const;
const DRAGGING_SELECTOR = DRAGGING_CLASSES.map((name) => `.${name}`).join(", ");

interface IRenderOptions {
    animateLayout?: boolean;
}

type TEmptyKind = "" | "empty" | "search-empty";

interface IFlipRect {
    left: number;
    top: number;
}

const prefersReducedMotion = () =>
    typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const safeAnimate = (
    element: Element | null | undefined,
    keyframes: Keyframe[] | PropertyIndexedKeyframes,
    options: KeyframeAnimationOptions,
) => {
    if (!element || prefersReducedMotion() || typeof element.animate !== "function") {
        return;
    }
    element.animate(keyframes, options);
};

const createCollapseWrapper = (isCollapsed: boolean) => {
    const collapse = document.createElement("div");
    collapse.className = "bis-sidebar__collapse";
    collapse.dataset.bis = "group-collapse";
    collapse.inert = isCollapsed;
    collapse.setAttribute("aria-hidden", String(isCollapsed));
    const inner = document.createElement("div");
    inner.className = "bis-sidebar__collapse-inner";
    const list = document.createElement("div");
    list.className = "bis-sidebar__buttons";
    inner.append(list);
    collapse.append(inner);
    return {collapse, list};
};

interface ICurrentNoteButton {
    id: string;
    config: IButtonConfig;
}

interface IResolvedGroup {
    group: ISidebarGroup;
    status: TScopeMatchStatus;
}

type TDragState =
    | {kind: "button"; buttonId: string; fromGroupId: string}
    | {kind: "group"; groupId: string}
    | null;

const formatCount = (template: string, count: number) => template.replace(/\{\{count\}\}/g, String(count));

const createSvgIcon = (id: string, className = "") => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    if (className) {
        svg.setAttribute("class", className);
    }
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#${id}`);
    use.setAttribute("xlink:href", `#${id}`);
    svg.append(use);
    return svg;
};

const sidebarSelfRef = (button?: {fileName?: string; id: string}) => {
    if (!button) {
        return undefined;
    }
    return {targetType: "sidebar" as const, target: button.fileName || `${button.id}.json`};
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

const extractActiveDoc = (protyle: IProtyle | undefined): IActiveDoc | undefined => {
    const rootID = protyle?.block?.rootID;
    const notebookId = protyle?.notebookId;
    if (!rootID || !notebookId) {
        return undefined;
    }
    if (protyle.element?.classList.contains("fn__none")) {
        return undefined;
    }
    const title = (protyle.title?.editElement?.textContent || protyle.background?.ial?.title || "").trim();
    return {
        rootID,
        notebookId,
        path: protyle.path || "",
        title,
    };
};

const readActiveEditor = (fallbackProtyle?: IProtyle): IProtyle | undefined => {
    // 传 false：焦点落在停靠栏自身时仍能取到最近活跃的可见编辑器
    const active = getActiveEditor(false)?.protyle;
    if (active && extractActiveDoc(active)) {
        return active;
    }
    if (fallbackProtyle && extractActiveDoc(fallbackProtyle)) {
        const all = getAllEditor();
        if (!all.length || all.some((item) => item?.protyle === fallbackProtyle)) {
            return fallbackProtyle;
        }
    }
    return undefined;
};

const closeMobileSidePanel = () => {
    document.getElementById("sidebar")?.style.removeProperty("transform");
    document.getElementById("sidebarRight")?.style.removeProperty("transform");
    document.querySelector<HTMLElement>(".side-mask")?.classList.add("fn__none");
};

const openMenuAt = (menu: Menu, x: number, y: number) => {
    menu.open({
        x,
        y,
        isLeft: x > window.innerWidth / 2,
    });
};

const openMenuBelow = (menu: Menu, anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect();
    menu.open({
        x: rect.right,
        y: rect.bottom,
        h: rect.height,
        isLeft: true,
    });
};

/** 绑定移动端长按（超过位移阈值即取消，避免与上下滚动冲突；触发后短暂抑制紧随其后的 click）。 */
const bindLongPress = (
    element: HTMLElement,
    onTrigger: (x: number, y: number) => void,
) => {
    let timer = 0;
    let suppressClick = false;
    let suppressTimer = 0;
    let startX = 0;
    let startY = 0;

    const cancel = () => {
        if (timer) {
            window.clearTimeout(timer);
            timer = 0;
        }
    };

    const onTouchStart = (event: TouchEvent) => {
        cancel();
        const touch = event.touches[0];
        if (!touch) {
            return;
        }
        startX = touch.clientX;
        startY = touch.clientY;
        timer = window.setTimeout(() => {
            timer = 0;
            suppressClick = true;
            if (suppressTimer) {
                window.clearTimeout(suppressTimer);
            }
            suppressTimer = window.setTimeout(() => {
                suppressClick = false;
                suppressTimer = 0;
            }, 800);
            onTrigger(startX, startY);
        }, LONG_PRESS_MS);
    };

    const onTouchMove = (event: TouchEvent) => {
        if (!timer) {
            return;
        }
        const touch = event.touches[0];
        if (!touch) {
            cancel();
            return;
        }
        if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > LONG_PRESS_MOVE_TOLERANCE) {
            cancel();
        }
    };

    element.addEventListener("touchstart", onTouchStart, {passive: true});
    element.addEventListener("touchmove", onTouchMove, {passive: true});
    element.addEventListener("touchend", cancel);
    element.addEventListener("touchcancel", cancel);

    return {
        consumeSuppressedClick: () => {
            if (!suppressClick) {
                return false;
            }
            suppressClick = false;
            return true;
        },
        dispose: () => {
            cancel();
            if (suppressTimer) {
                window.clearTimeout(suppressTimer);
                suppressTimer = 0;
            }
        },
    };
};

/** 侧边栏分组按钮面板控制器（桌面端 Dock 与移动端侧栏共用同一套实现）。 */
export class SidebarController {
    private readonly getContext: () => IContext;
    private container?: HTMLElement;
    private bodyElement?: HTMLElement;
    private searchInput?: HTMLInputElement;
    private clearSearchButton?: HTMLButtonElement;
    private showAllButton?: Element;

    private data: ISidebarData = emptySidebarData();
    private snapshot: ISidebarStorageSnapshot = emptySidebarSnapshot();
    private hasLoadedConfig = false;
    private collapsed: Set<string> = new Set();
    private showAll = false;
    private searchKeyword = "";
    private hasRendered = false;
    private prevSectionKeys = new Set<string>();
    private prevButtonKeys = new Set<string>();
    private prevCollapsed = new Map<string, boolean>();
    private prevEmptyKind: TEmptyKind = "";

    private activeDoc?: IActiveDoc;
    private activeProtyle?: IProtyle;
    private currentNoteButtons: ICurrentNoteButton[] = [];
    private docInfoMap = new Map<string, IDocTargetInfo | null>();

    private currentNoteSeq = 0;
    private docInfoSeq = 0;
    private configSeq = 0;
    private reloadToken = 0;
    private refreshTimer = 0;
    private destroyTimer = 0;
    private writeQueue: Promise<unknown> = Promise.resolve();
    private dragState: TDragState = null;
    private cleanups: Array<() => void> = [];
    private itemCleanups: Array<() => void> = [];
    private mounted = false;

    constructor(getContext: () => IContext) {
        this.getContext = getContext;
    }

    mount(container: HTMLElement) {
        if (this.mounted) {
            this.unmount();
        }
        const context = this.getContext();
        const {i18n} = context;
        this.mounted = true;
        this.container = container;
        this.collapsed = loadCollapsedSections();
        this.showAll = false;
        this.searchKeyword = "";
        this.resetRenderSnapshot();

        container.classList.add("fn__flex-column", "bis-sidebar");
        container.classList.toggle("file-tree", !context.isMobile);
        container.classList.toggle("dockPanel", !context.isMobile);
        container.classList.toggle("bis-sidebar--mobile", context.isMobile);
        container.replaceChildren();

        const createHeaderSpace = () => {
            const space = document.createElement("span");
            space.className = "fn__space";
            return space;
        };

        const bindActivate = (element: Element, handler: () => void) => {
            const onKeyDown = (event: Event) => {
                const key = (event as KeyboardEvent).key;
                if (key === "Enter" || key === " ") {
                    event.preventDefault();
                    handler();
                }
            };
            element.addEventListener("click", handler);
            element.addEventListener("keydown", onKeyDown);
            this.cleanups.push(() => {
                element.removeEventListener("click", handler);
                element.removeEventListener("keydown", onKeyDown);
            });
        };

        let header: HTMLElement;
        let showAllButton: Element;
        let newGroupButton: Element;
        let newButtonButton: Element;

        if (context.isMobile) {
            // 移动端复用思源原生侧栏顶栏（见 MobileOutline / MobileFiles / Inbox）：
            // `.toolbar.toolbar--dark` + `.toolbar__text` + `<svg class="toolbar__icon">`
            header = document.createElement("div");
            header.className = "toolbar toolbar--dark";
            const title = document.createElement("div");
            title.className = "toolbar__text";
            title.textContent = i18n.sidebarTitle;

            const createMobileAction = (icon: string, bis: string, label: string) => {
                const svg = createSvgIcon(icon, "toolbar__icon");
                svg.dataset.bis = bis;
                svg.setAttribute("role", "button");
                svg.setAttribute("tabindex", "0");
                svg.setAttribute("aria-label", label);
                return svg;
            };

            showAllButton = createMobileAction("iconEyeoff", "toggle-show-all", i18n.sidebarShowAllGroups);
            showAllButton.setAttribute("aria-pressed", "false");
            newGroupButton = createMobileAction("iconFolder", "new-group", i18n.sidebarNewGroup);
            newButtonButton = createMobileAction("iconAdd", "new-button", i18n.sidebarNewButton);

            header.append(
                createHeaderSpace(),
                title,
                createHeaderSpace(),
                showAllButton,
                newGroupButton,
                newButtonButton,
            );
        } else {
            // 桌面端复用思源原生 Dock 顶栏（见 Files / Bookmark / Tag / Outline）：
            // `.file-tree` + `.block__icons` + `<span class="block__icon ariaLabel">` + `<span class="fn__space">`
            header = document.createElement("div");
            header.className = "block__icons";
            const logo = document.createElement("div");
            logo.className = "block__logo fn__flex-1";
            logo.textContent = i18n.sidebarTitle;

            const createDesktopAction = (icon: string, bis: string, label: string) => {
                const item = document.createElement("span");
                item.className = "block__icon ariaLabel";
                item.dataset.bis = bis;
                item.dataset.position = "north";
                item.setAttribute("role", "button");
                item.tabIndex = 0;
                item.setAttribute("aria-label", label);
                item.append(createSvgIcon(icon));
                return item;
            };

            showAllButton = createDesktopAction("iconEyeoff", "toggle-show-all", i18n.sidebarShowAllGroups);
            showAllButton.setAttribute("aria-pressed", "false");
            newGroupButton = createDesktopAction("iconFolder", "new-group", i18n.sidebarNewGroup);
            newButtonButton = createDesktopAction("iconAdd", "new-button", i18n.sidebarNewButton);

            const minButton = document.createElement("span");
            minButton.dataset.type = "min";
            minButton.dataset.position = "north";
            minButton.className = "block__icon ariaLabel";
            minButton.setAttribute("aria-label", window.siyuan?.languages?.min || i18n.close);
            minButton.append(createSvgIcon("iconMin"));

            header.append(
                logo,
                showAllButton,
                createHeaderSpace(),
                newGroupButton,
                createHeaderSpace(),
                newButtonButton,
                createHeaderSpace(),
                minButton,
            );
        }
        this.showAllButton = showAllButton;

        // 搜索框行：复用思源原生 `.b3-form__icon` + `.b3-form__icon-icon` + `.b3-form__icon-input`
        const searchBar = document.createElement("div");
        searchBar.className = "bis-sidebar__search-bar";
        const searchWrap = document.createElement("div");
        searchWrap.className = "b3-form__icon bis-sidebar__search";
        searchWrap.append(createSvgIcon("iconSearch", "b3-form__icon-icon"));
        const searchInput = document.createElement("input");
        searchInput.type = "text";
        searchInput.className = "b3-text-field b3-form__icon-input fn__block";
        searchInput.dataset.bis = "search";
        searchInput.spellcheck = false;
        searchInput.autocomplete = "off";
        searchInput.placeholder = i18n.sidebarSearchPlaceholder;
        searchInput.setAttribute("aria-label", i18n.sidebarSearchPlaceholder);
        this.searchInput = searchInput;

        const clearButton = document.createElement("button");
        clearButton.type = "button";
        clearButton.className = "bis-sidebar__search-clear ariaLabel";
        clearButton.dataset.bis = "clear-search";
        clearButton.tabIndex = -1;
        clearButton.setAttribute("aria-hidden", "true");
        clearButton.setAttribute("aria-label", i18n.sidebarClearSearch);
        clearButton.append(createSvgIcon("iconClose"));
        this.clearSearchButton = clearButton;

        searchWrap.append(searchInput, clearButton);
        searchBar.append(searchWrap);

        const body = document.createElement("div");
        body.className = "fn__flex-1 bis-sidebar__body";
        body.dataset.bis = "body";
        this.bodyElement = body;

        container.append(header, searchBar, body);

        const onSearchInput = () => {
            this.searchKeyword = searchInput.value;
            this.updateClearSearchButton();
            this.render({animateLayout: true});
        };
        const onClearSearch = () => {
            this.clearSearch();
        };
        const onToggleShowAll = () => {
            this.showAll = !this.showAll;
            this.updateShowAllButton();
            this.render({animateLayout: true});
        };
        const onBodyDragLeave = (event: DragEvent) => {
            const related = event.relatedTarget as Node | null;
            if (!related || !body.contains(related)) {
                this.clearDropIndicators();
            }
        };
        const onNewGroup = () => this.openGroupEditor();
        const onNewButton = () => this.openCustomButtonEditor();

        searchInput.addEventListener("input", onSearchInput);
        clearButton.addEventListener("click", onClearSearch);
        body.addEventListener("dragleave", onBodyDragLeave);
        bindActivate(showAllButton, onToggleShowAll);
        bindActivate(newGroupButton, onNewGroup);
        bindActivate(newButtonButton, onNewButton);

        this.cleanups.push(() => {
            searchInput.removeEventListener("input", onSearchInput);
            clearButton.removeEventListener("click", onClearSearch);
            body.removeEventListener("dragleave", onBodyDragLeave);
        });

        this.bindEventBus();
        this.render();
        void this.reloadAll();
        log.info("mounted sidebar panel", {isMobile: context.isMobile});
    }

    /** 面板再次激活时由宿主 Dock 回调，重新同步配置与当前文档上下文。 */
    update() {
        if (!this.mounted) {
            return;
        }
        void this.reloadAll();
    }

    /** 存储数据变更时（同步或 Agent / 其他窗口写入）重新加载配置文件。 */
    async reloadConfig() {
        if (!this.mounted) {
            return;
        }
        // 等当前写入队列落盘并合并期间的多次 onDataChanged，避免读到多文件保存的半成品状态
        const token = ++this.reloadToken;
        await this.writeQueue;
        if (!this.mounted || token !== this.reloadToken) {
            return;
        }
        const seq = ++this.configSeq;
        const context = this.getContext();
        try {
            const {data, snapshot} = await loadSidebarData(context.i18n.defaultButtonText);
            if (!this.mounted || seq !== this.configSeq) {
                return;
            }
            if (this.hasLoadedConfig && snapshot.signature === this.snapshot.signature) {
                return;
            }
            this.data = data;
            this.snapshot = snapshot;
            this.hasLoadedConfig = true;
            await this.refreshDocTargets();
            if (this.mounted && seq === this.configSeq) {
                this.render({animateLayout: true});
            }
        } catch (error) {
            log.error("failed to load sidebar config", {error});
            if (this.mounted) {
                showMessage(context.i18n.sidebarLoadFailed);
            }
        }
    }

    async reloadAll() {
        if (!this.mounted) {
            return;
        }
        this.syncActiveDoc();
        await Promise.all([
            this.forceReloadConfig(),
            this.refreshCurrentNoteButtons(),
        ]);
        if (this.mounted) {
            this.render();
        }
    }

    private async forceReloadConfig() {
        const token = ++this.reloadToken;
        await this.writeQueue;
        if (!this.mounted || token !== this.reloadToken) {
            return;
        }
        const seq = ++this.configSeq;
        const context = this.getContext();
        try {
            const {data, snapshot} = await loadSidebarData(context.i18n.defaultButtonText);
            if (!this.mounted || seq !== this.configSeq) {
                return;
            }
            this.data = data;
            this.snapshot = snapshot;
            this.hasLoadedConfig = true;
            await this.refreshDocTargets();
        } catch (error) {
            log.error("failed to load sidebar config", {error});
            if (this.mounted) {
                showMessage(context.i18n.sidebarLoadFailed);
            }
        }
    }

    unmount() {
        if (!this.mounted) {
            return;
        }
        this.mounted = false;
        this.disposeItemCleanups();
        this.cleanups.forEach((dispose) => dispose());
        this.cleanups = [];
        if (this.refreshTimer) {
            window.clearTimeout(this.refreshTimer);
            this.refreshTimer = 0;
        }
        if (this.destroyTimer) {
            window.clearTimeout(this.destroyTimer);
            this.destroyTimer = 0;
        }
        this.dragState = null;
        this.resetRenderSnapshot();
        this.container = undefined;
        this.bodyElement = undefined;
        this.searchInput = undefined;
        this.clearSearchButton = undefined;
        this.showAllButton = undefined;
        log.info("unmounted sidebar panel");
    }

    dispose() {
        this.unmount();
    }

    private disposeItemCleanups() {
        this.itemCleanups.forEach((dispose) => dispose());
        this.itemCleanups = [];
    }

    private resetRenderSnapshot() {
        this.hasRendered = false;
        this.prevSectionKeys.clear();
        this.prevButtonKeys.clear();
        this.prevCollapsed.clear();
        this.prevEmptyKind = "";
    }

    private bindEventBus() {
        const {eventBus} = this.getContext().plugin;
        const onSwitchProtyle = (event: CustomEvent<IEventBusMap["switch-protyle"]>) => {
            this.handleProtyleChange(event.detail?.protyle);
        };
        const onLoadedStatic = (event: CustomEvent<IEventBusMap["loaded-protyle-static"]>) => {
            this.handleProtyleChange(event.detail?.protyle);
        };
        const onDestroyProtyle = () => {
            if (this.destroyTimer) {
                window.clearTimeout(this.destroyTimer);
            }
            this.destroyTimer = window.setTimeout(() => {
                this.destroyTimer = 0;
                this.handleProtyleChange();
            }, 0);
        };
        const onNotebookChange = () => {
            this.syncActiveDoc();
            void this.refreshDocTargets().then(() => this.mounted && this.render());
        };
        const onSyncEnd = () => {
            void this.reloadAll();
        };
        const onWsMain = (event: CustomEvent<IEventBusMap["ws-main"]>) => {
            const cmd = event.detail?.cmd;
            if (!cmd) {
                return;
            }
            if (DOC_TREE_CMDS.has(cmd)) {
                this.scheduleRefresh(true);
            } else if (DOC_CONTENT_CMDS.has(cmd)) {
                this.scheduleRefresh(false);
            }
        };

        eventBus.on("switch-protyle", onSwitchProtyle);
        eventBus.on("loaded-protyle-static", onLoadedStatic);
        eventBus.on("destroy-protyle", onDestroyProtyle);
        eventBus.on("opened-notebook", onNotebookChange);
        eventBus.on("closed-notebook", onNotebookChange);
        eventBus.on("sync-end", onSyncEnd);
        eventBus.on("ws-main", onWsMain);

        this.cleanups.push(() => {
            eventBus.off("switch-protyle", onSwitchProtyle);
            eventBus.off("loaded-protyle-static", onLoadedStatic);
            eventBus.off("destroy-protyle", onDestroyProtyle);
            eventBus.off("opened-notebook", onNotebookChange);
            eventBus.off("closed-notebook", onNotebookChange);
            eventBus.off("sync-end", onSyncEnd);
            eventBus.off("ws-main", onWsMain);
        });
    }

    private pendingTreeRefresh = false;

    private scheduleRefresh(includeDocTargets: boolean) {
        this.pendingTreeRefresh = this.pendingTreeRefresh || includeDocTargets;
        if (this.refreshTimer) {
            window.clearTimeout(this.refreshTimer);
        }
        this.refreshTimer = window.setTimeout(() => {
            this.refreshTimer = 0;
            const refreshTargets = this.pendingTreeRefresh;
            this.pendingTreeRefresh = false;
            this.syncActiveDoc();
            const tasks: Promise<unknown>[] = [this.refreshCurrentNoteButtons()];
            if (refreshTargets) {
                tasks.push(this.refreshDocTargets());
            }
            void Promise.all(tasks).then(() => {
                if (this.mounted) {
                    this.render({animateLayout: true});
                }
            });
        }, REFRESH_DEBOUNCE_MS);
    }

    private handleProtyleChange(fallbackProtyle?: IProtyle) {
        const previousRoot = this.activeDoc?.rootID || "";
        const previousPath = this.activeDoc?.path || "";
        this.syncActiveDoc(fallbackProtyle);
        const currentRoot = this.activeDoc?.rootID || "";
        if (currentRoot !== previousRoot) {
            this.currentNoteButtons = [];
            this.render({animateLayout: true});
            void this.refreshCurrentNoteButtons().then(() => {
                if (this.mounted) {
                    this.render({animateLayout: true});
                }
            });
        } else if (this.activeDoc?.path !== previousPath || currentRoot) {
            this.scheduleRefresh(false);
        }
    }

    private syncActiveDoc(fallbackProtyle?: IProtyle) {
        const protyle = readActiveEditor(fallbackProtyle);
        this.activeProtyle = protyle;
        this.activeDoc = extractActiveDoc(protyle);
        if (this.activeDoc && this.docInfoMap.has(this.activeDoc.rootID)) {
            this.docInfoMap.set(this.activeDoc.rootID, {
                id: this.activeDoc.rootID,
                name: this.activeDoc.title || this.activeDoc.rootID,
            });
        }
    }

    /** 刷新「当前笔记」动态分组：合并 SQL、实时 DOM 与 `getDocBlocksOrders`，保证长文档完整且顺序严格一致。 */
    private async refreshCurrentNoteButtons() {
        const seq = ++this.currentNoteSeq;
        const activeDoc = this.activeDoc;
        if (!activeDoc) {
            this.currentNoteButtons = [];
            return;
        }
        const rootID = activeDoc.rootID;
        const protyle = this.activeProtyle;
        const defaultText = this.getContext().i18n.defaultButtonText;
        const escapedRoot = rootID.replace(/'/g, "''");

        const [sqlResult, orderResult] = await Promise.all([
            fetchSyncPost("/api/query/sql", {
                stmt: `SELECT id, content FROM blocks WHERE root_id = '${escapedRoot}' ` +
                    `AND type = 'custom' AND markdown LIKE ';;;button-in-siyuan/button%' ORDER BY rowid LIMIT ${CURRENT_NOTE_QUERY_LIMIT}`,
            }, undefined, false).catch((error) => {
                log.warn("failed to query current note button blocks", {rootID, error});
                return {code: -1, data: undefined};
            }),
            fetchSyncPost("/api/block/getDocBlocksOrders", {id: rootID}, undefined, false).catch((error) => {
                log.debug("getDocBlocksOrders is unavailable, falling back to DOM/SQL order", {rootID, error});
                return {code: -1, data: undefined};
            }),
        ]);

        if (!this.mounted || seq !== this.currentNoteSeq || this.activeDoc?.rootID !== rootID) {
            return;
        }

        const configMap = new Map<string, IButtonConfig>();
        const sqlOrder: string[] = [];
        if (sqlResult.code === 0 && Array.isArray(sqlResult.data)) {
            for (const row of sqlResult.data as Array<{id?: string; content?: string}>) {
                if (!row?.id) {
                    continue;
                }
                const config = parseButtonConfig(row.content || "", defaultText);
                if (config) {
                    configMap.set(row.id, config);
                    sqlOrder.push(row.id);
                }
            }
        }

        // 用活跃编辑器里已渲染的 DOM 覆盖最新内容，排除嵌入块里的外部按钮块
        const domOrder: string[] = [];
        const domSet = new Set<string>();
        const wysiwyg = protyle?.block?.rootID === rootID ? protyle.wysiwyg?.element : undefined;
        if (wysiwyg) {
            const nodes = wysiwyg.querySelectorAll<HTMLElement>('[data-type="NodeCustomBlock"][data-node-id]');
            nodes.forEach((node) => {
                if (node.closest('[data-type="NodeBlockQueryEmbed"]')) {
                    return;
                }
                if (!isPluginButtonInfo(node.getAttribute("data-info") || "")) {
                    return;
                }
                const id = node.getAttribute("data-node-id") || "";
                if (!id) {
                    return;
                }
                const config = parseButtonConfig(node.getAttribute("data-content") || "", defaultText);
                if (config) {
                    configMap.set(id, config);
                    if (!domSet.has(id)) {
                        domSet.add(id);
                        domOrder.push(id);
                    }
                }
            });
        }

        let orderedIds: string[];
        if (orderResult.code === 0 && Array.isArray(orderResult.data)) {
            const orderIndex = new Map<string, number>();
            (orderResult.data as string[]).forEach((id, index) => {
                if (typeof id === "string" && !orderIndex.has(id)) {
                    orderIndex.set(id, index);
                }
            });
            // 只保留仍在内核文档树中或刚刚插入在 DOM 中的块，过滤掉已删但 SQL 尚未刷新的残留行
            const validIds = Array.from(configMap.keys()).filter((id) => orderIndex.has(id) || domSet.has(id));
            const domIndex = new Map<string, number>(domOrder.map((id, index) => [id, index]));
            validIds.sort((a, b) => {
                const ia = orderIndex.get(a);
                const ib = orderIndex.get(b);
                if (ia !== undefined && ib !== undefined) {
                    return ia - ib;
                }
                if (ia !== undefined) {
                    return -1;
                }
                if (ib !== undefined) {
                    return 1;
                }
                return (domIndex.get(a) ?? 0) - (domIndex.get(b) ?? 0);
            });
            orderedIds = validIds;
        } else {
            const seen = new Set(domOrder);
            orderedIds = [...domOrder, ...sqlOrder.filter((id) => !seen.has(id))];
        }

        this.currentNoteButtons = orderedIds
            .map((id) => {
                const config = configMap.get(id);
                return config ? {id, config} : undefined;
            })
            .filter((item): item is ICurrentNoteButton => Boolean(item));
    }

    /** 批量解析分组绑定的文档标题与存在状态，用于识别「目标已失效」分组。 */
    private async refreshDocTargets() {
        const seq = ++this.docInfoSeq;
        const docIds = Array.from(new Set(
            this.data.groups
                .map((group) => (group.scope.type === "document" || group.scope.type === "documentTree"
                    ? group.scope.documentId
                    : ""))
                .filter(Boolean),
        ));
        if (!docIds.length) {
            this.docInfoMap.clear();
            return;
        }

        const nextMap = new Map<string, IDocTargetInfo | null>();
        const activeDoc = this.activeDoc;
        if (activeDoc && docIds.includes(activeDoc.rootID)) {
            nextMap.set(activeDoc.rootID, {id: activeDoc.rootID, name: activeDoc.title || activeDoc.rootID});
        }

        try {
            const response = await fetchSyncPost("/api/block/getDocsInfo", {
                ids: docIds,
                refCount: false,
                av: false,
            }, undefined, false);
            if (!this.mounted || seq !== this.docInfoSeq) {
                return;
            }
            if (response.code === 0 && Array.isArray(response.data)) {
                for (const item of response.data as Array<{id?: string; name?: string} | null>) {
                    if (item?.id) {
                        nextMap.set(item.id, {id: item.id, name: (item.name || "").trim() || item.id});
                    }
                }
                docIds.forEach((id) => {
                    if (!nextMap.has(id)) {
                        nextMap.set(id, null);
                    }
                });
                this.docInfoMap = nextMap;
                return;
            }
        } catch (error) {
            log.debug("getDocsInfo failed, falling back to SQL", {error});
        }

        // 回落到 SQL 查询文档存在性
        try {
            const idList = docIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(", ");
            const response = await fetchSyncPost("/api/query/sql", {
                stmt: `SELECT id, content FROM blocks WHERE type = 'd' AND id IN (${idList}) LIMIT ${docIds.length}`,
            }, undefined, false);
            if (!this.mounted || seq !== this.docInfoSeq) {
                return;
            }
            if (response.code === 0 && Array.isArray(response.data)) {
                for (const row of response.data as Array<{id?: string; content?: string}>) {
                    if (row?.id) {
                        nextMap.set(row.id, {id: row.id, name: (row.content || "").trim() || row.id});
                    }
                }
                docIds.forEach((id) => {
                    if (!nextMap.has(id)) {
                        nextMap.set(id, null);
                    }
                });
                this.docInfoMap = nextMap;
            }
        } catch (error) {
            log.warn("failed to resolve document scope targets", {error});
        }
    }

    private commitData(
        mutate: (current: ISidebarData) => ISidebarData,
        options: {silent?: boolean} = {},
    ): Promise<boolean> {
        const task = this.writeQueue.then(async () => {
            const next = mutate(this.data);
            if (next === this.data) {
                return true;
            }
            // 使写入前已经在途的 reloadConfig 失效，避免旧快照回写覆盖新改动
            const seq = ++this.configSeq;
            try {
                const saved = await saveSidebarData(next, this.snapshot);
                this.data = saved.data;
                this.snapshot = saved.snapshot;
                this.hasLoadedConfig = true;
                this.configSeq = Math.max(this.configSeq, seq) + 1;
                await this.refreshDocTargets();
                if (this.mounted) {
                    this.render({animateLayout: true});
                }
                return true;
            } catch (error) {
                log.error("failed to save sidebar config", {error});
                if (error instanceof SidebarSaveError) {
                    this.snapshot = error.snapshot;
                    this.hasLoadedConfig = true;
                    // 多文件写入中途失败时重新以磁盘为准，避免内存与磁盘分裂
                    try {
                        const synced = await loadSidebarData(this.getContext().i18n.defaultButtonText);
                        this.data = synced.data;
                        this.snapshot = synced.snapshot;
                        this.hasLoadedConfig = true;
                        this.configSeq++;
                        await this.refreshDocTargets();
                        if (this.mounted) {
                            this.render({animateLayout: true});
                        }
                    } catch (reloadError) {
                        log.warn("failed to resync sidebar state after partial save failure", {reloadError});
                    }
                }
                if (!options.silent) {
                    showMessage(this.getContext().i18n.sidebarSaveFailed);
                }
                return false;
            }
        });
        this.writeQueue = task.catch(() => undefined);
        return task;
    }

    private updateClearSearchButton() {
        if (!this.clearSearchButton) {
            return;
        }
        const visible = Boolean(this.searchKeyword);
        this.clearSearchButton.classList.toggle("bis-sidebar__search-clear--visible", visible);
        this.clearSearchButton.setAttribute("aria-hidden", String(!visible));
        this.clearSearchButton.tabIndex = visible ? 0 : -1;
    }

    private clearSearch() {
        this.searchKeyword = "";
        if (this.searchInput) {
            this.searchInput.value = "";
        }
        this.updateClearSearchButton();
        this.render({animateLayout: true});
    }

    private updateShowAllButton() {
        if (!this.showAllButton) {
            return;
        }
        const context = this.getContext();
        const {i18n} = context;
        const activeClass = context.isMobile ? "toolbar__icon--active" : "block__icon--active";
        this.showAllButton.classList.toggle(activeClass, this.showAll);
        this.showAllButton.setAttribute("aria-pressed", String(this.showAll));
        const label = this.showAll ? i18n.sidebarShowMatchedGroups : i18n.sidebarShowAllGroups;
        this.showAllButton.setAttribute("aria-label", label);
        const iconName = this.showAll ? "#iconEye" : "#iconEyeoff";
        const use = this.showAllButton.querySelector("use");
        if (use) {
            use.setAttribute("href", iconName);
            use.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", iconName);
        }
        const icon = this.showAllButton.tagName.toLowerCase() === "svg"
            ? this.showAllButton
            : this.showAllButton.querySelector("svg");
        safeAnimate(icon, [
            {opacity: 0.4, transform: "scale(.85)"},
            {opacity: 1, transform: "scale(1)"},
        ], {duration: 150, easing: MOTION_EASING});
    }

    private toggleSection(sectionKey: string) {
        const isCollapsed = !this.collapsed.has(sectionKey);
        if (isCollapsed) {
            this.collapsed.add(sectionKey);
        } else {
            this.collapsed.delete(sectionKey);
        }
        saveCollapsedSections(this.collapsed);
        this.prevCollapsed.set(sectionKey, isCollapsed);

        // 原地切换折叠态，避免整块重建导致箭头旋转与展开过渡失效、键盘焦点丢失
        const section = this.bodyElement
            ? Array.from(this.bodyElement.children).find(
                (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.bisSection === sectionKey,
            )
            : undefined;
        if (!section) {
            this.render();
            return;
        }
        section.classList.toggle("bis-sidebar__group--collapsed", isCollapsed);
        const header = section.querySelector<HTMLElement>('[data-bis="group-header"]');
        header?.setAttribute("aria-expanded", String(!isCollapsed));
        const arrow = header?.querySelector<HTMLElement>(".bis-sidebar__arrow");
        arrow?.classList.toggle("bis-sidebar__arrow--open", !isCollapsed);
        const collapse = section.querySelector<HTMLElement>('[data-bis="group-collapse"]');
        if (collapse) {
            collapse.inert = isCollapsed;
            collapse.setAttribute("aria-hidden", String(isCollapsed));
        }
    }

    /** 移动端安全模式下打开弹窗前隐藏下层侧边栏，关闭时恢复（见 src/ui/safeMode.ts）。 */
    private wrapSafeMode(open: (restore: () => void) => void) {
        const context = this.getContext();
        if (context.isMobile && getMobileSafeMode() && this.container) {
            const hideTarget = this.container.closest<HTMLElement>(".side-panel") || this.container;
            const restore = () => {
                hideTarget.style.display = "";
            };
            hideWhileOpening(hideTarget, () => open(restore));
        } else {
            open(() => undefined);
        }
    }

    private groupSelectorOptions() {
        // 统一规则：所有分组选择器仅显示分组名称，不显示作用域
        return this.data.groups.map((group) => ({id: group.id, name: group.name}));
    }

    private openGroupEditor(group?: ISidebarGroup) {
        const context = this.getContext();
        this.syncActiveDoc();
        this.wrapSafeMode((restore) => openGroupDialog(context, {
            group,
            activeDoc: this.activeDoc,
            docInfoMap: this.docInfoMap,
            onSave: (name, scope) => this.commitData((current) => (
                group
                    ? updateGroup(current, group.id, name, scope)
                    : addGroup(current, name, scope).data
            )),
            onClosed: restore,
        }));
    }

    private openCustomButtonEditor(options: {button?: ISidebarButton; groupId?: string} = {}) {
        const context = this.getContext();
        const {i18n} = context;
        const {button, groupId = ""} = options;
        this.wrapSafeMode((restore) => openButtonBlockEditor(context, {
            blockID: "",
            ...(button ? {selfRef: sidebarSelfRef(button)} : {}),
            config: button ? button.config : {text: i18n.defaultButtonText, icon: DEFAULT_BUTTON_ICON},
            title: button ? i18n.sidebarEditButton : i18n.sidebarNewButton,
            colorEditable: true,
            deletable: Boolean(button),
            groupOptions: this.groupSelectorOptions(),
            groupId,
            deleteTitle: i18n.sidebarDeleteButton,
            deleteTip: i18n.sidebarDeleteButtonTip,
            deleteFailed: i18n.sidebarDeleteButtonFailed,
            discardTip: i18n.sidebarDiscardChangesTip,
            onSave: async (config, nextGroupId) => {
                const targetGroup = nextGroupId ?? "";
                return this.commitData((current) => (
                    button
                        ? updateButton(current, button.id, config, targetGroup)
                        : addButton(current, config, targetGroup).data
                ));
            },
            onDelete: button ? async () => this.commitData((current) => removeButton(current, button.id), {silent: true}) : undefined,
            onRun: (config) => runAction(context, {
                blockID: "",
                config,
                ...(button && config.action?.type === "buttonLink" ? {selfRef: sidebarSelfRef(button)} : {}),
            }),
            onClosed: restore,
        }));
    }

    private openCurrentNoteButtonEditor(item: ICurrentNoteButton) {
        const context = this.getContext();
        const blockElement = document.querySelector<HTMLElement>(
            `[data-type="NodeCustomBlock"][data-node-id="${item.id}"]`);
        this.wrapSafeMode((restore) => openButtonBlockEditor(context, {
            blockID: item.id,
            config: item.config,
            editable: isBlockEditable(blockElement),
            onClosed: () => {
                restore();
                void this.refreshCurrentNoteButtons().then(() => this.mounted && this.render());
            },
        }));
    }

    private confirmDeleteCustomButton(button: ISidebarButton) {
        const context = this.getContext();
        const {i18n} = context;
        confirmDanger(context, {
            title: i18n.sidebarDeleteButton,
            tip: i18n.sidebarDeleteButtonTip,
            confirm: i18n.confirmDelete,
        }, () => {
            void this.commitData((current) => removeButton(current, button.id));
        });
    }

    private confirmDeleteCurrentNoteButton(item: ICurrentNoteButton) {
        const context = this.getContext();
        const {i18n} = context;
        confirmDanger(context, {
            title: i18n.deleteButtonBlock,
            tip: i18n.deleteButtonBlockTip,
            confirm: i18n.confirmDelete,
        }, () => {
            void (async () => {
                try {
                    const response = await fetchSyncPost("/api/block/deleteBlock", {id: item.id}, undefined, false);
                    if (response.code !== 0) {
                        throw new Error(response.msg || `/api/block/deleteBlock code ${response.code}`);
                    }
                    await this.refreshCurrentNoteButtons();
                    if (this.mounted) {
                        this.render({animateLayout: true});
                    }
                } catch (error) {
                    log.error("failed to delete current note button block", {blockID: item.id, error});
                    showMessage(i18n.deleteButtonBlockFailed);
                }
            })();
        });
    }

    private requestDeleteGroup(group: ISidebarGroup) {
        if (!group.buttons.length) {
            void this.commitData((current) => removeGroup(current, group.id, false));
            return;
        }
        const context = this.getContext();
        const {i18n} = context;
        const count = group.buttons.length;
        const dialog = createDialog({
            title: i18n.sidebarDeleteGroupTitle,
            width: context.isMobile ? "92vw" : "480px",
            content: `<div class="b3-dialog__content">
    <div class="ft__breakword" data-bis="tip"></div>
</div>
<div class="b3-dialog__action">
    <button type="button" class="b3-button b3-button--cancel" data-bis="cancel">${i18n.cancel}</button>
    <div class="fn__space"></div>
    <button type="button" class="b3-button b3-button--outline" data-bis="keep-buttons">${i18n.sidebarDeleteGroupOnly}</button>
    <div class="fn__space"></div>
    <button type="button" class="b3-button b3-button--remove" data-bis="delete-all"></button>
</div>`,
        });
        dialog.element.classList.add("bis-editor-dialog");
        const tip = dialog.element.querySelector<HTMLElement>('[data-bis="tip"]');
        if (tip) {
            tip.textContent = formatCount(i18n.sidebarDeleteGroupTip, count);
        }
        const deleteAllButton = dialog.element.querySelector<HTMLButtonElement>('[data-bis="delete-all"]');
        if (deleteAllButton) {
            deleteAllButton.textContent = formatCount(i18n.sidebarDeleteGroupWithButtons, count);
        }
        dialog.element.querySelector('[data-bis="cancel"]')?.addEventListener("click", () => dialog.destroy());
        dialog.element.querySelector('[data-bis="keep-buttons"]')?.addEventListener("click", () => {
            dialog.destroy();
            void this.commitData((current) => removeGroup(current, group.id, true));
        });
        deleteAllButton?.addEventListener("click", () => {
            dialog.destroy();
            void this.commitData((current) => removeGroup(current, group.id, false));
        });
    }

    private showCustomButtonMenu(
        button: ISidebarButton,
        groupId: string,
        siblings: ISidebarButton[],
        position: {x: number; y: number},
    ) {
        const context = this.getContext();
        const {i18n} = context;
        const index = siblings.findIndex((item) => item.id === button.id);
        const menu = new Menu("button-in-siyuan-sidebar-button-menu");
        menu.addItem({
            icon: "iconCirclePlay",
            label: i18n.runButtonBlock,
            click: () => runAction(context, {
                blockID: "",
                config: button.config,
                ...(button.config.action?.type === "buttonLink" ? {selfRef: sidebarSelfRef(button)} : {}),
            }),
        });
        menu.addItem({
            icon: "iconEdit",
            label: i18n.sidebarMenuEdit,
            click: () => this.openCustomButtonEditor({button, groupId}),
        });
        menu.addItem({
            icon: "iconCopy",
            label: i18n.sidebarMenuDuplicate,
            click: () => void this.commitData((current) => duplicateButton(current, button.id)),
        });
        const moveSubmenu: IMenu[] = [
            ...this.data.groups.map((target) => ({
                label: target.name,
                checked: target.id === groupId,
                disabled: target.id === groupId,
                click: () => void this.commitData((current) => moveButton(current, button.id, target.id)),
            })),
            {
                label: i18n.sidebarUngrouped,
                checked: groupId === "",
                disabled: groupId === "",
                click: () => void this.commitData((current) => moveButton(current, button.id, "")),
            },
        ];
        menu.addItem({
            icon: "iconMove",
            label: i18n.sidebarMenuMoveToGroup,
            type: "submenu",
            submenu: moveSubmenu,
        });
        menu.addItem({
            icon: "iconUp",
            label: i18n.sidebarMenuMoveUp,
            disabled: index <= 0,
            click: () => {
                if (index > 0) {
                    const targetId = siblings[index - 1].id;
                    void this.commitData((current) => moveButton(current, button.id, groupId, targetId, "before"));
                }
            },
        });
        menu.addItem({
            icon: "iconDown",
            label: i18n.sidebarMenuMoveDown,
            disabled: index < 0 || index >= siblings.length - 1,
            click: () => {
                if (index >= 0 && index < siblings.length - 1) {
                    const targetId = siblings[index + 1].id;
                    void this.commitData((current) => moveButton(current, button.id, groupId, targetId, "after"));
                }
            },
        });
        menu.addSeparator();
        menu.addItem({
            icon: "iconTrashcan",
            label: i18n.confirmDelete,
            warning: true,
            click: () => this.confirmDeleteCustomButton(button),
        });
        openMenuAt(menu, position.x, position.y);
    }

    private showCurrentNoteButtonMenu(item: ICurrentNoteButton, position: {x: number; y: number}) {
        const context = this.getContext();
        const {i18n} = context;
        const blockElement = document.querySelector<HTMLElement>(
            `[data-type="NodeCustomBlock"][data-node-id="${item.id}"]`);
        const editable = isBlockEditable(blockElement);
        const menu = new Menu("button-in-siyuan-sidebar-current-menu");
        menu.addItem({
            icon: "iconCirclePlay",
            label: i18n.runButtonBlock,
            click: () => runAction(context, {blockID: item.id, blockElement: blockElement || undefined, config: item.config}),
        });
        menu.addItem({
            icon: "iconFocus",
            label: i18n.managerLocate,
            click: () => {
                if (context.isMobile) {
                    closeMobileSidePanel();
                }
                openLink(context, `siyuan://blocks/${item.id}`);
            },
        });
        menu.addItem({
            icon: "iconEdit",
            label: i18n.sidebarMenuEdit,
            click: () => this.openCurrentNoteButtonEditor(item),
        });
        menu.addSeparator();
        menu.addItem({
            icon: "iconTrashcan",
            label: i18n.confirmDelete,
            warning: true,
            disabled: !editable,
            click: () => this.confirmDeleteCurrentNoteButton(item),
        });
        openMenuAt(menu, position.x, position.y);
    }

    private showGroupMenu(
        group: ISidebarGroup,
        visibleGroupIds: string[],
        target: HTMLElement | {x: number; y: number},
    ) {
        const {i18n} = this.getContext();
        const visibleIndex = visibleGroupIds.indexOf(group.id);
        const menu = new Menu("button-in-siyuan-sidebar-group-menu");
        menu.addItem({
            icon: "iconAdd",
            label: i18n.sidebarGroupNewButton,
            click: () => this.openCustomButtonEditor({groupId: group.id}),
        });
        menu.addItem({
            icon: "iconEdit",
            label: i18n.sidebarEditGroup,
            click: () => this.openGroupEditor(group),
        });
        menu.addItem({
            icon: "iconUp",
            label: i18n.sidebarGroupMoveUp,
            disabled: visibleIndex <= 0,
            click: () => {
                if (visibleIndex > 0) {
                    const targetId = visibleGroupIds[visibleIndex - 1];
                    void this.commitData((current) => moveGroup(current, group.id, targetId, "before"));
                }
            },
        });
        menu.addItem({
            icon: "iconDown",
            label: i18n.sidebarGroupMoveDown,
            disabled: visibleIndex < 0 || visibleIndex >= visibleGroupIds.length - 1,
            click: () => {
                if (visibleIndex >= 0 && visibleIndex < visibleGroupIds.length - 1) {
                    const targetId = visibleGroupIds[visibleIndex + 1];
                    void this.commitData((current) => moveGroup(current, group.id, targetId, "after"));
                }
            },
        });
        menu.addSeparator();
        menu.addItem({
            icon: "iconTrashcan",
            label: i18n.sidebarDeleteGroupTitle,
            warning: true,
            click: () => this.requestDeleteGroup(group),
        });
        if (target instanceof HTMLElement) {
            openMenuBelow(menu, target);
        } else {
            openMenuAt(menu, target.x, target.y);
        }
    }

    private scopeBadgeInfo(scope: TSidebarScope, status: TScopeMatchStatus): {icon: string; text: string; title: string} | undefined {
        const {i18n} = this.getContext();
        if (scope.type === "global") {
            return undefined;
        }
        const statusSuffix = status === "invalid"
            ? ` · ${i18n.sidebarScopeTargetMissing}`
            : status === "unmatched"
                ? ` · ${i18n.sidebarScopeUnmatched}`
                : "";
        if (scope.type === "notebook") {
            const notebook = window.siyuan?.notebooks?.find((item) => item.id === scope.notebookId);
            const name = notebook?.name || scope.notebookId || i18n.sidebarScopeTargetMissing;
            const text = status === "invalid" ? `${name} (${i18n.sidebarScopeTargetMissing})` : name;
            return {
                icon: "iconNotebook",
                text,
                title: `${i18n.sidebarScopeNotebook}: ${name}${statusSuffix}`,
            };
        }
        const docInfo = this.docInfoMap.get(scope.documentId);
        const name = (this.activeDoc?.rootID === scope.documentId ? this.activeDoc.title : docInfo?.name) ||
            scope.documentId || i18n.sidebarScopeTargetMissing;
        const text = status === "invalid" ? `${name} (${i18n.sidebarScopeTargetMissing})` : name;
        const kindLabel = scope.type === "documentTree" ? i18n.sidebarScopeDocumentTree : i18n.sidebarScopeDocument;
        return {
            icon: scope.type === "documentTree" ? "iconFiles" : "iconFile",
            text,
            title: `${kindLabel}: ${name}${statusSuffix}`,
        };
    }

    private clearDropIndicators(includeDragging = false) {
        if (!this.bodyElement) {
            return;
        }
        this.bodyElement.querySelectorAll(DROP_INDICATOR_SELECTOR).forEach((element) => {
            element.classList.remove(...DROP_INDICATOR_CLASSES);
        });
        if (includeDragging) {
            this.bodyElement.querySelectorAll(DRAGGING_SELECTOR).forEach((element) => {
                element.classList.remove(...DRAGGING_CLASSES);
            });
        }
    }

    /** 仅在指示目标或位置变化时切换类名，避免 dragover 高频触发导致闪烁与丢失拖拽态。 */
    private setDropIndicator(target: Element | null, className: (typeof DROP_INDICATOR_CLASSES)[number]) {
        if (!this.bodyElement) {
            return;
        }
        if (target?.classList.contains(className)) {
            this.bodyElement.querySelectorAll(DROP_INDICATOR_SELECTOR).forEach((element) => {
                if (element !== target) {
                    element.classList.remove(...DROP_INDICATOR_CLASSES);
                }
            });
            return;
        }
        this.clearDropIndicators();
        target?.classList.add(className);
    }

    private buildNativeButton(config: IButtonConfig) {
        const context = this.getContext();
        const button = createButtonElement(context, config);
        button.classList.remove("fn__size200");
        button.classList.add("bis-sidebar__button");
        // 把文本节点包一层以便超宽省略，同时保留图标不收缩
        const textSpan = document.createElement("span");
        textSpan.className = "bis-sidebar__button-text";
        const label = config.text || context.i18n.defaultButtonText;
        for (const node of Array.from(button.childNodes)) {
            if (node.nodeType === Node.TEXT_NODE) {
                textSpan.textContent = node.textContent;
                node.replaceWith(textSpan);
            }
        }
        if (!textSpan.parentNode) {
            textSpan.textContent = label;
            button.append(textSpan);
        }
        button.title = `${label}\n${describeButtonAction(context, config)}`;
        return button;
    }

    private renderSectionHeader(options: {
        sectionKey: string;
        title: string;
        isCollapsed: boolean;
        searching: boolean;
        badge?: {icon: string; text: string; title: string};
        status?: TScopeMatchStatus;
        onMore?: (anchor: HTMLElement) => void;
        onContextMenu?: (x: number, y: number) => void;
    }) {
        const context = this.getContext();
        const header = document.createElement("div");
        header.className = "bis-sidebar__group-header";
        header.dataset.bis = "group-header";
        header.setAttribute("role", "button");
        header.tabIndex = 0;
        header.setAttribute("aria-expanded", String(!options.isCollapsed));

        const arrow = document.createElement("span");
        arrow.className = "bis-sidebar__arrow";
        if (!options.isCollapsed) {
            arrow.classList.add("bis-sidebar__arrow--open");
        }
        arrow.append(createSvgIcon("iconRight"));

        const name = document.createElement("span");
        name.className = "bis-sidebar__group-name";
        name.textContent = options.title;
        name.title = options.title;

        header.append(arrow, name);

        if (options.badge) {
            const badge = document.createElement("span");
            badge.className = "bis-sidebar__scope-badge ft__smaller";
            if (options.status === "invalid") {
                badge.classList.add("bis-sidebar__scope-badge--invalid");
            }
            badge.title = options.badge.title;
            badge.append(createSvgIcon(options.badge.icon));
            const badgeText = document.createElement("span");
            badgeText.className = "bis-sidebar__scope-text";
            badgeText.textContent = options.badge.text;
            badge.append(badgeText);
            header.append(badge);
        }

        const spacer = document.createElement("span");
        spacer.className = "fn__flex-1";
        header.append(spacer);

        let longPress: ReturnType<typeof bindLongPress> | undefined;
        if (options.onContextMenu) {
            header.addEventListener("contextmenu", (event) => {
                event.preventDefault();
                event.stopPropagation();
                options.onContextMenu?.(event.clientX, event.clientY);
            });
            if (context.isMobile) {
                longPress = bindLongPress(header, (x, y) => options.onContextMenu?.(x, y));
                this.itemCleanups.push(longPress.dispose);
            }
        }

        if (options.onMore) {
            const more = document.createElement("button");
            more.type = "button";
            more.className = "bis-sidebar__more block__icon";
            more.dataset.bis = "group-more";
            more.setAttribute("aria-label", context.i18n.sidebarGroupMore);
            more.title = context.i18n.sidebarGroupMore;
            more.append(createSvgIcon("iconMore"));
            more.addEventListener("click", (event) => {
                event.stopPropagation();
                options.onMore?.(more);
            });
            header.append(more);
        }

        const toggle = () => {
            if (longPress?.consumeSuppressedClick()) {
                return;
            }
            if (!options.searching) {
                this.toggleSection(options.sectionKey);
            }
        };
        header.addEventListener("click", toggle);
        header.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggle();
            }
        });

        return header;
    }

    private attachButtonDropZone(element: HTMLElement, targetGroupId: string, searching: boolean) {
        if (searching || this.getContext().isMobile) {
            return;
        }
        element.addEventListener("dragover", (event) => {
            if (this.dragState?.kind !== "button") {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer) {
                event.dataTransfer.dropEffect = "move";
            }
            this.setDropIndicator(element.closest(".bis-sidebar__group"), "bis-sidebar__group--drop-target");
        });
        element.addEventListener("drop", (event) => {
            if (this.dragState?.kind !== "button") {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            const {buttonId} = this.dragState;
            this.dragState = null;
            this.clearDropIndicators(true);
            void this.commitData((current) => moveButton(current, buttonId, targetGroupId));
        });
    }

    private renderCustomButton(
        item: ISidebarButton,
        groupId: string,
        siblings: ISidebarButton[],
        searching: boolean,
    ) {
        const context = this.getContext();
        const button = this.buildNativeButton(item.config);
        button.dataset.bisButtonId = item.id;

        let longPress: ReturnType<typeof bindLongPress> | undefined;
        if (context.isMobile) {
            longPress = bindLongPress(button, (x, y) => this.showCustomButtonMenu(item, groupId, siblings, {x, y}));
            this.itemCleanups.push(longPress.dispose);
        }

        button.addEventListener("click", (event) => {
            if (longPress?.consumeSuppressedClick()) {
                return;
            }
            runAction(context, {
                blockID: "",
                config: item.config,
                event,
                ...(item.config.action?.type === "buttonLink" ? {selfRef: sidebarSelfRef(item)} : {}),
            });
        });
        button.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.showCustomButtonMenu(item, groupId, siblings, {x: event.clientX, y: event.clientY});
        });

        if (!searching && !context.isMobile) {
            button.draggable = true;
            button.addEventListener("dragstart", (event) => {
                event.stopPropagation();
                this.dragState = {kind: "button", buttonId: item.id, fromGroupId: groupId};
                if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", item.id);
                }
                button.classList.add("bis-sidebar__button--dragging");
            });
            button.addEventListener("dragend", () => {
                this.dragState = null;
                this.clearDropIndicators(true);
            });
            button.addEventListener("dragover", (event) => {
                if (this.dragState?.kind !== "button" || this.dragState.buttonId === item.id) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (event.dataTransfer) {
                    event.dataTransfer.dropEffect = "move";
                }
                const rect = button.getBoundingClientRect();
                const before = event.clientX < rect.left + rect.width / 2;
                this.setDropIndicator(button, before ? "bis-sidebar__button--drop-before" : "bis-sidebar__button--drop-after");
            });
            button.addEventListener("drop", (event) => {
                if (this.dragState?.kind !== "button" || this.dragState.buttonId === item.id) {
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                const rect = button.getBoundingClientRect();
                const position = event.clientX < rect.left + rect.width / 2 ? "before" : "after";
                const {buttonId} = this.dragState;
                this.dragState = null;
                this.clearDropIndicators(true);
                void this.commitData((current) => moveButton(current, buttonId, groupId, item.id, position));
            });
        } else {
            // 移动端禁用拖拽，避免与长按打开操作菜单冲突
            button.draggable = false;
        }
        return button;
    }

    private renderCurrentNoteButton(item: ICurrentNoteButton) {
        const context = this.getContext();
        const button = this.buildNativeButton(item.config);
        button.dataset.bisBlockId = item.id;
        // 「当前笔记」动态分组内的按钮不参与拖拽
        button.draggable = false;

        let longPress: ReturnType<typeof bindLongPress> | undefined;
        if (context.isMobile) {
            longPress = bindLongPress(button, (x, y) => this.showCurrentNoteButtonMenu(item, {x, y}));
            this.itemCleanups.push(longPress.dispose);
        }

        button.addEventListener("click", (event) => {
            if (longPress?.consumeSuppressedClick()) {
                return;
            }
            const blockElement = document.querySelector<HTMLElement>(
                `[data-type="NodeCustomBlock"][data-node-id="${item.id}"]`) || undefined;
            runAction(context, {blockID: item.id, blockElement, config: item.config, event});
        });
        button.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.showCurrentNoteButtonMenu(item, {x: event.clientX, y: event.clientY});
        });
        return button;
    }

    render(options: IRenderOptions = {}) {
        if (!this.bodyElement) {
            return;
        }
        const context = this.getContext();
        const {i18n} = context;
        const body = this.bodyElement;
        const scrollTop = body.scrollTop;
        const reducedMotion = prefersReducedMotion();
        const canEnter = this.hasRendered && !reducedMotion;
        const shouldFlip = Boolean(options.animateLayout && this.hasRendered && !reducedMotion);

        // 重建前采样可见分组与按钮位置，用于后续 FLIP 位移过渡
        const prevSectionRects = new Map<string, {left: number; top: number}>();
        const prevButtonRects = new Map<string, IFlipRect>();
        if (shouldFlip) {
            for (const child of Array.from(body.children)) {
                if (!(child instanceof HTMLElement)) {
                    continue;
                }
                const sectionKey = child.dataset.bisSection;
                if (!sectionKey) {
                    continue;
                }
                const rect = child.getBoundingClientRect();
                if (rect.width === 0 && rect.height === 0) {
                    continue;
                }
                prevSectionRects.set(sectionKey, {left: rect.left, top: rect.top});
                if (child.classList.contains("bis-sidebar__group--collapsed")) {
                    continue;
                }
                child.querySelectorAll<HTMLElement>(".bis-sidebar__button").forEach((button) => {
                    const key = button.dataset.bisButtonId
                        ? `btn:${button.dataset.bisButtonId}`
                        : button.dataset.bisBlockId ? `blk:${button.dataset.bisBlockId}` : "";
                    if (!key) {
                        return;
                    }
                    const buttonRect = button.getBoundingClientRect();
                    if (buttonRect.width > 0 || buttonRect.height > 0) {
                        prevButtonRects.set(key, {left: buttonRect.left, top: buttonRect.top});
                    }
                });
            }
        }

        const nextSectionKeys = new Set<string>();
        const nextButtonKeys = new Set<string>();
        const nextCollapsed = new Map<string, boolean>();
        const pendingCollapseTransitions: Array<{
            arrow: HTMLElement | null;
            collapse: HTMLElement;
            wasCollapsed: boolean;
            isCollapsed: boolean;
        }> = [];
        const sectionElements = new Map<string, HTMLElement>();
        const buttonElements: Array<{key: string; sectionKey: string; element: HTMLElement}> = [];

        const registerSection = (
            section: HTMLElement,
            sectionKey: string,
            header: HTMLElement,
            collapse: HTMLElement,
            isCollapsed: boolean,
        ) => {
            section.dataset.bisSection = sectionKey;
            if (isCollapsed) {
                section.classList.add("bis-sidebar__group--collapsed");
            }
            const wasVisible = this.prevSectionKeys.has(sectionKey);
            const wasCollapsed = this.prevCollapsed.get(sectionKey);
            if (canEnter && !wasVisible) {
                section.classList.add("bis-sidebar__group--enter");
            } else if (canEnter && wasVisible && wasCollapsed !== undefined && wasCollapsed !== isCollapsed) {
                pendingCollapseTransitions.push({
                    arrow: header.querySelector<HTMLElement>(".bis-sidebar__arrow"),
                    collapse,
                    wasCollapsed,
                    isCollapsed,
                });
            }
            nextSectionKeys.add(sectionKey);
            nextCollapsed.set(sectionKey, isCollapsed);
            sectionElements.set(sectionKey, section);
            return canEnter && !isCollapsed && wasVisible && wasCollapsed === false;
        };

        const registerButton = (
            element: HTMLElement,
            key: string,
            sectionKey: string,
            allowButtonEnter: boolean,
            isCollapsed: boolean,
        ) => {
            nextButtonKeys.add(key);
            if (allowButtonEnter && !this.prevButtonKeys.has(key)) {
                element.classList.add("bis-sidebar__button--enter");
            }
            if (!isCollapsed) {
                buttonElements.push({key, sectionKey, element});
            }
        };

        this.disposeItemCleanups();
        body.replaceChildren();

        const keyword = this.searchKeyword.trim().toLowerCase();
        const searching = Boolean(keyword);
        const matchesText = (text: string) => (text || i18n.defaultButtonText).toLowerCase().includes(keyword);

        const notebookIds = new Set((window.siyuan?.notebooks || []).map((item) => item.id));
        const resolvedGroups: IResolvedGroup[] = this.data.groups.map((group) => ({
            group,
            status: evaluateGroupScope(group.scope, this.activeDoc, notebookIds, this.docInfoMap),
        }));
        const scopedGroups = this.showAll
            ? resolvedGroups
            : resolvedGroups.filter((item) => item.status === "matched");
        const hiddenGroupCount = resolvedGroups.length - scopedGroups.length;
        const visibleGroupIds = scopedGroups.map((item) => item.group.id);

        let renderedSections = 0;

        // 1. 动态分组：「当前笔记」（固定置顶，无按钮块时隐藏）
        if (this.currentNoteButtons.length > 0) {
            const currentTitleMatches = searching && i18n.sidebarCurrentNote.toLowerCase().includes(keyword);
            const matchedCurrent = !searching || currentTitleMatches
                ? this.currentNoteButtons
                : this.currentNoteButtons.filter((item) => matchesText(item.config.text));
            if (matchedCurrent.length > 0) {
                renderedSections++;
                const isCollapsed = !searching && this.collapsed.has(CURRENT_NOTE_SECTION_KEY);
                const section = document.createElement("section");
                section.className = "bis-sidebar__group bis-sidebar__group--current";
                const header = this.renderSectionHeader({
                    sectionKey: CURRENT_NOTE_SECTION_KEY,
                    title: i18n.sidebarCurrentNote,
                    isCollapsed,
                    searching,
                });
                const {collapse, list} = createCollapseWrapper(isCollapsed);
                const allowButtonEnter = registerSection(section, CURRENT_NOTE_SECTION_KEY, header, collapse, isCollapsed);
                matchedCurrent.forEach((item) => {
                    const button = this.renderCurrentNoteButton(item);
                    registerButton(button, `blk:${item.id}`, CURRENT_NOTE_SECTION_KEY, allowButtonEnter, isCollapsed);
                    list.append(button);
                });
                section.append(header, collapse);
                body.append(section);
            }
        }

        // 2. 普通分组
        for (const {group, status} of scopedGroups) {
            const groupNameMatches = searching && group.name.toLowerCase().includes(keyword);
            const matchedButtons = !searching || groupNameMatches
                ? group.buttons
                : group.buttons.filter((item) => matchesText(item.config.text));
            if (searching && !groupNameMatches && matchedButtons.length === 0) {
                continue;
            }
            renderedSections++;
            const sectionKey = groupSectionKey(group.id);
            const isCollapsed = !searching && this.collapsed.has(sectionKey);
            const section = document.createElement("section");
            section.className = "bis-sidebar__group";
            section.dataset.bisGroupId = group.id;
            if (status === "unmatched") {
                section.classList.add("bis-sidebar__group--unmatched");
            } else if (status === "invalid") {
                section.classList.add("bis-sidebar__group--invalid");
            }

            const header = this.renderSectionHeader({
                sectionKey,
                title: group.name,
                isCollapsed,
                searching,
                badge: this.scopeBadgeInfo(group.scope, status),
                status,
                onMore: (anchor) => this.showGroupMenu(group, visibleGroupIds, anchor),
                onContextMenu: (x, y) => this.showGroupMenu(group, visibleGroupIds, {x, y}),
            });

            if (!searching && !context.isMobile) {
                header.draggable = true;
                header.addEventListener("dragstart", (event) => {
                    this.dragState = {kind: "group", groupId: group.id};
                    if (event.dataTransfer) {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", group.id);
                    }
                    section.classList.add("bis-sidebar__group--dragging");
                });
                header.addEventListener("dragend", () => {
                    this.dragState = null;
                    this.clearDropIndicators(true);
                });
                // 标题栏支持跨分组拖入按钮（包括已折叠分组）
                this.attachButtonDropZone(header, group.id, searching);
                // 整个分组块支持分组排序拖放
                section.addEventListener("dragover", (event) => {
                    if (this.dragState?.kind !== "group" || this.dragState.groupId === group.id) {
                        return;
                    }
                    event.preventDefault();
                    if (event.dataTransfer) {
                        event.dataTransfer.dropEffect = "move";
                    }
                    const rect = section.getBoundingClientRect();
                    const before = event.clientY < rect.top + rect.height / 2;
                    this.setDropIndicator(section, before ? "bis-sidebar__group--drop-before" : "bis-sidebar__group--drop-after");
                });
                section.addEventListener("drop", (event) => {
                    if (this.dragState?.kind !== "group" || this.dragState.groupId === group.id) {
                        return;
                    }
                    event.preventDefault();
                    const rect = section.getBoundingClientRect();
                    const position = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
                    const {groupId} = this.dragState;
                    this.dragState = null;
                    this.clearDropIndicators(true);
                    void this.commitData((current) => moveGroup(current, groupId, group.id, position));
                });
            } else {
                header.draggable = false;
            }

            const {collapse, list} = createCollapseWrapper(isCollapsed);
            this.attachButtonDropZone(list, group.id, searching);
            const allowButtonEnter = registerSection(section, sectionKey, header, collapse, isCollapsed);
            if (matchedButtons.length === 0) {
                const empty = document.createElement("div");
                empty.className = "bis-sidebar__group-empty ft__on-surface ft__smaller";
                empty.dataset.bis = "group-empty";
                empty.textContent = i18n.sidebarGroupEmpty;
                list.append(empty);
            } else {
                matchedButtons.forEach((item) => {
                    const button = this.renderCustomButton(item, group.id, group.buttons, searching);
                    registerButton(button, `btn:${item.id}`, sectionKey, allowButtonEnter, isCollapsed);
                    list.append(button);
                });
            }
            section.append(header, collapse);
            body.append(section);
        }

        // 3. 「未分组」区域（固定在普通分组下方，无按钮时自动隐藏）
        if (this.data.ungrouped.length > 0) {
            const ungroupedTitleMatches = searching && i18n.sidebarUngrouped.toLowerCase().includes(keyword);
            const matchedUngrouped = !searching || ungroupedTitleMatches
                ? this.data.ungrouped
                : this.data.ungrouped.filter((item) => matchesText(item.config.text));
            if (matchedUngrouped.length > 0) {
                renderedSections++;
                const isCollapsed = !searching && this.collapsed.has(UNGROUPED_SECTION_KEY);
                const section = document.createElement("section");
                section.className = "bis-sidebar__group bis-sidebar__group--ungrouped";
                const header = this.renderSectionHeader({
                    sectionKey: UNGROUPED_SECTION_KEY,
                    title: i18n.sidebarUngrouped,
                    isCollapsed,
                    searching,
                });
                this.attachButtonDropZone(header, "", searching);
                const {collapse, list} = createCollapseWrapper(isCollapsed);
                this.attachButtonDropZone(list, "", searching);
                const allowButtonEnter = registerSection(section, UNGROUPED_SECTION_KEY, header, collapse, isCollapsed);
                matchedUngrouped.forEach((item) => {
                    const button = this.renderCustomButton(item, "", this.data.ungrouped, searching);
                    registerButton(button, `btn:${item.id}`, UNGROUPED_SECTION_KEY, allowButtonEnter, isCollapsed);
                    list.append(button);
                });
                section.append(header, collapse);
                body.append(section);
            }
        }

        // 4. 空状态引导
        let nextEmptyKind: TEmptyKind = "";
        if (renderedSections === 0) {
            nextEmptyKind = searching ? "search-empty" : "empty";
            const empty = document.createElement("div");
            empty.className = "bis-sidebar__empty ft__on-surface";
            if (canEnter && nextEmptyKind !== this.prevEmptyKind) {
                empty.classList.add("bis-sidebar__empty--enter");
            }
            empty.dataset.bis = "empty";
            if (searching) {
                const text = document.createElement("div");
                text.textContent = i18n.sidebarSearchEmpty;
                const clear = document.createElement("button");
                clear.type = "button";
                clear.className = "b3-button b3-button--outline";
                clear.textContent = i18n.sidebarClearSearch;
                clear.addEventListener("click", () => this.clearSearch());
                empty.append(text, clear);
            } else {
                const text = document.createElement("div");
                text.textContent = i18n.sidebarEmpty;
                const actions = document.createElement("div");
                actions.className = "bis-sidebar__empty-actions";
                const addBtn = document.createElement("button");
                addBtn.type = "button";
                addBtn.className = "b3-button b3-button--outline";
                addBtn.textContent = i18n.sidebarNewButton;
                addBtn.addEventListener("click", () => this.openCustomButtonEditor());
                const addGrp = document.createElement("button");
                addGrp.type = "button";
                addGrp.className = "b3-button b3-button--outline";
                addGrp.textContent = i18n.sidebarNewGroup;
                addGrp.addEventListener("click", () => this.openGroupEditor());
                actions.append(addBtn, addGrp);
                empty.append(text, actions);
                if (!this.showAll && hiddenGroupCount > 0) {
                    const hint = document.createElement("div");
                    hint.className = "ft__smaller bis-sidebar__empty-hint";
                    hint.textContent = formatCount(i18n.sidebarEmptyHiddenHint, hiddenGroupCount);
                    const showAllBtn = document.createElement("button");
                    showAllBtn.type = "button";
                    showAllBtn.className = "b3-button b3-button--text";
                    showAllBtn.textContent = i18n.sidebarShowAllGroups;
                    showAllBtn.addEventListener("click", () => {
                        this.showAll = true;
                        this.updateShowAllButton();
                        this.render({animateLayout: true});
                    });
                    empty.append(hint, showAllBtn);
                }
            }
            body.append(empty);
        }

        body.scrollTop = scrollTop;

        // 搜索临时展开 / 清空恢复时的折叠过渡（保持 DOM 状态同步准确，用 WAAPI 补足动画）
        for (const item of pendingCollapseTransitions) {
            safeAnimate(item.collapse, [
                {gridTemplateRows: item.wasCollapsed ? "0fr" : "1fr", opacity: item.wasCollapsed ? 0 : 1},
                {gridTemplateRows: item.isCollapsed ? "0fr" : "1fr", opacity: item.isCollapsed ? 0 : 1},
            ], {duration: 200, easing: MOTION_EASING});
            safeAnimate(item.arrow, [
                {transform: item.wasCollapsed ? "rotate(0deg)" : "rotate(90deg)"},
                {transform: item.isCollapsed ? "rotate(0deg)" : "rotate(90deg)"},
            ], {duration: 180, easing: MOTION_EASING});
        }

        // 重排 / 筛选 / 跨组移动的 FLIP 位移过渡（按钮扣除所属分组位移，避免双重偏移）
        if (shouldFlip && (prevSectionRects.size > 0 || prevButtonRects.size > 0)) {
            const sectionDeltas = new Map<string, {dx: number; dy: number}>();
            for (const [sectionKey, section] of sectionElements) {
                const prev = prevSectionRects.get(sectionKey);
                if (!prev) {
                    continue;
                }
                const next = section.getBoundingClientRect();
                if (next.width === 0 && next.height === 0) {
                    continue;
                }
                const dx = prev.left - next.left;
                const dy = prev.top - next.top;
                if ((Math.abs(dx) >= 1 || Math.abs(dy) >= 1)
                    && Math.abs(dx) < FLIP_MAX_DISTANCE
                    && Math.abs(dy) < FLIP_MAX_DISTANCE) {
                    sectionDeltas.set(sectionKey, {dx, dy});
                    safeAnimate(section, [
                        {transform: `translate(${dx}px, ${dy}px)`},
                        {transform: "none"},
                    ], {duration: 200, easing: MOTION_EASING});
                }
            }
            for (const {key, sectionKey, element} of buttonElements) {
                const prev = prevButtonRects.get(key);
                if (!prev) {
                    continue;
                }
                const next = element.getBoundingClientRect();
                if (next.width === 0 && next.height === 0) {
                    continue;
                }
                const parentDelta = sectionDeltas.get(sectionKey);
                const dx = prev.left - next.left - (parentDelta?.dx || 0);
                const dy = prev.top - next.top - (parentDelta?.dy || 0);
                if ((Math.abs(dx) >= 1 || Math.abs(dy) >= 1)
                    && Math.abs(dx) < FLIP_MAX_DISTANCE
                    && Math.abs(dy) < FLIP_MAX_DISTANCE) {
                    safeAnimate(element, [
                        {transform: `translate(${dx}px, ${dy}px)`},
                        {transform: "none"},
                    ], {duration: 200, easing: MOTION_EASING});
                }
            }
        }

        this.hasRendered = true;
        this.prevSectionKeys = nextSectionKeys;
        this.prevButtonKeys = nextButtonKeys;
        this.prevCollapsed = nextCollapsed;
        this.prevEmptyKind = nextEmptyKind;
    }
}
