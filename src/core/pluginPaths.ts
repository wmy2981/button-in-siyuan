/**
 * 插件在工作空间里的私有目录。
 *
 * 插件名必须与 `plugin.json` 的 `name` 一致：宿主的 `saveData` / `loadData` 用的就是这个目录
 * （`app/src/plugin/index.ts` 拼 `/data/storage/petal/<插件名>/`），而脚本文件与按钮数据也放在这里，
 * 两者必须落在同一棵树下。路径一律相对**工作空间根**，这是 `/api/file/*` 与 Agent 的 `file` 工具
 * 都认的形式。
 */
export const PLUGIN_NAME = "button-in-siyuan";

/** 插件私有目录（工作空间相对路径）。 */
export const PLUGIN_STORAGE_DIR = `data/storage/petal/${PLUGIN_NAME}`;

/** JavaScript 文件在插件目录下的子目录。 */
export const PLUGIN_SCRIPT_DIR = `${PLUGIN_STORAGE_DIR}/scripts/`;

/** 按钮脚本通过 `plugin.saveData` 写的数据文件在插件目录下的前缀（见 scriptStorage.ts）。 */
export const SCRIPT_DATA_PREFIX = "storage/";

/** 用户资源目录（工作空间相对路径）；旧版本把脚本放在这里。 */
export const ASSET_SCRIPT_DIR = "data/assets/";

/** 顶栏快捷操作的数据目录（工作空间相对路径）。 */
export const TOPBAR_DIR = `${PLUGIN_STORAGE_DIR}/topbar`;

/** 侧边栏分组按钮面板的数据目录（与 `topbar/` 隔离，随工作空间同步）。 */
export const SIDEBAR_DIR = `${PLUGIN_STORAGE_DIR}/sidebar`;

/** 侧边栏分组定义文件（工作空间相对路径）。 */
export const SIDEBAR_GROUPS_PATH = `${SIDEBAR_DIR}/groups.json`;

/** 侧边栏按钮目录：每个按钮块独立存为一个 JSON 文件（工作空间相对路径）。 */
export const SIDEBAR_BUTTONS_DIR = `${SIDEBAR_DIR}/buttons`;

/** 校验单层 `.json` 文件名，拒绝路径穿越、空字节与空主名（顶栏与侧边栏共用）。 */
export const isSafeJsonFileName = (name: string) =>
    name.length > 5
    && name.toLowerCase().endsWith(".json")
    && !name.includes("/")
    && !name.includes("\\")
    && !name.includes("\0")
    && name !== "."
    && name !== "..";

/** 所有允许存放按钮脚本的目录，路径统一以工作空间根为基准。 */
export const SCRIPT_DIRECTORIES = [ASSET_SCRIPT_DIR, PLUGIN_SCRIPT_DIR] as const;
