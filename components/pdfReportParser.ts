// Reads the layout of a DFR / SaskPower DFR PDF (as exported by this app) back
// into header fields, report sections and photo entries.
//
// No DOM here: extractPageLayouts works with pdf.js in the browser and in Node
// (tests), and parseReportLayout is pure. Image pixels are handled separately
// in pdfReportImport.ts.

export interface PdfTextItem { str: string; x: number; y: number; w: number; font: string; }
/** Placement of an image on the page, in PDF points, top-left origin. srcW/srcH are the embedded pixel size. */
export interface PdfImageRect { x: number; y: number; w: number; h: number; srcW: number; srcH: number; }
export interface PageLayout { width: number; height: number; items: PdfTextItem[]; images: PdfImageRect[]; }

export interface ParsedPdfPhoto {
    page: number; // 0-based
    rect: PdfImageRect;
    photoNumber: string;
    isMap: boolean;
    direction: string;
    date: string;
    location: string;
    description: string;
}

export interface ParsedPdfReport {
    kind: 'DFR' | 'SaskPower DFR' | 'PDF';
    /** Which layout was recognised: this app's export, a SiteDocs form, or anything else. */
    format: 'app' | 'sitedocs' | 'other';
    header: { date: string; projectName: string; proponent: string; location: string; projectNumber: string; monitor: string };
    sections: { label: string; text: string }[];
    photos: ParsedPdfPhoto[];
    /** Photo entries whose image couldn't be found on the page. */
    entriesWithoutImage: number;
    /**
     * Pages that aren't part of the report itself — e.g. tailgate / hazard
     * assessment forms merged onto the end of a DFR. Their text and images are ignored.
     */
    skippedPages: { count: number; looksLikeSafetyForms: boolean };
}

export class ScannedPdfError extends Error {
    constructor() { super('This PDF looks like a scan (no readable text), so its photos and notes can\'t be separated.'); }
}

// ─── Extraction (pdf.js → plain layout) ──────────────────────────────────────

type Mat = number[];
const mul = (a: Mat, b: Mat): Mat => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
const apply = (m: Mat, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Pull text items and image placements from every page of a loaded pdf.js document. */
export const extractPageLayouts = async (doc: any, OPS: Record<string, number>): Promise<PageLayout[]> => {
    const pages: PageLayout[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const vp = page.getViewport({ scale: 1 });
        const vt: Mat = vp.transform;

        const tc = await page.getTextContent();
        const items: PdfTextItem[] = [];
        for (const it of tc.items as any[]) {
            if (!it.str || !it.str.trim()) continue;
            const [x, y] = apply(mul(vt, it.transform), 0, 0);
            items.push({ str: it.str, x, y, w: it.width ?? 0, font: it.fontName ?? '' });
        }

        const images: PdfImageRect[] = [];
        const ops = await page.getOperatorList();
        let ctm: Mat = [1, 0, 0, 1, 0, 0];
        const stack: Mat[] = [];
        for (let i = 0; i < ops.fnArray.length; i++) {
            const fn = ops.fnArray[i], args = ops.argsArray[i];
            if (fn === OPS.save) stack.push(ctm);
            else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
            else if (fn === OPS.transform) ctm = mul(ctm, args);
            // Images inside form XObjects are positioned by the form's own matrix
            else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = mul(ctm, args[0]); }
            else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
            else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
                const m = mul(vt, ctm);
                const pts = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)];
                const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
                const x = Math.min(...xs), y = Math.min(...ys);
                const srcW = typeof args?.[1] === 'number' ? args[1] : args?.[0]?.width ?? 0;
                const srcH = typeof args?.[2] === 'number' ? args[2] : args?.[0]?.height ?? 0;
                images.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, srcW, srcH });
            }
        }
        pages.push({ width: vp.width, height: vp.height, items, images });
        page.cleanup?.();
        await new Promise(r => setTimeout(r, 0)); // keep the window responsive on long PDFs
    }
    return pages;
};

// ─── Parsing (layout → report) ───────────────────────────────────────────────

const HEADER_LABELS = new Set([
    'DATE', 'PROPONENT', 'LOCATION', 'PROJECT #', 'MONITOR', 'ENV FILE', 'PROJECT NAME',      // standard DFR
    'PROJECT', 'ENV FILE NUMBER', 'X-TERRA PROJECT #', 'VENDOR',                              // SaskPower DFR
]);
const HEADER_LABEL_RE = /^([A-Z][A-Z0-9 #\-/]*):$/;
const TITLE_RE = /^(DAILY FIELD REPORT|PHOTOGRAPHIC LOG)$/i;
const FOOTER_RE = /^Page \d+ of \d+$/i;
// SaskPower checklist rows ("…Tailgate: Yes No NA") and the hours line: the ticks are drawn shapes, not text.
const SKIP_LINE_RE = /(:\s*Yes\s+No\s+NA$)|(^Total Hours Worked:)/i;
const KNOWN_HEADINGS = new Set([
    'Project Activities:', 'Communication:', 'Weather and Ground Conditions:',
    'Environmental Protection Measures & Mitigation:', 'Environmental Protection Measures and Mitigation:',
    'Wildlife Observations:', 'Further Restoration or Monitoring Required:',
    'Project Activities (detailed description with timestamps):', 'X-Terra Equipment Onsite:',
    'Future Monitoring Requirements:',
]);
const ENTRY_START_RE = /^(Photo|Map):\s*(.*)$/;
const ENTRY_FIELD_RE = /^(Direction|Date|Location|Description):\s*(.*)$/;

interface Line { y: number; x: number; text: string; bold: boolean; }

/** Join two wrapped lines; a word hyphenated across the break ("non-" / "compliance") is rejoined. */
const joinWrapped = (a: string, b: string) => (/[A-Za-z]-$/.test(a) && /^[A-Za-z]/.test(b) ? a + b : `${a} ${b}`);

/** Join text pieces on one line by their real spacing: ligature splits ("identi" "fi" "ed") touch, words don't. */
const joinItems = (its: PdfTextItem[]) => {
    let out = '';
    its.forEach((it, k) => {
        const str = it.str.replace(/\s+/g, ' ');
        if (k > 0) {
            const prev = its[k - 1];
            const gap = it.x - (prev.x + (prev.w || 0));
            const touching = prev.w > 0 && gap < 1.2 && !/\s$/.test(prev.str) && !/^\s/.test(it.str);
            if (!touching) out += ' ';
        }
        out += str;
    });
    return out.replace(/\s+/g, ' ').trim();
};

const buildLines = (items: PdfTextItem[], boldFonts: Set<string>): Line[] => {
    const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: { y: number; items: PdfTextItem[] }[] = [];
    for (const it of sorted) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(it.y - last.y) <= 2) last.items.push(it);
        else lines.push({ y: it.y, items: [it] });
    }
    return lines.map(l => {
        const its = l.items.sort((a, b) => a.x - b.x);
        return {
            y: l.y,
            x: its[0].x,
            text: joinItems(its),
            bold: boldFonts.size > 0 && its.every(i => boldFonts.has(i.font)),
        };
    });
};

/** Header labels and their values, read by position (SaskPower uses two columns). */
const readHeader = (items: PdfTextItem[]) => {
    const labels = items.filter(i => {
        const m = i.str.trim().match(HEADER_LABEL_RE);
        return m && HEADER_LABELS.has(m[1]);
    });
    const used = new Set<PdfTextItem>(labels);
    const values: Record<string, string> = {};
    for (const L of labels) {
        const name = L.str.trim().slice(0, -1);
        const rightBound = Math.min(Infinity, ...labels.filter(o => o.x > L.x + 40).map(o => o.x));
        const below = labels.filter(o => Math.abs(o.x - L.x) < 5 && o.y > L.y + 2).map(o => o.y);
        const nextY = below.length ? Math.min(...below) : L.y + 16;
        const vals = items
            .filter(i => !labels.includes(i) && i.x > L.x + 2 && i.x < rightBound && i.y >= L.y - 2 && i.y < nextY - 2)
            .sort((a, b) => a.y - b.y || a.x - b.x);
        vals.forEach(v => used.add(v));
        if (!(name in values)) values[name] = vals.map(v => v.str.trim()).join(' ').replace(/\s+/g, ' ').trim();
    }
    return { values, used, boldFonts: new Set(labels.map(l => l.font)) };
};

const cleanHeading = (t: string) => t.replace(/:$/, '').replace(/\s*\(.*\)\s*$/, '').trim();

const isBigImage = (r: PdfImageRect) => r.w >= 80 && r.h >= 60;
/** An image covering most of the page is a scanned page (e.g. a tailgate form), not a site photo. */
const isScannedPage = (r: PdfImageRect, p: PageLayout) => r.w * r.h > 0.45 * p.width * p.height;
const SAFETY_FORM_RE = /tailgate|hazard (assessment|identification)|FLHA|JSA|job safety|toolbox|safety meeting|pre-?job|permit to work|sign[- ]?in sheet/i;

// SiteDocs "Daily Field Report" forms: "Proponent:" etc. on the left, the answer far right on the same line.
const SITEDOCS_LABELS: Record<string, string> = {
    'proponent': 'PROPONENT', 'location': 'LOCATION', 'project name': 'PROJECT NAME',
    'x-terra project number': 'X-TERRA PROJECT #', 'project number': 'PROJECT #', 'environmental monitor': 'MONITOR',
    'vendor and foreman': 'VENDOR', 'env file number': 'ENV FILE NUMBER', 'date': 'DATE',
};
const WEEKDAY_TIMESTAMP_RE = /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s+([a-z]+ \d{1,2}(?:st|nd|rd|th)? \d{4})/i;
const FORM_ID_RE = /FORM ID\s*-\s*([0-9a-f-]{8,})/i;

const readSiteDocsHeader = (items: PdfTextItem[]) => {
    const lines = buildLines(items, new Set());
    const values: Record<string, string> = {};
    const used = new Set<PdfTextItem>();
    for (const it of items) {
        const m = it.str.trim().match(/^([A-Za-z][A-Za-z -]+):$/);
        const key = m && SITEDOCS_LABELS[m[1].toLowerCase()];
        if (!key || it.x > 120) continue;
        const vals = items.filter(v => v !== it && Math.abs(v.y - it.y) <= 3 && v.x > it.x + 90).sort((a, b) => a.x - b.x);
        if (!vals.length) continue;
        if (!(key in values)) values[key] = joinItems(vals);
        used.add(it); vals.forEach(v => used.add(v));
    }
    let title = '';
    for (const l of lines) {
        if (!values['DATE']) { const ts = l.text.match(WEEKDAY_TIMESTAMP_RE); if (ts) values['DATE'] = ts[1]; }
        if (!title && /^daily field report\b/i.test(l.text)) title = l.text;
    }
    return { values, used, title };
};

// Structural lines on SiteDocs / app pages that are never report content.
const STRUCTURAL_RE = /^(?:FORM ID\b|Information$|Project Details$|Additional Photos$|Label Instructions$|Daily Field Report\b|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s+[a-z]+ \d|[a-z]+ \d{1,2}(?:st|nd|rd|th)? \d{4},\s+\d{1,2}:\d{2}|-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}$)/i;
const END_OF_BODY_RE = /^(?:Signatures|Sign Off)$/i;
const KNOWN_HEADING_PREFIX = /^(?:future monitoring requirements|project activities|x-terra equipment onsite|weather and ground conditions|environmental protection measures|wildlife observations|communication|further restoration)\b.*:$/i;
const CHECKLIST_LEAD_RE = /^Yes\s+No\s+NA\b/i;
const NEW_ITEM_RE = /^(?:\d{1,2}[:h]\d{2}\b|\d{3,4}\s?[-–]|[-•*]|note\b)/i;
const ENDS_SENTENCE_RE = /[.!?:;]$/;
const ENDS_MIDWAY_RE = /(?:,|\b(?:and|or|the|a|an|to|of|for|with|in|on|at|by|from|as|that|which|was|were|is|are|be|been|into|onto|near|within))$/i;

/** Lines directly below an image in its column (SiteDocs photo grids put captions there). */
const captionBelow = (rect: PdfImageRect, items: PdfTextItem[], others: PdfImageRect[]) => {
    const bottom = rect.y + rect.h;
    const nextBelow = Math.min(Infinity, ...others.filter(o => o !== rect && o.y > bottom - 2 && o.x < rect.x + rect.w && o.x + o.w > rect.x).map(o => o.y));
    const col = items
        .filter(i => i.x >= rect.x - 6 && i.x < rect.x + rect.w - 4 && i.y > bottom && i.y < Math.min(bottom + 220, nextBelow))
        .sort((a, b) => a.y - b.y || a.x - b.x);
    const taken: PdfTextItem[] = [];
    let lastY = bottom;
    for (const it of col) {
        const gap = it.y - lastY;
        if (taken.length === 0 ? gap > 35 : gap > 22) break;
        taken.push(it);
        lastY = it.y;
    }
    const text = buildLines(taken, new Set()).map(l => l.text).reduce((acc, t) => (acc ? joinWrapped(acc, t) : t), '').replace(/\s+/g, ' ').trim();
    return { text, taken };
};

export const parseReportLayout = (pages: PageLayout[]): ParsedPdfReport => {
    const totalText = pages.reduce((n, p) => n + p.items.reduce((m, i) => m + i.str.trim().length, 0), 0);
    const anyFullPageImage = pages.some(p => p.images.some(r => r.w * r.h > 0.6 * p.width * p.height));
    if (totalText < 30 && anyFullPageImage) throw new ScannedPdfError();

    // Header (values from the first page that has one; header text removed from every page)
    let headerValues: Record<string, string> = {};
    const boldFonts = new Set<string>();
    const pageHeaders = pages.map(p => readHeader(p.items));
    for (const h of pageHeaders) {
        if (Object.keys(headerValues).length === 0 && Object.keys(h.values).length >= 2) headerValues = h.values;
    }
    // SiteDocs form header, when the app header isn't there
    const siteDocs = pages.map(p => readSiteDocsHeader(p.items));
    const sdFirst = siteDocs.find(h => Object.keys(h.values).length >= 2);
    let format: 'app' | 'sitedocs' | 'other' = Object.keys(headerValues).length ? 'app' : 'other';
    if (!Object.keys(headerValues).length && sdFirst) { headerValues = { ...sdFirst.values }; format = 'sitedocs'; }

    const pageItems = pages.map((p, i) => {
        const h = pageHeaders[i];
        h.boldFonts.forEach(f => boldFonts.add(f));
        const sd = format === 'sitedocs' ? siteDocs[i].used : new Set<PdfTextItem>();
        return p.items.filter(it => !h.used.has(it) && !sd.has(it));
    });

    // Every page this app exports repeats the report header. In a DFR, a page
    // without it was merged in afterwards (tailgates, hazard assessments, scans).
    const refLabels = format === 'app' ? Object.keys(headerValues) : [];
    const needed = Math.min(3, refLabels.length);
    // Same labels AND same values: an attached form may reuse "DATE:"/"LOCATION:", but not this report's values.
    const appHeaderOk = (i: number) =>
        refLabels.length === 0 ||
        Object.entries(pageHeaders[i].values).filter(([l, v]) => refLabels.includes(l) && v === headerValues[l]).length >= needed;
    // SiteDocs: each form has its own FORM ID; a page carrying a different one is an attached form (e.g. a tailgate).
    const formIds = pages.map(p => p.items.map(i => i.str.match(FORM_ID_RE)?.[1]).find(Boolean) ?? null);
    const reportFormId = format === 'sitedocs' ? formIds.find(Boolean) ?? null : null;
    const isReportPage = (i: number) => appHeaderOk(i) && (!reportFormId || !formIds[i] || formIds[i] === reportFormId);

    const labels = new Set(Object.keys(headerValues));
    const kind: ParsedPdfReport['kind'] =
        labels.has('VENDOR') || labels.has('X-TERRA PROJECT #') || labels.has('ENV FILE NUMBER') || /saskpower/i.test(sdFirst?.title ?? '') ? 'SaskPower DFR'
        : labels.has('PROJECT NAME') || labels.has('MONITOR') || format === 'sitedocs' ? 'DFR'
        : 'PDF';

    const sections: { label: string; lines: string[]; lastX: number }[] = [];
    const photos: ParsedPdfPhoto[] = [];
    const unassigned: string[] = [];
    let entriesWithoutImage = 0;
    let current: (typeof sections)[number] | null = null;
    let bodyEnded = false;

    const startSection = (label: string) => { current = { label, lines: [], lastX: 0 }; sections.push(current); };
    const blank = (page: number, rect: PdfImageRect): ParsedPdfPhoto => ({ page, rect, photoNumber: '', isMap: false, direction: '', date: '', location: '', description: '' });

    let skippedCount = 0, safetyForms = false;
    pages.forEach((page, pageIndex) => {
        if (!isReportPage(pageIndex)) {
            skippedCount++;
            if (SAFETY_FORM_RE.test(page.items.map(i => i.str).join(' '))) safetyForms = true;
            return;
        }
        // Whole-page scans inside a report/PDF are attachments, not site photos
        const scans = page.images.filter(r => isScannedPage(r, page));
        if (scans.length && pageItems[pageIndex].length < 20) {
            skippedCount++;
            safetyForms ||= SAFETY_FORM_RE.test(page.items.map(i => i.str).join(' '));
            return;
        }
        const bigImages = page.images.filter(r => isBigImage(r) && !isScannedPage(r, page));
        const allLines = buildLines(pageItems[pageIndex], boldFonts)
            .filter(l => !TITLE_RE.test(l.text) && !FOOTER_RE.test(l.text) && !STRUCTURAL_RE.test(l.text));
        const isPhotoPage = allLines.some(l => ENTRY_START_RE.test(l.text) && l.x < 80);

        if (!isPhotoPage) {
            // Photo grids (SiteDocs): each caption sits directly below its image, in the same column.
            const captionItems = new Set<PdfTextItem>();
            const gridPhotos = bigImages.map(rect => {
                const { text, taken } = captionBelow(rect, pageItems[pageIndex], bigImages);
                taken.forEach(t => captionItems.add(t));
                return { ...blank(pageIndex, rect), description: text };
            });
            const bodyLines = captionItems.size
                ? buildLines(pageItems[pageIndex].filter(i => !captionItems.has(i)), boldFonts)
                    .filter(l => !TITLE_RE.test(l.text) && !FOOTER_RE.test(l.text) && !STRUCTURAL_RE.test(l.text))
                : allLines;
            let prevText = '';
            for (const line of bodyLines) {
                const t = line.text;
                if (END_OF_BODY_RE.test(t)) { bodyEnded = true; continue; }
                if (bodyEnded) continue;
                if (SKIP_LINE_RE.test(t) || CHECKLIST_LEAD_RE.test(t)) { prevText = ''; continue; }
                const loc = line.bold ? t.match(/^Location:\s*(.+)$/) : null;
                if (loc) { startSection(`Activity — ${loc[1]}`); prevText = ''; continue; }
                if (KNOWN_HEADINGS.has(t) || KNOWN_HEADING_PREFIX.test(t) || (line.bold && t.endsWith(':') && t.length < 100)) { startSection(cleanHeading(t)); prevText = ''; continue; }
                if (!current) startSection('Report Notes');
                const sec = current!;
                if (/^-/.test(t)) { sec.lines.push('- ' + t.replace(/^-\s*/, '')); sec.lastX = line.x; }
                else if (sec.lines.length && line.x > sec.lastX + 3) sec.lines[sec.lines.length - 1] = joinWrapped(sec.lines[sec.lines.length - 1], t);
                // A wrapped line: previous line didn't finish its sentence and this isn't a new item
                else if (sec.lines.length && prevText && !ENDS_SENTENCE_RE.test(prevText) && !NEW_ITEM_RE.test(t) &&
                    (/^[a-z(]/.test(t) || ENDS_MIDWAY_RE.test(prevText) || /[A-Za-z]-$/.test(prevText))) sec.lines[sec.lines.length - 1] = joinWrapped(sec.lines[sec.lines.length - 1], t);
                else { sec.lines.push(t); sec.lastX = line.x; }
                prevText = t;
            }
            photos.push(...gridPhotos);
            return;
        }

        // Photo page: text column is left of the images
        const leftBound = bigImages.length ? Math.min(...bigImages.map(r => r.x)) - 2 : Infinity;
        const lines = buildLines(pageItems[pageIndex].filter(i => i.x < leftBound), boldFonts)
            .filter(l => !TITLE_RE.test(l.text) && !FOOTER_RE.test(l.text) && !STRUCTURAL_RE.test(l.text));

        type Entry = Omit<ParsedPdfPhoto, 'page' | 'rect'> & { startY: number };
        const entries: Entry[] = [];
        let field: 'direction' | 'date' | 'location' | 'description' | null = null;
        let lastY = 0;
        for (const line of lines) {
            const start = line.text.match(ENTRY_START_RE);
            if (start) {
                entries.push({ startY: line.y, photoNumber: start[2].trim(), isMap: start[1] === 'Map', direction: '', date: '', location: '', description: '' });
                field = null; lastY = line.y;
                continue;
            }
            const e = entries[entries.length - 1];
            if (!e) continue;
            const f = line.text.match(ENTRY_FIELD_RE);
            if (f) { // field labels are structure: always accepted
                field = f[1].toLowerCase() as typeof field;
                e[field!] = f[2].trim(); lastY = line.y;
                continue;
            }
            // A line far below the entry (a heading, a neighbour's text) is not part of this caption
            if (!field || line.y - lastY > 26) { field = null; unassigned.push(line.text); continue; }
            if (field === 'description' && /^-/.test(line.text)) e.description += (e.description ? '\n' : '') + '- ' + line.text.replace(/^-\s*/, '');
            else e[field] = e[field] ? joinWrapped(e[field], line.text) : line.text;
            lastY = line.y;
        }

        // Match each image to the entry whose label sits level with it
        const free = new Set(entries);
        const unmatched: PdfImageRect[] = [];
        for (const rect of [...bigImages].sort((a, b) => a.y - b.y)) {
            let best: Entry | null = null, bestD = Infinity;
            for (const e of free) {
                if (e.startY < rect.y - 40 || e.startY > rect.y + rect.h) continue;
                const d = Math.abs(e.startY - rect.y);
                if (d < bestD) { best = e; bestD = d; }
            }
            if (best) {
                free.delete(best);
                const { startY, ...rest } = best;
                const norm = (s: string) => (s === 'N/A' ? '' : s);
                photos.push({ ...rest, page: pageIndex, rect, direction: norm(rest.direction) });
            } else {
                unmatched.push(rect);
            }
        }
        // An unmatched image much smaller than this page's photos is decoration (stamp, logo, QR code)
        const photoAreas = photos.filter(p => p.page === pageIndex).map(p => p.rect.w * p.rect.h);
        const typical = photoAreas.length ? Math.max(...photoAreas) : 0;
        for (const rect of unmatched) if (!typical || rect.w * rect.h >= 0.35 * typical) photos.push(blank(pageIndex, rect));
        entriesWithoutImage += free.size;
    });

    if (unassigned.length) sections.push({ label: 'Unassigned photo-page text', lines: unassigned, lastX: 0 });

    const h = headerValues;
    return {
        kind,
        format,
        header: {
            date: h['DATE'] ?? '',
            projectName: h['PROJECT NAME'] ?? h['PROJECT'] ?? '',
            proponent: h['PROPONENT'] ?? '',
            location: h['LOCATION'] ?? '',
            projectNumber: h['PROJECT #'] ?? h['X-TERRA PROJECT #'] ?? '',
            monitor: h['MONITOR'] ?? '',
        },
        sections: sections.map(s => ({ label: s.label, text: s.lines.join('\n').trim() })).filter(s => s.text),
        photos,
        entriesWithoutImage,
        skippedPages: { count: skippedCount, looksLikeSafetyForms: safetyForms },
    };
};
