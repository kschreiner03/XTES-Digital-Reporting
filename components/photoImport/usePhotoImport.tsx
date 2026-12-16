// Combining photos from other reports into a photo log: Recent Projects, project
// files and DFR / SaskPower DFR PDFs → as-built photo picker (day summary, tags,
// duplicate checks) → merged into the log by date. Plus "Sort by date" with Undo
// and a Gallery view. Used by the Photo Log editor (which replaced Combined Log).
import React, { useEffect, useRef, useState } from 'react';
import { usePhotoGallery, orderLabel } from './usePhotoGallery';
import type { PhotoData } from '../../types';
import { CloseIcon, DocumentDuplicateIcon, FolderArrowDownIcon } from '../icons';
import { retrieveImage, retrieveProject } from '../db';
import type { RecentProject } from '../LandingPage';
import AsBuiltPhotoBrowser from '../AsBuiltPhotoBrowser';
import { toast } from '../Toast';
import {
    buildSourceReport, parseLooseDate, dayKeyFromTs,
    sortByReportOrder, placeIncoming,
    type SourceReport, type BrowserPhoto, type PhotoOrder,
} from '../combinedLogUtils';
import { mapPool, urlToBlob, hashBlob, analyzeImage, yieldToUi, blobToDataUrl, revokeBlobUrl } from '../imageImportUtils';
import { isSamePhoto, type PhotoFingerprint } from '../photoMatch';

const RECENT_PROJECTS_KEY = 'xtec_recent_projects';
/** Recent project types that have photos to import (combinedLog = older Combined Log files). */
const IMPORTABLE_TYPES = ['photoLog', 'combinedLog', 'dfrStandard', 'dfrSaskpower'];

/** Only real photo fields go into the log — picker labels (flags, tags, identity, hashes…) never do. */
const toLogPhoto = (p: BrowserPhoto, id: number, imageUrl: string): PhotoData => ({
    id,
    photoNumber: p.photoNumber,
    date: p.date,
    location: p.location,
    description: p.description,
    imageUrl,
    ...(p.direction !== undefined ? { direction: p.direction } : {}),
    ...(p.isMap ? { isMap: true } : {}),
    ...(p.inlineComments ? { inlineComments: p.inlineComments } : {}),
    ...(p.highlights ? { highlights: p.highlights } : {}),
});

const ImportProjectsModal: React.FC<{
    isOpen: boolean;
    onClose: () => void;
    onImport: (selectedProjects: RecentProject[]) => void;
    currentProjectTimestamp: number | null;
}> = ({ isOpen, onClose, onImport, currentProjectTimestamp }) => {
    const [projects, setProjects] = useState<RecentProject[]>([]);
    const [selected, setSelected] = useState<Set<number>>(new Set());

    useEffect(() => {
        if (!isOpen) return;
        let all: RecentProject[] = [];
        try { all = JSON.parse(localStorage.getItem(RECENT_PROJECTS_KEY) || '[]'); } catch { /* ignore */ }
        setProjects(all.filter(p => IMPORTABLE_TYPES.includes(p.type) && p.timestamp !== currentProjectTimestamp));
        setSelected(new Set());
    }, [isOpen, currentProjectTimestamp]);

    if (!isOpen) return null;
    const toggle = (ts: number) => setSelected(prev => { const n = new Set(prev); n.has(ts) ? n.delete(ts) : n.add(ts); return n; });

    return (
        <div data-over-picker className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[80]">
            <div className="xtec-report-card p-6 max-w-2xl w-full max-h-[80vh] flex flex-col transition-colors duration-200">
                <div className="flex justify-between items-center border-b dark:border-white/5 pb-3 mb-4">
                    <h2 className="text-xl font-bold text-gray-800 dark:text-white">Import Photos from Projects</h2>
                    <button onClick={onClose} className="text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"><CloseIcon /></button>
                </div>
                <p className="text-gray-600 dark:text-gray-300 mb-4">Select DFRs and photo logs to bring photos in from.</p>
                <div className="flex-grow overflow-y-auto border dark:border-white/5 rounded-md p-2 bg-gray-50 dark:bg-white/5">
                    {projects.length > 0 ? (
                        <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                            {projects.map(p => (
                                <li key={p.timestamp} className="p-3 flex items-center">
                                    <input type="checkbox" id={`proj-${p.timestamp}`} checked={selected.has(p.timestamp)} onChange={() => toggle(p.timestamp)}
                                        className="h-5 w-5 rounded border-gray-300 text-[#007D8C] focus:ring-[#007D8C]" />
                                    <label htmlFor={`proj-${p.timestamp}`} className="ml-3 flex-grow cursor-pointer">
                                        <p className="font-semibold text-gray-800 dark:text-gray-200">{p.name}</p>
                                        <p className="text-sm text-gray-500 dark:text-gray-400">Project #: {p.projectNumber} | Last updated: {new Date(p.timestamp).toLocaleDateString()}</p>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                            <p>No compatible recent projects found.</p>
                            <p className="text-sm mt-2">Create and save some DFRs or Photo Logs to see them here.</p>
                        </div>
                    )}
                </div>
                <div className="mt-6 flex justify-end gap-3">
                    <button onClick={onClose} className="bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 dark:text-white text-gray-800 font-bold py-2 px-4 rounded-lg">Cancel</button>
                    <button onClick={() => { onImport(projects.filter(p => selected.has(p.timestamp))); onClose(); }}
                        className="bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded-lg" disabled={selected.size === 0}>
                        Import ({selected.size})
                    </button>
                </div>
            </div>
        </div>
    );
};

interface Options {
    photosDataRef: React.MutableRefObject<PhotoData[]>;
    setPhotosData: React.Dispatch<React.SetStateAction<PhotoData[]>>;
    renumberPhotos: (photos: PhotoData[]) => PhotoData[];
    /** Called after the photo list changes (mark dirty / unsynced). */
    onChanged: () => void;
    /** Show a busy message, or hide it with null. */
    setBusy: (message: string | null) => void;
    currentProjectTimestamp: number | null;
}

export const usePhotoImport = ({ photosDataRef, setPhotosData, renumberPhotos, onChanged, setBusy, currentProjectTimestamp }: Options) => {
    const [isImportModalOpen, setIsImportModalOpen] = useState(false);
    const [browserReports, setBrowserReportsState] = useState<SourceReport[] | null>(null);
    /** Reports open in the picker right now (more can be added before importing). */
    const browserReportsRef = useRef<SourceReport[] | null>(null);
    const setBrowserReports = (r: SourceReport[] | null) => { browserReportsRef.current = r; setBrowserReportsState(r); };
    /** Next source index, so photos from reports added later get keys that never clash. */
    const nextSourceIndex = () => browserReportsRef.current?.length ?? 0;
    const { viewBar, gallery, viewMode, sortBy, sortByDate } = usePhotoGallery({ photosDataRef, setPhotosData, renumberPhotos, onChanged });
    const fileInputRef = useRef<HTMLInputElement>(null);
    /** Exact + perceptual hashes of images already in the log, keyed by imageUrl, so repeat imports don't re-hash. */
    const logHashCacheRef = useRef(new Map<string, Omit<PhotoFingerprint, 'day'>>());

    const releaseBrowserImages = (reports: SourceReport[] | null) => {
        reports?.forEach(r => r.photos.forEach(p => { revokeBlobUrl(p.imageUrl); revokeBlobUrl(p.thumbUrl); }));
    };

    /** Blob-URL images + thumbnails for the picker, with duplicate marking against the log and across reports. */
    const prepareReportsForBrowser = async (reports: SourceReport[], alreadyOpen: SourceReport[] = []) => {
        setBusy('Checking photos already in this log…');
        const analyse = async (blob: Blob, keepThumb: boolean) => {
            const [sha, a] = await Promise.all([hashBlob(blob), analyzeImage(blob)]);
            if (a && !keepThumb) revokeBlobUrl(a.thumbUrl);
            return { print: { sha, ph: a?.ph, fp: a?.fp, aspect: a?.aspect } as Omit<PhotoFingerprint, 'day'>, thumbUrl: keepThumb ? a?.thumbUrl : undefined };
        };
        const logPrints: PhotoFingerprint[] = [];
        await mapPool(photosDataRef.current.filter(p => p.imageUrl), 2, async p => {
            const url = p.imageUrl!;
            let h = logHashCacheRef.current.get(url);
            if (!h) {
                try { h = (await analyse(await urlToBlob(url), false)).print; logHashCacheRef.current.set(url, h); } catch { /* unreadable: skip */ }
                await yieldToUi();
            }
            if (h) logPrints.push({ ...h, day: dayKeyFromTs(parseLooseDate(p.date)) });
        });

        let failed = 0;
        const prepared = await mapPool(reports.flatMap(r => r.photos), 2, async (p): Promise<BrowserPhoto | null> => {
            try {
                let src: string | null | undefined = p.imageUrl;
                if (!src && p.imageId) src = await retrieveImage(p.imageId);
                if (!src) { failed++; return null; }
                const blob = await urlToBlob(src);
                const imageUrl = src.startsWith('blob:') ? src : URL.createObjectURL(blob);
                const { print, thumbUrl } = await analyse(blob, true);
                await yieldToUi();
                return { ...p, imageUrl, hash: print.sha, phash: print.ph, fp: print.fp, aspect: print.aspect, thumbUrl };
            } catch (e) {
                console.warn('Could not load photo for import', e);
                failed++;
                return null;
            }
        }, (done, total) => setBusy(`Preparing photos… ${done} of ${total}`));

        const byKey = new Map(prepared.filter((p): p is BrowserPhoto => !!p).map(p => [p.key, p]));
        // Photos already in the picker count too, so adding the same report twice marks its copies.
        const seen: PhotoFingerprint[] = alreadyOpen.flatMap(r => r.photos.map(p => ({ sha: p.hash, ph: p.phash, fp: p.fp, aspect: p.aspect, day: p.dayKey })));
        const out = reports.map(r => ({
            ...r,
            photos: r.photos.flatMap(orig => {
                const p = byKey.get(orig.key);
                if (!p) return [];
                const me: PhotoFingerprint = { sha: p.hash, ph: p.phash, fp: p.fp, aspect: p.aspect, day: p.dayKey };
                if (logPrints.some(o => isSamePhoto(me, o))) p.duplicateOf = 'log';
                else if (seen.some(o => isSamePhoto(me, o))) p.duplicateOf = 'import';
                seen.push(me);
                return [p];
            }),
        }));
        return { reports: out, failed };
    };

    /** Opens the picker, or adds to it if it's already open (selections there are kept). */
    const openBrowserWith = async (reports: SourceReport[]) => {
        if (reports.every(r => r.photos.length === 0)) { toast('No photos found in the selected reports.', 'error'); return; }
        const open = browserReportsRef.current;
        const { reports: ready, failed } = await prepareReportsForBrowser(reports, open ?? []);
        if (failed > 0) toast(`${failed} photo${failed === 1 ? '' : 's'} couldn't be loaded and were skipped`, 'info');
        if (ready.every(r => r.photos.length === 0)) { releaseBrowserImages(ready); return; }
        if (open) {
            const added = ready.reduce((n, r) => n + r.photos.length, 0);
            setBrowserReports([...open, ...ready]);
            toast(`Added ${added} photo${added === 1 ? '' : 's'} from ${ready.length} report${ready.length === 1 ? '' : 's'}`, 'success');
        } else {
            setBrowserReports(ready);
        }
    };

    const importProjects = async (selectedProjects: RecentProject[]) => {
        setIsImportModalOpen(false);
        try {
            const reports: SourceReport[] = [];
            for (let i = 0; i < selectedProjects.length; i++) {
                const proj = selectedProjects[i];
                setBusy(`Loading reports… ${i + 1} of ${selectedProjects.length}`);
                const report = buildSourceReport(await retrieveProject(proj.timestamp), proj.name, nextSourceIndex() + reports.length);
                if (report) reports.push(report);
            }
            await openBrowserWith(reports);
        } catch (e) {
            console.error('Import failed', e);
            toast('Failed to import some projects.', 'error');
        } finally {
            setBusy(null);
        }
    };

    const closeBrowser = () => { releaseBrowserImages(browserReports); setBrowserReports(null); };

    /** Picked photos → self-contained data URLs, placed in the log in the chosen order. */
    const addingRef = useRef(false);
    const addFromBrowser = async (picked: BrowserPhoto[], order: PhotoOrder = 'date') => {
        if (addingRef.current) return; // already adding this selection
        if (order === 'report') picked = sortByReportOrder(picked);
        // Never add the exact same image file twice: not a copy already in the log, nor two copies from this pick.
        const inLog = new Set<string>();
        photosDataRef.current.forEach(p => { const sha = p.imageUrl && logHashCacheRef.current.get(p.imageUrl)?.sha; if (sha) inLog.add(sha); });
        const pickedSha = new Set<string>();
        const before = picked.length;
        picked = picked.filter(p => {
            if (!p.hash) return true;
            if (inLog.has(p.hash) || pickedSha.has(p.hash)) return false;
            pickedSha.add(p.hash);
            return true;
        });
        const skippedCopies = before - picked.length;
        if (picked.length === 0) {
            if (skippedCopies) toast(`Those photo${skippedCopies === 1 ? ' is' : 's are'} already in the log`, 'info');
            closeBrowser();
            return;
        }
        addingRef.current = true;
        setBusy('Adding photos…');
        try {
            let failed = 0;
            const converted = await mapPool(picked, 2, async p => {
                try {
                    const dataUrl = await blobToDataUrl(await urlToBlob(p.imageUrl!));
                    if (p.hash) logHashCacheRef.current.set(dataUrl, { sha: p.hash, ph: p.phash, fp: p.fp, aspect: p.aspect });
                    return { p, dataUrl };
                } catch { failed++; return null; }
            }, (done, total) => setBusy(`Adding photos… ${done} of ${total}`));
            const ok = converted.filter((x): x is { p: BrowserPhoto; dataUrl: string } => !!x);
            setPhotosData(prev => {
                let nextId = prev.length > 0 ? Math.max(...prev.map(item => item.id)) + 1 : 1;
                const incoming = ok.map(({ p, dataUrl }) => toLogPhoto(p, nextId++, dataUrl));
                return renumberPhotos(placeIncoming(prev, incoming, order));
            });
            onChanged();
            toast(`Added ${ok.length} photo${ok.length === 1 ? '' : 's'} ${order === 'date' ? 'by date' : `at the end, ${orderLabel(order)}`}` + (skippedCopies ? ` · skipped ${skippedCopies} exact cop${skippedCopies === 1 ? 'y' : 'ies'}` : '') + (failed ? ` · ${failed} failed` : ''), failed ? 'info' : 'success');
        } finally {
            addingRef.current = false;
            setBusy(null);
            closeBrowser();
        }
    };

    /** Project files (JSON text) and DFR PDFs (bytes, or data:application/pdf from the desktop dialog). */
    const processFiles = async (fileContents: (string | Uint8Array)[], fileNames?: string[]) => {
        const problems: string[] = [];
        let skippedPageTotal = 0, skippedPdfCount = 0, skippedSafety = false;
        try {
            const reports: SourceReport[] = [];
            for (let i = 0; i < fileContents.length; i++) {
                const content = fileContents[i];
                const name = fileNames?.[i] || `File ${i + 1}`;
                setBusy(`Reading files… ${i + 1} of ${fileContents.length}`);
                try {
                    const pdfBytes = content instanceof Uint8Array ? content : content.startsWith('data:application/pdf') ? null : undefined;
                    if (pdfBytes !== undefined) {
                        const { loadPdfReport, pdfDataUrlToBytes, isPdfBytes, ScannedPdfError } = await import('../pdfReportImport');
                        const bytes = pdfBytes ?? pdfDataUrlToBytes(content as string);
                        if (!isPdfBytes(bytes)) { problems.push(`${name} isn't a valid PDF`); continue; }
                        setBusy(`Reading PDF ${name}…`);
                        try {
                            const { report, entriesWithoutImage, skippedPages } = await loadPdfReport(bytes, name, nextSourceIndex() + reports.length);
                            if (skippedPages.count > 0) { skippedPageTotal += skippedPages.count; skippedPdfCount++; skippedSafety ||= skippedPages.looksLikeSafetyForms; }
                            if (report.photos.length === 0 && report.sections.length === 0) problems.push(`${name}: nothing readable found`);
                            else reports.push(report);
                            if (entriesWithoutImage > 0) problems.push(`${name}: ${entriesWithoutImage} photo entr${entriesWithoutImage === 1 ? 'y' : 'ies'} had no image`);
                        } catch (e) {
                            if (e instanceof ScannedPdfError) problems.push(`${name} is a scanned PDF (no readable text)`);
                            else { console.error('PDF import failed', e); problems.push(`${name} couldn't be read`); }
                        }
                        continue;
                    }
                    const report = buildSourceReport(JSON.parse(content as string), name, nextSourceIndex() + reports.length);
                    if (report) reports.push(report);
                    else problems.push(`${name} has no photos`);
                } catch (e) {
                    console.error('Error parsing a file', e);
                    problems.push(`${name} isn't a valid project file`);
                }
            }
            if (skippedPageTotal > 0) {
                const what = skippedSafety ? 'tailgate / safety forms' : 'not part of the reports';
                toast(`Skipped ${skippedPageTotal} attached page${skippedPageTotal === 1 ? '' : 's'} in ${skippedPdfCount} PDF${skippedPdfCount === 1 ? '' : 's'} (${what})`, 'info');
            }
            if (problems.length) toast(problems.slice(0, 5).join(' · ') + (problems.length > 5 ? ` · and ${problems.length - 5} more` : ''), 'info');
            if (reports.length) await openBrowserWith(reports);
        } catch (e) {
            console.error('Import process failed', e);
            toast('An error occurred while importing files.', 'error');
        } finally {
            setBusy(null);
        }
    };

    const importFromFiles = async () => {
        // @ts-ignore
        const api = window.electronAPI;
        if (api?.loadMultipleProjects) {
            const result = await api.loadMultipleProjects();
            if (result.success && result.data) await processFiles(result.data, result.names);
            else if (result.error) toast(`Couldn't open the selected files: ${result.error}`, 'error');
        } else {
            fileInputRef.current?.click();
        }
    };

    const onFileInput = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = event.target.files;
        if (!files || files.length === 0) return;
        const contents: (string | Uint8Array)[] = [], names: string[] = [];
        for (const f of Array.from(files)) {
            contents.push(f.name.toLowerCase().endsWith('.pdf') ? new Uint8Array(await f.arrayBuffer()) : await f.text());
            names.push(f.name);
        }
        await processFiles(contents, names);
        event.target.value = '';
    };

    const openRecentImport = () => setIsImportModalOpen(true);

    /** Modals + picker + hidden file input; render once anywhere in the editor. */
    const importUi = (
        <>
            <input type="file" ref={fileInputRef} onChange={onFileInput} style={{ display: 'none' }} accept=".plog,.dfr,.spdfr,.clog,.json,.pdf" multiple />
            <ImportProjectsModal isOpen={isImportModalOpen} onClose={() => setIsImportModalOpen(false)} onImport={importProjects} currentProjectTimestamp={currentProjectTimestamp} />
            {browserReports && <AsBuiltPhotoBrowser reports={browserReports} onClose={closeBrowser} onImport={addFromBrowser}
                onAddReports={src => src === 'recent' ? setIsImportModalOpen(true) : importFromFiles()} />}
        </>
    );

    /** Menu items for an Open / Import dropdown. */
    const importMenuItems = (close: () => void) => (
        <>
            <button onClick={() => { close(); openRecentImport(); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2">
                <DocumentDuplicateIcon className="h-4 w-4 flex-shrink-0" /> Import photos from Recent Projects
            </button>
            <button onClick={() => { close(); importFromFiles(); }}
                className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-2">
                <FolderArrowDownIcon className="h-4 w-4 flex-shrink-0" /> Import photos from Files <span className="text-xs text-gray-400">(incl. DFR PDFs)</span>
            </button>
        </>
    );

    return { importUi, importMenuItems, viewBar, gallery, viewMode, openRecentImport, importFromFiles, sortByDate, sortBy };
};
