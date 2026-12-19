import {describe, expect, it} from "vitest";
import {
    compareSemver,
    findMissingPlugins,
    formatDuration,
    formatVersionRequirement,
    isScriptEnvironmentSupported,
    isTargetSupported,
    isVersionInRange,
    parseDurationMs,
    parseScriptMeta,
    SCRIPT_BACKENDS,
    SCRIPT_FRONTENDS,
    UNSUPPORTED_VALUE,
} from "../src/script/scriptMeta";

describe("parseScriptMeta", () => {
    it("returns no restrictions when the script has no declarations", () => {
        expect(parseScriptMeta("const value = 1;")).toEqual({frontends: [], backends: [], plugins: []});
    });

    it("reads the output mode from the leading comment block", () => {
        expect(parseScriptMeta("// @bis-output error\nconsole.log('x');").outputMode).toBe("error");
    });

    it("matches the declaration key and value case-insensitively", () => {
        const meta = parseScriptMeta("// @bis-OUTPUT ALWAYS\n// @bis-FRONTENDS Desktop\n// @bis-BACKENDS WINDOWS");
        expect(meta.outputMode).toBe("always");
        expect(meta.frontends).toEqual(["desktop"]);
        expect(meta.backends).toEqual(["windows"]);
    });

    it("ignores an unknown output mode and keeps following the plugin setting", () => {
        expect(parseScriptMeta("// @bis-output loud").outputMode).toBeUndefined();
    });

    it("splits target lists on spaces, commas and Chinese commas", () => {
        const meta = parseScriptMeta("// @bis-frontends desktop, mobile，browser-desktop\n// @bis-backends windows linux,darwin");
        expect(meta.frontends).toEqual(["desktop", "mobile", "browser-desktop"]);
        expect(meta.backends).toEqual(["windows", "linux", "darwin"]);
    });

    it("drops unknown targets and falls back to a list that matches nothing", () => {
        expect(parseScriptMeta("// @bis-frontends desktop, tablet").frontends).toEqual(["desktop"]);
        expect(parseScriptMeta("// @bis-frontends tablet, watch").frontends).toEqual([UNSUPPORTED_VALUE]);
    });

    it("treats an empty target value as no restriction", () => {
        expect(parseScriptMeta("// @bis-frontends ,\n// @bis-backends").frontends).toEqual([]);
        expect(parseScriptMeta("// @bis-frontends ,\n// @bis-backends").backends).toEqual([]);
    });

    it("parses SiYuan and plugin version bounds and fails closed on invalid semver", () => {
        const meta = parseScriptMeta([
            "// @bis-min-version v3.8.6",
            "// @bis-max-version 3.9.0-beta.2+build.1",
            "// @bis-min-plugin-version 0.5.0",
            "// @bis-max-plugin-version v1.0.0",
        ].join("\n"));
        expect(meta.minVersion).toBe("3.8.6");
        expect(meta.maxVersion).toBe("3.9.0-beta.2");
        expect(meta.minPluginVersion).toBe("0.5.0");
        expect(meta.maxPluginVersion).toBe("1.0.0");

        const invalid = parseScriptMeta([
            "// @bis-min-version 3.8",
            "// @bis-max-version latest",
            "// @bis-min-plugin-version bad",
            "// @bis-max-plugin-version 1.2.3.4",
        ].join("\n"));
        expect(invalid.minVersion).toBe(UNSUPPORTED_VALUE);
        expect(invalid.maxVersion).toBe(UNSUPPORTED_VALUE);
        expect(invalid.minPluginVersion).toBe(UNSUPPORTED_VALUE);
        expect(invalid.maxPluginVersion).toBe(UNSUPPORTED_VALUE);
    });

    it("parses @bis-readonly and falls back to deny on unknown values", () => {
        expect(parseScriptMeta("// @bis-readonly allow").readonly).toBe("allow");
        expect(parseScriptMeta("// @bis-readonly DENY").readonly).toBe("deny");
        expect(parseScriptMeta("// @bis-readonly nope").readonly).toBe("deny");
    });

    it("parses @bis-context and fails closed on unknown values", () => {
        expect(parseScriptMeta("// @bis-context any").context).toBe("any");
        expect(parseScriptMeta("// @bis-context DOC").context).toBe("doc");
        expect(parseScriptMeta("// @bis-context block").context).toBe("block");
        expect(parseScriptMeta("// @bis-context tab").context).toBe(UNSUPPORTED_VALUE);
    });

    it("parses and deduplicates @bis-plugins preserving first casing", () => {
        const meta = parseScriptMeta("// @bis-plugins Sy-Foo, sy-bar，sy-foo  another-plugin");
        expect(meta.plugins).toEqual(["Sy-Foo", "sy-bar", "another-plugin"]);
        expect(parseScriptMeta("// @bis-plugins , ").plugins).toEqual([]);
    });

    it("parses @bis-confirm and @bis-confirm-danger with optional messages and override order", () => {
        expect(parseScriptMeta("// @bis-confirm").confirm).toEqual({danger: false, message: ""});
        expect(parseScriptMeta("// @bis-confirm Run this now?").confirm).toEqual({danger: false, message: "Run this now?"});
        expect(parseScriptMeta("// @bis-confirm-danger").confirm).toEqual({danger: true, message: ""});
        expect(parseScriptMeta("// @bis-confirm safe\n// @bis-confirm-danger danger!").confirm)
            .toEqual({danger: true, message: "danger!"});
        expect(parseScriptMeta("// @bis-confirm-danger danger!\n// @bis-confirm safe").confirm)
            .toEqual({danger: false, message: "safe"});
    });

    it("parses @bis-lock with bare self default and ignores unknown values", () => {
        expect(parseScriptMeta("// @bis-lock").lock).toBe("self");
        expect(parseScriptMeta("// @bis-lock self").lock).toBe("self");
        expect(parseScriptMeta("// @bis-lock GLOBAL").lock).toBe("global");
        expect(parseScriptMeta("// @bis-lock none").lock).toBe("none");
        expect(parseScriptMeta("// @bis-lock invalid").lock).toBeUndefined();
    });

    it("parses @bis-cooldown and @bis-timeout durations and ignores invalid ones", () => {
        const meta = parseScriptMeta("// @bis-cooldown 1.5s\n// @bis-timeout 2m");
        expect(meta.cooldownMs).toBe(1500);
        expect(meta.timeoutMs).toBe(120_000);

        const ignored = parseScriptMeta("// @bis-cooldown 0s\n// @bis-timeout -5s");
        expect(ignored.cooldownMs).toBeUndefined();
        expect(ignored.timeoutMs).toBeUndefined();
    });

    it("stops at the first line of real code", () => {
        const meta = parseScriptMeta("const a = 1;\n// @bis-output never\n// @bis-frontends mobile\n// @bis-confirm hi");
        expect(meta.outputMode).toBeUndefined();
        expect(meta.frontends).toEqual([]);
        expect(meta.confirm).toBeUndefined();
    });

    it("keeps scanning through blank lines and unrelated comments", () => {
        const meta = parseScriptMeta("// a note\n\n// another note\n// @bis-output console\n\n// @bis-frontends mobile");
        expect(meta.outputMode).toBe("console");
        expect(meta.frontends).toEqual(["mobile"]);
    });

    it("handles CRLF files and a UTF-8 BOM", () => {
        const meta = parseScriptMeta("\uFEFF// @bis-output warn\r\n// @bis-frontends desktop\r\nconsole.log('x');");
        expect(meta.outputMode).toBe("warn");
        expect(meta.frontends).toEqual(["desktop"]);
    });

    it("lets a later declaration override an earlier one", () => {
        const meta = parseScriptMeta("// @bis-output error\n// @bis-output always\n// @bis-frontends mobile\n// @bis-frontends desktop");
        expect(meta.outputMode).toBe("always");
        expect(meta.frontends).toEqual(["desktop"]);
    });

    it("does not mistake a declaration inside a block comment for a declaration", () => {
        const meta = parseScriptMeta("/*\n// @bis-output never\n*/\nconst a = 1;");
        expect(meta.outputMode).toBeUndefined();
    });
});

describe("compareSemver & version bounds", () => {
    it("compares standard and prerelease versions according to SemVer 2.0.0", () => {
        expect(compareSemver("3.8.6", "3.8.6")).toBe(0);
        expect(compareSemver("v3.8.6+build.9", "3.8.6")).toBe(0);
        expect(compareSemver("3.8.6", "3.8.6-alpha.5")).toBe(1);
        expect(compareSemver("3.8.6-alpha.2", "3.8.6-alpha.10")).toBe(-1);
        expect(compareSemver("3.8.6-1", "3.8.6-alpha")).toBe(-1);
        expect(compareSemver("3.8.6-alpha", "3.8.6-alpha.1")).toBe(-1);
        expect(compareSemver("3.10.0", "3.9.9")).toBe(1);
        expect(compareSemver("bad", "3.8.6")).toBeUndefined();
    });

    it("checks inclusive bounds and fails closed on missing or invalid values", () => {
        expect(isVersionInRange(undefined, {})).toBe(true);
        expect(isVersionInRange("3.8.6", {min: "3.8.6", max: "3.9.0"})).toBe(true);
        expect(isVersionInRange("3.9.0", {min: "3.8.6", max: "3.9.0"})).toBe(true);
        expect(isVersionInRange("3.8.6-alpha.5", {min: "3.8.6"})).toBe(false);
        expect(isVersionInRange("3.9.1", {max: "3.9.0"})).toBe(false);
        expect(isVersionInRange(undefined, {min: "3.8.6"})).toBe(false);
        expect(isVersionInRange("3.8.6", {min: UNSUPPORTED_VALUE})).toBe(false);
    });

    it("formats version requirements cleanly", () => {
        expect(formatVersionRequirement({min: "3.8.6"})).toBe(">= 3.8.6");
        expect(formatVersionRequirement({max: "3.9.0"})).toBe("<= 3.9.0");
        expect(formatVersionRequirement({min: "3.8.6", max: "3.9.0"})).toBe(">= 3.8.6, <= 3.9.0");
        expect(formatVersionRequirement({min: UNSUPPORTED_VALUE})).toBeUndefined();
    });
});

describe("parseDurationMs & formatDuration", () => {
    it("parses ms, s, m and bare numbers", () => {
        expect(parseDurationMs("250")).toBe(250);
        expect(parseDurationMs("500ms")).toBe(500);
        expect(parseDurationMs("2s")).toBe(2000);
        expect(parseDurationMs("1.5s")).toBe(1500);
        expect(parseDurationMs("2m")).toBe(120_000);
        expect(parseDurationMs("0")).toBeUndefined();
        expect(parseDurationMs("3000000000ms")).toBeUndefined();
        expect(parseDurationMs("1h")).toBeUndefined();
    });

    it("formats durations cleanly", () => {
        expect(formatDuration(500)).toBe("500ms");
        expect(formatDuration(1500)).toBe("1500ms");
        expect(formatDuration(5000)).toBe("5s");
        expect(formatDuration(120_000)).toBe("2m");
    });
});

describe("findMissingPlugins", () => {
    it("matches enabled plugin names case-insensitively and preserves declared spelling", () => {
        const missing = findMissingPlugins(
            ["Sy-Alpha", "sy-beta", "Sy-Gamma"],
            [{name: "sy-alpha"}, {name: "other"}],
        );
        expect(missing).toEqual(["sy-beta", "Sy-Gamma"]);
    });
});

describe("isTargetSupported", () => {
    it("treats an empty list and `all` as unrestricted", () => {
        expect(isTargetSupported([], "mobile")).toBe(true);
        expect(isTargetSupported(["all"], "mobile")).toBe(true);
    });

    it("matches the current target exactly", () => {
        expect(isTargetSupported(["desktop", "mobile"], "mobile")).toBe(true);
        expect(isTargetSupported(["desktop"], "mobile")).toBe(false);
    });

    it("does not match an unsupported placeholder", () => {
        expect(isTargetSupported([UNSUPPORTED_VALUE], "desktop")).toBe(false);
    });
});

describe("isScriptEnvironmentSupported", () => {
    it("accepts the current environment when nothing is declared", () => {
        expect(isScriptEnvironmentSupported({frontends: [], backends: []}, "desktop", "windows")).toBe(true);
    });

    it("requires both the frontend and the backend to match", () => {
        const meta = {frontends: ["desktop"], backends: ["windows"]};
        expect(isScriptEnvironmentSupported(meta, "desktop", "windows")).toBe(true);
        expect(isScriptEnvironmentSupported(meta, "mobile", "windows")).toBe(false);
        expect(isScriptEnvironmentSupported(meta, "desktop", "linux")).toBe(false);
    });

    it("reads the current frontend and backend from the host when they are omitted", () => {
        expect(isScriptEnvironmentSupported({frontends: ["desktop"], backends: ["windows"]})).toBe(true);
    });
});

describe("target constants", () => {
    it("contains the values the SiYuan bazaar accepts", () => {
        expect(SCRIPT_FRONTENDS).toContain("all");
        expect(SCRIPT_FRONTENDS).toContain("desktop-window");
        expect(SCRIPT_FRONTENDS).toContain("browser-mobile");
        expect(SCRIPT_BACKENDS).toContain("darwin");
        expect(SCRIPT_BACKENDS).toContain("harmony");
    });
});
