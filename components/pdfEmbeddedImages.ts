// Lossless photo extraction from PDFs.
//
// When the app exports a DFR / photo log to PDF, each photo's JPEG is embedded
// as-is (a DCTDecode image). Reading it back by rendering the page and saving a
// new JPEG would compress the photo a second time. Instead, pull the original
// JPEG bytes straight out of the PDF: same file, no quality lost.
//
// For each page this lists the images in the order they are drawn (following
// form XObjects, as pdf.js does), so they can be matched one-to-one with the
// image placements pdf.js reports. Anything that isn't a plain JPEG (PNG-style
// images, masks, CMYK/inverted, inline images) is listed as `jpeg: null` so the
// order still lines up and that photo falls back to rendering.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFNumber, PDFStream, decodePDFRawStream } from 'pdf-lib';

export interface EmbeddedImage {
    width: number;
    height: number;
    /** Original JPEG file bytes, or null when the image can't be taken over losslessly. */
    jpeg: Uint8Array | null;
}

const latin1 = (bytes: Uint8Array) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    return s;
};

const streamBytes = (s: unknown): Uint8Array | null => {
    try {
        if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
        if (s instanceof PDFStream) return s.getContents();
    } catch { /* unsupported filter */ }
    return null;
};

const nameOf = (v: unknown) => (v instanceof PDFName ? v.decodeText() : undefined);
const num = (v: unknown) => (v instanceof PDFNumber ? v.asNumber() : 0);

/** A plain RGB/grey JPEG that a browser will show exactly as the PDF does. */
const plainJpeg = (s: PDFRawStream): Uint8Array | null => {
    const d = s.dict;
    const filter = d.lookup(PDFName.of('Filter'));
    const filters = filter instanceof PDFArray ? filter.asArray().map(nameOf) : [nameOf(filter)];
    if (filters.length !== 1 || filters[0] !== 'DCTDecode') return null;
    if (d.has(PDFName.of('SMask')) || d.has(PDFName.of('Mask')) || d.has(PDFName.of('Decode'))) return null;
    const cs = nameOf(d.lookup(PDFName.of('ColorSpace')));
    if (cs !== 'DeviceRGB' && cs !== 'DeviceGray') return null;
    const bytes = s.contents;
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    return bytes;
};

// "/Name Do" (draw an XObject) and "BI" (inline image), in drawing order.
const DRAW_OPS = /\/([^\s/[\]()<>{}%]+)\s+Do\b|(?:^|\s)BI\s/;

const walk = (content: Uint8Array, resources: PDFDict | undefined, out: EmbeddedImage[], depth: number) => {
    if (depth > 8) return;
    const xobjects = resources?.lookup(PDFName.of('XObject'));
    const text = latin1(content);
    // A fresh regex per call: forms recurse into walk(), so a shared one would lose its place.
    const ops = new RegExp(DRAW_OPS.source, 'g');
    for (let m: RegExpExecArray | null; (m = ops.exec(text));) {
        if (!m[1]) { out.push({ width: 0, height: 0, jpeg: null }); continue; } // inline image
        const xo = xobjects instanceof PDFDict ? xobjects.lookup(PDFName.of(m[1])) : undefined;
        if (!(xo instanceof PDFRawStream)) continue;
        const subtype = nameOf(xo.dict.lookup(PDFName.of('Subtype')));
        if (subtype === 'Image') {
            if (xo.dict.lookup(PDFName.of('ImageMask'))?.toString() === 'true') continue; // pdf.js draws masks with a different op
            out.push({ width: num(xo.dict.lookup(PDFName.of('Width'))), height: num(xo.dict.lookup(PDFName.of('Height'))), jpeg: plainJpeg(xo) });
        } else if (subtype === 'Form') {
            const inner = streamBytes(xo);
            const res = xo.dict.lookup(PDFName.of('Resources'));
            if (inner) walk(inner, res instanceof PDFDict ? res : resources, out, depth + 1);
        }
    }
};

/** Images per page (0-based page index), in drawing order. Never throws: an unreadable PDF gives []. */
export const listEmbeddedImages = async (pdfBytes: Uint8Array): Promise<EmbeddedImage[][]> => {
    try {
        const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
        return doc.getPages().map(page => {
            const out: EmbeddedImage[] = [];
            try {
                const contents = page.node.Contents();
                const parts = contents instanceof PDFArray ? contents.asArray().map(r => page.doc.context.lookup(r)) : [contents];
                const chunks = parts.map(streamBytes).filter((b): b is Uint8Array => !!b);
                const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length + 1, 0));
                let at = 0;
                for (const c of chunks) { joined.set(c, at); at += c.length; joined[at++] = 0x0a; }
                const res = page.node.Resources();
                walk(joined, res instanceof PDFDict ? res : undefined, out, 0);
            } catch { /* leave this page empty: its photos fall back to rendering */ }
            return out;
        });
    } catch {
        return [];
    }
};

/**
 * Line up pdf.js's image placements on a page with the embedded images.
 * Only trusted when the counts match and every pixel size matches; otherwise
 * returns null and the page's photos are rendered as before.
 */
export const matchPageImages = <R extends { srcW: number; srcH: number }>(placements: R[], embedded: EmbeddedImage[] | undefined): (Uint8Array | null)[] | null => {
    if (!embedded || embedded.length !== placements.length) return null;
    for (let i = 0; i < placements.length; i++) {
        const e = embedded[i];
        if (e.width > 0 && (e.width !== placements[i].srcW || e.height !== placements[i].srcH)) return null;
    }
    return embedded.map(e => e.jpeg);
};
