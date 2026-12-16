// Which file on disk / the server each project belongs to, so Save writes back
// to it instead of asking for a new location every time.
// Stored per Recent Projects entry (its timestamp) in localStorage.
const KEY = 'xtec_file_paths';

export const rememberFilePath = (timestamp: number | string | null | undefined, path: string | null | undefined) => {
    if (!timestamp || !path) return;
    try {
        const map = JSON.parse(localStorage.getItem(KEY) ?? '{}');
        map[String(timestamp)] = path;
        localStorage.setItem(KEY, JSON.stringify(map));
    } catch { /* storage full or blocked: the next save just asks again */ }
};

type ProjectFileType = 'plog' | 'dfr' | 'spdfr' | 'clog' | 'iogc';

/** Show the Open dialog. Returns the file's text and, when available, its path. */
export const openProjectFile = async (fileType: ProjectFileType): Promise<{ data: string; path: string | null } | null> => {
    const api = window.electronAPI;
    if (!api) return null;
    if (api.loadProjectFile) return api.loadProjectFile(fileType);
    const data = await api.loadProject(fileType); // older preload (app not restarted): no path
    return data ? { data, path: null } : null;
};

/** A Recent Projects entry was replaced by a new one: keep its file link (unless the new one has its own). */
export const moveFilePath = (fromTimestamp: number | string, toTimestamp: number | string) => {
    if (String(fromTimestamp) === String(toTimestamp)) return;
    try {
        const map = JSON.parse(localStorage.getItem(KEY) ?? '{}');
        const path = map[String(fromTimestamp)];
        if (path && !map[String(toTimestamp)]) {
            map[String(toTimestamp)] = path;
            delete map[String(fromTimestamp)];
            localStorage.setItem(KEY, JSON.stringify(map));
        }
    } catch { /* ignore */ }
};
