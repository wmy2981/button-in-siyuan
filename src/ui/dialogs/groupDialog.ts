import {showMessage} from "siyuan";
import type {IContext} from "../../core/context";
import {createLogger} from "../../core/logger";
import {useBottomSheet} from "../bottomSheet";
import {createDialog} from "../dialog";
import {guardUnsavedChanges} from "../discardChanges";
import type {IActiveDoc, IDocTargetInfo, TSidebarScope, TSidebarScopeType} from "../managers/sidebarStore";

const log = createLogger("groupDialog");

export interface IGroupDialogOptions {
    /** 传入时为编辑模式，缺省为新建模式。 */
    group?: {
        id: string;
        name: string;
        scope: TSidebarScope;
    };
    activeDoc?: IActiveDoc;
    /** 已知文档 ID -> 文档标题映射；`null` 表示该文档已不存在。 */
    docInfoMap: ReadonlyMap<string, IDocTargetInfo | null>;
    onSave: (name: string, scope: TSidebarScope) => Promise<boolean>;
    onClosed?: () => void;
}

const isDocScope = (type: TSidebarScopeType) => type === "document" || type === "documentTree";

const listNotebooks = () => (window.siyuan?.notebooks || []).map((item) => ({
    id: item.id,
    name: item.name || item.id,
    closed: Boolean(item.closed),
}));

const scopeSnapshot = (name: string, scope: TSidebarScope) => JSON.stringify({name: name.trim(), scope});

/**
 * 新建 / 编辑侧边栏分组对话框。
 *
 * 绑定规则与需求文档 3.2.B 保持一致：
 * - 新建或主动切换为文档域时绑定当前活跃文档；未打开文档时禁用两个文档域并提示。
 * - 编辑已有分组时默认保留原有的作用域类型与绑定目标（即使当前在别的文档或未打开文档）；
 *   文档域下提供「重新绑定为当前文档」按钮，未打开文档或已绑定当前文档时禁用。
 */
export const openGroupDialog = (context: IContext, options: IGroupDialogOptions) => {
    const {i18n} = context;
    const isEdit = Boolean(options.group);
    const initialName = options.group?.name || "";
    const initialScope: TSidebarScope = options.group ? {...options.group.scope} : {type: "global"};
    const activeDoc = options.activeDoc;
    const notebooks = listNotebooks();

    let scopeType: TSidebarScopeType = initialScope.type;
    let boundNotebookId = initialScope.type === "notebook" ? initialScope.notebookId : "";
    let boundDocumentId = initialScope.type === "document" || initialScope.type === "documentTree"
        ? initialScope.documentId
        : "";
    const originalNotebookId = initialScope.type === "notebook" ? initialScope.notebookId : "";

    let disposeSheet: (() => void) | undefined;
    const dialog = createDialog({
        title: isEdit ? i18n.sidebarEditGroup : i18n.sidebarNewGroup,
        width: context.isMobile ? "92vw" : "480px",
        destroyCallback: () => {
            disposeSheet?.();
            options.onClosed?.();
        },
        content: `<div class="b3-dialog__content" data-bis="group-body">
    <div class="ft__on-surface">${i18n.sidebarGroupName}</div>
    <div class="fn__hr--small"></div>
    <input class="b3-text-field fn__block" data-bis="group-name" spellcheck="false" placeholder="${i18n.sidebarGroupNamePlaceholder}">
    <div class="fn__hr"></div>
    <div class="ft__on-surface">${i18n.sidebarGroupScope}</div>
    <div class="fn__hr--small"></div>
    <select class="b3-select fn__block" data-bis="scope-type">
        <option value="global">${i18n.sidebarScopeGlobal}</option>
        <option value="notebook">${i18n.sidebarScopeNotebook}</option>
        <option value="document">${i18n.sidebarScopeDocument}</option>
        <option value="documentTree">${i18n.sidebarScopeDocumentTree}</option>
    </select>
    <div class="fn__hr--small"></div>
    <div class="ft__on-surface ft__smaller fn__none" data-bis="scope-no-doc-tip">${i18n.sidebarScopeNoDocHint}</div>
    <div class="fn__none" data-bis="notebook-field">
        <div class="fn__hr"></div>
        <div class="ft__on-surface">${i18n.sidebarScopeNotebookTarget}</div>
        <div class="fn__hr--small"></div>
        <select class="b3-select fn__block" data-bis="notebook-select"></select>
    </div>
    <div class="fn__none" data-bis="document-field">
        <div class="fn__hr"></div>
        <div class="ft__on-surface">${i18n.sidebarScopeDocumentTarget}</div>
        <div class="fn__hr--small"></div>
        <div class="bis-group-doc-row">
            <div class="ft__breakword fn__flex-1" data-bis="document-target"></div>
            <button type="button" class="b3-button b3-button--outline" data-bis="rebind-doc">${i18n.sidebarRebindCurrentDoc}</button>
        </div>
    </div>
</div>
<div class="b3-dialog__action">
    <button class="b3-button b3-button--cancel" data-bis="cancel">${i18n.cancel}</button>
    <div class="fn__space"></div>
    <button class="b3-button b3-button--text" data-bis="save">${i18n.save}</button>
</div>`,
    });
    dialog.element.classList.add("bis-editor-dialog");
    if (context.isMobile) {
        disposeSheet = useBottomSheet(dialog);
    }

    const field = <T extends HTMLElement>(type: string) => {
        const element = dialog.element.querySelector<T>(`[data-bis="${type}"]`);
        if (!element) {
            throw new Error(`button-in-siyuan: group dialog field [${type}] is missing`);
        }
        return element;
    };

    const nameElement = field<HTMLInputElement>("group-name");
    const scopeSelect = field<HTMLSelectElement>("scope-type");
    const noDocTip = field<HTMLElement>("scope-no-doc-tip");
    const notebookField = field<HTMLElement>("notebook-field");
    const notebookSelect = field<HTMLSelectElement>("notebook-select");
    const documentField = field<HTMLElement>("document-field");
    const documentTarget = field<HTMLElement>("document-target");
    const rebindButton = field<HTMLButtonElement>("rebind-doc");

    const populateNotebooks = () => {
        notebookSelect.replaceChildren();
        const notebookIds = new Set(notebooks.map((item) => item.id));
        if (boundNotebookId && !notebookIds.has(boundNotebookId)) {
            // 编辑已有分组且原笔记本已被删除时保留原绑定，避免打开后静默跳到别的笔记本
            const missingOption = document.createElement("option");
            missingOption.value = boundNotebookId;
            missingOption.textContent = `${boundNotebookId} (${i18n.sidebarScopeTargetMissing})`;
            notebookSelect.append(missingOption);
        }
        notebooks.forEach((notebook) => {
            const option = document.createElement("option");
            option.value = notebook.id;
            option.textContent = notebook.name;
            notebookSelect.append(option);
        });
        if (boundNotebookId) {
            notebookSelect.value = boundNotebookId;
        }
    };

    const resolveDocLabel = (docId: string) => {
        if (!docId) {
            return i18n.sidebarScopeTargetMissing;
        }
        if (activeDoc && activeDoc.rootID === docId) {
            const title = activeDoc.title || docId;
            return `${title} (${i18n.sidebarScopeCurrentTag})`;
        }
        const info = options.docInfoMap.get(docId);
        if (info === null) {
            return `${docId} (${i18n.sidebarScopeTargetMissing})`;
        }
        return info?.name || docId;
    };

    const updateScopeControls = () => {
        const docOption = scopeSelect.querySelector<HTMLOptionElement>('option[value="document"]');
        const treeOption = scopeSelect.querySelector<HTMLOptionElement>('option[value="documentTree"]');
        // 没有打开文档且此前也没有绑定文档 ID 时，禁用两个文档域并提示
        const canSelectDocScope = Boolean(activeDoc) || Boolean(boundDocumentId) || isDocScope(initialScope.type);
        if (docOption) {
            docOption.disabled = !canSelectDocScope;
        }
        if (treeOption) {
            treeOption.disabled = !canSelectDocScope;
        }
        noDocTip.classList.toggle("fn__none", canSelectDocScope);

        const isNotebook = scopeType === "notebook";
        const isDoc = isDocScope(scopeType);
        notebookField.classList.toggle("fn__none", !isNotebook);
        documentField.classList.toggle("fn__none", !isDoc);

        if (isNotebook) {
            populateNotebooks();
        }
        if (isDoc) {
            documentTarget.textContent = resolveDocLabel(boundDocumentId);
            const isMissing = !boundDocumentId || (activeDoc?.rootID !== boundDocumentId && options.docInfoMap.get(boundDocumentId) === null);
            documentTarget.classList.toggle("ft__error", isMissing);
            documentTarget.classList.toggle("ft__on-surface", !isMissing);
            // 仅在编辑已有分组或已有绑定时提供「重新绑定为当前文档」，未打开文档或已绑定当前文档时禁用
            rebindButton.classList.toggle("fn__none", !isEdit);
            rebindButton.disabled = !activeDoc || boundDocumentId === activeDoc.rootID;
        }
    };

    const currentScope = (): TSidebarScope => {
        if (scopeType === "notebook") {
            return {type: "notebook", notebookId: boundNotebookId};
        }
        if (scopeType === "document") {
            return {type: "document", documentId: boundDocumentId};
        }
        if (scopeType === "documentTree") {
            return {type: "documentTree", documentId: boundDocumentId};
        }
        return {type: "global"};
    };

    nameElement.value = initialName;
    scopeSelect.value = scopeType;
    updateScopeControls();

    const openedWith = scopeSnapshot(initialName, initialScope);
    let saved = false;
    guardUnsavedChanges(
        context,
        dialog,
        {groupId: options.group?.id || "new"},
        () => !saved && scopeSnapshot(nameElement.value, currentScope()) !== openedWith,
        i18n.sidebarDiscardChangesTip,
    );

    scopeSelect.addEventListener("change", () => {
        scopeType = scopeSelect.value as TSidebarScopeType;
        if (scopeType === "notebook" && !boundNotebookId) {
            // 新建或从其他域切换为指定笔记本时，优先默认选中当前文档所在笔记本
            const preferred = activeDoc?.notebookId && notebooks.some((item) => item.id === activeDoc.notebookId)
                ? activeDoc.notebookId
                : notebooks[0]?.id || "";
            boundNotebookId = preferred;
        } else if (isDocScope(scopeType) && !boundDocumentId && activeDoc) {
            boundDocumentId = activeDoc.rootID;
        }
        updateScopeControls();
    });

    notebookSelect.addEventListener("change", () => {
        boundNotebookId = notebookSelect.value;
    });

    rebindButton.addEventListener("click", () => {
        if (!activeDoc || boundDocumentId === activeDoc.rootID) {
            return;
        }
        boundDocumentId = activeDoc.rootID;
        updateScopeControls();
        log.debug("rebound group scope to active document", {documentId: boundDocumentId});
    });

    field<HTMLButtonElement>("cancel").addEventListener("click", () => dialog.destroy());

    const saveButton = field<HTMLButtonElement>("save");
    saveButton.addEventListener("click", async () => {
        const name = nameElement.value.trim();
        if (!name) {
            showMessage(i18n.sidebarGroupNameRequired);
            nameElement.focus();
            return;
        }
        const scope = currentScope();
        if (scope.type === "notebook" && !scope.notebookId && scope.notebookId !== originalNotebookId) {
            showMessage(i18n.sidebarScopeNotebookRequired);
            return;
        }
        if ((scope.type === "document" || scope.type === "documentTree") && !scope.documentId && !isDocScope(initialScope.type)) {
            showMessage(i18n.sidebarScopeNoDocHint);
            return;
        }
        saveButton.disabled = true;
        try {
            const ok = await options.onSave(name, scope);
            if (!ok) {
                return;
            }
            saved = true;
            dialog.destroy();
        } finally {
            saveButton.disabled = false;
        }
    });
};
