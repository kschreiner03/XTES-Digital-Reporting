/**
 * Save status shared by every editor, shown Word-style:
 *  - <SaveStatusBar/>: a slim bar along the bottom while a report is open
 *    (file and folder on the left; progress / "Saved to server · 2:14 PM" on the right);
 *  - <SaveAlert/>: a card in the bottom-right corner, only when something needs
 *    attention (a save failed), with Retry now.
 * Editors report through useProjectSave; App renders both components once.
 */
import React, { useEffect, useState, useSyncExternalStore } from 'react';

export interface SaveDoc {
    id: number;
    label: string;            // e.g. "DFR", "Photo Log"
    path: string | null;      // linked file, if saved
    /** Set when the report was moved to the server: path is then the local copy. */
    serverPath?: string | null;
    dirty: boolean;
    autosave: boolean;
}

export interface SaveState {
    doc: SaveDoc | null;
    /** held = couldn't reach the server, so the save is kept safely on this computer until it can. */
    /** attention = needs a choice (server copy changed, or server file missing). */
    phase: 'idle' | 'saving' | 'saved' | 'held' | 'failed' | 'attention';
    pct: number;
    stage: 'writing' | 'verifying' | 'done' | null;
    network: boolean;          // last save went to a server / network drive
    verified: boolean;         // last save was read back and matched
    lastSavedAt: Date | null;
    error: string | null;
    failures: number;
    nextRetryAt: number | null;
    retry: (() => void) | null;
    alertOpen: boolean;
    attention: { message: string; action: string; resolve: () => void } | null;
}

const initial: SaveState = {
    doc: null, phase: 'idle', pct: 0, stage: null, network: false, verified: false,
    lastSavedAt: null, error: null, failures: 0, nextRetryAt: null, retry: null, alertOpen: false, attention: null,
};
let state: SaveState = initial;
const listeners = new Set<() => void>();
const set = (patch: Partial<SaveState>) => { state = { ...state, ...patch }; listeners.forEach(l => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const getSaveState = () => state;
export const useSaveState = () => useSyncExternalStore(subscribe, getSaveState);

// Progress from the main process (one listener for the whole app).
let progressHooked = false;
function hookProgress() {
    if (progressHooked) return;
    const api = (window as any).electronAPI;
    if (!api?.onSaveProgress) return;
    progressHooked = true;
    api.onSaveProgress((p: { pct: number; phase: 'writing' | 'verifying' | 'done' }) => {
        if (state.phase !== 'saving') return;
        set({ pct: Math.max(state.pct, p.pct), stage: p.phase });
    });
}

/** Ask the main process whether a file is on a server, so the bar can say "Saving to server…". */
function checkNetwork(id: number, path: string) {
    const api = (window as any).electronAPI;
    api?.isNetworkPath?.(path).then((network: boolean) => {
        if (state.doc?.id === id && state.doc.path === path) set({ network: !!network });
    }).catch(() => {});
}

/** Calls used by useProjectSave. */
export const saveStatus = {
    register(doc: SaveDoc) {
        hookProgress();
        set({ ...initial, doc, lastSavedAt: null });
        if (doc.path) checkNetwork(doc.id, doc.path);
    },
    update(id: number, patch: Partial<SaveDoc>) {
        if (state.doc?.id !== id) return;
        const d = state.doc;
        if (Object.entries(patch).every(([k, v]) => (d as any)[k] === v)) return;
        set({ doc: { ...d, ...patch } });
        if (patch.serverPath) set({ network: true });
        else if (patch.path && patch.path !== d.path) checkNetwork(id, patch.path);
    },
    unregister(id: number) { if (state.doc?.id === id) set(initial); },
    started(id: number) {
        if (state.doc?.id !== id) return;
        set({ phase: 'saving', pct: 0, stage: 'writing', error: null });
    },
    succeeded(id: number, info: { path: string; network?: boolean; verified?: boolean }) {
        if (state.doc?.id !== id) return;
        set({
            phase: 'saved', pct: 100, stage: 'done', network: !!info.network, verified: !!info.verified,
            lastSavedAt: new Date(), error: null, failures: 0, nextRetryAt: null, retry: null, alertOpen: false, attention: null,
            doc: { ...state.doc!, path: info.path },
        });
    },
    /** A save failed. `alert` opens the card; otherwise only the status bar shows it. */
    failed(id: number, info: { error: string; retry: () => void; nextRetryAt: number | null; alert: boolean }) {
        if (state.doc?.id !== id) return;
        set({
            phase: 'failed', stage: null, error: info.error, failures: state.failures + 1,
            nextRetryAt: info.nextRetryAt, retry: info.retry, alertOpen: state.alertOpen || info.alert,
        });
    },
    /** The server couldn't be reached, but the save is kept safely on this computer. */
    held(id: number, info: { retry: () => void; nextRetryAt: number | null }) {
        if (state.doc?.id !== id) return;
        set({ phase: 'held', stage: null, error: null, nextRetryAt: info.nextRetryAt, retry: info.retry, alertOpen: false, lastSavedAt: new Date(), verified: false });
    },
    /** Saved on this computer, but the server copy needs a decision before it can be updated. */
    needsAttention(id: number, attention: { message: string; action: string; resolve: () => void }) {
        if (state.doc?.id !== id) return;
        set({ phase: 'attention', stage: null, attention, lastSavedAt: new Date(), alertOpen: false, nextRetryAt: null, retry: null });
    },
    /** Save was cancelled (e.g. the user closed the Save dialog): back to how it was. */
    cancelled(id: number) {
        if (state.doc?.id !== id || state.phase !== 'saving') return;
        set({ phase: state.lastSavedAt ? 'saved' : 'idle', pct: 0, stage: null });
    },
    dismissAlert() { set({ alertOpen: false }); },
};

// ─── UI ──────────────────────────────────────────────────────────────────────
const fileName = (p: string) => p.split(/[\\/]/).pop() || p;
const folderOf = (p: string) => { const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) : ''; };
const timeOf = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const where = (s: SaveState) => (s.network ? 'server' : 'this computer');

function useSecondsUntil(t: number | null) {
    const [, tick] = useState(0);
    useEffect(() => { if (!t) return; const id = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(id); }, [t]);
    return t ? Math.max(0, Math.ceil((t - Date.now()) / 1000)) : null;
}

const Bar: React.FC<{ pct: number }> = ({ pct }) => (
    <span className="relative inline-block w-28 h-1.5 rounded-full bg-gray-200 dark:bg-white/10 overflow-hidden align-middle">
        <span className="absolute inset-y-0 left-0 bg-[#007D8C] transition-[width] duration-150" style={{ width: `${pct}%` }} />
    </span>
);

/** Slim Word-style status bar along the bottom of the window while a report is open. */
export const SaveStatusBar: React.FC = () => {
    const s = useSaveState();
    const secs = useSecondsUntil(s.phase === 'failed' || s.phase === 'held' ? s.nextRetryAt : null);
    if (!s.doc) return null;
    const { doc } = s;

    let right: React.ReactNode;
    if (s.phase === 'saving') {
        right = (
            <span className="flex items-center gap-2 text-gray-600 dark:text-gray-300">
                <span>{s.stage === 'verifying' ? 'Checking the saved file…' : s.network ? `Uploading to ${folderOf(doc.serverPath || doc.path || '') || 'the server'}…` : 'Saving…'}</span>
                <Bar pct={s.pct} /><span className="tabular-nums w-8 text-right">{s.pct}%</span>
            </span>
        );
    } else if (s.phase === 'attention' && s.attention) {
        right = (
            <span className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                <span>⚠ {s.attention.message}</span>
                <button onClick={() => s.attention?.resolve()} className="underline hover:no-underline font-medium">{s.attention.action}</button>
            </span>
        );
    } else if (s.phase === 'held' && !doc.dirty) {
        right = (
            <span className="flex items-center gap-2 text-gray-600 dark:text-gray-300">
                <span><span className="text-[#007D8C]">✓</span> Saved on this computer · waiting to upload{secs != null ? ` (next try in ${secs}s)` : ''}</span>
                {s.retry && <button onClick={() => s.retry?.()} className="underline hover:no-underline font-medium">Try now</button>}
            </span>
        );
    } else if (s.phase === 'failed') {
        right = (
            <span className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
                <span>⚠ Save failed ({s.network || doc.serverPath ? 'server' : 'this computer'}) · last saved {s.lastSavedAt ? timeOf(s.lastSavedAt) : 'never'}{secs != null ? ` · retrying in ${secs}s` : ''}</span>
                {s.retry && <button onClick={() => s.retry?.()} className="underline hover:no-underline font-medium">Retry now</button>}
            </span>
        );
    } else if (!doc.path) {
        right = <span className="text-gray-500 dark:text-gray-400">Not saved yet — press Save</span>;
    } else if (doc.dirty) {
        right = <span className="text-gray-500 dark:text-gray-400">Unsaved changes{doc.autosave ? ' · autosave on' : ''}{s.lastSavedAt ? ` · last saved ${timeOf(s.lastSavedAt)}` : ''}</span>;
    } else if (s.lastSavedAt) {
        right = (
            <span className="text-gray-600 dark:text-gray-300">
                <span className="text-green-600 dark:text-green-500">✓</span> {s.network || doc.serverPath
                    ? <>Server copy {s.verified ? 'verified' : 'saved'} at {timeOf(s.lastSavedAt)}{doc.serverPath ? ' · copy on this computer saved' : ''}</>
                    : <>Saved on this computer · {timeOf(s.lastSavedAt)}{s.verified ? ' · verified' : ''}</>}
            </span>
        );
    } else {
        right = <span className="text-gray-500 dark:text-gray-400">All changes saved</span>;
    }

    return (
        <div className="fixed bottom-0 inset-x-0 z-40 h-7 px-3 flex items-center justify-between gap-4 text-[11px] bg-white/95 dark:bg-[#1c1c1e]/95 backdrop-blur-sm border-t border-gray-200 dark:border-white/10 select-none print:hidden">
            <span className="min-w-0 truncate text-gray-500 dark:text-gray-400" title={doc.serverPath ? `Server: ${doc.serverPath}\nLocal copy: ${doc.path}` : doc.path || undefined}>
                <span className="font-medium text-gray-700 dark:text-gray-200">{doc.path ? fileName(doc.path) : `Untitled ${doc.label}`}</span>
                {doc.serverPath
                    ? <span> — on server: {doc.serverPath} <span className="opacity-75">(local copy on this computer)</span></span>
                    : doc.path && folderOf(doc.path) && <span> — {folderOf(doc.path)}</span>}
            </span>
            <span className="shrink-0">{right}</span>
        </div>
    );
};

/** Card in the bottom-right corner when a save needs attention. */
export const SaveAlert: React.FC = () => {
    const s = useSaveState();
    const secs = useSecondsUntil(s.alertOpen ? s.nextRetryAt : null);
    if (!s.doc || !s.alertOpen || s.phase === 'saved') return null;
    const saving = s.phase === 'saving';
    return (
        <div role="alert" className="fixed right-4 bottom-10 z-[95] w-80 rounded-xl border border-amber-300 dark:border-amber-500/40 bg-white dark:bg-[#1c1c1e] shadow-2xl p-4 text-sm print:hidden">
            <div className="flex items-start gap-3">
                <span className="text-amber-500 text-lg leading-none">⚠</span>
                <div className="min-w-0 flex-1">
                    <p className="font-semibold text-gray-800 dark:text-gray-100">{saving ? 'Trying again…' : 'Couldn’t save your report'}</p>
                    {!saving && <p className="mt-1 text-gray-600 dark:text-gray-300 break-words">{s.error}</p>}
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        Your changes are still open here and haven’t been lost.{s.nextRetryAt && !saving ? ` Retrying automatically${secs != null ? ` in ${secs}s` : ''}.` : ''}
                    </p>
                    {saving && <div className="mt-2"><Bar pct={s.pct} /></div>}
                    <div className="mt-3 flex gap-2">
                        {s.retry && !saving && (
                            <button onClick={() => s.retry?.()} className="px-3 py-1.5 rounded-lg bg-[#007D8C] hover:bg-[#006b7a] text-white text-xs font-semibold">Retry now</button>
                        )}
                        <button onClick={() => saveStatus.dismissAlert()} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 text-xs font-semibold hover:bg-gray-50 dark:hover:bg-white/5">Dismiss</button>
                    </div>
                </div>
            </div>
        </div>
    );
};

/**
 * Shown in Export PDF / Package Project when the report's server copy is behind
 * (its latest save is waiting on this computer, or needs a choice).
 */
export const ServerBehindNotice: React.FC<{ className?: string }> = ({ className = '' }) => {
    const s = useSaveState();
    const behind = !!s.doc?.path && (s.phase === 'held' || (s.phase === 'attention' && !!s.doc.serverPath));
    if (!behind) return null;
    return (
        <div role="note" className={`text-xs rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 px-3 py-2 ${className}`}>
            The copy on the server is older than this report — its latest save {s.phase === 'held' ? 'is waiting on this computer and will reach the server when it can be reached' : 'needs your choice (see the status bar)'}. Anyone opening the server copy won’t see these changes yet.
        </div>
    );
};

/** Bottom padding so the status bar never covers the end of a report. */
export const SaveStatusSpacer: React.FC = () => {
    const s = useSaveState();
    return s.doc ? <div className="h-7" aria-hidden /> : null;
};
