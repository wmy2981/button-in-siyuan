import {createLogger} from "./logger";

const log = createLogger("pluginVersion");

/** 按插件名缓存已读到的版本号（单次加载周期内不变，卸载/重载时清理）。 */
const versionCache = new Map<string, string>();

/**
 * 读取安装目录下 `plugin.json` 里声明的插件版本，不把版本号硬编码在代码里。
 *
 * 插件装在 `data/plugins/<插件名>/`（内核 `loadCode` 拼的是 `DataDir/plugins/<petal.Name>`，
 * 见 kernel/model/plugin.go），清单就在包根；读不到时返回 undefined，且不缓存失败结果。
 */
export const readPluginVersion = async (pluginName: string, options?: {fresh?: boolean}): Promise<string | undefined> => {
    const name = pluginName.trim();
    if (!name) {
        return undefined;
    }
    if (!options?.fresh && versionCache.has(name)) {
        return versionCache.get(name);
    }
    try {
        const response = await fetch("/api/file/getFile", {
            method: "POST",
            body: JSON.stringify({path: `data/plugins/${name}/plugin.json`}),
        });
        // 出错时是 HTTP 202 + JSON 信封，成功时是裸字节（同 src/script/scriptFile.ts 里的说明）
        if (response.status === 202 || !response.ok) {
            log.warn("cannot read the plugin manifest", {pluginName: name, status: response.status});
            return undefined;
        }
        const manifest = JSON.parse(await response.text()) as {version?: unknown};
        const version = typeof manifest.version === "string" ? manifest.version.trim() : "";
        if (!version) {
            return undefined;
        }
        versionCache.set(name, version);
        return version;
    } catch (error) {
        log.warn("cannot read the plugin manifest", {pluginName: name, error});
        return undefined;
    }
};

/** 卸载/重载插件或测试隔离时清空插件版本缓存。 */
export const clearPluginVersionCache = () => {
    versionCache.clear();
};
