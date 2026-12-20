/**
 * "N reports waiting for the server" — a small indicator in the bottom-left corner,
 * shown anywhere in the app while any save is waiting to reach the server. Opens a list
 * (report, where it's going, since when, and whether it needs a choice) with Try now and
 * Open. Also announces background catch-up results.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { toast } from '../Toast';
import { useSaveState } from './saveStatus';
import type { StoredCopyMeta, CatchUpEvent } from '../../src/types/global';

const when = (t?: number) => {
    if (!t) return '';
    const d = new Date(t);
    return new Date().toDateString() === d.toDateString()
        ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const fileName = (p?: string | null) => (p ? p.split(/[\\/]/).pop() || p : '');
const folderOf = (p?: string | null) => { if (!p) return ''; const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) : ''; };

/** Ask App to open a report file (with the usual "replace what's open?" check). */
export const openReportFile = (path: string) => window.dispatchEvent(new CustomEvent('xtec-open-file-path', { detail: { path } }));

const WaitingUploads: React.FC = () => {
    const [items, setItems] = useState<StoredCopyMeta[]>([]);
    const [open, setOpen] = useState(false);
    const [trying, setTrying] = useState(false);
    const status = useSaveState();
    const api = window.electronAPI;

    const damagedShown = React.useRef(0);
    const refresh = useCallback(() => {
        api?.pendingList?.().then(l => setItems(l || [])).catch(() => {});
        api?.damagedRecords?.().then(n => {
            if (n > damagedShown.current) {
                damagedShown.current = n;
                toast(`${n} damaged save record${n === 1 ? ' was' : 's were'} set aside (not used or deleted). They're kept in the app's data folder (PendingSaves\\Damaged) for recovery.`, 'error');
            }
        }).catch(() => {});
    }, [api]);

    useEffect(() => {
        refresh();
        if (!api?.onCatchUpEvent) return;
        return api.onCatchUpEvent((ev: CatchUpEvent) => {
            const name = ev.title || fileName(ev.targetPath);
            if (ev.type === 'uploaded') toast(`✓ ${name} saved to the server${ev.waitingSince ? ` (waiting since ${when(ev.waitingSince)})` : ''}.`);
            else if (ev.type === 'conflict') toast(`${name}: someone else changed the server copy. Open it to choose which version to keep.`, 'info');
            else if (ev.type === 'missing') toast(`${name}: the server file was moved or deleted. Open it to choose a new location.`, 'info');
            refresh();
        });
    }, [api, refresh]);
    // A save in an open report may have added or finished a waiting save.
    useEffect(() => { refresh(); }, [status.phase, refresh]);

    if (!items.length) return null;
    const needsChoice = items.filter(i => (i as any).status === 'conflict' || (i as any).status === 'missing').length;
    const tryNow = async () => { setTrying(true); try { await api?.catchUpNow?.(); } finally { setTrying(false); refresh(); } };

    return (
        <div className={`fixed left-3 z-[45] print:hidden ${status.doc ? 'bottom-9' : 'bottom-3'}`}>
            {open && (
                <div className="mb-2 w-[22rem] max-w-[calc(100vw-1.5rem)] rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-[#1c1c1e] shadow-2xl p-3 text-sm">
                    <div className="flex items-center justify-between mb-2">
                        <p className="font-semibold text-gray-800 dark:text-gray-100">Waiting for the server</p>
                        <button onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 px-1" aria-label="Close">✕</button>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">Saved safely on this computer. They’re saved to the server automatically once it can be reached.</p>
                    <ul className="divide-y divide-gray-100 dark:divide-white/10 max-h-64 overflow-auto">
                        {items.map(m => {
                            const st = (m as any).status as string | undefined;
                            return (
                                <li key={m.key} className="py-2 flex items-start gap-2">
                                    <div className="min-w-0 flex-1">
                                        <p className="font-medium text-gray-800 dark:text-gray-100 truncate">{m.title || fileName(m.targetPath)}</p>
                                        <p className="text-xs text-gray-500 dark:text-gray-400 truncate" title={m.targetPath}>to {folderOf(m.targetPath)} · since {when(m.savedAt)}</p>
                                        {st === 'conflict' && <p className="text-xs text-amber-700 dark:text-amber-400">Someone else changed the server copy — open it to choose.</p>}
                                        {st === 'missing' && <p className="text-xs text-amber-700 dark:text-amber-400">Server file moved or deleted — open it to choose.</p>}
                                    </div>
                                    {m.filePath && (
                                        <button onClick={() => { setOpen(false); openReportFile(m.filePath!); }}
                                            className="shrink-0 px-2.5 py-1 text-xs rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-white/5 font-semibold">Open</button>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    <div className="flex justify-end mt-2">
                        <button onClick={tryNow} disabled={trying} className="px-3 py-1.5 text-xs rounded-lg bg-[#007D8C] hover:bg-[#006b7a] text-white font-semibold disabled:opacity-60">{trying ? 'Trying…' : 'Try now'}</button>
                    </div>
                </div>
            )}
            <button onClick={() => setOpen(o => !o)}
                className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold shadow-lg border ${needsChoice
                    ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-300 dark:border-amber-500/40 text-amber-800 dark:text-amber-300'
                    : 'bg-white dark:bg-[#1c1c1e] border-gray-200 dark:border-white/10 text-gray-700 dark:text-gray-200'}`}>
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 16V8m0 0l-3 3m3-3l3 3M6.5 19h11a4.5 4.5 0 00.9-8.91A6 6 0 006.6 9.1 5 5 0 006.5 19z"/></svg>
                {items.length} {items.length === 1 ? 'report' : 'reports'} waiting for the server{needsChoice ? ` · ${needsChoice} need${needsChoice === 1 ? 's' : ''} a choice` : ''}
            </button>
        </div>
    );
};

export default WaitingUploads;
