// "Opening this will replace the project you have open" — one warning for every
// way a file can open on top of an open project: File > Open inside an editor,
// double-clicking a file in Windows while the app is running, opening a package.
//
// The open editor registers itself (name + unsaved state) with useWorkspaceGuard;
// anything about to replace it awaits confirmReplaceWorkspace(). The dialog is
// rendered once by <ReplaceWorkspaceDialog /> in App.
import React, { useEffect, useRef, useState } from 'react';

interface Workspace {
    /** Project name shown in the warning; empty for a brand-new blank report. */
    name: () => string;
    isDirty: () => boolean;
}

interface Request {
    currentName: string;
    nextName: string;
    dirty: boolean;
    resolve: (ok: boolean) => void;
}

const ONLY_WHEN_UNSAVED_KEY = 'xtec_replace_warning_only_unsaved';

let current: Workspace | null = null;
let showDialog: ((r: Request) => void) | null = null;

const onlyWhenUnsaved = () => { try { return localStorage.getItem(ONLY_WHEN_UNSAVED_KEY) === '1'; } catch { return false; } };

/** Register the open editor as the current workspace while it is mounted. */
export const useWorkspaceGuard = (name: string, isDirty: boolean) => {
    const ref = useRef({ name, isDirty });
    ref.current = { name, isDirty };
    useEffect(() => {
        const ws: Workspace = { name: () => ref.current.name, isDirty: () => ref.current.isDirty };
        current = ws;
        return () => { if (current === ws) current = null; };
    }, []);
};

/**
 * Ask before replacing the open project. Resolves true to go ahead.
 * No prompt when nothing is open, or the open report is blank and unchanged.
 */
export const confirmReplaceWorkspace = (nextName = 'the selected file'): Promise<boolean> => {
    const ws = current;
    if (!ws) return Promise.resolve(true);
    const dirty = ws.isDirty();
    const currentName = ws.name().trim();
    if (!dirty && (!currentName || onlyWhenUnsaved())) return Promise.resolve(true);
    if (!showDialog) {
        return Promise.resolve(window.confirm(`Opening ${nextName} will replace ${currentName || 'the open report'}${dirty ? ' — unsaved changes will be lost' : ''}. Continue?`));
    }
    return new Promise(resolve => showDialog!({ currentName, nextName, dirty, resolve }));
};

export const fileNameOf = (path?: string | null) => (path ? path.split(/[\\/]/).pop() || path : 'the selected file');

export const ReplaceWorkspaceDialog: React.FC = () => {
    const [req, setReq] = useState<Request | null>(null);
    const [quiet, setQuiet] = useState(onlyWhenUnsaved);
    useEffect(() => {
        showDialog = r => { setQuiet(onlyWhenUnsaved()); setReq(r); };
        return () => { showDialog = null; };
    }, []);
    useEffect(() => {
        if (!req) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') finish(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });
    if (!req) return null;

    const finish = (ok: boolean) => {
        if (ok) { try { localStorage.setItem(ONLY_WHEN_UNSAVED_KEY, quiet ? '1' : '0'); } catch { /* ignore */ } }
        req.resolve(ok);
        setReq(null);
    };

    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true" aria-labelledby="replace-ws-title">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-md w-full mx-4">
                <h3 id="replace-ws-title" className="text-lg font-bold text-gray-800 dark:text-white mb-2">
                    {req.dirty ? 'Replace project with unsaved changes?' : 'Replace the open project?'}
                </h3>
                <p className="text-sm text-gray-600 dark:text-gray-300 mb-1">
                    Opening <b className="break-all">{req.nextName}</b> will replace <b>{req.currentName || 'the open report'}</b> in this window.
                </p>
                {req.dirty
                    ? <p className="text-sm text-red-600 dark:text-red-400 mb-4">Your unsaved changes will be lost. Cancel and save first to keep them.</p>
                    : <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">It's saved, so you can reopen it later from Recent Projects.</p>}
                {!req.dirty && (
                    <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 mb-4 cursor-pointer select-none">
                        <input type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} className="accent-[#007D8C]" />
                        Only warn me when there are unsaved changes
                    </label>
                )}
                <div className="flex justify-end gap-2">
                    <button autoFocus onClick={() => finish(false)}
                        className="px-4 py-2 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white text-sm font-semibold rounded-lg">
                        Cancel
                    </button>
                    <button onClick={() => finish(true)}
                        className={`px-4 py-2 text-white text-sm font-semibold rounded-lg ${req.dirty ? 'bg-red-600 hover:bg-red-700' : 'bg-[#007D8C] hover:bg-[#006b7a]'}`}>
                        {req.dirty ? 'Discard changes & open' : 'Open'}
                    </button>
                </div>
            </div>
        </div>
    );
};
