/**
 * pendingSaveTracker — remembers, across app restarts, which project files
 * had a save attempt that failed and never succeeded.
 *
 * This does NOT recover any unsaved edits (those only ever lived in memory
 * and are gone if the app was closed/crashed before a save succeeded) — it
 * only lets a report warn the user, next time that file is opened, that its
 * on-disk contents may be missing changes from before the app last closed.
 */
import { safeGet, safeSet } from './safeStorage';

const KEY = 'xtec_pending_saves';

type PendingMap = Record<string, number>; // filePath -> time first failed

function readMap(): PendingMap {
    return safeGet<PendingMap>(KEY, {});
}

export function markPendingSave(filePath: string | null | undefined): void {
    if (!filePath) return;
    const m = readMap();
    if (!(filePath in m)) {
        m[filePath] = Date.now();
        safeSet(KEY, JSON.stringify(m));
    }
}

export function clearPendingSave(filePath: string | null | undefined): void {
    if (!filePath) return;
    const m = readMap();
    if (filePath in m) {
        delete m[filePath];
        safeSet(KEY, JSON.stringify(m));
    }
}

/** Lists every file path currently marked as failing to save, oldest first. For the Data Management tab. */
export function getAllPendingSaves(): { filePath: string; since: number }[] {
    const m = readMap();
    return Object.entries(m)
        .map(([filePath, since]) => ({ filePath, since }))
        .sort((a, b) => a.since - b.since);
}

/**
 * Call once when a project with an existing file path is opened. If a prior
 * session left this file marked as failing to save, consumes the mark
 * (clearing it) and returns true so the caller can warn the user once.
 */
export function takeStalePendingWarning(filePath: string | null | undefined): boolean {
    if (!filePath) return false;
    const m = readMap();
    if (filePath in m) {
        delete m[filePath];
        safeSet(KEY, JSON.stringify(m));
        return true;
    }
    return false;
}
