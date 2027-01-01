import {beforeEach, describe, expect, it, vi} from "vitest";
import {clearPluginVersionCache, readPluginVersion} from "../src/core/pluginVersion";
import {jsonResponse, kernelErrorResponse} from "./helpers";

beforeEach(() => {
    clearPluginVersionCache();
});

describe("readPluginVersion", () => {
    it("reads the version from plugin.json and caches it per plugin name", async () => {
        vi.mocked(fetch).mockResolvedValue(jsonResponse({version: " 0.5.0 "}));
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBe("0.5.0");
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBe("0.5.0");
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch).toHaveBeenCalledWith("/api/file/getFile", {
            method: "POST",
            body: JSON.stringify({path: "data/plugins/button-in-siyuan/plugin.json"}),
        });
    });

    it("bypasses the cache when fresh is requested", async () => {
        vi.mocked(fetch)
            .mockResolvedValueOnce(jsonResponse({version: "0.5.0"}))
            .mockResolvedValueOnce(jsonResponse({version: "0.6.0"}));
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBe("0.5.0");
        await expect(readPluginVersion("button-in-siyuan", {fresh: true})).resolves.toBe("0.6.0");
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("does not cache failed or missing reads", async () => {
        vi.mocked(fetch)
            .mockResolvedValueOnce(kernelErrorResponse("not found"))
            .mockResolvedValueOnce(jsonResponse({version: "0.5.1"}));
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBeUndefined();
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBe("0.5.1");
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("returns undefined for blank names, network errors or non-string versions", async () => {
        await expect(readPluginVersion("  ")).resolves.toBeUndefined();
        vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBeUndefined();
        vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({version: 123}));
        await expect(readPluginVersion("button-in-siyuan")).resolves.toBeUndefined();
    });
});
