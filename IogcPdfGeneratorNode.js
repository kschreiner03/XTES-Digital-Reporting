// IOGC Surface Lease Environmental Audit — PDF in X-Terra's report format.
//
// Lays out the same pages as the final audit reports (title page, package
// contents, 1. cover sheet, 2. audit Sections A–F, 3. limitations) and fills
// them in from the audit data. Uploaded Section F PDFs are appended after.
// Runs in the Electron main process (Node); bundled by `npm run bundle:iogc`.
const path = require('path');
const fs = require('fs');
const { PDFDocument } = require('pdf-lib');

function requireJspdf() {
    try { return require('jspdf'); } catch { return require('jspdf/dist/jspdf.node.min.js'); }
}
const { jsPDF } = requireJspdf();

// ─── Page geometry (mm, US Letter) — measured from the final report ─────────
const L = 25.4;              // left margin
const R = 203.4;             // right edge of tables / text
const W = R - L;             // content width
const TOP = 30;              // content starts below the logo
const MAX_Y = 252;           // content must end above the footer rule
const NUM_W = 9.8;           // question-number column
const PAD = 1.8;             // cell padding (x)
const BOX = 2.6;             // checkbox size

const TEAL = [0, 125, 140];
const HDR_FILL = [201, 228, 233];
const GREY_TEXT = [110, 110, 110];
const BLACK = [0, 0, 0];

// ─── Fonts: Calibri (as in the Word reports) when available, else Helvetica ──
let FONT = 'helvetica';
function loadFonts(doc) {
    const dir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
    const files = { normal: 'calibril.ttf', bold: 'calibrib.ttf', italic: 'calibrili.ttf' };
    try {
        for (const [style, file] of Object.entries(files)) {
            const p = path.join(dir, file);
            if (!fs.existsSync(p)) throw new Error('missing ' + file);
            doc.addFileToVFS(file, fs.readFileSync(p).toString('base64'));
            doc.addFont(file, 'Calibri', style);
        }
        FONT = 'Calibri';
    } catch { FONT = 'helvetica'; }
}
const font = (doc, style = 'normal', size = 11, color = BLACK) => {
    doc.setFont(FONT, style); doc.setFontSize(size); doc.setTextColor(...color);
};
const lineH = size => size * 0.3528 * 1.18;

function loadImage(assetsDir, fileName) {
    try {
        const p = path.join(assetsDir, fileName);
        if (!fs.existsSync(p)) return null;
        const ext = path.extname(fileName).toLowerCase();
        return `data:${ext === '.png' ? 'image/png' : 'image/jpeg'};base64,${fs.readFileSync(p).toString('base64')}`;
    } catch { return null; }
}

// ─── Value helpers ──────────────────────────────────────────────────────────
const str = v => (v == null ? '' : String(v)).trim();
/** Answer text as written in the reports ("N/A" → "Not applicable"). */
const ans = v => { const s = str(v); return /^(n\/?a)$/i.test(s) ? 'Not applicable' : s; };
const isYes = v => /^yes/i.test(str(v));
const inComp = v => /^(in compliance|compliant)/i.test(str(v));

// ─── Drawing primitives ─────────────────────────────────────────────────────
function checkbox(doc, x, baseY, checked) {
    const y = baseY - BOX + 0.35;
    doc.setDrawColor(...BLACK); doc.setLineWidth(0.2);
    doc.rect(x, y, BOX, BOX, 'S');
    if (checked) {
        doc.setLineWidth(0.25);
        doc.line(x + 0.45, y + 0.45, x + BOX - 0.45, y + BOX - 0.45);
        doc.line(x + BOX - 0.45, y + 0.45, x + 0.45, y + BOX - 0.45);
    }
}
/** "☐ Opt ☐ Opt" on one line; returns the x after the last option. */
function drawOpts(doc, x, baseY, options, isChecked, size = 11, gap = 3.2) {
    font(doc, 'normal', size);
    let cx = x;
    for (const o of options) {
        checkbox(doc, cx, baseY, isChecked(o));
        doc.text(o, cx + BOX + 1.1, baseY);
        cx += BOX + 1.1 + doc.getTextWidth(o) + gap;
    }
    return cx;
}
function optsWidth(doc, options, size = 11, gap = 3.2) {
    font(doc, 'normal', size);
    return options.reduce((w, o) => w + BOX + 1.1 + doc.getTextWidth(o) + gap, 0) - gap;
}
/** Bold "Label: " then normal value, wrapped to width. Returns lines drawn. */
function labelValueLines(doc, label, value, w, size = 11) {
    font(doc, 'bold', size);
    const lw = label ? doc.getTextWidth(label + ' ') : 0;
    font(doc, 'normal', size);
    const v = str(value);
    if (!v) return [{ label, lw, text: '' }];
    const first = doc.splitTextToSize(v, Math.max(w - lw, 20));
    // Continuation lines use the full width, like Word's wrapping.
    const rest = first.length > 1 ? doc.splitTextToSize(first.slice(1).join(' '), w) : [];
    // Keep explicit line breaks the user typed.
    if (v.includes('\n')) {
        const out = [];
        v.split('\n').forEach((para, i) => {
            const wrapped = doc.splitTextToSize(para || ' ', i === 0 ? Math.max(w - lw, 20) : w);
            wrapped.forEach((t, j) => out.push({ label: i === 0 && j === 0 ? label : '', lw: i === 0 && j === 0 ? lw : 0, text: t }));
        });
        return out;
    }
    return [{ label, lw, text: first[0] }, ...rest.map(t => ({ label: '', lw: 0, text: t }))];
}

// ─── Page furniture ─────────────────────────────────────────────────────────
function makePager(doc, data, assets, EDGE = 0) {
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const c = data.cover || {};
    const footer = () => {
        doc.setDrawColor(...TEAL); doc.setLineWidth(0.35);
        doc.line(EDGE, 256.3, pw - EDGE, 256.3);
        font(doc, 'normal', 7, GREY_TEXT);
        const parts = [
            `Surface Lease Audit: ${str(c.legalLocation || data.location)}`,
            `Project #: ${str(data.projectNumber)}`,
            `Client: ${str(c.lesseeName || data.proponent)}`,
            `Creation Date: ${str(data.reportDate)}`,
        ];
        doc.text(parts.join('        '), pw / 2, 265.5, { align: 'center' });
        doc.setFillColor(...TEAL);
        doc.rect(EDGE, ph - EDGE - 4.4, pw - 2 * EDGE, 4.4, 'F');
    };
    const header = () => { if (assets.logo) doc.addImage(assets.logo, 'JPEG', L - 0.4, 8.6, 45, 45 * 181 / 700); };
    const newPage = () => { doc.addPage(); header(); footer(); return TOP; };
    return { pw, ph, header, footer, newPage };
}

// ─── Question tables (Sections A–E) ─────────────────────────────────────────
// A question is a list of rows inside one bordered box with the number column
// on the left. Row kinds:
//   pair     — label cell | value cell (Section A form rows)
//   lines    — "Label: value" lines stacked in one wide cell (Sections B–E)
//   comments — "Comments:" + optional form hint + text (splits across pages)
const SIZE = 11;
const LH = lineH(SIZE);

function rowLines(doc, row, labelW) {
    const innerW = W - NUM_W - PAD * 2;
    if (row.kind === 'pair') {
        const lw = row.labelW || labelW;
        font(doc, 'bold', SIZE);
        const lab = doc.splitTextToSize(row.label, lw - PAD * 2);
        const valW = W - NUM_W - lw - PAD * 2;
        const vals = [];
        for (const item of row.value) {
            if (item.opts) {
                // wrap option groups that don't fit
                let line = [];
                for (const o of item.opts) {
                    const trial = [...line, o];
                    if (line.length && optsWidth(doc, trial) > valW - (item.after ? 0 : 0)) { vals.push({ opts: line, checked: item.checked }); line = [o]; }
                    else line = trial;
                }
                if (line.length) vals.push({ opts: line, checked: item.checked, after: item.after });
            } else {
                font(doc, item.italic ? 'italic' : 'normal', SIZE);
                for (const t of doc.splitTextToSize(str(item.text) || ' ', valW)) vals.push({ text: t, italic: item.italic });
            }
        }
        const n = Math.max(lab.length, vals.length, 1);
        return { atomic: true, h: n * LH + 1.6, lab, vals, lw };
    }
    if (row.kind === 'lines') {
        const out = [];
        for (const it of row.items) out.push(...labelValueLines(doc, it.label, ans(it.value), innerW));
        return { atomic: false, lines: out };
    }
    // comments
    const out = [{ label: row.label || 'Comments:', lw: 0, text: '' }];
    font(doc, 'normal', SIZE);
    if (row.hint) for (const t of doc.splitTextToSize(row.hint, innerW)) out.push({ text: t });
    const text = str(row.text);
    if (text) out.push(...labelValueLines(doc, '', text, innerW).map(l => ({ text: l.text })));
    else if (!row.hint) out.push({ text: '' }); // an empty comments box still has room to write
    return { atomic: false, lines: out };
}

// Pagination rules (same for every page, so page bottoms line up):
//  * questions fill the page and continue on the next one, splitting between
//    rows or between lines of text, never inside a form row;
//  * a question never starts with fewer than MIN_LINES lines at the bottom of
//    a page, and never leaves a single line alone at the top of the next one;
//  * very short questions (one or two lines) are kept whole;
//  * a heading is only placed when the start of what follows fits under it.
const MIN_LINES = 2;

/** Height of the smallest piece a question may start with at a page bottom. */
function firstChunkH(doc, q, labelW = 74) {
    const rows = q.rows.map(r => ({ r, m: rowLines(doc, r, labelW) }));
    const rowH = ({ r, m }) => (m.atomic ? m.h : m.lines.length * LH + (r.kind === 'comments' ? 3 : 1.6));
    const total = rows.reduce((s, x) => s + rowH(x), 0);
    const f = rows[0];
    const first = f.m.atomic ? f.m.h : Math.min(f.m.lines.length, MIN_LINES) * LH + 1.6;
    return total <= 3 * LH + 6 ? total : Math.max(first, Math.min(total, MIN_LINES * LH + 1.6));
}

/**
 * Draw one question as a bordered box, breaking between rows/lines when it
 * reaches the bottom of the page and continuing the box on the next page.
 * `opts.heads` draws pending headings once the question's start is placed.
 */
function drawQuestion(doc, pager, q, y, opts = {}) {
    const labelW = opts.labelW || 74;
    const rows = q.rows.map(r => ({ r, m: rowLines(doc, r, labelW) }));
    const headsH = (yy) => (opts.heads ? opts.heads.height(yy) : 0);
    if (y + headsH(y) + firstChunkH(doc, q, labelW) > MAX_Y) y = pager.newPage();
    let limit = MAX_Y;
    if (y > TOP) {
        // Dry runs: if splitting here would leave only an empty comments box or
        // a single line on the next page, break a line or two earlier instead
        // (keeping at least two lines on this page); failing that, start the
        // question on the next page.
        const ok = (st) => st.breaks === 0 || (!st.tailEmpty && st.tailLines >= MIN_LINES && st.firstLines >= MIN_LINES);
        let found = false;
        for (let cut = 0; cut <= 6 && !found; cut++) {
            const sim = {};
            layoutQuestion(dryDoc(doc), { newPage: () => TOP }, q, rows, y + headsH(y), sim, MAX_Y - cut * LH);
            if (ok(sim)) { limit = MAX_Y - cut * LH; found = true; }
        }
        if (!found) y = pager.newPage();
    }
    if (opts.heads) y = opts.heads.draw(y);
    return layoutQuestion(doc, pager, q, rows, y, {}, limit);
}

/** A stand-in for `doc` that measures text but draws nothing. */
const NO_DRAW = new Set(['text', 'line', 'rect', 'addImage']);
function dryDoc(doc) {
    return new Proxy(doc, {
        get(t, k) {
            if (NO_DRAW.has(k)) return () => undefined;
            const v = t[k];
            return typeof v === 'function' ? v.bind(t) : v;
        },
    });
}

/** Lays out (and draws) a question from `y`; fills `stats` about page breaks. */
function layoutQuestion(doc, pager, q, rows, y, stats, firstLimit = MAX_Y) {
    let MAX_Y_ = firstLimit; // bottom limit on the first page; full page after a break
    stats.total = rows.reduce((h, { r, m }) => h + (m.atomic ? m.h : m.lines.length * LH + (r.kind === 'comments' ? 3 : 1.6)), 0);
    stats.breaks = 0; stats.tailLines = 0; stats.tailEmpty = true;
    stats.firstLines = 0;
    const pageBreak = () => {
        if (stats.breaks === 0) stats.firstLines = stats.tailLines;
        stats.breaks += 1; stats.tailLines = 0; stats.tailEmpty = true; MAX_Y_ = MAX_Y;
        return pager.newPage();
    };
    // Lines still to draw in this question, to avoid leaving one alone on a new page.
    let remaining = rows.reduce((s, { m }) => s + (m.atomic ? 1 : m.lines.length), 0);

    let top = y, firstBox = true;
    const close = (bottom) => {
        doc.setDrawColor(...BLACK); doc.setLineWidth(0.25);
        doc.rect(L, top, W, bottom - top, 'S');
        doc.line(L + NUM_W, top, L + NUM_W, bottom);
        if (firstBox) { font(doc, 'bold', 12, TEAL); doc.text(`${q.num}.`, L + 1.2, top + LH * 0.85); }
        firstBox = false;
    };
    const cx = L + NUM_W + PAD;
    rows.forEach(({ r, m }, i) => {
        if (i > 0 && y > top) { doc.setDrawColor(...BLACK); doc.setLineWidth(0.2); doc.line(L + NUM_W, y, R, y); }
        if (m.atomic) {
            if (y + m.h > MAX_Y_) { close(y); y = pageBreak(); top = y; }
            remaining -= 1; stats.tailLines += 1; stats.tailEmpty = false;
            const base = y + 0.8 + LH * 0.78;
            font(doc, 'bold', SIZE);
            m.lab.forEach((t, k) => doc.text(t, cx, base + k * LH));
            const vx = L + NUM_W + m.lw + PAD;
            m.vals.forEach((v, k) => {
                if (v.opts) {
                    const end = drawOpts(doc, vx, base + k * LH, v.opts, v.checked);
                    if (v.after) { font(doc, 'normal', SIZE); doc.text(v.after, end - 2, base + k * LH); }
                } else { font(doc, v.italic ? 'italic' : 'normal', SIZE); doc.text(v.text, vx, base + k * LH); }
            });
            doc.setDrawColor(...BLACK); doc.setLineWidth(0.2);
            doc.line(L + NUM_W + m.lw, y, L + NUM_W + m.lw, y + m.h);
            y += m.h;
        } else {
            y += 0.8;
            m.lines.forEach((ln, k) => {
                // A row starts with at least two of its lines, and a label line
                // ("Comments:") always stays with the line after it.
                let need = LH;
                if (k === 0) need = Math.min(m.lines.length, MIN_LINES) * LH;
                if (ln.label && !ln.text && k + 1 < m.lines.length) need = Math.max(need, 2 * LH);
                // Also break one line early so the last line of the question
                // doesn't sit alone on the next page.
                const widow = remaining === 2 && y + 2 * LH + 0.8 > MAX_Y_ && y > top + 3 * LH;
                if ((y + need > MAX_Y_ && y > top + 1) || widow) { close(y + 0.8); y = pageBreak(); top = y; y += 0.8; }
                remaining -= 1; stats.tailLines += 1;
                if (ln.text || (ln.label && r.kind !== 'comments')) stats.tailEmpty = false;
                const base = y + LH * 0.78;
                if (ln.label) { font(doc, 'bold', SIZE); doc.text(ln.label, cx, base); }
                if (ln.text) { font(doc, 'normal', SIZE); doc.text(ln.text, cx + (ln.lw || 0), base); }
                y += LH;
            });
            y += r.kind === 'comments' ? 2.2 : 0.8;
        }
    });
    close(y);
    return y;
}

// Row builders
const yn = (label, value, options = ['Yes', 'No']) => ({
    kind: 'pair', label, value: [{ opts: options, checked: o => str(value).toLowerCase() === o.toLowerCase() || (o === 'N/A' && /^n\/?a$/i.test(str(value))) }],
});
const pairText = (label, text, hint) => ({ kind: 'pair', label, value: [str(text) ? { text } : { text: hint || '' }] });
const vlist = (label, options, isChecked, other) => ({
    kind: 'pair', label,
    value: options.map(o => ({ opts: [o], checked: isChecked, after: other && o === other.option && str(other.text) ? `  ${other.text}` : undefined })),
});
const lines = (...items) => ({ kind: 'lines', items: items.map(([label, value]) => ({ label: label + ':', value })) });
const comments = (text, hint) => ({ kind: 'comments', text, hint });

// ─── Main ───────────────────────────────────────────────────────────────────
/**
 * @param {object} [options]
 * @param {boolean} [options.printFriendly] keep the cover photo, teal bars and
 *   footer rules 5 mm inside the page edges, for printers that can't print to
 *   the edge (the standard PDF runs them to the edge like the Word reports).
 */
async function generateIogcPdf(data, assetsDir, options = {}) {
    const EDGE = options.printFriendly ? 5 : 0;
    const LIFT = options.printFriendly ? 4 : 0; // cover footer moves up to clear the inset bar
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'letter' });
    loadFonts(doc);
    const assets = {
        logo: loadImage(assetsDir, 'iogc-report-logo.jpg') || loadImage(assetsDir, 'xterra-logo.jpg'),
        thunderchild: loadImage(assetsDir, 'iogc-report-thunderchild.jpg') || loadImage(assetsDir, 'thunderchild-logo.jpg'),
        bison: loadImage(assetsDir, 'iogc-report-bison.jpg') || loadImage(assetsDir, 'bison1.jpg'),
    };
    const c = data.cover || {};
    const A = data.sectionA || {}, B = data.sectionB || {}, C = data.sectionC || {}, D = data.sectionD || {}, E = data.sectionE || {};
    const firstYear = c.auditType === '1st Year';
    const pager = makePager(doc, data, assets, EDGE);
    const { pw, ph } = pager;

    // ── Title page ──────────────────────────────────────────────────────────
    const finalOk = inComp(E.q46OverallCompliance || c.complianceStatus);
    const titleRows = [
        ['IOGC File #:', c.iogcFileNumber], ['X-Terra File #:', data.projectNumber],
        ['Reserve Name and Number:', c.reserveNameNumber], ['Lessee Name:', c.lesseeName],
        ['Surface Location:', c.legalLocation || data.location], ['Spud Date:', c.wellSpudDate],
        ['Audit Date:', c.auditDate], ['Follow Up Date:', data.followUpDate], ['Report Date:', data.reportDate],
        ['Report Written By:', data.reportWrittenBy], ['File Review and Report Professional Sign Off:', data.professionalSignOff],
    ];
    // Lays out the title text; draws it only when `draw` is true. Returns the
    // bottom of the text. `cs` is the size of the compliance comment under
    // "LESSEE:", `size` the size of the details list, `maxCmt` its line cap.
    const titleText = ({ rowGap, size, cs, maxCmt }, draw) => {
        const put = (...a) => { if (draw) doc.text(...a); };
        font(doc, 'normal', 17);
        put('Indian Oil and Gas Canada (IOGC)', pw / 2, 40, { align: 'center' });
        put('Surface Lease Environmental Audit', pw / 2, 49.5, { align: 'center' });
        font(doc, 'normal', 13, TEAL);
        put(`LESSEE: ${finalOk ? 'Is in compliance' : 'Is not in compliance'}`, pw / 2, 58.5, { align: 'center' });
        let ty = 66;
        if (str(E.q46Comments)) {
            font(doc, 'normal', cs);
            let sl = doc.splitTextToSize(str(E.q46Comments), 168);
            if (sl.length > maxCmt) { sl = sl.slice(0, maxCmt); sl[maxCmt - 1] = sl[maxCmt - 1].replace(/\s*\S*$/, '') + ' \u2026'; }
            sl.forEach((t, i) => put(t, pw / 2, ty + i * lineH(cs), { align: 'center' }));
            ty += sl.length * lineH(cs);
        }
        ty = Math.max(ty + 8, 83.8);
        for (const [lab, val] of titleRows) {
            font(doc, 'bold', size); put(lab, L, ty);
            const lw = doc.getTextWidth(lab + ' ');
            font(doc, 'normal', size);
            const vl = doc.splitTextToSize(str(val), Math.max(30, R - L - lw));
            vl.forEach((t, i) => put(t, L + lw, ty + i * lineH(size)));
            ty += rowGap + (vl.length - 1) * lineH(size);
        }
        return ty - rowGap + 1.5; // include descenders of the last line
    };

    // Bison photo: same image, size and position as the final reports. The
    // text may run over its white sky but must end above the hills (~168 mm),
    // so long text is tightened to fit: line spacing first, then the comment
    // size, then the details size, and finally the comment is shortened.
    // Photo box: the reference placement, or inset from the edges when printing.
    const photo = EDGE
        ? (() => { const w = pw - 2 * EDGE, h = w * 965 / 1868, bottom = 258.9 - LIFT; return { x: EDGE, y: bottom - h, w, h }; })()
        : { x: -1, y: 146.3, w: 217.9, h: 217.9 * 965 / 1868 }; // reference: x -0.7, 216.6 x 111.6 at 147.4; bleeds past both edges
    const HILLS = photo.y + photo.h * 0.18 - 0.5;
    let layout = null;
    search:
    for (const maxCmt of [8, 6, 4, 3, 2]) {
        for (const [size, cs] of [[12, 12], [12, 11], [12, 10], [11, 10], [11, 9], [10, 9]]) {
            for (let rowGap = 8.4; rowGap >= 6.0; rowGap -= 0.3) {
                const t = { rowGap, size, cs, maxCmt };
                if (titleText(t, false) <= HILLS) { layout = t; break search; }
            }
        }
    }
    if (!layout) layout = { rowGap: 6.0, size: 10, cs: 9, maxCmt: 1 };
    if (assets.bison) doc.addImage(assets.bison, 'JPEG', photo.x, photo.y, photo.w, photo.h);
    pager.header();
    titleText(layout, true);
    let y;
    // Footer strip: addresses + Thunderchild logo + teal bar
    font(doc, 'normal', 6.5, GREY_TEXT);
    ['100 \u2013 303 WHEELER PLACE, SASKATOON, SK, S7P 0A4', 'TEL (306) 373 1110', 'FAX (780) 871-0925']
        .forEach((t, i) => doc.text(t, 15.5, 264.5 - LIFT + i * 3));
    ['6208-48 STREET LLOYDMINSTER, AB T9V 2G1', 'TEL (780) 875 1442', 'FAX (780) 871 0925']
        .forEach((t, i) => doc.text(t, 147, 264.5 - LIFT + i * 3));
    if (assets.thunderchild) doc.addImage(assets.thunderchild, 'JPEG', 86.5, 261.2 - LIFT, 42.9, 42.9 * 138 / 507);
    doc.setFillColor(...TEAL); doc.rect(EDGE, ph - EDGE - 4.4, pw - 2 * EDGE, 4.4, 'F');

    // ── Package contents ────────────────────────────────────────────────────
    y = pager.newPage();
    const yr = (str(c.auditDate).match(/(19|20)\d{2}/) || [String(new Date().getFullYear())])[0];
    font(doc, 'normal', 12, TEAL); doc.text(`${yr} AUDIT PACKAGE CONTENTS`, L, y + 1);
    y += 13;
    font(doc, 'bold', 12); doc.text('1.  IOGC SURFACE LEASE ENVIRONMENTAL AUDIT COVER SHEET', L, y); y += 10.5;
    doc.text('2.  IOGC SURFACE LEASE ENVIRONMENTAL AUDIT', L, y); y += 10.5;
    const toc = [
        [`A \u2013 FIRST YEAR (ONLY) ENVIRONMENTAL AUDIT REQUIREMENTS${firstYear ? '' : ' \u2013 Not applicable'}`],
        ['B \u2013 VEGETATION MONITORING AND MANAGEMENT'],
        ['C \u2013 GENERAL HOUSE KEEPING', ['General', 'Topography/Surface Drainage', 'Water Features/Waterbodies'], true],
        ['D \u2013 ENVIRONMENTAL PROTECTION AND SAFETY', ['Lease Access and Security', 'Chemical Storage and Containment', 'Spill Prevention, Response and Reporting', 'Emergency Response Plan (ERP) and Safety'], true],
        ['E \u2013 OVERALL/SUMMARY ENVIRONMENTAL AUDIT'],
        ['F \u2013 ENVIRONMENTAL AUDIT ATTACHMENTS', ['Copy of the IOGC Environmental Protection Terms Letter', 'Site Sketch and Survey', 'Site Photos', 'Follow Up Compliance Reporting \u2013 Photo Log'], false],
    ];
    for (const [t, subs, dash] of toc) {
        font(doc, 'normal', 12); doc.text(t, L + 12, y); y += 5.9;
        for (const s of subs || []) {
            if (dash) { doc.text('-', L + 24, y); doc.text(s, L + 30, y); } else doc.text(s, L + 24, y);
            y += 5.9;
        }
    }
    y += 6;
    font(doc, 'bold', 12); doc.text('3.  LIMITATIONS AND QUALIFICATIONS', L, y);

    // ── 1. Cover sheet ──────────────────────────────────────────────────────
    y = pager.newPage();
    const heading = (t, yy, size = 12) => { font(doc, 'normal', size, TEAL); doc.text(t, L, yy); return yy; };
    heading('1.  INDIAN OIL AND GAS CANADA (IOGC) SURFACE LEASE ENVIRONMENTAL AUDIT COVER SHEET', y + 6);
    y += 11;
    const CS = 10.5, CLH = 5.2; // cover rows
    const hdrRow = (t) => {
        doc.setFillColor(...HDR_FILL); doc.setDrawColor(...BLACK); doc.setLineWidth(0.25);
        doc.rect(L, y, W, CLH, 'FD');
        font(doc, 'bold', CS); doc.text(t, L + PAD, y + CLH * 0.72);
        y += CLH;
    };
    const plainRow = (drawFn, h = CLH) => {
        doc.setDrawColor(...BLACK); doc.setLineWidth(0.25);
        doc.rect(L, y, W, h, 'S');
        drawFn(y + CLH * 0.72);
        y += h;
    };
    // Label + value on one line; long values shrink to fit the cell rather than being cut off.
    const lv = (lab, val, x, base, maxW) => {
        let size = CS;
        const fits = () => { font(doc, 'bold', size); const lw = doc.getTextWidth(lab + ' '); font(doc, 'normal', size); return lw + doc.getTextWidth(str(val)) <= maxW; };
        while (size > 7 && !fits()) size -= 0.5;
        font(doc, 'bold', size); doc.text(lab, x, base);
        const lw = doc.getTextWidth(lab + ' ');
        font(doc, 'normal', size); doc.text(doc.splitTextToSize(str(val), Math.max(maxW - lw, 10))[0] || '', x + lw, base);
    };
    const included = (v, opt) => {
        const s = str(v).toLowerCase();
        if (opt === 'Included') return s === 'included' || s === 'yes';
        if (opt === 'Not Included' || opt === 'not included') return s === 'not included' || s === 'no';
        return s === opt.toLowerCase() || (opt === 'N/A' && /^n\/?a$/.test(s));
    };

    hdrRow('Site Information');
    {
        const c1 = 44.5, c2 = 74.6;
        plainRow(b => {
            lv('IOGC File #:', c.iogcFileNumber, L + PAD, b, c1 - PAD * 2);
            lv('Legal Location:', c.legalLocation, L + c1 + PAD, b, c2 - PAD * 2);
            lv('Province:', c.province, L + c1 + c2 + PAD, b, W - c1 - c2 - PAD * 2);
            doc.line(L + c1, y, L + c1, y + CLH); doc.line(L + c1 + c2, y, L + c1 + c2, y + CLH);
        });
        plainRow(b => lv('Reserve Name and Number:', c.reserveNameNumber, L + PAD, b, W - PAD * 2));
        plainRow(b => lv('Lessee Name:', c.lesseeName, L + PAD, b, W - PAD * 2));
        plainRow(b => lv('Well Spud Date:', c.wellSpudDate, L + PAD, b, W - PAD * 2));
    }
    hdrRow('Site Status');
    plainRow(b => drawOpts(doc, L + PAD, b, ['Active', 'Suspended', 'Abandoned', 'Active Reclamation', 'Not Built (Surveyed only)'],
        o => str(c.siteStatus) === o || (o.startsWith('Not Built') && str(c.siteStatus).startsWith('Not Built')), CS, 6));
    hdrRow('Type of Site');
    {
        const types = c.siteTypes || [], flags = c.gasFlags || [];
        plainRow(b => drawOpts(doc, L + PAD, b, ['Well Site', 'Access Road', 'Battery', 'Compressor', 'Produced Water Disposal'], o => types.includes(o), CS, 4));
        plainRow(b => {
            const end = drawOpts(doc, L + PAD, b, ['Pipeline Riser', 'Other (Specify):'], o => types.includes(o === 'Other (Specify):' ? 'Other' : o), CS, 4);
            if (str(c.siteTypeOther)) { font(doc, 'normal', CS); doc.text(str(c.siteTypeOther), end - 2.5, b); }
        });
        plainRow(b => drawOpts(doc, L + PAD, b, ['Gas', 'Sour Gas', 'Oil', 'Sour Oil', 'Remote Sump', 'Tanks', 'UST'], o => flags.includes(o), CS, 4));
    }
    hdrRow('Date of Environmental Audit Site Inspection');
    plainRow(b => { font(doc, 'normal', CS); doc.text(str(c.auditDate), L + PAD, b); });
    hdrRow('Audit Type');
    plainRow(b => drawOpts(doc, L + PAD, b, ['1st Year', '2nd Year (Pipeline)', '3 Year', '5 Year', '10 Year (Pipeline)'], o => str(c.auditType) === o, CS, 4));
    plainRow(b => {
        font(doc, 'normal', CS); doc.text('Copy of Environmental Audit sent to the First Nation', L + PAD, b);
        drawOpts(doc, L + 131.5, b, ['Yes'], () => isYes(c.copySentToFirstNation), CS);
    });
    const incRow = (label, v) => plainRow(b => {
        font(doc, 'normal', CS); doc.text(label, L + PAD, b);
        doc.line(L + 152.7, y, L + 152.7, y + CLH);
        drawOpts(doc, L + 152.7 + PAD, b, ['Included'], () => included(v, 'Included'), CS);
    });
    hdrRow('Report Addresses the Following');
    incRow('All lease facilities including access road, associated borrow pits, and/or sumps', c.reportAddressesFacilities);
    incRow('Vegetation Monitoring and Management (B)', c.reportAddressesVegetation);
    incRow('General Housekeeping (C)', c.reportAddressesHousekeeping);
    incRow('Environmental Protection and Safety (D)', c.reportAddressesProtection);
    incRow('Overall/Summary Environmental Audit Requirements (E)', c.reportAddressesSummary);
    incRow('Review of compliance with IOGC Environmental Protection Terms Letter', c.reportAddressesTermsReview);
    hdrRow('Attachments');
    incRow('Copy of IOGC Environmental Protection Terms Letter', c.attachTermsLetter);
    incRow('Site sketch and survey (includes all structures such as access road, berms, USTs, etc.)', c.attachSiteSketch);
    incRow('Site Photos', c.attachSitePhotos);
    incRow('Follow Up Compliance Reporting \u2013 Photo Log', c.attachFollowUp);
    hdrRow('Compliance');
    {
        // The cover records compliance at the time of the audit (before follow-up).
        const auditStatus = str(c.complianceStatus) || str(E.q42IogcTerms) || str(E.q46OverallCompliance);
        const auditOk = inComp(auditStatus);
        plainRow(b => {
            let x = drawOpts(doc, L + PAD, b, ['In Compliance'], () => !!auditStatus && auditOk, CS, 2);
            x = drawOpts(doc, x + 1, b, ['Not In Compliance \u2013 Summary of non-compliance issues'], () => !!auditStatus && !auditOk, CS, 2);
            x = drawOpts(doc, x + 1, b, ['included or'], () => included(c.nonComplianceSummaryIncluded, 'Included'), CS, 1.2);
            drawOpts(doc, x, b, ['N/A'], () => included(c.nonComplianceSummaryIncluded, 'N/A'), CS);
        });
        plainRow(b => {
            font(doc, 'normal', CS); doc.text('Recommendation(s) on how to bring site into compliance', L + PAD, b);
            const x = drawOpts(doc, L + 128, b, ['included or'], () => included(c.recommendationsIncluded, 'Included'), CS, 1.2);
            drawOpts(doc, x, b, ['N/A'], () => included(c.recommendationsIncluded, 'N/A'), CS);
        });
        plainRow(b => {
            font(doc, 'normal', CS);
            doc.text('Description and documentation of how site has been brought into', L + PAD, b);
            doc.text('Compliance', L + PAD, b + CLH * 0.9);
            let x = drawOpts(doc, L + 98, b + CLH * 0.9, ['included'], () => included(c.complianceDescriptionIncluded, 'Included'), CS, 2);
            x = drawOpts(doc, x, b + CLH * 0.9, ['not included or'], () => included(c.complianceDescriptionIncluded, 'Not Included'), CS, 1.2);
            drawOpts(doc, x, b + CLH * 0.9, ['N/A'], () => included(c.complianceDescriptionIncluded, 'N/A'), CS);
        }, CLH * 1.95);
    }
    // Professional Declaration
    y += 7;
    heading('Professional Declaration', y, 12);
    y += 9;
    {
        const nameLine = [str(c.declarationName), str(c.declarationDesignation)].filter(Boolean).join(', ');
        const cols = [[L - 3, 48, 'Signature', ''], [L + 53.6, 79, 'Name and Professional Designation', nameLine], [L + 137, 42, 'Date', str(c.declarationDate)]];
        for (const [x, w, cap, val] of cols) {
            if (val) { font(doc, 'normal', 11, TEAL); doc.text(val, x + w / 2, y + 2, { align: 'center' }); }
            doc.setDrawColor(...BLACK); doc.setLineWidth(0.25); doc.line(x, y + 4, x + w, y + 4);
            font(doc, 'normal', 9.5); doc.text(cap, x + w / 2, y + 8.5, { align: 'center' });
        }
    }

    // ── 2. Audit ────────────────────────────────────────────────────────────
    y = pager.newPage();
    heading('2.  INDIAN OIL AND GAS CANADA (IOGC) SURFACE LEASE ENVIRONMENTAL AUDIT', y + 3);
    y += 9;
    hdrRow('Site Information');
    {
        const c1 = 44.5, c2 = 74.6;
        plainRow(b => {
            lv('IOGC File #:', c.iogcFileNumber, L + PAD, b, c1 - PAD * 2);
            lv('Legal Location:', c.legalLocation, L + c1 + PAD, b, c2 - PAD * 2);
            lv('Province:', c.province, L + c1 + c2 + PAD, b, W - c1 - c2 - PAD * 2);
            doc.line(L + c1, y, L + c1, y + CLH); doc.line(L + c1 + c2, y, L + c1 + c2, y + CLH);
        });
        plainRow(b => lv('Reserve Name and Number:', c.reserveNameNumber, L + PAD, b, W - PAD * 2));
    }
    y += 9;
    for (const note of ['*First year environmental audits should include Sections A-F.', '*Subsequent year environmental audits should include Sections B-F.']) {
        font(doc, 'normal', 11, TEAL); doc.text(note, L, y);
        doc.setDrawColor(...TEAL); doc.setLineWidth(0.2); doc.line(L, y + 0.8, L + doc.getTextWidth(note), y + 0.8);
        y += 7.5;
    }
    // Section titles and sub-headings wait for the next block so a heading
    // is never left at the bottom of a page on its own. Space above a heading
    // is dropped when it opens a page, so every page starts at the same place.
    let pendingHeads = [];
    const sectionTitle = (t) => pendingHeads.push({ t, size: 12.5, before: 9 });
    const subTitle = (t) => pendingHeads.push({ t, size: 12, before: 7 });
    const heads = {
        height: (yy) => pendingHeads.reduce((h, p, i) => h + (i === 0 && yy <= TOP ? 5 : p.before) + 3.5, 0),
        draw: (yy) => {
            pendingHeads.forEach((p, i) => {
                yy += i === 0 && yy <= TOP ? 5 : p.before;
                font(doc, 'normal', p.size, TEAL); doc.text(p.t, L, yy); yy += 3.5;
            });
            pendingHeads = [];
            return yy;
        },
    };
    const drawQ = (q, o = {}) => { y = drawQuestion(doc, pager, q, y, { ...o, heads }); };

    // Section A — printed on every audit as the form shows; answers only on 1st-year audits.
    sectionTitle('A \u2013 FIRST YEAR (ONLY) ENVIRONMENTAL AUDIT REQUIREMENTS');
    {
        const a = firstYear ? A : {};
        const eq = v => o => str(v).toLowerCase() === o.toLowerCase();
        const has = arr => o => (arr || []).includes(o) || (o.startsWith('Other') && (arr || []).includes('Other'));
        const cm = str(a.q1ConstructionMethod);
        const qA = [
            { num: 1, w: 90, rows: [
                yn('Environmental Monitor Required:', a.q1EnvMonitorRequired),
                pairText('Name:', a.q1MonitorName), pairText('Company:', a.q1MonitorCompany),
                pairText('Start Construction Date:', a.q1StartConstructionDate),
                vlist('Lease Construction Methods:', ['Single lift stripping', 'Two-lift stripping', 'Minimal Disturbance', 'Other:'],
                    // older files stored "Single lift" / "Two-lift" without "stripping"
                    o => (o === 'Other:' ? cm === 'Other' : !!cm && cm.toLowerCase().replace(/ stripping$/, '') === o.toLowerCase().replace(/ stripping$/, '')),
                    { option: 'Other:', text: a.q1ConstructionMethodOther }),
                { kind: 'pair', label: 'Soil Handling Practices:', value: [{ opts: ['Satisfactory', 'Unsatisfactory'], checked: eq(a.q1SoilHandling) }, { text: `Explain: ${str(a.q1SoilHandlingExplain)}` }] },
                pairText('Spud Date:', a.q1SpudDate),
                pairText('Setbacks and Timing Restrictions Maintained:', a.q1Setbacks, '(ie: Species at risk or migratory bird setbacks)'),
                pairText('Federal Department Notification and Authorization:', a.q1FederalDept, '(ie: Dept of Fisheries and Oceans)'),
                comments(a.q1Comments) ] },
            { num: 2, rows: [ pairText('First Nations liaison/monitor Name:', a.q2LiaisonName), yn('Cultural sites identified:', a.q2CulturalSites), comments(a.q2Comments) ] },
            { num: 3, rows: [ yn('Wildlife/Vegetation survey completed:', a.q3WildlifeSurvey),
                comments(a.q3Comments, '(Identify whether a pre or post-construction wildlife or vegetation was required as per the Terms Letter. Confirm that necessary info was forwarded to the First Nation and IOGC)') ] },
            { num: 4, rows: [ yn('Additional mitigation measures required:', a.q4AdditionalMitigation),
                comments(a.q4Comments, '(Identify if any additional or alternative mitigation measures were taken during lease construction, drilling or interm rec - Minimal or reduces disturbance.)') ] },
            { num: 5, rows: [ yn('Fence Alterations:', a.q5FenceAlterations), comments(a.q5Comments, '(Describe any alterations to fences)') ] },
            { num: 6, rows: [ yn('Water well testing:', a.q6WaterWellTesting), yn('Results included:', a.q6ResultsIncluded), comments(a.q6Comments) ] },
            { num: 7, rows: [
                { kind: 'pair', label: 'Drilling Waste Disposal:', value: [{ opts: ['On-site', 'Off-site'], checked: eq(a.q7WasteLocation) }, { opts: ['On-Reserve', 'Off-Reserve'], checked: eq(a.q7ReserveLocation) }] },
                yn('Compliance with provincial regulations:', a.q7ComplianceWithRegs, ['Yes']),
                vlist('Mud Type:', ['Gel-Chemical', 'Other \u2013 Explain:'], o => (o.startsWith('Other') ? str(a.q7MudType) === 'Other' : /^gel/i.test(str(a.q7MudType))), { option: 'Other \u2013 Explain:', text: a.q7MudTypeOther }),
                vlist('Sump Type:', ['Earth Pit', 'Sump', 'Remote Earth Pit', 'Other \u2013 Explain:'], o => (o.startsWith('Other') ? str(a.q7SumpType) === 'Other' : str(a.q7SumpType) === o), { option: 'Other \u2013 Explain:', text: a.q7SumpTypeOther }),
                vlist('Disposal Method:', ['Landspray-While Drilling', 'Landspreading', 'Mix-Bury-Cover', 'Remote Sump', 'Other \u2013 Explain:'], has(a.q7DisposalMethods), { option: 'Other \u2013 Explain:', text: a.q7DisposalOther }),
                pairText('Remote Sump OS #', a.q7RemoteSumpOS),
                comments(a.q7Comments) ] },
            { num: 8, rows: [ yn('Landspray on Reserve:', a.q8LandsprayOnReserve, ['Yes', 'No', 'N/A']), yn('Report Attached:', a.q8ReportAttached, ['Yes', 'No', 'N/A']), yn('Meets Criteria:', a.q8MeetsCriteria, ['Yes', 'No', 'N/A']) ] },
            { num: 9, rows: [
                vlist('Timber Management:', ['N/A', 'Rollback', 'Burning', 'Distribution of salvage', 'Salvage or cut', 'Rolled back of leaning/scarred trees', 'Mulched', 'Other \u2013 Explain:'], has(a.q9TimberMethods), { option: 'Other \u2013 Explain:', text: a.q9TimberOther }),
                yn('Notification of FN:', a.q9FnNotification, ['Yes', 'No', 'N/A']) ] },
            { num: 10, rows: [
                yn('Progressive Reclamation/Interim Clean-up:', a.q10ProgressiveReclamation),
                yn('Slopes Contoured to surrounding area:', a.q10SlopesContoured),
                yn('Soils re-spread over non-use portion of Lease.', a.q10SoilsRespread),
                vlist('Method of vegetation establishment', ['Natural regenerations', 'Re-seeded with approved Native mix', 'Re-seeded with certified agronomic mix', 'Other \u2013 Explain:'],
                    o => (o.startsWith('Other') ? str(a.q10VegetationMethod) === 'Other' : str(a.q10VegetationMethod) === o), { option: 'Other \u2013 Explain:', text: a.q10VegetationMethodOther }),
                yn('Certified Seed analysis obtained:', a.q10CertifiedSeed),
                vlist('Vegetation establishment:', ['Excellent', 'Good', 'Fair', 'Poor'], eq(a.q10VegetationEstablishment)),
                comments(a.q10Comments) ] },
            { num: 11, rows: [ yn('Construction related equipment, materials, and waste removed and site generally cleaned up:', a.q11ConstructionCleanup, ['Yes', 'No', 'N/A']), comments(a.q11Comments) ] },
        ];
        for (const q of qA) drawQ(q, { labelW: q.w || 74 });
    }

    // Sections B–E: "Label: answer" lines, then Comments.
    const Q = (num, lineItems, cmt, after) => ({ num, rows: [lines(...lineItems), comments(cmt), ...(after ? [lines(...after)] : [])] });
    sectionTitle('B \u2013 VEGETATION MONITORING AND MANAGEMENT');
    const weedStrategies = [...(B.q14WeedControlOptions || []).filter(o => o !== 'Other'), str(B.q14WeedControlStrategies)].filter(Boolean).join(', ');
    for (const q of [
        Q(12, [['Weed List', B.q12WeedList]], B.q12Comments),
        Q(13, [['Vegetation Status', B.q13VegetationStatus], ['Stressed vegetation on-site or off-site', B.q13StressedVegetation], ['Bare spots on-site or off-site', B.q13BareSpots]], B.q13Comments),
        Q(14, [['Weed Monitoring Plan', B.q14WeedMonitoringPlan], ['Weed control strategies', weedStrategies], ['Ongoing inspections for weed species', B.q14OngoingInspections], ['Compliant with provincial regulations', B.q14CompliantWithRegs]], B.q14Comments),
    ]) drawQ(q);

    sectionTitle('C \u2013 GENERAL HOUSEKEEPING');
    subTitle('General');
    for (const q of [
        Q(15, [['Activity', C.q15Activity]], C.q15Comments),
        Q(16, [['Landuse', C.q16Landuse]], C.q16Comments, [['Access Road Conditions', C.q16AccessRoadConditions]]),
        Q(17, [['Low spots/slumping', C.q17LowSpotsSlumping], ['Rutting', C.q17Rutting], ['Lease accessibility', C.q17LeaseAccessibility]], C.q17Comments),
        Q(18, [['Traffic', C.q18Traffic]], C.q18Comments),
        Q(19, [['Lease Berm Condition', C.q19LeaseBermCondition]], C.q19Comments),
        Q(20, [['Flare Stack', C.q20FlareStack]], C.q20Comments),
        Q(21, [['Odour Detection', C.q21OdourDetection]], C.q21Comments),
        Q(22, [['Unused equipment, supplies removed', C.q22UnusedEquipmentRemoved], ['Felled trees/log decks removed', C.q22FelledTreesRemoved]], C.q22Comments),
        Q(23, [['Garbage/Debris Disposal and/or Control', C.q23GarbageDebris]], C.q23Comments),
        Q(24, [['Reported complaints', C.q24ReportedComplaints], ['Investigated and follow-up actions', C.q24Investigated]], C.q24Comments),
    ]) drawQ(q);
    subTitle('Topography/Surface Drainage');
    for (const q of [
        Q(25, [['Drainage', C.q25Drainage], ['Ponding on-site', C.q25Ponding], ['Aquatic vegetation present on-site', C.q25AquaticVegetation]], C.q25Comments),
        Q(26, [['Pump-off of Excess Water', C.q26PumpOff], ['Frequency', C.q26Frequency]], C.q26Comments, [['Erosion', C.q26Erosion]]),
        Q(27, [['Effectiveness of erosion control', C.q27ErosionControl]], C.q27Comments),
    ]) drawQ(q);
    subTitle('Water Features/Waterbodies');
    for (const q of [
        Q(28, [['Waterbodies', C.q28Waterbodies], ['Distance from boundary of lease', C.q28Distance], ['Approximate area', C.q28Area], ['Buffer present', C.q28Buffer], ['Mitigation', C.q28Mitigation]], C.q28Comments),
        Q(29, [['Permits/Authorization', C.q29PermitsAuthorization], ['Any ongoing permits or authorizations received', C.q29OngoingPermits]], C.q29Comments),
    ]) drawQ(q);

    sectionTitle('D \u2013 ENVIRONMENTAL PROTECTION AND SAFETY');
    subTitle('Lease Access and Security');
    for (const q of [
        Q(30, [['Signage', D.q30Signage], ['Visible', D.q30Visible], ['Legible', D.q30Legible], ['1-800 #/24 Hour #', D.q30Hotline]], D.q30Comments),
        Q(31, [['Lease/Access Road Fencing', D.q31Fencing], ['Human restriction', D.q31HumanRestriction], ['Livestock restriction', D.q31LivestockRestriction], ['Properly maintained', D.q31Maintained], ['Condition of Texas gate', D.q31TexasGateCondition]], D.q31Comments),
        Q(32, [['Culverts', D.q32Culverts], ['Properly installed', D.q32ProperlyInstalled], ['Correct size', D.q32CorrectSize], ['Properly maintained/functioning', D.q32ProperlyMaintained]], D.q32Comments),
        Q(33, [['Surface Casing Vent', D.q33SurfaceCasingVent], ['Open/Closed', D.q33OpenClosed], ['Proper above ground clearance', D.q33Clearance]], D.q33Comments),
        Q(34, [['Wellhead Valves', D.q34WellheadValves], ['Bull-Plugs present on outlets', D.q34BullPlugs]], D.q34Comments),
    ]) drawQ(q);
    subTitle('Chemical Storage and Containment');
    for (const q of [
        Q(35, [['Chemicals Storage', D.q35ChemicalStorage], ['All chemical drums/tanks properly sealed', D.q35Sealed], ['All chemical drums/tanks have legible WHMIS label', D.q35Whmis], ['Stored according to MSDS', D.q35Msds]], D.q35Comments),
        Q(36, [['Tanks/Secondary Containment', D.q36Tanks], ['Tanks/Containment in good repair', D.q36InGoodRepair]], D.q36Comments),
    ]) drawQ(q);
    subTitle('Spill Prevention, Response and Reporting');
    for (const q of [
        Q(37, [['Reportable spills', D.q37ReportableSpills], ['Date', D.q37SpillDate || (/^no$/i.test(str(D.q37ReportableSpills)) ? 'N/A' : '')], ['Substance released', D.q37Substance || (/^no$/i.test(str(D.q37ReportableSpills)) ? 'N/A' : '')], ['Volume released', D.q37Volume || (/^no$/i.test(str(D.q37ReportableSpills)) ? 'N/A' : '')], ['First Nations and IOGC notified', D.q37Notified || (/^no$/i.test(str(D.q37ReportableSpills)) ? 'N/A' : '')]], D.q37Comments),
        Q(38, [['Surface staining', D.q38SurfaceStaining], ['On-site', D.q38OnSite], ['Off-site', D.q38OffSite]], D.q38Comments),
    ]) drawQ(q);
    subTitle('Emergency Response Plan (ERP) and Safety');
    for (const q of [
        Q(39, [['Emergency Response Plan (ERP)', D.q39Erp], ['ERP in place', D.q39ErpInPlace]], D.q39Comments),
        Q(40, [['ERP exercise last conducted (for H2S sites)', D.q40ErpExercise], ['Date', D.q40Date]], D.q40Comments),
        Q(41, [['Excavation Hazards', D.q41ExcavationHazards]], D.q41Comments),
    ]) drawQ(q);

    sectionTitle('E \u2013 OVERALL/SUMMARY ENVIRONMENTAL AUDIT');
    for (const q of [
        Q(42, [['IOGC Terms', E.q42IogcTerms]], E.q42Comments),
        Q(43, [['Other Regulations', E.q43OtherRegulations]], E.q43Comments),
        Q(44, [['Summary of lease non-compliance', '']], E.q44SummaryNonCompliance),
        // Older files kept the whole follow-up write-up in one field: show it as the comments.
        E.q45Comments != null
            ? Q(45, [['Non-compliance follow-up', E.q45NonComplianceFollowUp]], E.q45Comments)
            : Q(45, [['Non-compliance follow-up', '']], E.q45NonComplianceFollowUp),
        Q(46, [['Overall lease compliance', E.q46OverallCompliance]], E.q46Comments),
    ]) drawQ(q);

    // Section F
    sectionTitle('F \u2013 ENVIRONMENTAL AUDIT ATTACHMENTS');
    const fItems = [
        ['Copy of the IOGC Environmental Protection Terms Letter', ''],
        ['Site Sketch and Survey', 'Ensure the sketch or map includes the wellhead, sump, access road, surface facilities, tanks, berms, knockout tanks, secondary containment, topsoil piles, low areas, areas where surface water ponds, any equipment on lease, etc. Include distance scale, North orientation arrow, topological features, water features, vegetation including weeds, surrounding residences, or other features of importance.'],
        ['Site Photos', 'The Audit must include captioned colour photographs. The location where the photographs were taken and the direction of the photographs should be included on a map or diagram. Ensure the following photos are included: wellhead, sump, access road, surface facilities, tanks, berms, knockout tanks, topsoil piles, low areas, areas where surface water ponds, any equipment on lease, etc.'],
        ['Follow-up Compliance Reporting', 'For leases that had non-compliance issues, include photo documentation and description of corrective actions taken.'],
    ];
    fItems.forEach(([title, desc], i) => {
        font(doc, 'normal', 11);
        const dl = desc ? doc.splitTextToSize(desc, W - 13) : [];
        const need = 6 + Math.min(dl.length, MIN_LINES + 1) * LH + 4;
        if (y + heads.height(y) + need > MAX_Y) y = pager.newPage();
        y = heads.draw(y);
        y += i === 0 ? 6 : 4;
        font(doc, 'bold', 11); doc.text(`${i + 1}.`, L + 7, y); doc.text(title, L + 13, y);
        y += 2;
        if (dl.length) {
            y += 4; font(doc, 'normal', 11);
            dl.forEach((t, k) => {
                const left = dl.length - k;
                if (y > MAX_Y || (left === 2 && y + LH > MAX_Y)) y = pager.newPage() + 5;
                doc.text(t, L + 13, y); y += LH;
            });
            y -= LH - 2; // same gap after a description as after a title
        }
        y += 3;
    });

    // ── 3. Limitations and qualifications ───────────────────────────────────
    const limitations = 'This document is intended for the exclusive use of the company, organization, or individual for whom it has been prepared. X-Terra Environmental Services Ltd. (X-Terra) does not accept any responsibility to any third party for the use of information presented in this report, or decisions made or actions taken based on its content. Other than by the named client, copying or distribution of this report or use of or reliance on the information contained herein, in whole or in part, is not permitted without the expressed written permission of X-Terra. Nothing in this report is intended to constitute or provide a \u201clegal opinion\u201d. In conducting the environmental audit, X-Terra has exercised reasonable skill, care, and diligence to assess the information acquired during the preparation of this report. No other representations, warranties or guarantees are made concerning the accuracy or completeness of the data or conclusions contained within this report, including no assurance that this assessment has uncovered all potential liabilities associated with the identified property. This report provides an assessment of environmental site conditions at the time of the environmental audit and was based on information obtained by and/or provided to X-Terra. Activities at the property subsequent to X-Terra\u2019s assessment may have significantly altered the property\u2019s condition. There is a potential for unknown, unidentified, or unforeseen surface and subsurface environmental conditions to be different than summarized within this report. There are no assurances regarding the accuracy and completeness of this information. All information received from the client or third parties in the preparation of this report has been assumed by X-Terra to be correct. X-Terra assumes no responsibility for any deficiency or inaccuracy in information received from others. Conclusions made within this report are a professional opinion at the time of the writing of this report, not a certification of the property\u2019s environmental condition. Any liability associated with the assessment is limited to the fees paid for the assessment and the final report.';
    font(doc, 'normal', 11);
    const limLines = doc.splitTextToSize(limitations, W);
    if (y + 16 + limLines.length * LH > MAX_Y) y = pager.newPage();
    y += 8;
    font(doc, 'bold', 12.5, TEAL); doc.text('3.  LIMITATIONS AND QUALIFICATIONS', L, y);
    y += 9;
    font(doc, 'normal', 11);
    doc.text(limitations, L, y, { maxWidth: W, align: 'justify', lineHeightFactor: 1.18 });

    // ── Output + Section F uploads appended ─────────────────────────────────
    const buffer = doc.output('arraybuffer');
    const loc = (c.legalLocation || data.location || 'iogc_audit').replace(/[^a-zA-Z0-9\-_]/g, '_').toLowerCase();
    const filename = `${loc}_iogc_audit.pdf`;
    const F = data.sectionF;
    const attachments = F ? [F.termsLetter, F.siteSketch, F.sitePhotos, F.followUpReport].filter(a => a?.included && a?.fileData) : [];
    if (attachments.length === 0) return { buffer: new Uint8Array(buffer), filename };

    const mainPdf = await PDFDocument.load(buffer);
    for (const att of attachments) {
        try {
            const attPdf = await PDFDocument.load(Buffer.from(att.fileData, 'base64'));
            const pages = await mainPdf.copyPages(attPdf, attPdf.getPageIndices());
            for (const p of pages) mainPdf.addPage(p);
        } catch (err) {
            console.warn(`Failed to embed attachment "${att.fileName}":`, err.message);
        }
    }
    return { buffer: await mainPdf.save(), filename };
}

module.exports = { generateIogcPdf };
