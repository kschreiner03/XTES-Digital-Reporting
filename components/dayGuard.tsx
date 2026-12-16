// Protecting each day's report from being overwritten by the next day's.
//
// Crews reuse yesterday's report: open it, change the date, save. Save goes to the
// linked file, so that used to overwrite yesterday. Two pieces:
//   - askDateChange(): on Save, if the date differs from the one the linked file
//     holds, ask: save as a new report for the new day (default) or update that day.
//     Autosave never asks: it waits until the person presses Save.
//   - askNextDay(): "Start next day" — copy this report for a new date, choosing
//     what carries over. The copy is a new unsaved draft, never linked to the old file.
// Dialogs are rendered once by <DayGuardDialogs /> in App.
import React, { useEffect, useState } from 'react';
import { parseLooseDate, dayKeyFromTs } from './combinedLogUtils';

// ─── Dates ───────────────────────────────────────────────────────────────────

const dayKey = (d?: string | null) => {
    const ts = parseLooseDate(d ?? undefined);
    return ts === null ? (d ?? '').trim().toLowerCase() : dayKeyFromTs(ts);
};

/** True when both strings name the same calendar day (any format), or are equally blank. */
export const sameDay = (a?: string | null, b?: string | null) => dayKey(a) === dayKey(b);

/** Report date format used across the editors, e.g. "December 15, 2026". */
export const formatReportDate = (d: Date) => d.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' });

/** Date for the next day's report: tomorrow if this report is dated today, otherwise today. */
export const nextReportDate = (current?: string | null, now = new Date()) => {
    const today = formatReportDate(now);
    if (!sameDay(current, today)) return today;
    const t = new Date(now); t.setDate(t.getDate() + 1);
    return formatReportDate(t);
};

const shortDate = (d?: string | null) => {
    const ts = parseLooseDate(d ?? undefined);
    return ts === null ? (d?.trim() || 'no date') : new Date(ts).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
};

/** Folder of a file path + a new file name (same folder as the day it was copied from). */
export const siblingPath = (path: string | null | undefined, fileName: string) => {
    if (!path) return fileName;
    const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
    return i < 0 ? fileName : path.slice(0, i + 1) + fileName;
};

// ─── Dialog plumbing ─────────────────────────────────────────────────────────

export type DateChangeChoice = 'new' | 'update' | 'cancel';
export interface CarryOption { id: string; label: string; hint?: string; defaultOn: boolean; }
export interface NextDayResult { date: string; keep: Set<string>; }

type Req =
    | { kind: 'date'; from: string; to: string; resolve: (c: DateChangeChoice) => void }
    | { kind: 'next'; currentDate: string; options: CarryOption[]; resolve: (r: NextDayResult | null) => void };

let show: ((r: Req) => void) | null = null;

/** Ask what Save should do after the date was changed. Resolves 'cancel' if no dialog is mounted. */
export const askDateChange = (from: string, to: string): Promise<DateChangeChoice> =>
    show ? new Promise(resolve => show!({ kind: 'date', from, to, resolve })) : Promise.resolve('cancel');

/** Ask for the new day's date and what to carry over. Null = cancelled. */
export const askNextDay = (currentDate: string, options: CarryOption[]): Promise<NextDayResult | null> =>
    show ? new Promise(resolve => show!({ kind: 'next', currentDate, options, resolve })) : Promise.resolve(null);

const btn = 'px-4 py-2 text-sm font-semibold rounded-lg';
const primary = `${btn} bg-[#007D8C] hover:bg-[#006b7a] text-white`;
const secondary = `${btn} bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white`;

export const DayGuardDialogs: React.FC = () => {
    const [req, setReq] = useState<Req | null>(null);
    const [date, setDate] = useState('');
    const [keep, setKeep] = useState<Set<string>>(new Set());

    useEffect(() => {
        show = r => {
            if (r.kind === 'next') {
                setDate(nextReportDate(r.currentDate));
                setKeep(new Set(r.options.filter(o => o.defaultOn).map(o => o.id)));
            }
            setReq(r);
        };
        return () => { show = null; };
    }, []);

    const cancel = () => {
        if (!req) return;
        if (req.kind === 'date') req.resolve('cancel'); else req.resolve(null);
        setReq(null);
    };
    useEffect(() => {
        if (!req) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });
    if (!req) return null;

    const shell = (title: string, body: React.ReactNode) => (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true" aria-labelledby="day-guard-title">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-md w-full mx-4">
                <h3 id="day-guard-title" className="text-lg font-bold text-gray-800 dark:text-white mb-2">{title}</h3>
                {body}
            </div>
        </div>
    );

    if (req.kind === 'date') {
        const pick = (c: DateChangeChoice) => { req.resolve(c); setReq(null); };
        const from = shortDate(req.from), to = shortDate(req.to);
        return shell('The date was changed', <>
            <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
                This report was saved for <b>{from}</b> and now says <b>{to}</b>. Saving over the file would replace the {from} report.
            </p>
            <div className="flex flex-col gap-2">
                <button autoFocus onClick={() => pick('new')} className={`${primary} text-left`}>
                    Save as a new {to} report
                    <span className="block text-xs font-normal opacity-90">Keeps the {from} file as it is. You'll pick the new file's name.</span>
                </button>
                <button onClick={() => pick('update')} className={`${secondary} text-left`}>
                    Update the {from} report
                    <span className="block text-xs font-normal opacity-80">Only if the date was wrong — this replaces that file.</span>
                </button>
                <button onClick={() => pick('cancel')} className="text-sm text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 py-1">Cancel</button>
            </div>
        </>);
    }

    const toggle = (id: string) => setKeep(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
    const start = () => { req.resolve({ date: date.trim() || nextReportDate(req.currentDate), keep }); setReq(null); };
    return shell('Start next day', <>
        <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
            Makes a new report from this one. The {shortDate(req.currentDate)} report isn't changed.
        </p>
        <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1" htmlFor="next-day-date">Date of the new report</label>
        <input id="next-day-date" value={date} onChange={e => setDate(e.target.value)}
            className="w-full mb-4 rounded-lg border border-gray-300 dark:border-white/10 bg-white dark:bg-white/5 px-3 py-2 text-sm text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-[#007D8C]" />
        <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">Carry over</p>
        <label className="flex items-start gap-2 py-1 text-sm text-gray-400 dark:text-gray-500 select-none">
            <input type="checkbox" checked disabled className="mt-0.5 accent-[#007D8C]" /> Project details and header (always)
        </label>
        {req.options.map(o => (
            <label key={o.id} className="flex items-start gap-2 py-1 text-sm text-gray-700 dark:text-gray-200 cursor-pointer select-none">
                <input type="checkbox" checked={keep.has(o.id)} onChange={() => toggle(o.id)} className="mt-0.5 accent-[#007D8C]" />
                <span>{o.label}{o.hint && <span className="block text-xs text-gray-500 dark:text-gray-400">{o.hint}</span>}</span>
            </label>
        ))}
        <div className="flex justify-end gap-2 mt-5">
            <button onClick={cancel} className={secondary}>Cancel</button>
            <button autoFocus onClick={start} className={primary}>Start {shortDate(date)}</button>
        </div>
    </>);
};
