import {beforeEach, describe, expect, it, vi} from "vitest";
import {openGroupDialog} from "../src/ui/dialogs/groupDialog";
import {makeContext} from "./helpers";
import {Dialog, showMessage} from "./mocks/siyuan";

const field = <T extends HTMLElement>(dialog: Dialog, name: string) =>
    dialog.element.querySelector<T>(`[data-bis="${name}"]`)!;

beforeEach(() => {
    window.siyuan = {
        ...window.siyuan,
        notebooks: [
            {id: "box1", name: "Work", closed: false},
            {id: "box2", name: "Personal", closed: false},
        ],
    } as never;
});

describe("openGroupDialog", () => {
    it("disables document scopes when creating a group with no active document", () => {
        openGroupDialog(makeContext(), {
            activeDoc: undefined,
            docInfoMap: new Map(),
            onSave: vi.fn(async () => true),
        });
        const dialog = Dialog.instances.at(-1)!;
        const select = field<HTMLSelectElement>(dialog, "scope-type");
        expect(select.querySelector<HTMLOptionElement>('option[value="document"]')?.disabled).toBe(true);
        expect(select.querySelector<HTMLOptionElement>('option[value="documentTree"]')?.disabled).toBe(true);
        expect(field(dialog, "scope-no-doc-tip").classList.contains("fn__none")).toBe(false);
    });

    it("defaults notebook scope to active document's notebook and saves", async () => {
        const onSave = vi.fn(async () => true);
        openGroupDialog(makeContext(), {
            activeDoc: {rootID: "doc1", notebookId: "box2", path: "/doc1.sy", title: "Home"},
            docInfoMap: new Map(),
            onSave,
        });
        const dialog = Dialog.instances.at(-1)!;
        const nameInput = field<HTMLInputElement>(dialog, "group-name");
        const scopeSelect = field<HTMLSelectElement>(dialog, "scope-type");
        const saveBtn = field<HTMLButtonElement>(dialog, "save");

        saveBtn.click();
        expect(showMessage).toHaveBeenCalledWith("sidebarGroupNameRequired");
        expect(onSave).not.toHaveBeenCalled();

        nameInput.value = "My Personal";
        scopeSelect.value = "notebook";
        scopeSelect.dispatchEvent(new Event("change"));
        const notebookSelect = field<HTMLSelectElement>(dialog, "notebook-select");
        expect(notebookSelect.value).toBe("box2");

        saveBtn.click();
        await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("My Personal", {type: "notebook", notebookId: "box2"}));
        expect(dialog.destroyed).toBe(true);
    });

    it("preserves original document binding when editing in another context and supports rebinding", async () => {
        const onSave = vi.fn(async () => true);
        openGroupDialog(makeContext(), {
            group: {id: "g1", name: "Old", scope: {type: "document", documentId: "docA"}},
            activeDoc: {rootID: "docB", notebookId: "box1", path: "/docB.sy", title: "Doc B"},
            docInfoMap: new Map([["docA", {id: "docA", name: "Doc A"}]]),
            onSave,
        });
        const dialog = Dialog.instances.at(-1)!;
        expect(field(dialog, "document-target").textContent).toBe("Doc A");
        const rebindBtn = field<HTMLButtonElement>(dialog, "rebind-doc");
        expect(rebindBtn.disabled).toBe(false);

        // 先只改名称保存，确认不会误覆盖原绑定
        field<HTMLInputElement>(dialog, "group-name").value = "Renamed";
        field<HTMLButtonElement>(dialog, "save").click();
        await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("Renamed", {type: "document", documentId: "docA"}));

        // 再打开一次点击「重新绑定为当前文档」
        onSave.mockClear();
        openGroupDialog(makeContext(), {
            group: {id: "g1", name: "Renamed", scope: {type: "document", documentId: "docA"}},
            activeDoc: {rootID: "docB", notebookId: "box1", path: "/docB.sy", title: "Doc B"},
            docInfoMap: new Map([["docA", {id: "docA", name: "Doc A"}]]),
            onSave,
        });
        const dialog2 = Dialog.instances.at(-1)!;
        const rebind2 = field<HTMLButtonElement>(dialog2, "rebind-doc");
        rebind2.click();
        expect(rebind2.disabled).toBe(true);
        field<HTMLButtonElement>(dialog2, "save").click();
        await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("Renamed", {type: "document", documentId: "docB"}));
    });

    it("disables rebind button when no document is open and keeps missing notebook binding", async () => {
        openGroupDialog(makeContext(), {
            group: {id: "g1", name: "Bound", scope: {type: "documentTree", documentId: "gone"}},
            activeDoc: undefined,
            docInfoMap: new Map([["gone", null]]),
            onSave: vi.fn(async () => true),
        });
        const dialog = Dialog.instances.at(-1)!;
        expect(field<HTMLButtonElement>(dialog, "rebind-doc").disabled).toBe(true);
        expect(field(dialog, "document-target").classList.contains("ft__error")).toBe(true);
        dialog.destroy();

        const onSave = vi.fn(async () => true);
        openGroupDialog(makeContext(), {
            group: {id: "g2", name: "OldBox", scope: {type: "notebook", notebookId: "deleted-box"}},
            activeDoc: undefined,
            docInfoMap: new Map(),
            onSave,
        });
        const dialog2 = Dialog.instances.at(-1)!;
        expect(field<HTMLSelectElement>(dialog2, "notebook-select").value).toBe("deleted-box");
        field<HTMLInputElement>(dialog2, "group-name").value = "OldBoxRenamed";
        field<HTMLButtonElement>(dialog2, "save").click();
        await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith("OldBoxRenamed", {type: "notebook", notebookId: "deleted-box"}));
    });
});
