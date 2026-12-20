/**
 * Dialogs for the local safety copies (see recoveryStore.mjs in the main process):
 *  - RecoveryPrompt: at startup, unsaved edits left by a crash → Recover / Discard.
 *  - askPendingCopy: opening a server report that has a newer copy waiting on this
 *    PC (saved while offline) → open the newer copy, the server version, or discard it.
 * Opening a copy dispatches 'xtec-open-project-data', which App handles.
 */
import React, { useEffect, useState } from 'react';
import type { StoredCopyMeta } from '../../src/types/global';

export interface OpenProjectDataDetail {
    payload: string; path: string | null; appType: string;
    /** true (default): recovered changes, opened as unsaved. false: a version that is already saved. */
    recovered?: boolean;
}
/** Ask App to open report contents in its editor, marked as having unsaved changes. */
export const openProjectData = (detail: OpenProjectDataDetail) =>
    window.dispatchEvent(new CustomEvent<OpenProjectDataDetail>('xtec-open-project-data', { detail }));

const when = (t: number) => {
    const d = new Date(t);
    const today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const fileName = (p: string | null) => (p ? p.split(/[\\/]/).pop() || p : null);

// ─── Newer copy waiting on this computer ───────────────────────────────────────────
export type PendingChoice = 'newer' | 'server' | 'discard';
let showPending: ((meta: StoredCopyMeta, done: (c: PendingChoice) => void) => void) | null = null;
export const askPendingCopy = (meta: StoredCopyMeta): Promise<PendingChoice> =>
    new Promise(resolve => { if (showPending) showPending(meta, resolve); else resolve('newer'); });

const PendingCopyDialog: React.FC = () => {
    const [req, setReq] = useState<{ meta: StoredCopyMeta; done: (c: PendingChoice) => void } | null>(null);
    useEffect(() => { showPending = (meta, done) => setReq({ meta, done }); return () => { showPending = null; }; }, []);
    if (!req) return null;
    const pick = (c: PendingChoice) => { req.done(c); setReq(null); };
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-lg w-full mx-4">
                <h3 className="text-base font-semibold text-gray-800 dark:text-white mb-2">A newer copy is waiting on this computer</h3>
                <p className="text-sm text-gray-600 dark:text-gray-300 mb-1">
                    <span className="font-medium">{req.meta.title || fileName(req.meta.filePath)}</span> was saved on this computer at {when(req.meta.savedAt)}, while the server couldn’t be reached. That save hasn’t reached the server yet.
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-5">Open the newer copy and press Save to put it on the server.</p>
                <div className="flex flex-wrap justify-end gap-2">
                    <button onClick={() => pick('discard')} className="px-4 py-2 text-sm border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 font-semibold rounded-lg">Discard the copy on this computer</button>
                    <button onClick={() => pick('server')} className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white font-semibold rounded-lg">Open server version</button>
                    <button autoFocus onClick={() => pick('newer')} className="px-4 py-2 text-sm bg-[#007D8C] hover:bg-[#006b7a] text-white font-semibold rounded-lg">Open newer copy</button>
                </div>
            </div>
        </div>
    );
};

// ─── General choice dialog (Move to server questions) ─────────────────────────
export interface Choice<T extends string> { id: T; label: string; kind?: 'primary' | 'danger' | 'plain' }
interface ChoiceRequest { title: string; body: React.ReactNode; note?: string; choices: Choice<string>[]; done: (id: string) => void }
let showChoice: ((r: ChoiceRequest) => void) | null = null;
/** Ask a question with a few buttons; resolves with the chosen id (the last choice if no dialog host is mounted). */
export function askChoice<T extends string>(title: string, body: React.ReactNode, choices: Choice<T>[], note?: string): Promise<T> {
    return new Promise(resolve => {
        if (!showChoice) { resolve(choices[choices.length - 1].id); return; }
        showChoice({ title, body, note, choices, done: id => resolve(id as T) });
    });
}
const btn = (kind?: string) => kind === 'primary'
    ? 'bg-[#007D8C] hover:bg-[#006b7a] text-white'
    : kind === 'danger'
        ? 'border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10'
        : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white';
const ChoiceDialog: React.FC = () => {
    const [req, setReq] = useState<ChoiceRequest | null>(null);
    useEffect(() => { showChoice = r => setReq(r); return () => { showChoice = null; }; }, []);
    if (!req) return null;
    const pick = (id: string) => { req.done(id); setReq(null); };
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-lg w-full mx-4">
                <h3 className="text-base font-semibold text-gray-800 dark:text-white mb-2">{req.title}</h3>
                <div className="text-sm text-gray-600 dark:text-gray-300 mb-1 break-words">{req.body}</div>
                {req.note && <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">{req.note}</p>}
                <div className="flex flex-wrap justify-end gap-2 mt-5">
                    {req.choices.map(c => (
                        <button key={c.id} autoFocus={c.kind === 'primary'} onClick={() => pick(c.id)}
                            className={`px-4 py-2 text-sm font-semibold rounded-lg transition ${btn(c.kind)}`}>{c.label}</button>
                    ))}
                </div>
            </div>
        </div>
    );
};

export const askServerChanged = (serverPath: string, unknownBase = false) => askChoice<'mine' | 'theirs' | 'later'>(
    unknownBase ? 'Which version should be kept?' : 'Someone else changed the server copy',
    unknownBase
        ? <>This computer has no record of which version of <span className="font-medium">{fileName(serverPath)}</span> you opened, so it can’t tell whether someone else changed the file since. Your changes are saved on this computer. Which version should the file keep?</>
        : <>The copy on the server (<span className="font-medium">{fileName(serverPath)}</span>) was changed since you last saved or opened it — maybe a reviewer edited it. Your changes are saved on this computer. Which version should the server keep?</>,
    [
        { id: 'later', label: 'Decide later' },
        { id: 'theirs', label: 'Use theirs', kind: 'plain' },
        { id: 'mine', label: 'Keep mine', kind: 'primary' },
    ],
    'Nothing is lost either way: “Keep mine” saves their version as a copy beside it on the server; “Use theirs” opens their version and keeps yours as a copy on this computer.',
);
export const askServerMissing = (serverPath: string) => askChoice<'relocate' | 'local' | 'later'>(
    'The server file isn’t there any more',
    <>This report’s server copy (<span className="font-medium break-all">{serverPath}</span>) was moved, renamed or deleted. Your changes are saved on this computer. The app won’t recreate it in the old place.</>,
    [
        { id: 'later', label: 'Decide later' },
        { id: 'local', label: 'Keep on this computer only' },
        { id: 'relocate', label: 'Choose new server location…', kind: 'primary' },
    ],
);
export const askNameTaken = (name: string, sameReport: boolean) => askChoice<'keepBoth' | 'replace' | 'cancel'>(
    'A file with this name is already there',
    sameReport
        ? <><span className="font-medium">{name}</span> in that server folder is an older copy of this same report (same project and date).</>
        : <><span className="font-medium">{name}</span> in that server folder is a <span className="font-medium">different report</span> (or couldn’t be read), so it won’t be replaced.</>,
    sameReport
        ? [{ id: 'cancel', label: 'Cancel' }, { id: 'replace', label: 'Replace it', kind: 'danger' }, { id: 'keepBoth', label: 'Keep both', kind: 'primary' }]
        : [{ id: 'cancel', label: 'Cancel' }, { id: 'keepBoth', label: 'Keep both', kind: 'primary' }],
    sameReport
        ? '“Replace” keeps the older copy in version history first. “Keep both” saves yours as “… (2)”.'
        : '“Keep both” saves yours as “… (2)”.',
);
export const askServerNewer = (serverPath: string) => askChoice<'open' | 'keep'>(
    'The server has a newer version',
    <>The copy on the server (<span className="font-medium">{fileName(serverPath)}</span>) was changed since this computer last saved it, and this computer’s copy hasn’t changed since. Open the newer version?</>,
    [
        { id: 'keep', label: 'Keep this computer’s version' },
        { id: 'open', label: 'Open newer version', kind: 'primary' },
    ],
    'If you keep this computer’s version, you’ll be asked which to keep when you next save.',
);

// ─── Version history ─────────────────────────────────────────────────────────
export interface VersionItem { id: string; savedAt: number; bytes: number; reason?: string }
let showVersions: ((items: VersionItem[], done: (id: string | null) => void) => void) | null = null;
/** Pick a version to open; resolves with its id, or null. */
export const askVersion = (items: VersionItem[]): Promise<string | null> =>
    new Promise(resolve => { if (showVersions) showVersions(items, resolve); else resolve(null); });
const size = (b: number) => (b > 1_000_000 ? `${(b / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1000))} KB`);
const reasonLabel = (r?: string) => (r === 'before replace' ? 'before it was replaced' : r === 'waiting copy' ? 'was waiting for the server' : r === 'their version (conflict)' ? 'their version (conflict)' : 'saved');
const VersionDialog: React.FC = () => {
    const [req, setReq] = useState<{ items: VersionItem[]; done: (id: string | null) => void } | null>(null);
    useEffect(() => { showVersions = (items, done) => setReq({ items, done }); return () => { showVersions = null; }; }, []);
    if (!req) return null;
    const pick = (id: string | null) => { req.done(id); setReq(null); };
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-lg w-full mx-4">
                <h3 className="text-base font-semibold text-gray-800 dark:text-white mb-1">Version history</h3>
                <p className="text-sm text-gray-600 dark:text-gray-300 mb-3">Earlier versions kept on this computer. Opening one doesn’t change anything until you press Save — and the version it replaces stays here.</p>
                {req.items.length === 0
                    ? <p className="text-sm text-gray-500 dark:text-gray-400 py-4">No earlier versions yet. They’re kept from the next save on.</p>
                    : (
                        <ul className="divide-y divide-gray-100 dark:divide-white/10 max-h-80 overflow-auto mb-2">
                            {req.items.map((v, i) => (
                                <li key={v.id} className="py-2.5 flex items-center gap-3">
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-medium text-gray-800 dark:text-gray-100">{when(v.savedAt)}{i === 0 ? ' · latest' : ''}</p>
                                        <p className="text-xs text-gray-500 dark:text-gray-400">{reasonLabel(v.reason)} · {size(v.bytes)}</p>
                                    </div>
                                    <button onClick={() => pick(v.id)} className="px-3 py-1.5 text-xs rounded-lg bg-[#007D8C] hover:bg-[#006b7a] text-white font-semibold">Open</button>
                                </li>
                            ))}
                        </ul>
                    )}
                <div className="flex justify-end">
                    <button onClick={() => pick(null)} className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white font-semibold rounded-lg">Close</button>
                </div>
            </div>
        </div>
    );
};

// ─── Recover after a crash ───────────────────────────────────────────────────
const RecoveryPrompt: React.FC = () => {
    const [items, setItems] = useState<StoredCopyMeta[]>([]);
    useEffect(() => {
        window.electronAPI?.recoveryList?.().then(list => setItems(list || [])).catch(() => {});
    }, []);
    if (!items.length) return null;
    const discard = async (m: StoredCopyMeta) => {
        await window.electronAPI?.recoveryClear?.(m.key);
        setItems(xs => xs.filter(x => x.key !== m.key));
    };
    const recover = async (m: StoredCopyMeta) => {
        const r = await window.electronAPI?.recoveryRead?.(m.key);
        if (!r) { setItems(xs => xs.filter(x => x.key !== m.key)); return; }
        // The editor makes its own snapshot again once open; this one can go.
        await window.electronAPI?.recoveryClear?.(m.key);
        setItems([]);
        openProjectData({ payload: r.payload, path: m.filePath, appType: m.appType });
    };
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-lg w-full mx-4">
                <h3 className="text-base font-semibold text-gray-800 dark:text-white mb-1">Recover unsaved changes?</h3>
                <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
                    The app closed unexpectedly. {items.length === 1 ? 'This report had' : 'These reports had'} changes that weren’t saved. AutoRecover kept a copy.
                </p>
                <ul className="divide-y divide-gray-100 dark:divide-white/10 mb-4 max-h-72 overflow-auto">
                    {items.map(m => (
                        <li key={m.key} className="py-3 flex items-center gap-3">
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{m.title || fileName(m.filePath) || `Untitled ${m.label}`}</p>
                                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{m.label} · changes from {when(m.savedAt)}{m.filePath ? ` · ${fileName(m.filePath)}` : ' · not saved to a file yet'}</p>
                            </div>
                            <button onClick={() => discard(m)} className="px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 rounded-lg font-semibold hover:bg-gray-50 dark:hover:bg-white/5">Discard</button>
                            <button onClick={() => recover(m)} className="px-3 py-1.5 text-xs bg-[#007D8C] hover:bg-[#006b7a] text-white rounded-lg font-semibold">Recover</button>
                        </li>
                    ))}
                </ul>
                <div className="flex justify-end">
                    <button onClick={() => setItems([])} className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white font-semibold rounded-lg">Decide later</button>
                </div>
            </div>
        </div>
    );
};

/** Rendered once in App. */
export const SaveDialogs: React.FC = () => (<><RecoveryPrompt /><PendingCopyDialog /><ChoiceDialog /><VersionDialog /></>);
