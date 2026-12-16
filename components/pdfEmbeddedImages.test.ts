// @vitest-environment node
// Photos read back from an app-exported PDF must be the exact JPEG that went in
// (no second compression). The PDFs here are made with jsPDF, the same way the
// app's PDF export does, and read with pdf.js the same way the importer does.
import { describe, it, expect, beforeAll } from 'vitest';
import { jsPDF } from 'jspdf';
import { PDFDocument } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { listEmbeddedImages, matchPageImages } from './pdfEmbeddedImages';
import { extractPageLayouts } from './pdfReportParser';

const jpeg = (w: number, h: number, hue: number): Uint8Array => {
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, `hsl(${hue},70%,40%)`); g.addColorStop(1, `hsl(${hue + 90},60%,70%)`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff'; ctx.fillRect(w / 4, h / 4, w / 3, h / 5);
    return new Uint8Array(c.toBuffer('image/jpeg', 80));
};
const png = (w: number, h: number) => new Uint8Array(createCanvas(w, h).toBuffer('image/png'));
const dataUrl = (bytes: Uint8Array, type: string) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const same = (a: Uint8Array | null, b: Uint8Array) => !!a && a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

/** Placements as the importer sees them (pdf.js). */
const placements = async (bytes: Uint8Array) => {
    const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useWorkerFetch: false }).promise;
    try { return (await extractPageLayouts(doc, pdfjs.OPS as any)).map(l => l.images); }
    finally { await doc.destroy(); }
};

describe('lossless photos from PDFs', () => {
    let a: Uint8Array, b: Uint8Array, map: Uint8Array;
    beforeAll(() => { a = jpeg(1024, 768, 10); b = jpeg(1024, 768, 200); map = jpeg(800, 1000, 120); });

    it('app-style export (jsPDF): every photo comes back byte-for-byte identical', async () => {
        const doc = new jsPDF({ unit: 'mm', format: 'letter' });
        doc.text('Photo 1', 20, 20); doc.addImage(dataUrl(a, 'image/jpeg'), 'JPEG', 20, 25, 120, 90);
        doc.text('Photo 2', 20, 130); doc.addImage(dataUrl(b, 'image/jpeg'), 'JPEG', 20, 135, 120, 90);
        doc.addPage(); doc.addImage(dataUrl(map, 'image/jpeg'), 'JPEG', 20, 20, 80, 100);
        const pdf = new Uint8Array(doc.output('arraybuffer'));

        const embedded = await listEmbeddedImages(pdf);
        const placed = await placements(pdf);
        const page1 = matchPageImages(placed[0], embedded[0]);
        const page2 = matchPageImages(placed[1], embedded[1]);
        expect(page1).not.toBeNull();
        expect(same(page1![0], a)).toBe(true);
        expect(same(page1![1], b)).toBe(true);
        expect(same(page2![0], map)).toBe(true);
    });

    it('the same photo used twice is matched to both placements', async () => {
        const doc = new jsPDF({ unit: 'mm', format: 'letter' });
        doc.addImage(dataUrl(a, 'image/jpeg'), 'JPEG', 20, 25, 120, 90);
        doc.addImage(dataUrl(a, 'image/jpeg'), 'JPEG', 20, 135, 120, 90);
        const pdf = new Uint8Array(doc.output('arraybuffer'));
        const m = matchPageImages((await placements(pdf))[0], (await listEmbeddedImages(pdf))[0]);
        expect(m?.length).toBe(2);
        expect(same(m![0], a) && same(m![1], a)).toBe(true);
    });

    it('PNG images are not taken over (they fall back to rendering), order still lines up', async () => {
        const doc = new jsPDF({ unit: 'mm', format: 'letter' });
        doc.addImage(dataUrl(png(400, 300), 'image/png'), 'PNG', 20, 25, 120, 90);
        doc.addImage(dataUrl(b, 'image/jpeg'), 'JPEG', 20, 135, 120, 90);
        const pdf = new Uint8Array(doc.output('arraybuffer'));
        const m = matchPageImages((await placements(pdf))[0], (await listEmbeddedImages(pdf))[0]);
        expect(m).not.toBeNull();
        expect(m![0]).toBeNull();
        expect(same(m![1], b)).toBe(true);
    });

    it('photos inside form XObjects (other PDF tools) are found in drawing order', async () => {
        // Build with pdf-lib: page draws a form, and the form draws the photo.
        const pdfDoc = await PDFDocument.create();
        const page = pdfDoc.addPage([612, 792]);
        const img = await pdfDoc.embedJpg(a);
        const img2 = await pdfDoc.embedJpg(b);
        page.drawImage(img2, { x: 50, y: 50, width: 200, height: 150 });
        const form = await pdfDoc.embedPage(await (async () => {
            const tmp = await PDFDocument.create();
            const p = tmp.addPage([612, 792]);
            p.drawImage(await tmp.embedJpg(a), { x: 50, y: 400, width: 300, height: 225 });
            const [embedded] = await pdfDoc.copyPages(tmp, [0]);
            return embedded;
        })());
        page.drawPage(form, { x: 0, y: 0 });
        void img;
        const pdf = await pdfDoc.save();
        const m = matchPageImages((await placements(pdf))[0], (await listEmbeddedImages(pdf))[0]);
        expect(m).not.toBeNull();
        expect(same(m![0], b)).toBe(true);
        expect(same(m![1], a)).toBe(true);
    });

    it('mismatched counts or sizes are not trusted', () => {
        const e = [{ width: 1024, height: 768, jpeg: a }];
        expect(matchPageImages([], e)).toBeNull();
        expect(matchPageImages([{ srcW: 800, srcH: 600 }], e)).toBeNull();
        expect(matchPageImages([{ srcW: 1024, srcH: 768 }], undefined)).toBeNull();
        expect(matchPageImages([{ srcW: 1024, srcH: 768 }], e)).toEqual([a]);
    });

    it('a broken PDF gives no images instead of throwing', async () => {
        expect(await listEmbeddedImages(new Uint8Array([1, 2, 3]))).toEqual([]);
    });
});
