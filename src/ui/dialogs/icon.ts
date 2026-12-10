import {createDialog} from "../dialog";
import type {IContext} from "../../core/context";
import {createLogger} from "../../core/logger";

const log = createLogger("icon");

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/**
 * 思源内置图标是文档里的 <symbol id="iconXxx">，用 <use> 引用即可。
 * 带上思源自带的 .svg 类，让填充型图标跟随 currentColor。
 */
export const createIconElement = (icon: string) => {
    const svgElement = document.createElementNS(SVG_NS, "svg");
    svgElement.setAttribute("class", "svg");
    const useElement = document.createElementNS(SVG_NS, "use");
    useElement.setAttributeNS(XLINK_NS, "xlink:href", `#${icon}`);
    svgElement.append(useElement);
    return svgElement;
};

/** 收集当前界面可用的图标：内置图标集、第三方图标包和插件注册的图标都在文档的 symbol 里。 */
export const collectIconNames = () => {
    const names = new Set<string>();
    document.querySelectorAll<SVGSymbolElement>("symbol[id]").forEach(item => {
        if (item.id.startsWith("icon")) {
            names.add(item.id);
        }
    });
    return Array.from(names).sort();
};

/** 打开图标选择对话框，选中后回调图标名。 */
export const openIconPicker = (context: IContext, options: {
    selected: string,
    onSelect: (icon: string) => void,
}) => {
    const {i18n} = context;
    const dialog = createDialog({
        title: i18n.chooseIconTitle,
        width: context.isMobile ? "92vw" : "560px",
        content: `<div class="b3-dialog__content bis-picker-content">
    <input class="b3-text-field fn__block" data-bis="search" spellcheck="false" placeholder="${i18n.searchIcon}">
    <div class="fn__hr"></div>
    <div class="bis-icon-picker" data-bis="list"></div>
    <div class="bis-icon-picker__empty" data-bis="empty">${i18n.noMatchedIcon}</div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-bis="cancel">${i18n.cancel}</button>
</div>`,
    }, {isMobile: context.isMobile});
    const searchElement = dialog.element.querySelector<HTMLInputElement>('[data-bis="search"]');
    const listElement = dialog.element.querySelector<HTMLElement>('[data-bis="list"]');
    const emptyElement = dialog.element.querySelector<HTMLElement>('[data-bis="empty"]');
    const cancelElement = dialog.element.querySelector<HTMLElement>('[data-bis="cancel"]');
    if (!searchElement || !listElement || !emptyElement || !cancelElement) {
        log.error("the icon picker dialog has missing nodes, closing it");
        dialog.destroy();
        return;
    }
    cancelElement.addEventListener("click", () => dialog.destroy());

    const names = collectIconNames();
    log.debug("opened the icon picker", {count: names.length, selected: options.selected || "none"});
    if (names.length === 0) {
        log.warn("the current UI has no SVG icons available");
    }
    const items = names.map(name => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = `bis-icon-picker__item${name === options.selected ? " bis-icon-picker__item--current" : ""}`;
        item.dataset.icon = name;
        item.setAttribute("aria-label", name);
        item.append(createIconElement(name));
        item.addEventListener("click", () => {
            log.debug("icon picked", {name});
            options.onSelect(name);
            dialog.destroy();
        });
        listElement.append(item);
        return item;
    });
    emptyElement.classList.toggle("fn__none", items.length > 0);
    const filter = () => {
        const keyword = searchElement.value.trim().toLowerCase();
        let matched = 0;
        items.forEach(item => {
            const hit = (item.dataset.icon || "").toLowerCase().includes(keyword);
            item.classList.toggle("fn__none", !hit);
            if (hit) {
                matched++;
            }
        });
        emptyElement.classList.toggle("fn__none", matched > 0);
    };
    searchElement.addEventListener("input", filter);
    // 桌面端打开就聚焦搜索框，直接敲字即可筛选；移动端不主动聚焦 —— App 里 `HTMLElement.prototype.focus`
    // 会直接经桥接唤起软键盘（`app/src/mobile/index.ts`），键盘引起的 adjustResize 改动 WebView 高度、
    // 整页重排，窗口打开的那一帧就闪了。要搜图标，用户点一下输入框就行
    if (!context.isMobile) {
        searchElement.focus();
    }
};
