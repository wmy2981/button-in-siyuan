import type {Dialog, IObject, Plugin} from "siyuan";

/**
 * 增补思源 dev 最新预发行版（v3.9.1-beta.5+）已提供、但 npm 包 `siyuan@1.3.0` 尚未发版的插件 API 声明。
 * 待上游 `siyuan` 发布包含这些声明的新版本后可移除对应条目。
 */
declare module "siyuan" {
    export type DialogCloseReason =
        | "confirm"
        | "cancel"
        | "scrim"
        | "drag"
        | "back"
        | "escape"
        | "programmatic";

    export interface MobileSheetOptions {
        /** 初次打开时展开至可用高度，默认按内容和共享高度上限布局。 */
        initiallyExpanded?: boolean;
        /** 仅在移动端抽屉关闭前调用。返回或兑现为 false，或抛出错误时保留抽屉。 */
        beforeClose?: (reason: DialogCloseReason) => boolean | Promise<boolean>;
    }

    export interface IColorValue {
        hex: string;
        rgb: {r: number; g: number; b: number};
    }

    export type TColorPickerResult =
        | {type: "confirm"; value: IColorValue; changed: boolean}
        | {type: "cancel"; reason: "cancel" | "escape" | "dismiss" | "owner-destroyed" | "replaced" | "destroy"};

    export interface IColorPickerOptions {
        value: string | {r: number; g: number; b: number};
        title?: string;
        ownerPlugin: Plugin;
        ownerElement: HTMLElement;
        onPreview?: (value: IColorValue) => void;
        onPreviewEnd?: () => void;
    }

    export interface IColorPickerHandle {
        result: Promise<TColorPickerResult>;
        destroy(): void;
    }

    export function openColorPicker(options: IColorPickerOptions): IColorPickerHandle;

    export type TDatePickerType = "date" | "datetime-local" | "time";

    export type TDatePickerResult =
        | {type: "confirm"; value: string; changed: boolean}
        | {type: "cancel"; reason: "cancel" | "escape" | "dismiss" | "destroy" | "replaced" | "owner-destroyed"};

    export interface IDatePickerOptions {
        type: TDatePickerType;
        value?: string;
        min?: string;
        max?: string;
        step?: string;
        required?: boolean;
        title?: string;
        locale?: string;
        ownerPlugin: Plugin;
        ownerElement: HTMLElement;
    }

    export interface IDatePickerHandle {
        result: Promise<TDatePickerResult>;
        destroy(): void;
    }

    export function openDatePicker(options: IDatePickerOptions): IDatePickerHandle;

    export function openMobileSheetDialog(options: ConstructorParameters<typeof Dialog>[0] & {
        mobileSheet?: MobileSheetOptions;
    }): Dialog;

    export function confirm(options: {
        title: string;
        text: string;
        confirm?: (dialog?: Dialog) => boolean | void | Promise<boolean | void>;
        cancel?: (dialog: Dialog) => void;
        isDelete?: boolean;
        extraAction?: {label: string; callback: () => void};
        confirmLabel?: string;
        cancelLabel?: string;
        mobileSheet?: boolean | MobileSheetOptions;
    }): Dialog;

    export function openInputDialog(options: {
        title: string;
        value: string;
        label?: string;
        width?: string;
        positionId?: string;
        maxLength?: number;
        type?: "text" | "number" | "password" | "date";
        multiline?: boolean;
        resize?: "none" | "vertical";
        min?: string;
        max?: string;
        step?: string;
        placeholder?: string;
        description?: string;
        prefixContent?: string;
        extraContent?: string;
        confirmText?: string;
        actions?: {
            text: string;
            position?: "beforeCancel" | "beforeConfirm" | "afterConfirm";
            danger?: boolean;
            onClick: (value: string, dialog: Dialog) => void;
        }[];
        bindInput?: boolean;
        destroyCallback?: (options?: IObject) => void;
        mobileSheet: boolean | MobileSheetOptions;
        awaitConfirm?: boolean;
        onConfirm: (value: string, dialog: Dialog) => boolean | void | Promise<boolean | void>;
    }): Dialog;

    export interface Setting {
        /** 宿主运行期暴露的当前设置对话框实例（独立窗口模式下在挂载前为 undefined）。 */
        dialog?: Dialog;
    }
}
