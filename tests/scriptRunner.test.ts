import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {isDebugEnabled, setDebugEnabled} from "../src/core/logger";
import {clearPluginVersionCache} from "../src/core/pluginVersion";
import {formatValue, resetScriptRuntimeState, runScript, shouldShowOutput} from "../src/script/scriptRunner";
import type {IScriptEntry} from "../src/script/scriptOutput";
import {Dialog, fetchSyncPost, getActiveEditor, getAllEditor, showMessage} from "./mocks/siyuan";
import {jsonResponse, kernelErrorResponse, makeContext, makeI18n, makeSettings} from "./helpers";

const entry = (level: IScriptEntry["level"]): IScriptEntry => ({level, text: "x"});

/** 脚本的 console 会被原样转发到宿主控制台，测试里静音，免得刷满 CI 日志。 */
const consoleSpies = {
    log: vi.spyOn(console, "log").mockImplementation(() => undefined),
    info: vi.spyOn(console, "info").mockImplementation(() => undefined),
    debug: vi.spyOn(console, "debug").mockImplementation(() => undefined),
    warn: vi.spyOn(console, "warn").mockImplementation(() => undefined),
    error: vi.spyOn(console, "error").mockImplementation(() => undefined),
    table: vi.spyOn(console, "table").mockImplementation(() => undefined),
    dir: vi.spyOn(console, "dir").mockImplementation(() => undefined),
};

beforeEach(() => {
    Object.values(consoleSpies).forEach((spy) => spy.mockClear());
    resetScriptRuntimeState();
    clearPluginVersionCache();
});

afterEach(() => {
    vi.useRealTimers();
    setDebugEnabled(false);
    resetScriptRuntimeState();
    clearPluginVersionCache();
});

describe("shouldShowOutput", () => {
    const empty = {entries: [], hasResult: false, hasFailure: false};
    const withOutput = {entries: [entry("log")], hasResult: false, hasFailure: false};
    const withResult = {entries: [], hasResult: true, hasFailure: false};
    const withFailure = {entries: [], hasResult: false, hasFailure: true};

    it("always shows the dialog in always mode", () => {
        [empty, withOutput, withResult, withFailure].forEach((options) => {
            expect(shouldShowOutput("always", options)).toBe(true);
        });
    });

    it("never shows the dialog in never mode", () => {
        [empty, withOutput, withResult, withFailure].forEach((options) => {
            expect(shouldShowOutput("never", options)).toBe(false);
        });
    });

    it("shows the dialog for console output in console mode", () => {
        expect(shouldShowOutput("console", empty)).toBe(false);
        expect(shouldShowOutput("console", withOutput)).toBe(true);
        expect(shouldShowOutput("console", withResult)).toBe(false);
    });

    it("treats warnings and errors as a reason in warn mode", () => {
        expect(shouldShowOutput("warn", empty)).toBe(false);
        expect(shouldShowOutput("warn", withFailure)).toBe(true);
        expect(shouldShowOutput("warn", {entries: [entry("warn")], hasResult: false, hasFailure: false})).toBe(true);
        expect(shouldShowOutput("warn", {entries: [entry("error")], hasResult: false, hasFailure: false})).toBe(true);
        expect(shouldShowOutput("warn", {entries: [entry("log")], hasResult: true, hasFailure: false})).toBe(false);
    });

    it("only treats errors as a reason in error mode", () => {
        expect(shouldShowOutput("error", empty)).toBe(false);
        expect(shouldShowOutput("error", withFailure)).toBe(true);
        expect(shouldShowOutput("error", {entries: [entry("warn")], hasResult: false, hasFailure: false})).toBe(false);
        expect(shouldShowOutput("error", {entries: [entry("error")], hasResult: false, hasFailure: false})).toBe(true);
    });

    it("uses the default output mode for an unknown mode", () => {
        expect(shouldShowOutput("output", empty)).toBe(false);
        expect(shouldShowOutput("output", withOutput)).toBe(true);
        expect(shouldShowOutput("output", withResult)).toBe(true);
        expect(shouldShowOutput("output", withFailure)).toBe(true);
        expect(shouldShowOutput("something" as never, withOutput)).toBe(true);
    });
});

describe("formatValue", () => {
    it("returns strings unchanged", () => {
        expect(formatValue("text")).toBe("text");
        expect(formatValue("")).toBe("");
    });

    it("uses the stack for errors", () => {
        const error = new Error("boom");
        expect(formatValue(error)).toBe(error.stack);
    });

    it("falls back to name and message for an error without a stack", () => {
        const error = new Error("boom");
        Object.defineProperty(error, "stack", {value: ""});
        expect(formatValue(error)).toBe("Error: boom");
    });

    it("prints undefined explicitly", () => {
        expect(formatValue(undefined)).toBe("undefined");
    });

    it("serializes objects and arrays", () => {
        expect(formatValue({a: 1})).toBe("{\"a\":1}");
        expect(formatValue([1, 2])).toBe("[1,2]");
        expect(formatValue(0)).toBe("0");
        expect(formatValue(false)).toBe("false");
        expect(formatValue(null)).toBe("null");
    });

    it("falls back to String for a value JSON cannot serialize", () => {
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        expect(formatValue(circular)).toBe("[object Object]");
    });
});

describe("runScript", () => {
    const run = (
        code: string,
        overrides: Parameters<typeof makeContext>[0] = {},
        extra: {blockID?: string; blockElement?: HTMLElement; runKey?: string} = {},
    ) => runScript(makeContext(overrides), {
        blockID: "blockID" in extra ? (extra.blockID as string) : "20240101000000-abcdefg",
        blockElement: extra.blockElement,
        runKey: extra.runKey,
        code,
    });

    it("captures console output and the return value", async () => {
        await run("console.log('hello'); console.warn('careful'); return 42;");
        const dialog = Dialog.instances.at(-1);
        expect(dialog).toBeDefined();
        const text = dialog?.element.textContent || "";
        expect(text).toContain("log:");
        expect(text).toContain("hello");
        expect(text).toContain("warn:");
        expect(text).toContain("careful");
        expect(text).toContain("returnValue: 42");
    });

    it("supports await and async code", async () => {
        await run("const value = await Promise.resolve(7); return value * 2;");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: 14");
    });

    it("injects the script API and the block context", async () => {
        await run("showMessage('from script'); return blockID;");
        expect(showMessage).toHaveBeenCalledWith("from script");
        expect(Dialog.instances.at(-1)?.element.textContent)
            .toContain("returnValue: 20240101000000-abcdefg");
    });

    it("reports a thrown error", async () => {
        await run("throw new Error('boom');");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("errorValue: Error: boom");
    });

    it("keeps silent when the script has no output at all", async () => {
        await run("const a = 1;");
        expect(Dialog.instances).toHaveLength(0);
    });

    it("honours the never mode", async () => {
        await run("console.log('hidden'); return 1;", {getSettings: () => makeSettings({outputMode: "never"})});
        expect(Dialog.instances).toHaveLength(0);
    });

    it("honours the always mode even without output", async () => {
        await run("", {getSettings: () => makeSettings({outputMode: "always"})});
        expect(Dialog.instances).toHaveLength(1);
        expect(Dialog.instances[0].element.textContent).toContain("noOutput");
    });

    it("honours the console mode", async () => {
        await run("return 1;", {getSettings: () => makeSettings({outputMode: "console"})});
        expect(Dialog.instances).toHaveLength(0);
        await run("console.log('x');", {getSettings: () => makeSettings({outputMode: "console"})});
        expect(Dialog.instances).toHaveLength(1);
    });

    it("lets the @bis-output declaration override the setting", async () => {
        await run("// @bis-output never\nconsole.log('hidden');");
        expect(Dialog.instances).toHaveLength(0);
    });

    it("does not execute a script declared for another environment", async () => {
        await run("// @bis-frontends mobile\nconsole.log('hidden');");
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("scriptUnavailable", 7000, "error");
    });

    it("enforces @bis-min-version and @bis-max-version against SiYuan kernel version", async () => {
        (window as any).siyuan.config.system.kernelVersion = "3.8.6";
        await run("// @bis-min-version 3.8.6\n// @bis-max-version 3.9.0\nreturn 'ok';");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: ok");

        Dialog.instances.length = 0;
        await run(
            "// @bis-min-version 3.9.0\nreturn 'blocked';",
            {i18n: makeI18n({scriptVersionUnsupported: "need {{requirement}}"})},
        );
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("need >= 3.9.0", 7000, "error");

        await run(
            "// @bis-max-version 3.8.5\nreturn 'blocked';",
            {i18n: makeI18n({scriptVersionUnsupported: "need {{requirement}}"})},
        );
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("need <= 3.8.5", 7000, "error");

        // 非法版本声明 fail-closed
        await run("// @bis-min-version not-semver\nreturn 'blocked';");
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("scriptUnavailable", 7000, "error");
    });

    it("falls back to /api/system/version when kernelVersion is absent", async () => {
        (window as any).siyuan.config.system.kernelVersion = "";
        fetchSyncPost.mockResolvedValueOnce({code: 0, data: "3.9.2"});
        await run("// @bis-min-version 3.9.0\nreturn 'ok';");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: ok");
    });

    it("enforces @bis-min-plugin-version and @bis-max-plugin-version against plugin.json", async () => {
        vi.mocked(fetch).mockResolvedValue(jsonResponse({version: "0.5.0"}));
        await run("// @bis-min-plugin-version 0.5.0\n// @bis-max-plugin-version 0.6.0\nreturn 'ok';");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: ok");

        Dialog.instances.length = 0;
        await run(
            "// @bis-min-plugin-version 0.6.0\nreturn 'blocked';",
            {i18n: makeI18n({scriptPluginVersionUnsupported: "plugin {{requirement}}"})},
        );
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("plugin >= 0.6.0", 7000, "error");

        // 读不到清单时 fail-closed
        clearPluginVersionCache();
        vi.mocked(fetch).mockResolvedValueOnce(kernelErrorResponse("missing"));
        await run(
            "// @bis-max-plugin-version 1.0.0\nreturn 'blocked';",
            {i18n: makeI18n({scriptPluginVersionUnsupported: "plugin {{requirement}}"})},
        );
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("plugin <= 1.0.0", 7000, "error");
    });

    it("enforces @bis-context for block, doc and invalid values", async () => {
        await run("// @bis-context block\nreturn 'no';", {}, {blockID: ""});
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("scriptBlockRequired", 7000, "error");

        await run("// @bis-context block\nreturn 'yes';", {}, {blockID: "b1"});
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: yes");

        Dialog.instances.length = 0;
        getActiveEditor.mockReturnValue(undefined);
        await run("// @bis-context doc\nreturn 'no';", {}, {blockID: ""});
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("scriptDocRequired", 7000, "error");

        getActiveEditor.mockReturnValue({protyle: {block: {rootID: "doc-1"}}});
        await run("// @bis-context doc\nreturn 'doc-ok';", {}, {blockID: ""});
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: doc-ok");

        Dialog.instances.length = 0;
        await run("// @bis-context unknown\nreturn 'no';");
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("scriptUnavailable", 7000, "error");
    });

    it("enforces @bis-readonly deny across global readonly, editor readonly and locked documents", async () => {
        // 全局只读
        (window as any).siyuan.config.readonly = true;
        await run("// @bis-readonly deny\nreturn 'no';");
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("scriptReadonlyBlocked", 7000, "error");
        (window as any).siyuan.config.readonly = false;

        // 编辑器全局只读
        (window as any).siyuan.config.editor.readOnly = true;
        await run("// @bis-readonly deny\nreturn 'no';");
        expect(Dialog.instances).toHaveLength(0);
        (window as any).siyuan.config.editor.readOnly = false;

        // 锁定文档（data-readonly="true"）
        const wysiwyg = document.createElement("div");
        wysiwyg.className = "protyle-wysiwyg";
        wysiwyg.setAttribute("data-readonly", "true");
        const blockElement = document.createElement("div");
        wysiwyg.append(blockElement);
        document.body.append(wysiwyg);
        await run("// @bis-readonly deny\nreturn 'no';", {}, {blockElement});
        expect(Dialog.instances).toHaveLength(0);

        // 顶栏/无块元素但声明 @bis-context doc 时，检查活跃编辑器是否锁定
        getActiveEditor.mockReturnValue({protyle: {block: {rootID: "doc-1"}, disabled: true}});
        await run("// @bis-context doc\n// @bis-readonly deny\nreturn 'no';", {}, {blockID: ""});
        expect(Dialog.instances).toHaveLength(0);

        // 解锁后放行
        wysiwyg.setAttribute("data-readonly", "false");
        await run("// @bis-readonly deny\nreturn 'editable';", {}, {blockElement});
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: editable");

        // 按钮所在编辑器实例本身 disabled 时也拦截
        Dialog.instances.length = 0;
        getAllEditor.mockReturnValue([{protyle: {element: wysiwyg, disabled: true}}]);
        await run("// @bis-readonly deny\nreturn 'no';", {}, {blockElement});
        expect(Dialog.instances).toHaveLength(0);
    });

    it("enforces @bis-plugins against app.plugins", async () => {
        await run(
            "// @bis-plugins Alpha, Beta\nreturn 'ok';",
            {
                app: {plugins: [{name: "alpha"}]} as any,
                i18n: makeI18n({scriptMissingPlugins: "missing {{plugins}}"}),
            },
        );
        expect(Dialog.instances).toHaveLength(0);
        expect(showMessage).toHaveBeenCalledWith("missing Beta", 7000, "error");

        await run(
            "// @bis-plugins Alpha, Beta\nreturn 'all-present';",
            {app: {plugins: [{name: "alpha"}, {name: "BETA"}]} as any},
        );
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: all-present");
    });

    it("prompts before running for @bis-confirm and @bis-confirm-danger and respects cancel", async () => {
        // 危险确认框 + 取消
        const cancelled = run("// @bis-confirm-danger <b>Delete</b>?\n// @bis-cooldown 10s\nreturn 'ran';");
        const confirmDialog = Dialog.instances.at(-1);
        expect(confirmDialog?.element.querySelector('[data-bis="tip"]')?.textContent).toBe("<b>Delete</b>?");
        expect(confirmDialog?.element.querySelector('[data-bis="tip"]')?.children).toHaveLength(0);
        expect(confirmDialog?.element.querySelector('[data-bis="confirm"]')?.classList.contains("b3-button--remove"))
            .toBe(true);
        confirmDialog?.element.querySelector<HTMLElement>('[data-bis="keep"]')?.click();
        await cancelled;
        expect(Dialog.instances).toHaveLength(1);

        // 取消后不触发冷却，再次点击仍弹确认并确认执行
        Dialog.instances.length = 0;
        const accepted = run("// @bis-confirm\n// @bis-cooldown 10s\nreturn 'ran';");
        const nextDialog = Dialog.instances.at(-1);
        expect(nextDialog?.element.querySelector('[data-bis="tip"]')?.textContent).toBe("scriptConfirmTip");
        expect(nextDialog?.element.querySelector('[data-bis="confirm"]')?.classList.contains("b3-button--text"))
            .toBe(true);
        nextDialog?.element.querySelector<HTMLElement>('[data-bis="confirm"]')?.click();
        await accepted;
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: ran");
    });

    it("prevents overlapping runs with @bis-lock self and global", async () => {
        let releaseFirst!: () => void;
        (window as any).__bisTestGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });

        const first = run("// @bis-lock self\nawait window.__bisTestGate;\nreturn 'first';", {}, {blockID: "b1"});
        // 同一按钮重入被拦截
        await run("// @bis-lock self\nreturn 'second';", {}, {blockID: "b1"});
        expect(showMessage).toHaveBeenCalledWith("scriptAlreadyRunning");

        // 另一个按钮不受 self 锁影响
        await run("// @bis-lock self\nreturn 'other';", {}, {blockID: "b2"});
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: other");

        releaseFirst();
        await first;
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: first");

        // global 锁跨按钮互斥
        let releaseGlobal!: () => void;
        (window as any).__bisTestGate = new Promise<void>((resolve) => {
            releaseGlobal = resolve;
        });
        const globalFirst = run("// @bis-lock global\nawait window.__bisTestGate;\nreturn 'g1';", {}, {blockID: "g1"});
        showMessage.mockClear();
        await run("// @bis-lock global\nreturn 'g2';", {}, {blockID: "g2"});
        expect(showMessage).toHaveBeenCalledWith("scriptAlreadyRunning");
        releaseGlobal();
        await globalFirst;
        delete (window as any).__bisTestGate;
    });

    it("enforces @bis-cooldown per runKey", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-19T00:00:00Z"));

        const i18n = makeI18n({scriptCooldownActive: "wait {{seconds}}s"});
        await run("// @bis-cooldown 3s\nreturn 'first';", {i18n}, {blockID: "c1"});
        expect(Dialog.instances).toHaveLength(1);

        // 1 秒后再次点击被冷却拦截
        vi.advanceTimersByTime(1000);
        await run("// @bis-cooldown 3s\nreturn 'second';", {i18n}, {blockID: "c1"});
        expect(Dialog.instances).toHaveLength(1);
        expect(showMessage).toHaveBeenCalledWith("wait 2s");

        // 另一个 runKey 不受影响
        await run("// @bis-cooldown 3s\nreturn 'other';", {i18n}, {blockID: "", runKey: "topbar:other.json"});
        expect(Dialog.instances).toHaveLength(2);

        // 冷却结束后恢复可执行
        vi.advanceTimersByTime(2500);
        await run("// @bis-cooldown 3s\nreturn 'third';", {i18n}, {blockID: "c1"});
        expect(Dialog.instances).toHaveLength(3);
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: third");
    });

    it("times out async scripts with @bis-timeout, restores console and releases lock", async () => {
        vi.useFakeTimers();
        let rejectLater!: (error: Error) => void;
        (window as any).__bisPending = new Promise<void>((_, reject) => {
            rejectLater = reject;
        });

        const running = run(
            "// @bis-timeout 500ms\n// @bis-lock self\nawait window.__bisPending;\nreturn 'late';",
            {i18n: makeI18n({scriptTimedOut: "timed out after {{timeout}}"})},
            {blockID: "t1"},
        );
        await vi.advanceTimersByTimeAsync(500);
        await running;

        expect(Dialog.instances.at(-1)?.element.textContent).toContain("errorValue: Error: timed out after 500ms");

        // 晚到的 rejection 已被静默吸收，且 console 已恢复、锁已释放
        rejectLater(new Error("late failure"));
        await Promise.resolve();
        console.log("after timeout");
        expect(consoleSpies.log).toHaveBeenCalledWith("after timeout");

        // 锁已释放，可以立即再跑一次
        await run("// @bis-lock self\nreturn 'recovered';", {}, {blockID: "t1"});
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: recovered");
        delete (window as any).__bisPending;
    });

    it("drops console.debug while debug mode is off", async () => {
        await run("console.debug('quiet'); console.log('loud');");
        const text = Dialog.instances.at(-1)?.element.textContent || "";
        expect(text).toContain("loud");
        expect(text).not.toContain("quiet");
    });

    it("captures console.debug when debug mode is on", async () => {
        setDebugEnabled(true);
        await run("console.debug('quiet');");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("quiet");
    });

    it("restores the console after the run, even when the script throws", async () => {
        await run("throw new Error('boom');");
        console.log("after the run");
        expect(consoleSpies.log).toHaveBeenCalledWith("after the run");
        expect(isDebugEnabled()).toBe(false);
    });

    it("captures the remaining console methods", async () => {
        await run("console.info('i'); console.table([1]); console.dir({a: 1}); console.error('e');");
        const text = Dialog.instances.at(-1)?.element.textContent || "";
        ["info:", "i", "table:", "dir:", "error:", "e"].forEach((part) => expect(text).toContain(part));
    });

    it("formats a returned object as JSON", async () => {
        await run("return {a: 1};");
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returnValue: {\"a\":1}");
    });

    it("uses the localized return and error labels", async () => {
        await run("return 'x';", {i18n: makeI18n({returnValue: "returned"})});
        expect(Dialog.instances.at(-1)?.element.textContent).toContain("returned: x");
    });
});
