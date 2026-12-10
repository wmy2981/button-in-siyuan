import * as siyuan from "siyuan";
import {Dialog} from "siyuan";
import {useBottomSheet} from "./bottomSheet";

/** 入场动画的最长时钟：宿主 50ms 后才加 `b3-dialog--open`，过渡本身 150ms，留足余量。 */
const WARM_HOLD_MS = 400;

/** 思源原生移动端抽屉关闭原因（siyuan-note/siyuan#21987）。 */
export type TDialogCloseReason = "confirm" | "cancel" | "scrim" | "drag" | "back" | "escape" | "programmatic";

/** 思源原生移动端抽屉选项（`openMobileSheetDialog` 的 `mobileSheet` 字段）。 */
export interface IMobileSheetOptions {
    /** 初次打开时展开至可用高度，默认按内容和共享高度上限布局。 */
    initiallyExpanded?: boolean;
    /** 仅在移动端抽屉关闭前调用。返回或兑现为 false，或抛出错误时保留抽屉。 */
    beforeClose?: (reason: TDialogCloseReason) => boolean | Promise<boolean>;
}

/** 移动端呈现策略：原本为 Dialog 的用全屏抽屉，原本为自绘抽屉的用半屏默认抽屉。 */
export interface ICreateDialogMobileOptions {
    /** 当前是否为移动端；桌面端始终走普通 `Dialog`，不做任何变更。 */
    isMobile: boolean;
    /**
     * 移动端抽屉形态：
     * - `"expanded"`（默认）：原生 API 下用全屏抽屉（`initiallyExpanded: true`），旧版宿主回退到普通 `Dialog`；
     * - `"half"`：原生 API 下用半屏默认抽屉，旧版宿主回退到自绘抽屉 `useBottomSheet`。
     */
    sheet?: "expanded" | "half";
    /** 旧版宿主未导出原生抽屉 API、回退为普通 `Dialog` 时，是否套用满屏页面样式。 */
    fallbackFullscreen?: boolean;
}

type TDialogOptions = ConstructorParameters<typeof Dialog>[0];
type TOpenMobileSheetDialog = (options: TDialogOptions & {mobileSheet?: IMobileSheetOptions}) => Dialog;

/** 记录由宿主原生 `openMobileSheetDialog` 创建的实例，便于调用方跳过与原生抽屉冲突的行内高度覆写。 */
const nativeMobileSheets = new WeakSet<Dialog>();

/**
 * 读取宿主导出的移动端原生抽屉入口（siyuan-note/siyuan#21987）。
 * 旧版思源未导出时返回 undefined，调用方据此兼容回退而不抛错。
 */
export const getNativeMobileSheetDialog = (): TOpenMobileSheetDialog | undefined => {
    const api = (siyuan as {openMobileSheetDialog?: unknown}).openMobileSheetDialog;
    return typeof api === "function" ? (api as TOpenMobileSheetDialog) : undefined;
};

/** 判断对话框是否由宿主原生移动端抽屉 API 创建。 */
export const isNativeMobileSheet = (dialog: Dialog) => nativeMobileSheets.has(dialog);

/**
 * 插件自己的对话框一律从这里创建。
 *
 * - **桌面端**（`!mobile?.isMobile`）：始终使用普通 `new Dialog(options)` 并挂 `bis-dialog-warm`
 *   预热合成层，完全不变更桌面端行为。
 * - **移动端（宿主支持 `openMobileSheetDialog`）**：优先走思源原生底部抽屉（siyuan#21987），
 *   原本为普通/满屏 Dialog 的窗口默认以全屏抽屉打开（`initiallyExpanded: true`），原本为自绘抽屉的
 *   窗口以半屏默认抽屉打开（`mobileSheet: {}`）。入场、抓手、键盘避让与触控按钮栏全部交由宿主。
 * - **移动端（旧版宿主未导出 `openMobileSheetDialog`）**：按原本形态兼容回退 ——
 *   `"half"` 回退到 `useBottomSheet`，`"expanded"` 回退到普通 `Dialog`（满屏页面再补 `makeFullscreenDialog`）。
 */
export const createDialog = (options: TDialogOptions, mobile?: ICreateDialogMobileOptions) => {
    if (!mobile?.isMobile) {
        const dialog = new Dialog(options);
        dialog.element.classList.add("bis-dialog-warm");
        return dialog;
    }
    const sheetMode = mobile.sheet || "expanded";
    const openNativeSheet = getNativeMobileSheetDialog();
    if (openNativeSheet) {
        const mobileSheet: IMobileSheetOptions = sheetMode === "expanded" ? {initiallyExpanded: true} : {};
        const dialog = openNativeSheet({...options, mobileSheet});
        nativeMobileSheets.add(dialog);
        return dialog;
    }
    if (sheetMode === "half") {
        let disposeSheet: (() => void) | undefined;
        const destroyCallback = options.destroyCallback;
        const dialog = new Dialog({
            ...options,
            destroyCallback: (closeOptions) => {
                disposeSheet?.();
                destroyCallback?.(closeOptions);
            },
        });
        dialog.element.classList.add("bis-dialog-warm");
        disposeSheet = useBottomSheet(dialog);
        return dialog;
    }
    const dialog = new Dialog(options);
    dialog.element.classList.add("bis-dialog-warm");
    if (mobile.fallbackFullscreen) {
        makeFullscreenDialog(dialog);
    }
    return dialog;
};

/**
 * 安全模式用：打开第二个对话框之前，先把下层的满屏窗口藏起来（issue #43）。
 *
 * 宿主的 App 里，满屏对话框（管理窗口、JavaScript 文件页）还挂在屏幕上时再建一个对话框，
 * WebView 会整帧卡死并重载前端：我们的 JS 38ms 就跑完了，之后连宿主 50ms 的打开定时器都不再运行，
 * 新窗口一帧都没画出来。把下层窗口从渲染树里摘掉（`display: none`）就完全正常 —— 抽屉、图层预热
 * 与 CodeMirror 三者已逐一排除（关掉抽屉、去掉 `will-change`、不建编辑器都照样卡）。
 *
 * 这是宿主/WebView 侧的问题，代价是下层窗口在打开期间会「消失」，所以只在这个可选的安全模式下使用
 * （见 `safeMode.ts`）；调用方在第二个窗口关闭时把 `display` 恢复成空串。
 */
export const hideWhileOpening = (element: HTMLElement, open: () => void) => {
    element.style.display = "none";
    try {
        open();
    } catch (error) {
        // 打开失败时不能把下层的窗口留在隐藏状态
        element.style.display = "";
        throw error;
    }
};

/**
 * 把移动端对话框变成满屏页面（去掉宿主的 88vw 上限、圆角与描边，见 `index.scss`）。
 *
 * 满屏对话框会一直开着，常驻的整屏合成层再叠一个抽屉时，App 的 WebView 会因为合成层过多卡死
 * 并重载前端（issue #43）；而图层预热只在入场那一刻有用，所以满屏页面在入场动画结束后把
 * `bis-dialog-warm` 收回来，`will-change` 随之释放，正文回落到普通滚动层。
 * 普通对话框不动，保持原来「常驻预热」的做法。
 *
 * 用固定时钟而不是 `transitionend`：宿主的容器同时过渡 `transform` 与 `opacity`，两条事件先后
 * 到达，按事件释放有可能在 `transform` 还没走完时就把图层提前拆掉。
 */
export const makeFullscreenDialog = (dialog: Dialog) => {
    dialog.element.querySelector(".b3-dialog__container")?.classList.add("bis-dialog-fullscreen");
    window.setTimeout(() => dialog.element.classList.remove("bis-dialog-warm"), WARM_HOLD_MS);
};
