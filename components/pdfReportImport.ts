import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PhotoData } from '../types';
import { extractPageLayouts, parseReportLayout, type ParsedPdfPhoto, type PageLayout } from './pdfReportParser';
import { listEmbeddedImages, matchPageImages } from './pdfEmbeddedImages';
import { sourceReportFromParts, reportIdentity, type SourceReport } from './combinedLogUtils';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export { ScannedPdfError } from './pdfReportParser';

/** True for bytes that start with the PDF signature "%PDF". */
export const isPdfBytes = (bytes: Uint8Array) =>
    bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

export const pdfDataUrlToBytes = (dataUrl: string): Uint8Array => {
    const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
};

const MAX_PHOTO_PX = 1280;
/** Embedded JPEGs up to this size are taken over byte-for-byte; bigger ones (full phone photos) are downscaled. */
const MAX_LOSSLESS_PX = 2048;

const canvasToBlob = (canvas: HTMLCanvasElement): Promise<Blob | null> =>
    new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));

/**
 * The original JPEG for each photo, when the PDF holds it unchanged (the app's
 * own exports do): no re-compression. Keyed by photo index.
 */
export const losslessPhotos = (photos: ParsedPdfPhoto[], layouts: PageLayout[], embedded: Awaited<ReturnType<typeof listEmbeddedImages>>): Map<number, Uint8Array> => {
    const out = new Map<number, Uint8Array>();
    const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
    const perPage = new Map<number, (Uint8Array | null)[] | null>();
    photos.forEach((p, i) => {
        if (!perPage.has(p.page)) perPage.set(p.page, matchPageImages(layouts[p.page]?.images ?? [], embedded[p.page]));
        const jpegs = perPage.get(p.page);
        if (!jpegs) return;
        const j = (layouts[p.page]?.images ?? []).findIndex(r => near(r.x, p.rect.x) && near(r.y, p.rect.y) && near(r.w, p.rect.w) && near(r.h, p.rect.h));
        const jpeg = j >= 0 ? jpegs[j] : null;
        if (!jpeg) return;
        const { srcW, srcH, w, h } = p.rect;
        if (Math.max(srcW, srcH) > MAX_LOSSLESS_PX) return;
        // Shown un-rotated and un-stretched (a rotated or squashed placement must be rendered)
        if (w <= 0 || h <= 0 || Math.abs(srcW / srcH - w / h) > 0.03 * (srcW / srcH)) return;
        out.set(i, jpeg);
    });
    return out;
};

/**
 * Photos the PDF holds as plain JPEGs are taken over unchanged. The rest: render
 * each page that has them once, at roughly the embedded image's own resolution,
 * and crop them out. Returns blob: URLs keyed by photo index.
 */
const cropPhotos = async (doc: any, photos: ParsedPdfPhoto[], lossless: Map<number, Uint8Array>): Promise<Map<number, string>> => {
    const out = new Map<number, string>();
    const byPage = new Map<number, number[]>();
    photos.forEach((p, i) => {
        const jpeg = lossless.get(i);
        if (jpeg) out.set(i, URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })));
        else byPage.set(p.page, [...(byPage.get(p.page) ?? []), i]);
    });

    for (const [pageIndex, idxs] of byPage) {
        const page = await doc.getPage(pageIndex + 1);
        // Render at the embedded image's resolution, but never larger than ~1280 px
        // on a photo's long side (the app's own photos are 1024 px). Phone photos
        // embedded at full size would otherwise make huge page bitmaps.
        const want = Math.max(...idxs.map(i => (photos[i].rect.srcW || 0) / Math.max(1, photos[i].rect.w)));
        const cap = Math.min(...idxs.map(i => MAX_PHOTO_PX / Math.max(1, photos[i].rect.w, photos[i].rect.h)));
        const scale = Math.max(1.5, Math.min(want || 2, cap, 4));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;

        for (const i of idxs) {
            const r = photos[i].rect;
            const crop = document.createElement('canvas');
            crop.width = Math.max(1, Math.round(r.w * scale));
            crop.height = Math.max(1, Math.round(r.h * scale));
            crop.getContext('2d')!.drawImage(canvas, r.x * scale, r.y * scale, r.w * scale, r.h * scale, 0, 0, crop.width, crop.height);
            const blob = await canvasToBlob(crop);
            if (blob) out.set(i, URL.createObjectURL(blob));
            crop.width = crop.height = 0;
        }
        canvas.width = canvas.height = 0; // free the page bitmap
        page.cleanup();
        await new Promise(r => setTimeout(r, 0)); // let the window repaint between pages
    }
    return out;
};

const KIND_LABEL = { 'DFR': 'DFR (PDF)', 'SaskPower DFR': 'SaskPower DFR (PDF)', 'PDF': 'PDF' } as const;

/**
 * Read an exported DFR / SaskPower DFR PDF into a SourceReport for the as-built picker.
 * Throws ScannedPdfError for image-only PDFs.
 */
export const loadPdfReport = async (bytes: Uint8Array, fileName: string, sourceIndex: number): Promise<{ report: SourceReport; entriesWithoutImage: number; skippedPages: { count: number; looksLikeSafetyForms: boolean }; losslessCount: number }> => {
    const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
    try {
        const layouts = await extractPageLayouts(doc, pdfjsLib.OPS as any);
        const parsed = parseReportLayout(layouts);
        const lossless = parsed.photos.length ? losslessPhotos(parsed.photos, layouts, await listEmbeddedImages(bytes)) : new Map();
        const urls = await cropPhotos(doc, parsed.photos, lossless);

        const photos: PhotoData[] = [];
        parsed.photos.forEach((p, i) => {
            const imageUrl = urls.get(i);
            if (!imageUrl) return;
            photos.push({
                id: photos.length + 1,
                photoNumber: p.photoNumber || (p.isMap ? 'Map' : String(photos.length + 1)),
                isMap: p.isMap,
                direction: p.direction,
                date: p.date,
                location: p.location,
                description: p.description,
                imageUrl,
            });
        });

        const report = sourceReportFromParts({
            name: parsed.header.projectName || fileName.replace(/\.pdf$/i, ''),
            kind: KIND_LABEL[parsed.kind],
            headerDate: parsed.header.date,
            sections: parsed.sections.map(s => ({ ...s, highlighted: [] })),
            photos,
            identity: reportIdentity(parsed.header, fileName),
        }, sourceIndex);
        return { report, entriesWithoutImage: parsed.entriesWithoutImage, skippedPages: parsed.skippedPages, losslessCount: lossless.size };
    } finally {
        doc.destroy();
    }
};
