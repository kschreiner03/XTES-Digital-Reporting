/**
 * Error reporting from the window:
 *  - every uncaught error, rejected promise and console.error(Error) is sent to the
 *    error log (logs/errors.log, see errorLog.mjs), tagged with the screen that was open;
 *  - Help → Create Problem Report… asks what the tester was doing and saves one zip
 *    (logs + versions + their note) on the Desktop, to send by Teams or email.
 */
import React, { useEffect, useRef, useState } from 'react';
import { toast } from './Toast';

let currentScreen = 'home';
let installed = false;

function send(source: string, err: unknown) {
    const api = window.electronAPI;
    if (!api?.logError) return;
    const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : (() => { try { return JSON.stringify(err); } catch { return String(err); } })());
    api.logError(source, { message: e.message, stack: e.stack, screen: currentScreen, source });
}

function installHandlers() {
    if (installed) return;
    installed = true;
    window.addEventListener('error', (ev) => {
        // Resource load errors (a missing image) have no error object; skip those.
        if (ev.error || ev.message) send('error', ev.error ?? ev.message);
    });
    window.addEventListener('unhandledrejection', (ev) => send('unhandled promise', ev.reason));
    // Errors the app catches and reports with console.error(…, err) are worth keeping too.
    const orig = console.error.bind(console);
    console.error = (...args: unknown[]) => {
        orig(...args);
        const err = args.find(a => a instanceof Error);
        if (err) send(typeof args[0] === 'string' ? String(args[0]).slice(0, 60) : 'console.error', err);
    };
}

/** Rendered once in App. `screen` is the open report type (or 'home'). */
const ProblemReport: React.FC<{ screen: string }> = ({ screen }) => {
    const [open, setOpen] = useState(false);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const ref = useRef<HTMLTextAreaElement>(null);

    useEffect(() => { installHandlers(); }, []);
    useEffect(() => { currentScreen = screen || 'home'; }, [screen]);
    useEffect(() => window.electronAPI?.onOpenProblemReport?.(() => setOpen(true)), []);
    useEffect(() => { if (open) setTimeout(() => ref.current?.focus(), 50); }, [open]);

    if (!open) return null;
    const create = async () => {
        setBusy(true);
        try {
            const r = await window.electronAPI?.createProblemReport?.(note, { 'Open screen': currentScreen, 'Screen size': `${window.innerWidth}×${window.innerHeight}` });
            if (r?.success) {
                toast('Problem report saved on your Desktop — send that zip file to the app maintainer.');
                setOpen(false); setNote('');
            } else toast(`Couldn’t create the report: ${r?.error || 'unknown error'}`, 'error');
        } finally { setBusy(false); }
    };
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-[300]" role="dialog" aria-modal="true">
            <div className="bg-white dark:bg-[#1c1c1e] p-6 rounded-xl shadow-2xl max-w-lg w-full mx-4">
                <h3 className="text-base font-semibold text-gray-800 dark:text-white mb-1">Create problem report</h3>
                <p className="text-sm text-gray-600 dark:text-gray-300 mb-3">
                    This saves one zip file on your Desktop with the app’s error and save logs (no report contents, photos or file names) and what you type below. Send it by Teams or email.
                </p>
                <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1.5" htmlFor="problem-note">What were you doing when it went wrong?</label>
                <textarea id="problem-note" ref={ref} value={note} onChange={e => setNote(e.target.value)} rows={5}
                    placeholder="e.g. Exported the PDF of a DFR with 40 photos, nothing happened after clicking Export."
                    className="w-full text-sm px-3 py-2 rounded-lg border border-gray-200 dark:border-white/10 bg-gray-50 dark:bg-white/5 text-gray-800 dark:text-white focus:ring-2 focus:ring-[#007D8C]/40 focus:border-[#007D8C] outline-none" />
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-1">Please don’t include client names or private details.</p>
                <div className="flex justify-end gap-2 mt-4">
                    <button onClick={() => setOpen(false)} disabled={busy} className="px-4 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white font-semibold rounded-lg">Cancel</button>
                    <button onClick={create} disabled={busy} className="px-4 py-2 text-sm bg-[#007D8C] hover:bg-[#006b7a] text-white font-semibold rounded-lg disabled:opacity-60">{busy ? 'Creating…' : 'Save report to Desktop'}</button>
                </div>
            </div>
        </div>
    );
};

export default ProblemReport;
