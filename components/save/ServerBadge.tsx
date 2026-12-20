/**
 * Recent Projects badge: where each report lives —
 *   "On server"          its file is on the server (or its local copy is linked to one),
 *   "Waiting to upload"  its latest save is on this computer, not yet on the server,
 *   "This computer only"       saved only on this laptop.
 * Reports with no file yet get no badge.
 */
import React, { useEffect, useState } from 'react';

type Where = 'server' | 'waiting' | 'pc';
const lower = (p: string) => p.toLowerCase();

/** Returns badgeFor(timestamp) for Recent Projects rows; refreshes after background uploads. */
export function useServerBadges(timestamps: number[]) {
    const [where, setWhere] = useState<Record<string, Where>>({});
    const key = timestamps.join(',');
    useEffect(() => {
        const api = window.electronAPI;
        if (!api?.linkAll) return;
        let cancelled = false;
        const load = async () => {
            let paths: Record<string, string> = {};
            try { paths = JSON.parse(localStorage.getItem('xtec_file_paths') ?? '{}'); } catch { /* none */ }
            const [linksList, pending] = await Promise.all([api.linkAll?.() ?? [], api.pendingList?.() ?? []]);
            const serverOf = new Map((linksList || []).map(l => [lower(l.localPath), l.serverPath]));
            const linkedServers = new Set((linksList || []).map(l => lower(l.serverPath)));
            const waiting = new Set((pending || []).map(m => lower(m.targetPath || '')));
            const out: Record<string, Where> = {};
            for (const ts of timestamps) {
                const p = paths[String(ts)];
                if (!p) continue;
                const server = serverOf.get(lower(p)) || (linkedServers.has(lower(p)) ? p : null);
                if (waiting.has(lower(p)) || (server && waiting.has(lower(server)))) out[ts] = 'waiting';
                else if (server || (await api.isNetworkPath?.(p))) out[ts] = 'server';
                else out[ts] = 'pc';
            }
            if (!cancelled) setWhere(out);
        };
        load().catch(() => {});
        const off = api.onCatchUpEvent?.(ev => { if (ev.type !== 'pass') load().catch(() => {}); });
        return () => { cancelled = true; off?.(); };
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
    return (ts: number) => where[ts] ?? null;
}

const LOOK: Record<Where, { label: string; cls: string; title: string }> = {
    server: { label: 'On server', cls: 'bg-teal-50 dark:bg-[#073d44] text-[#007D8C]', title: 'Saved on the server' },
    waiting: { label: 'Waiting to upload', cls: 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400', title: 'Latest save is on this computer and will upload when the server can be reached' },
    pc: { label: 'This computer only', cls: 'bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-gray-400', title: 'Saved only on this laptop — use File → Move to server to put it on the server' },
};

export const ServerBadge: React.FC<{ where: Where | null }> = ({ where }) => {
    if (!where) return null;
    const l = LOOK[where];
    return <span title={l.title} className={`font-medium px-1.5 py-0.5 rounded-md text-[11px] ${l.cls}`}>{l.label}</span>;
};
