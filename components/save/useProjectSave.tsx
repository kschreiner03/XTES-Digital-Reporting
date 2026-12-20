/**
 * useProjectSave — the one save flow every editor uses (DFR Standard, DFR
 * SaskPower, Photo Log, IOGC). Word-like behaviour:
 *  - the first Save asks where to save; after that Save writes to the same file;
 *  - every write is atomic and read back to check it (main process, safeWrite.mjs);
 *  - a Save pressed while a save is running is queued, never dropped;
 *  - edits made during a save keep the report marked unsaved;
 *  - autosave (when on) saves unsaved changes every N seconds;
 *  - a failed save is retried every 30 s, shown in the status bar, and remembered
 *    across restarts (pendingSaveTracker) so the file warns when next opened;
 *  - if the report's date changed since its file was saved, autosave pauses and
 *    Save asks whether to save a new file or update the original (dayGuard);
 *  - progress and results go to the shared status bar / alert (saveStatus);
 *  - if a save to the report's file can't reach it (offline), the save is kept on
 *    this computer (PendingSaves) and the status bar says so; it's retried every 30 s;
 *  - AutoRecover: while there are unsaved changes, a copy is kept every minute so a
 *    crash or power loss doesn't lose them (offered back at the next start).
 *
 * Each editor supplies only what differs: how to build the file, its file name,
 * and its Recent Projects entry. The hook returns the same state and refs the
 * editors already used (savedFilePathRef, isDirty, …).
 */
import { useEffect, useRef, useState } from 'react';
import { toast } from '../Toast';
import { askDateChange, sameDay, siblingPath } from '../dayGuard';
import { markPendingSave, clearPendingSave, takeStalePendingWarning } from '../pendingSaveTracker';
import { rememberFilePath } from '../projectFilePath';
import { saveStatus } from './saveStatus';
import { askPendingCopy, openProjectData, askServerChanged, askServerMissing, askNameTaken, askServerNewer, askChoice, askVersion } from './saveDialogs';
import { toastWithAction } from '../Toast';
import { validateReport, reportIdentity } from './validateReport';

/** Thrown when a report fails the pre-save check: nothing is written and nothing is retried. */
const invalid = (reason: string) => Object.assign(new Error(`Not saved: ${reason}`), { code: 'EINVALID' });

const SERVER_FOLDERS_KEY = 'xtec_server_folders'; // project key -> last server folder used
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const folderOf = (p: string) => { const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/')); return i > 0 ? p.slice(0, i) : ''; };

const AUTOSAVE_INTERVAL_KEY = 'xtec_autosave_interval';

/** Keys App adds when opening a report (where it came from, how to open it). They describe
 *  this session only and must never be copied into the report's data or saved in its file. */
const OPEN_FLAGS = ['filePath', 'timestamp', 'newDay', 'recovered', 'autoPdfExport'];
export function withoutOpenFlags<T extends Record<string, any>>(projectData: T): T {
    const out: Record<string, any> = { ...projectData };
    for (const k of OPEN_FLAGS) delete out[k];
    return out as T;
}
const RETRY_MS = 30_000;
const AUTORECOVER_MS = 60_000;      // at least this often while editing continues
const AUTORECOVER_PAUSE_MS = 8_000; // and this long after editing pauses
let nextDocId = 1;

export interface ProjectSaveOptions<S> {
    /** Shown in the status bar for an unsaved report, e.g. "DFR". */
    label: string;
    /** App type, used to reopen recovered copies in the right editor. */
    appType: 'dfrStandard' | 'dfrSaskpower' | 'photoLog' | 'iogcLeaseAudit';
    /** Report name shown in the recovery dialogs. */
    title: (s: S) => string;
    /** The editor's initialData: filePath / timestamp are read from it. */
    initialData: any;
    /** Report date the opened file holds (for the date-change guard). */
    initialDate?: string | null;
    /** Current editor data; passed to the callbacks below unless a save is given one. */
    getSnapshot: () => S;
    /** The report date, if the editor has one (enables the date-change guard). */
    getDate?: (s: S) => string | null | undefined;
    /** File contents to write. Throw to fail the save with that message. */
    buildFile: (s: S) => Promise<string>;
    /** Suggested name for the first save / Save As. */
    fileName: (s: S) => string;
    saveAsFileName?: (s: S) => string;
    /** Create/update the Recent Projects entry; return its timestamp. Failures don't fail the save. */
    updateRecent: (s: S, filePath: string, existingTs: number | undefined) => Promise<number | null | undefined | void>;
    /** Editor data: any change counts as an edit made during a save. */
    watch: unknown[];
    /** Called by autosave instead of a plain save (e.g. to show a first-save form). */
    onAutosave?: () => void;
    /** Groups reports for "Move to server" (e.g. project number): the last server folder used is suggested. */
    projectKey?: (s: S) => string | undefined;
    /** Shared reports (IOGC audits): lock the server file while open ("Open on Jane's laptop"). */
    lockWhileOpen?: boolean;
}

export function useProjectSave<S>(opts: ProjectSaveOptions<S>) {
    const optsRef = useRef(opts);
    optsRef.current = opts;
    const { initialData } = opts;

    const savedFilePathRef = useRef<string | null>((() => {
        const direct = initialData?.filePath ?? null;
        if (direct) return direct;
        const ts = initialData?.timestamp;
        if (!ts) return null;
        try { const m = JSON.parse(localStorage.getItem('xtec_file_paths') ?? '{}'); return m[String(ts)] ?? null; } catch { return null; }
    })());
    const projectTimestampRef = useRef<number | null>(initialData?.timestamp ?? null);
    /** Report date the linked file holds: Save asks before replacing that day's file with another day. */
    const fileDateRef = useRef<string | null>(opts.initialDate ?? null);
    /** True once this report became a new draft: never fall back to the original Recent entry. */
    const detachedRef = useRef(false);
    const manualSaveRef = useRef(false);
    const dateWarnedRef = useRef(false);
    const isSavingRef = useRef(false);
    const pendingSyncRef = useRef(false);
    const syncFailureCountRef = useRef(0);
    const editGenRef = useRef(0);
    const saveAgainRef = useRef(false);

    // A recovered copy opens with its changes still to be saved.
    const [isDirty, setIsDirty] = useState(!!initialData?.recovered);
    const [autosaveEnabled, setAutosaveEnabled] = useState(initialData?.timestamp != null);
    const [autosaveIntervalMs, setAutosaveIntervalMs] = useState(() => parseInt(localStorage.getItem(AUTOSAVE_INTERVAL_KEY) || '30') * 1000);
    const [fileSynced, setFileSynced] = useState<boolean | null>(savedFilePathRef.current ? true : null);
    const [isSyncing, setIsSyncing] = useState(false);
    const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
    const [justSaved, setJustSaved] = useState(false);
    const [serverSyncStatus, setServerSyncStatus] = useState<'synced' | 'pending'>('synced');
    const justSavedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const isDirtyRef = useRef(isDirty);
    isDirtyRef.current = isDirty;
    const autosaveEnabledRef = useRef(autosaveEnabled);
    autosaveEnabledRef.current = autosaveEnabled;

    // Any change to the editor's data during a save means the save didn't include it.
    useEffect(() => { editGenRef.current++; }, opts.watch); // eslint-disable-line react-hooks/exhaustive-deps

    // An edit after a save makes the file out of date.
    useEffect(() => { if (isDirty && savedFilePathRef.current) setFileSynced(false); }, [isDirty]);

    // Status bar registration.
    const docIdRef = useRef(0);
    if (!docIdRef.current) docIdRef.current = nextDocId++;
    const recoveryIdRef = useRef('');
    if (!recoveryIdRef.current) recoveryIdRef.current = `${opts.appType}-${Date.now()}-${docIdRef.current}`;
    /** The last save is waiting on this computer for the server. */
    const heldRef = useRef(false);
    /** Key the waiting save is stored under (the server file it's for). */
    const heldKeyRef = useRef<string | null>(null);
    /** Moved to the server: the server file this report's local copy belongs to. */
    const serverPathRef = useRef<string | null>(null);
    /** Next linked save may replace a server copy someone else changed (user chose "Keep mine"). */
    const forceServerRef = useRef(false);
    /** Server file locked by this laptop (shared reports), and read-only mode when someone else has it open. */
    const lockedPathRef = useRef<string | null>(null);
    const readOnlyRef = useRef<{ user: string; machine: string; since: number } | null>(null);
    useEffect(() => {
        const id = docIdRef.current;
        saveStatus.register({ id, label: opts.label, path: savedFilePathRef.current, dirty: false, autosave: autosaveEnabledRef.current });
        const api = (window as any).electronAPI;
        const path = savedFilePathRef.current;
        (async () => {
            // Moved to the server? Show it, pick up a save still waiting, offer a newer server version.
            const link = path ? await api?.linkGet?.(path) : null;
            if (link) {
                serverPathRef.current = link.serverPath;
                saveStatus.update(id, { serverPath: link.serverPath });
                const waiting = await api?.pendingRead?.(link.serverPath);
                // The copy on this computer is gone: never assume what's open (or the server) is the latest.
                const st0 = !initialData?.recovered ? await api?.linkStatus?.(path) : null;
                if (st0 && st0.localExists === false) {
                    const snaps = ((await api?.recoveryList?.()) || []).filter((m: any) => m.filePath && path && m.filePath.toLowerCase() === path.toLowerCase());
                    const newest = [
                        waiting ? { what: 'waiting to upload', at: waiting.meta.savedAt, load: async () => waiting.payload } : null,
                        snaps[0] ? { what: 'unsaved changes kept by AutoRecover', at: snaps[0].savedAt, load: async () => (await api.recoveryRead(snaps[0].key))?.payload } : null,
                    ].filter(Boolean).sort((a: any, b: any) => b.at - a.at)[0] as { what: string; at: number; load: () => Promise<string | undefined> } | undefined;
                    if (newest) {
                        const c = await askChoice<'open' | 'keep'>('The copy on this computer is missing',
                            <>This report’s file on this computer was deleted or moved. A newer version is kept on this computer ({newest.what}, {new Date(newest.at).toLocaleString()}). Open it? Saving then recreates the local copy and updates the server.</>,
                            [{ id: 'keep', label: 'Keep what’s open' }, { id: 'open', label: 'Open newer version', kind: 'primary' }]);
                        if (c === 'open') { const payload = await newest.load(); if (payload) { openProjectData({ payload, path, appType: optsRef.current.appType }); return; } }
                    } else if (st0.reachable && st0.exists) {
                        const c = await askChoice<'server' | 'keep'>('The copy on this computer is missing',
                            <>This report’s file on this computer was deleted or moved, and nothing newer is waiting on this computer. Restore it from the server copy?</>,
                            [{ id: 'keep', label: 'Keep what’s open' }, { id: 'server', label: 'Restore from server', kind: 'primary' }]);
                        if (c === 'server') {
                            const r = await api.linkAdopt(path, null);
                            if (r?.success && r.data) { openProjectData({ payload: r.data, path: r.localPath ?? path, appType: optsRef.current.appType, recovered: false }); return; }
                            toast(r?.error || 'The server copy can’t be read right now.', 'error');
                        }
                    }
                }
                if (waiting) {
                    heldRef.current = true; heldKeyRef.current = link.serverPath;
                    setServerSyncStatus('pending');
                    if (waiting.meta.status === 'conflict') showConflictRef.current();
                    else if (waiting.meta.status === 'missing') showMissingRef.current();
                    else {
                        pendingSyncRef.current = true;
                        saveStatus.held(id, { retry: () => manualSaveRef2.current(), nextRetryAt: Date.now() + RETRY_MS });
                    }
                }
                lockRef.current();
                if (!initialData?.recovered && !waiting) {
                    const st = await api?.linkStatus?.(path);
                    if (st?.reachable && st.serverChanged && !st.localChanged && (await askServerNewer(link.serverPath)) === 'open') {
                        const r = await api.linkAdopt(path, null);
                        if (r?.success && r.data) openProjectData({ payload: r.data, path: r.localPath ?? path, appType: optsRef.current.appType, recovered: false });
                        else if (r?.error) toast(r.error, 'error');
                    }
                }
                return;
            }
            // A local copy that was renamed or moved in File Explorer?
            const moved = path ? await api?.linkFindMoved?.(path) : null;
            if (moved) {
                const c = await askChoice<'yes' | 'no'>('Reconnect to the server copy?',
                    <>This file looks like the local copy of <span className="font-medium break-all">{moved.serverPath}</span>, renamed or moved on this computer. Keep saving it to the server too?</>,
                    [{ id: 'no', label: 'No, keep it separate' }, { id: 'yes', label: 'Reconnect', kind: 'primary' }]);
                if (c === 'yes') {
                    const r = await api.linkReconnect(moved.localPath, path);
                    if (r?.success) { serverPathRef.current = moved.serverPath; saveStatus.update(id, { serverPath: moved.serverPath }); lockRef.current(); }
                }
                return;
            }
            // A newer copy of this file saved on this computer while offline?
            const pending = path && !initialData?.recovered ? await api?.pendingRead?.(path) : null;
            if (pending && pending.meta.status === 'conflict') {
                // Someone else saved the server file while this computer's save was waiting.
                const choice = await askServerChanged(path!);
                if (choice === 'mine') {
                    const r = await api.writeToFile(pending.payload, path, true);
                    if (r?.success) {
                        await api.pendingClear?.(path);
                        if (r.theirsKeptAs) toast(`Saved. Their version was kept as ${baseName(r.theirsKeptAs)}.`, 'info');
                        openProjectData({ payload: pending.payload, path, appType: optsRef.current.appType, recovered: false });
                    } else toast(r?.error || 'Could not save to the server.', 'error');
                } else if (choice === 'theirs') {
                    const r = await api.linkAdopt(path, pending.payload);
                    await api.pendingClear?.(path);
                    if (r?.mineKeptAs) toast(`Your version was kept as ${baseName(r.mineKeptAs)}.`, 'info');
                }
                return;
            }
            lockRef.current();
            if (pending) {
                const choice = await askPendingCopy(pending.meta);
                if (choice === 'newer') openProjectData({ payload: pending.payload, path, appType: optsRef.current.appType });
                else if (choice === 'discard') { await api?.pendingClear?.(path); clearPendingSave(path); }
                return;
            }
            if (takeStalePendingWarning(path)) {
                toast('Heads up — the last save attempt for this project may not have completed before the app closed. Save again to make sure your latest changes are on disk.', 'info');
            }
        })().catch(() => {});
        return () => {
            saveStatus.unregister(id);
            // Leaving the editor (saved, or the user chose Don't Save): the AutoRecover copy isn't needed.
            api?.recoveryClear?.(recoveryIdRef.current);
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        // A report with no file (e.g. a new day copied from a moved one) isn't on the server either.
        if (!savedFilePathRef.current) serverPathRef.current = null;
        saveStatus.update(docIdRef.current, { path: savedFilePathRef.current, serverPath: serverPathRef.current, dirty: isDirty, autosave: autosaveEnabled });
    });

    const markSaved = (genAtStart: number, date: string | null | undefined) => {
        // isDirtyRef is updated now too, so code awaiting the save sees it straight away.
        if (editGenRef.current === genAtStart) { setIsDirty(false); isDirtyRef.current = false; } else saveAgainRef.current = true;
        if (date !== undefined) fileDateRef.current = date ?? null;
        dateWarnedRef.current = false;
        pendingSyncRef.current = false;
        syncFailureCountRef.current = 0;
        clearPendingSave(savedFilePathRef.current);
        const api = (window as any).electronAPI;
        if (heldRef.current && (heldKeyRef.current || savedFilePathRef.current)) api?.pendingClear?.(heldKeyRef.current || savedFilePathRef.current);
        heldRef.current = false;
        heldKeyRef.current = null;
        if (!isDirtyRef.current) api?.recoveryClear?.(recoveryIdRef.current);
        setServerSyncStatus('synced');
        setFileSynced(true);
        setAutosaveEnabled(true);
        setLastSyncedAt(new Date());
        setJustSaved(true);
        if (justSavedTimeoutRef.current) clearTimeout(justSavedTimeoutRef.current);
        justSavedTimeoutRef.current = setTimeout(() => setJustSaved(false), 2500);
    };
    /** The local copy was saved but the server copy wasn't updated (offline, or it needs a choice). */
    const markLocalSaved = (genAtStart: number, date: string | null | undefined) => {
        if (editGenRef.current === genAtStart) { setIsDirty(false); isDirtyRef.current = false; } else saveAgainRef.current = true;
        if (date !== undefined) fileDateRef.current = date ?? null;
        dateWarnedRef.current = false;
        if (!isDirtyRef.current) (window as any).electronAPI?.recoveryClear?.(recoveryIdRef.current);
        setServerSyncStatus('pending');
        setFileSynced(true);
        setAutosaveEnabled(true);
        setLastSyncedAt(new Date());
    };
    useEffect(() => () => { if (justSavedTimeoutRef.current) clearTimeout(justSavedTimeoutRef.current); }, []);

    const recordRecent = async (s: S, filePath: string) => {
        rememberFilePath(projectTimestampRef.current ?? (detachedRef.current ? null : initialData?.timestamp), filePath);
        try {
            const ts = await optsRef.current.updateRecent(s, filePath, projectTimestampRef.current ?? undefined);
            if (ts) { projectTimestampRef.current = ts; rememberFilePath(ts, filePath); }
        } catch (err) {
            console.warn('Recent projects update failed (file was saved):', err);
        }
    };

    /** Save to the linked file, or ask where to save the first time. */
    const performSave = async (snapshot?: S): Promise<void> => {
        if (readOnlyRef.current && savedFilePathRef.current) {
            if (manualSaveRef.current) toast(`Opened read-only — ${readOnlyRef.current.user} has this open. Use “Edit anyway” in the status bar, or Save As.`, 'info');
            return;
        }
        if (isSavingRef.current) { saveAgainRef.current = true; return; }
        isSavingRef.current = true;
        const o = optsRef.current;
        const s = snapshot ?? o.getSnapshot();
        const manual = manualSaveRef.current;
        const genAtStart = editGenRef.current;
        const id = docIdRef.current;
        setIsSyncing(true);
        let started = false;
        let payload: string | null = null;
        let writingTo: string | null = null;
        try {
            let filePath = savedFilePathRef.current;
            const date = o.getDate?.(s);
            // Date changed since this file was saved? Never replace another day's report without asking.
            let newDayFrom: string | null = null;
            if (filePath && o.getDate && fileDateRef.current?.trim() && !sameDay(fileDateRef.current, date)) {
                if (!manual) {
                    if (!dateWarnedRef.current) { dateWarnedRef.current = true; toast('The date was changed, so autosave is paused. Press Save to save it as a new file or update the original.', 'info'); }
                    return;
                }
                const choice = await askDateChange(fileDateRef.current, date || '');
                if (choice === 'cancel') return;
                if (choice === 'new') { newDayFrom = filePath; filePath = null; }
            }

            payload = await o.buildFile(s);
            { const bad = validateReport(o.appType, payload); if (bad) throw invalid(bad); }
            const api = (window as any).electronAPI;
            if (!api?.saveProject) throw new Error('Save is unavailable — please restart the app.');
            saveStatus.started(id); started = true;

            // Moved to the server: local copy first, then the server file (serverLinks.mjs).
            const link = filePath && api.linkedSave ? await api.linkGet?.(filePath) : null;
            if (link && filePath) {
                const force = forceServerRef.current;
                forceServerRef.current = false;
                const r = await api.linkedSave(filePath, payload, force, { appType: o.appType, label: o.label, title: o.title(s), filePath });
                if (!r?.local?.success) throw new Error(r?.local?.error || 'Could not save the local copy on this computer.');
                serverPathRef.current = r.serverPath ?? link.serverPath;
                await recordRecent(s, filePath);
                const d = o.getDate ? (date ?? null) : undefined;
                if (r.server === 'saved') {
                    markSaved(genAtStart, d);
                    saveStatus.succeeded(id, { path: filePath, network: true, verified: r.verified });
                    if (r.theirsKeptAs) toast(`Saved. Their version was kept on the server as ${baseName(r.theirsKeptAs)}.`, 'info');
                    else if (manual) toast('Saved ✓');
                    return;
                }
                markLocalSaved(genAtStart, d);
                const serverPath = serverPathRef.current!;
                if (r.server === 'unreachable') {
                    // Already recorded on this computer by the save itself; it uploads when the server can be reached.
                    heldRef.current = true; heldKeyRef.current = serverPath;
                    if ((r as any).paused && manual) toast('Saving to the server is paused (Settings). Your save is on this computer and will upload when it’s turned back on.', 'info');
                    pendingSyncRef.current = true;
                    syncFailureCountRef.current += 1;
                    saveStatus.held(id, { retry: () => manualSaveRef2.current(), nextRetryAt: Date.now() + RETRY_MS });
                    if (manual) toast('Saved on this computer — it will be saved to the server when it can be reached.', 'info');
                } else if (r.server === 'conflict') {
                    pendingSyncRef.current = false;
                    showConflictRef.current(manual);
                } else if (r.server === 'missing') {
                    pendingSyncRef.current = false;
                    showMissingRef.current(manual);
                } else {
                    throw new Error(r.error || 'Could not save to the server.');
                }
                return;
            }

            let result: { success?: boolean; path?: string; error?: string; network?: boolean; verified?: boolean } | undefined;
            if (!filePath) {
                result = await api.saveProject(payload, siblingPath(newDayFrom, o.fileName(s)));
                if (!result?.path) {
                    if (result?.error) throw new Error(result.error);
                    saveStatus.cancelled(id);
                    return; // the user closed the Save dialog
                }
                filePath = result.path;
                savedFilePathRef.current = filePath;
                if (newDayFrom) { projectTimestampRef.current = null; detachedRef.current = true; } // new file = new Recent entry
            } else if (api.writeToFile) {
                writingTo = filePath;
                const force = forceServerRef.current;
                forceServerRef.current = false;
                result = await api.writeToFile(payload, filePath, force);
                if (!result?.success && (result as any)?.code === 'ECONFLICT') {
                    // Someone else saved this file since it was opened (or there's no record of which
                    // version was opened): keep this version safe on the PC and ask.
                    unknownBaseRef.current = !!(result as any)?.unknownBase;
                    await api.pendingSave?.(filePath, { appType: o.appType, label: o.label, title: o.title(s), filePath }, payload).catch(() => null);
                    heldRef.current = true; heldKeyRef.current = filePath;
                    await recordRecent(s, filePath);
                    markLocalSaved(genAtStart, o.getDate ? (date ?? null) : undefined);
                    pendingSyncRef.current = false;
                    showConflictRef.current(manual);
                    return;
                }
                if (!result?.success && (result as any)?.code === 'EMISSING') {
                    // The server file this report came from is gone: keep this version on the PC and ask.
                    await api.pendingSave?.(filePath, { appType: o.appType, label: o.label, title: o.title(s), filePath }, payload).catch(() => null);
                    heldRef.current = true; heldKeyRef.current = filePath;
                    markLocalSaved(genAtStart, o.getDate ? (date ?? null) : undefined);
                    pendingSyncRef.current = false;
                    showMissingRef.current(manual);
                    return;
                }
                if (!result?.success) throw Object.assign(new Error(result?.error || 'Could not write to file'), { code: (result as any)?.code });
                if ((result as any)?.theirsKeptAs) toast(`Saved. Their version was kept as ${baseName((result as any).theirsKeptAs)}.`, 'info');
            } else {
                // Older main process without write-to-file: fall back to the dialog.
                result = await api.saveProject(payload, filePath);
                if (!result?.path) {
                    if (result?.error) throw new Error(result.error);
                    saveStatus.cancelled(id);
                    return;
                }
                filePath = result.path;
                savedFilePathRef.current = filePath;
            }

            await recordRecent(s, filePath!);
            markSaved(genAtStart, o.getDate ? (date ?? null) : undefined);
            saveStatus.succeeded(id, { path: filePath!, network: result?.network, verified: result?.verified });
            if (manual) toast('Saved ✓');
        } catch (e) {
            console.error('Save failed:', e);
            const message = e instanceof Error ? e.message : 'Please try again.';
            const api = (window as any).electronAPI;
            if ((e as any)?.code === 'EINVALID') {
                // Broken report data: don't write it and don't keep retrying; the editor still has the work.
                saveStatus.failed(id, { error: `${message} Your changes are still open here.`, retry: () => { manualSaveRef.current = true; performSave().finally(() => { manualSaveRef.current = false; }); }, nextRetryAt: null, alert: true });
                return;
            }
            // Couldn't write the report's file (offline / server down): keep this save on the PC.
            const held = writingTo && payload != null && api?.pendingSave
                ? await api.pendingSave(writingTo, { appType: o.appType, label: o.label, title: o.title(s), filePath: writingTo }, payload).catch(() => null)
                : null;
            // Permission, full disk, unsafe folder: retrying won't help until something changes — say why.
            const needsAction = ['ENOCREATE', 'EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EVERIFY', 'EPROTOCOL'].includes((e as any)?.code);
            if (held?.success && needsAction) {
                heldRef.current = true; heldKeyRef.current = writingTo;
                pendingSyncRef.current = false;
                if (editGenRef.current === genAtStart) { setIsDirty(false); isDirtyRef.current = false; }
                saveStatus.failed(id, {
                    error: `${message} Your changes are kept on this computer.`,
                    retry: () => { manualSaveRef.current = true; performSave().finally(() => { manualSaveRef.current = false; }); },
                    nextRetryAt: null, alert: true,
                });
            } else if (held?.success) {
                heldRef.current = true;
                heldKeyRef.current = writingTo;
                pendingSyncRef.current = true;
                setServerSyncStatus('pending');
                syncFailureCountRef.current += 1;
                if (editGenRef.current === genAtStart) { setIsDirty(false); isDirtyRef.current = false; }
                api?.recoveryClear?.(recoveryIdRef.current);
                saveStatus.held(id, {
                    retry: () => { manualSaveRef.current = true; performSave().finally(() => { manualSaveRef.current = false; }); },
                    nextRetryAt: Date.now() + RETRY_MS,
                });
                if (manual) toast('Saved on this computer — it will be saved to the server when it can be reached.', 'info');
            } else if (savedFilePathRef.current) {
                // Linked file: keep the changes, retry every 30 s, remember it across restarts.
                pendingSyncRef.current = true;
                setServerSyncStatus('pending');
                syncFailureCountRef.current += 1;
                markPendingSave(savedFilePathRef.current);
                saveStatus.failed(id, {
                    error: message,
                    retry: () => { manualSaveRef.current = true; performSave().finally(() => { manualSaveRef.current = false; }); },
                    nextRetryAt: Date.now() + RETRY_MS,
                    // Brief blips (a network drive reconnecting) retry quietly; a Save the user pressed,
                    // or a second failure in a row, opens the alert.
                    alert: manual || syncFailureCountRef.current >= 2,
                });
            } else if (started) {
                saveStatus.failed(id, { error: message, retry: () => { manualSaveRef.current = true; performSave().finally(() => { manualSaveRef.current = false; }); }, nextRetryAt: null, alert: true });
            } else {
                toast(`Save failed — ${message}`, 'error');
            }
        } finally {
            isSavingRef.current = false;
            setIsSyncing(false);
            if (saveAgainRef.current) {
                saveAgainRef.current = false;
                setTimeout(() => { performSaveRef.current(); }, 0);
            }
        }
    };
    const performSaveRef = useRef(performSave);
    performSaveRef.current = performSave;

    /** Save As: always asks where; the report then belongs to the new file. */
    const saveAs = async (snapshot?: S): Promise<void> => {
        if (isSavingRef.current) { toast('Saving… try Save As again in a moment.', 'info'); return; }
        isSavingRef.current = true;
        const o = optsRef.current;
        const s = snapshot ?? o.getSnapshot();
        const genAtStart = editGenRef.current;
        const id = docIdRef.current;
        try {
            const payload = await o.buildFile(s);
            { const bad = validateReport(o.appType, payload); if (bad) { toast(`Not saved: ${bad}`, 'error'); return; } }
            const name = (o.saveAsFileName ?? o.fileName)(s);
            const api = (window as any).electronAPI;
            if (!api?.saveProject) {
                // Browser fallback: download the file.
                const blob = new Blob([payload], { type: 'application/json;charset=utf-8;' });
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.setAttribute('download', name);
                document.body.appendChild(link); link.click(); document.body.removeChild(link);
                URL.revokeObjectURL(link.href);
                return;
            }
            const oldPath = savedFilePathRef.current;
            saveStatus.started(id);
            const result = await api.saveProject(payload, oldPath || name);
            if (!result?.path) {
                if (result?.error) throw new Error(result.error);
                saveStatus.cancelled(id);
                return;
            }
            clearPendingSave(oldPath);
            savedFilePathRef.current = result.path;
            // The new file is a separate report: it isn't linked to the old one's server copy.
            serverPathRef.current = null;
            saveStatus.update(id, { serverPath: null });
            projectTimestampRef.current = null; // the new file gets its own Recent Projects entry
            detachedRef.current = true;
            await recordRecent(s, result.path);
            markSaved(genAtStart, o.getDate ? (o.getDate(s) ?? null) : undefined);
            saveStatus.succeeded(id, { path: result.path, network: result.network, verified: result.verified });
            if (result.network) toastWithAction('Saved to the server. Keep a copy on this computer for offline work?', 'Keep a copy', () => { keepLocalCopyRef.current(); });
            else toast('Saved ✓');
        } catch (e) {
            console.error('Save As failed:', e);
            const message = e instanceof Error ? e.message : 'Please try again.';
            saveStatus.failed(id, { error: message, retry: () => { saveAs(); }, nextRetryAt: null, alert: true });
        } finally {
            isSavingRef.current = false;
        }
    };

    /** Save pressed by the user (Ctrl+S / Save button): runs the date check, shows "Saved ✓". */
    const manualSave = async (snapshot?: S) => {
        if (isSavingRef.current) { saveAgainRef.current = true; toast('Saving… your latest changes will be saved right after.', 'info'); return; }
        manualSaveRef.current = true;
        try { await performSave(snapshot); } finally { manualSaveRef.current = false; }
    };

    const keepLocalCopyRef = useRef(async () => {});
    keepLocalCopyRef.current = () => keepLocalCopy();
    const manualSaveRef2 = useRef(() => {});
    manualSaveRef2.current = () => { manualSave(); };

    /** Server copy changed by someone else: keep mine (theirs kept as a copy) or use theirs (mine kept as a copy). */
    const resolveConflict = async () => {
        const path = savedFilePathRef.current, serverPath = serverPathRef.current || path;
        if (!path || !serverPath) return;
        const choice = await askServerChanged(serverPath, unknownBaseRef.current);
        unknownBaseRef.current = false;
        if (choice === 'mine') { forceServerRef.current = true; isDirtyRef.current = true; await manualSave(); }
        else if (choice === 'theirs') {
            const o = optsRef.current;
            const mine = await o.buildFile(o.getSnapshot());
            const r = await (window as any).electronAPI?.linkAdopt?.(path, mine);
            if (r?.success && r.data) {
                if (r.mineKeptAs) toast(`Your version was kept on this computer as ${baseName(r.mineKeptAs)}.`, 'info');
                isDirtyRef.current = false; setIsDirty(false);
                clearPendingSave(path); // the waiting copy was withdrawn with this choice (serverLinks.retireWaiting)
                openProjectData({ payload: r.data, path: r.localPath ?? path, appType: o.appType, recovered: false });
            } else toast(r?.error || 'The server copy can’t be read right now. Try again when connected.', 'error');
        }
    };
    const resolveConflictRef = useRef(resolveConflict);
    resolveConflictRef.current = resolveConflict;
    /** Show "someone else changed it" in the status bar; ask straight away after a Save the user pressed. */
    const showConflictRef = useRef((ask?: boolean) => {});
    const unknownBaseRef = useRef(false); // the conflict is "no record of the opened version", not a known change
    showConflictRef.current = (ask?: boolean) => {
        saveStatus.needsAttention(docIdRef.current, { message: 'Conflict · choose a version (saved on this computer)', action: 'Choose…', resolve: () => { resolveConflictRef.current(); } });
        if (ask) setTimeout(() => resolveConflictRef.current(), 0);
    };

    /** Server file moved or deleted: choose a new server location, or keep the report on this computer only. */
    const resolveMissing = async () => {
        const path = savedFilePathRef.current, serverPath = serverPathRef.current;
        if (!path) return;
        if (!serverPath) {
            // Saved straight to the server, and that file is gone: choose where to save it now.
            const choice = await askServerMissing(path);
            if (choice !== 'later') await saveAs();
            return;
        }
        const choice = await askServerMissing(serverPath);
        if (choice === 'relocate') await moveToServer(true);
        else if (choice === 'local') {
            await (window as any).electronAPI?.linkUnlink?.(path);
            serverPathRef.current = null;
            saveStatus.update(docIdRef.current, { serverPath: null });
            await manualSave();
        }
    };
    const resolveMissingRef = useRef(resolveMissing);
    resolveMissingRef.current = resolveMissing;
    const showMissingRef = useRef((ask?: boolean) => {});
    showMissingRef.current = (ask?: boolean) => {
        saveStatus.needsAttention(docIdRef.current, { message: 'Server file missing (saved on this computer)', action: 'Choose…', resolve: () => { resolveMissingRef.current(); } });
        if (ask) setTimeout(() => resolveMissingRef.current(), 0);
    };

    // ─── Open-file lock (shared reports) ───────────────────────────────────────
    const acquireLock = async (force = false) => {
        const o = optsRef.current, api = (window as any).electronAPI;
        if (!o.lockWhileOpen || !api?.lockAcquire) return;
        const path = savedFilePathRef.current;
        if (!path) return;
        const target = serverPathRef.current || ((await api.isNetworkPath?.(path)) ? path : null);
        if (!target) return;
        if (lockedPathRef.current && lockedPathRef.current !== target) { api.lockRelease?.(lockedPathRef.current); lockedPathRef.current = null; }
        const r = await api.lockAcquire(target, force);
        if (r?.acquired) {
            lockedPathRef.current = target;
            if (readOnlyRef.current) { readOnlyRef.current = null; saveStatus.succeeded(docIdRef.current, { path, network: true }); }
            if (r.replacedStale && r.replacedStale.machine !== undefined && !force) {
                const who = r.replacedStale.user;
                if (who) console.info(`Replaced an old lock left by ${who} on ${r.replacedStale.machine}.`);
            }
        } else if (r?.heldBy) {
            const since = new Date(r.heldBy.since).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            const c = await askChoice<'readonly' | 'edit'>('This report is open on another computer',
                <><span className="font-medium">{r.heldBy.user}</span> has had it open on <span className="font-medium">{r.heldBy.machine}</span> since {since}. If you both edit it, one of you will be asked which version to keep.</>,
                [{ id: 'readonly', label: 'Open read-only' }, { id: 'edit', label: 'Edit anyway', kind: 'primary' }]);
            if (c === 'edit') return acquireLock(true);
            readOnlyRef.current = r.heldBy;
            saveStatus.needsAttention(docIdRef.current, { message: `read-only — open on ${r.heldBy.user}’s computer`, action: 'Edit anyway', resolve: () => { acquireLock(true); } });
        } else if (r?.offline) {
            lockRetryRef.current = true; // try again when the server is back
        }
    };
    const lockRetryRef = useRef(false);
    const lockRef = useRef(() => {});
    lockRef.current = () => { acquireLock(); };
    useEffect(() => {
        const t = setInterval(() => { if (lockRetryRef.current && !lockedPathRef.current) { lockRetryRef.current = false; lockRef.current(); } }, 60_000);
        return () => {
            clearInterval(t);
            if (lockedPathRef.current) (window as any).electronAPI?.lockRelease?.(lockedPathRef.current);
        };
    }, []);

    // ─── Background catch-up results for this report ──────────────────────────
    useEffect(() => {
        const api = (window as any).electronAPI;
        if (!api?.onCatchUpEvent) return;
        const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
        return api.onCatchUpEvent((ev: { type: string; targetPath?: string }) => {
            const mine = same(ev.targetPath, serverPathRef.current) || same(ev.targetPath, savedFilePathRef.current);
            if (!mine) return;
            if (ev.type === 'uploaded') {
                heldRef.current = false; heldKeyRef.current = null; pendingSyncRef.current = false;
                setServerSyncStatus('synced');
                saveStatus.succeeded(docIdRef.current, { path: savedFilePathRef.current!, network: true, verified: true });
            } else if (ev.type === 'conflict') { pendingSyncRef.current = false; showConflictRef.current(); }
            else if (ev.type === 'missing') { pendingSyncRef.current = false; showMissingRef.current(); }
        });
    }, []);

    /**
     * Move to server: copy this report to a server folder the user picks (checked after writing),
     * and keep the file on this computer as its local copy for offline work. Later saves update both.
     */
    const moveToServer = async (relocate = false) => {
        const api = (window as any).electronAPI;
        if (!api?.moveToServer || !api?.chooseServerTarget) { toast('Move to server needs the desktop app.', 'error'); return; }
        // The report needs to be saved on this computer first.
        if (!savedFilePathRef.current || isDirtyRef.current) {
            await manualSave();
            if (!savedFilePathRef.current || isDirtyRef.current) return;
        }
        const localPath = savedFilePathRef.current!;
        const existing = await api.linkGet?.(localPath);
        if (existing && !relocate) { toast(`Already on the server: ${existing.serverPath}`, 'info'); return; }
        if (!existing && !relocate && (await api.isNetworkPath?.(localPath))) {
            // Already saved straight to the server: offer a copy on this computer for offline work instead.
            await keepLocalCopy();
            return;
        }
        const o = optsRef.current;
        const s = o.getSnapshot();
        let folders: Record<string, string> = {};
        try { folders = JSON.parse(localStorage.getItem(SERVER_FOLDERS_KEY) || '{}'); } catch { /* ignore */ }
        const key = o.projectKey?.(s)?.trim();
        const lastFolder = (key && folders[key]) || folders['*'];
        const target = await api.chooseServerTarget(lastFolder ? `${lastFolder}\\${baseName(localPath)}` : baseName(localPath));
        if (!target) return;
        const id = docIdRef.current;
        const payload = await o.buildFile(s);
        { const bad = validateReport(o.appType, payload); if (bad) { toast(`Not moved: ${bad}`, 'error'); return; } }
        saveStatus.started(id);
        const call = (mode?: 'replace' | 'keepBoth') => relocate ? api.linkRelink(localPath, target, payload) : api.moveToServer(localPath, target, payload, mode);
        let r = await call();
        if (r?.exists) {
            // Offer Replace only when the file there is an older copy of this same report.
            const there = await api.readFile?.(target).catch(() => null);
            const mine = reportIdentity(payload);
            const same = !!(there?.success && there.data && mine && reportIdentity(there.data) === mine);
            const c = await askNameTaken(baseName(target), same);
            if (c === 'cancel') { saveStatus.cancelled(id); return; }
            r = await call(c);
        }
        if (!r?.success) {
            saveStatus.failed(id, { error: r?.error || 'Could not move the report to the server.', retry: () => { moveToServer(relocate); }, nextRetryAt: null, alert: true });
            return;
        }
        folders[key || '*'] = folderOf(target); folders['*'] = folderOf(target);
        try { localStorage.setItem(SERVER_FOLDERS_KEY, JSON.stringify(folders)); } catch { /* ignore */ }
        serverPathRef.current = r.serverPath;
        markSaved(editGenRef.current, o.getDate ? (o.getDate(s) ?? null) : undefined);
        saveStatus.update(id, { serverPath: r.serverPath });
        saveStatus.succeeded(id, { path: localPath, network: true, verified: r.verified });
        toast(`Moved to the server: ${r.serverPath}. A local copy stays on this computer for offline work.`);
        lockRef.current();
    };

    /**
     * "Keep a copy on this computer" for a report saved straight to the server: write a local copy,
     * link it, and work from it (saves update both; offline saves wait on this computer).
     */
    const keepLocalCopy = async () => {
        const api = (window as any).electronAPI;
        const serverPath = savedFilePathRef.current;
        if (!serverPath || !api?.linkLocalCopy) return;
        const target = await api.chooseServerTarget(baseName(serverPath), 'Keep a copy on this computer — choose a folder on this computer', 'Keep copy here');
        if (!target) return;
        if (await api.isNetworkPath?.(target)) { toast('Pick a folder on this computer (not the server) for the offline copy.', 'error'); return; }
        const o = optsRef.current;
        const payload = await o.buildFile(o.getSnapshot());
        { const bad = validateReport(o.appType, payload); if (bad) { toast(`Not copied: ${bad}`, 'error'); return; } }
        const r = await api.linkLocalCopy(serverPath, target, payload);
        if (!r?.success) { toast(r?.error || 'Couldn’t make the copy on this computer.', 'error'); return; }
        savedFilePathRef.current = r.localPath;
        serverPathRef.current = serverPath;
        rememberFilePath(projectTimestampRef.current, r.localPath);
        saveStatus.update(docIdRef.current, { path: r.localPath, serverPath });
        toast('A copy is kept on this computer for offline work. Saves update both; offline saves upload when the server is back.');
    };

    /** File → Version history…: pick an earlier version; it opens as unsaved changes. */
    const showVersionHistory = async () => {
        const api = (window as any).electronAPI;
        const path = savedFilePathRef.current;
        if (!path || !api?.versionsList) { toast('Save the report first — version history starts with its first save.', 'info'); return; }
        const list = (await api.versionsList(path)) || [];
        const id = await askVersion(list);
        if (!id) return;
        const payload = await api.versionsRead(path, id);
        if (!payload) { toast('That version couldn’t be read.', 'error'); return; }
        const v = list.find((x: { id: string }) => x.id === id);
        openProjectData({ payload, path, appType: optsRef.current.appType, recovered: true });
        toast(`Opened the version from ${v ? new Date(v.savedAt).toLocaleString() : 'earlier'}. Press Save to make it the current version (the one it replaces stays in history).`, 'info');
    };

    /** Unlink from the current file (new day / new draft): the next Save asks where to save. */
    const detach = () => {
        serverPathRef.current = null;
        savedFilePathRef.current = null;
        projectTimestampRef.current = null;
        fileDateRef.current = null;
        detachedRef.current = true;
        pendingSyncRef.current = false;
        setServerSyncStatus('synced');
        setLastSyncedAt(null);
        setFileSynced(null);
        setAutosaveEnabled(false);
        setIsDirty(true);
    };

    // Retry a failed save every 30 s until it works.
    useEffect(() => {
        const t = setInterval(() => {
            if (pendingSyncRef.current && savedFilePathRef.current && !isSavingRef.current) performSaveRef.current();
        }, RETRY_MS);
        return () => clearInterval(t);
    }, []);

    // Autosave unsaved changes at the chosen interval.
    useEffect(() => {
        const t = setInterval(() => {
            // Like Word: autosave only for a report that already has a file (never pops up the Save dialog).
            if (isDirtyRef.current && autosaveEnabledRef.current && savedFilePathRef.current && !isSavingRef.current && !readOnlyRef.current) {
                const a = optsRef.current.onAutosave;
                if (a) a(); else performSaveRef.current();
            }
        }, autosaveIntervalMs);
        return () => clearInterval(t);
    }, [autosaveIntervalMs]);

    // AutoRecover: keep a copy of unsaved changes a few seconds after editing pauses, and at
    // least once a minute during long stretches of editing (only when something changed).
    const lastSnapGenRef = useRef(-1);
    const snappingRef = useRef(false);
    const snapshot = async () => {
        const api = (window as any).electronAPI;
        if (!api?.recoverySave || !isDirtyRef.current || snappingRef.current || isSavingRef.current) return;
        if (lastSnapGenRef.current === editGenRef.current) return;
        snappingRef.current = true;
        const gen = editGenRef.current;
        try {
            const o = optsRef.current;
            const s = o.getSnapshot();
            const payload = await o.buildFile(s);
            const r = await api.recoverySave(recoveryIdRef.current, { appType: o.appType, label: o.label, title: o.title(s), filePath: savedFilePathRef.current }, payload);
            if (r?.success) lastSnapGenRef.current = gen;
        } catch (err) {
            console.warn('AutoRecover snapshot failed:', err);
        } finally { snappingRef.current = false; }
    };
    const snapshotRef = useRef(snapshot);
    snapshotRef.current = snapshot;
    useEffect(() => {
        const t = setInterval(() => snapshotRef.current(), AUTORECOVER_MS);
        return () => clearInterval(t);
    }, []);
    useEffect(() => {
        if (!isDirty) return;
        const t = setTimeout(() => snapshotRef.current(), AUTORECOVER_PAUSE_MS);
        return () => clearTimeout(t);
    }, [isDirty, ...opts.watch]); // eslint-disable-line react-hooks/exhaustive-deps

    /** The user chose Don't Save: drop the AutoRecover copy (closing the window may skip unmount). */
    const discardRecovery = () => { (window as any).electronAPI?.recoveryClear?.(recoveryIdRef.current); };

    const setAutosaveInterval = (ms: number) => {
        setAutosaveIntervalMs(ms);
        try { localStorage.setItem(AUTOSAVE_INTERVAL_KEY, String(Math.round(ms / 1000))); } catch { /* ignore */ }
    };

    return {
        // actions
        performSave, manualSave, saveAs, detach, setAutosaveInterval, discardRecovery, heldRef, moveToServer, serverPathRef,
        keepLocalCopy, showVersionHistory,
        // state (same names the editors already used)
        isDirty, setIsDirty, isDirtyRef,
        autosaveEnabled, setAutosaveEnabled, autosaveEnabledRef, autosaveIntervalMs, setAutosaveIntervalMs,
        fileSynced, setFileSynced, isSyncing, lastSyncedAt, setLastSyncedAt, justSaved,
        serverSyncStatus, setServerSyncStatus,
        savedFilePathRef, projectTimestampRef, fileDateRef, detachedRef, manualSaveRef, dateWarnedRef,
        isSavingRef, pendingSyncRef, syncFailureCountRef, editGenRef, saveAgainRef,
    };
}
