#!/usr/bin/env node
// Old-vs-new flag comparison for real DFRs, run locally (nothing is uploaded).
//
//   npm run flags:compare -- <file-or-folder> [...more] [--out <folder>]
//
// Reads .dfr / .spdfr / .plog / .clog files and DFR PDFs. Writes to --out
// (default ./flags-compare-report, which is git-ignored — it contains report text):
//   rows.csv          every photo description and report section: old flags, new
//                     alerts/review/subjects, added/removed, phrase, rule, reason
//   association.csv   per PDF: format, photos, blank captions, skipped / unassigned pages
//   summary.md        totals, every change, and a sample of unflagged text to check for misses
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = path.resolve(outIdx >= 0 ? args[outIdx + 1] : 'flags-compare-report');
const inputs = args.filter((a, i) => a !== '--out' && i !== outIdx + 1);
if (!inputs.length) { console.error('usage: npm run flags:compare -- <file-or-folder> [...] [--out <folder>]'); process.exit(1); }

const bundle = path.join(os.tmpdir(), `flags-compare-${process.pid}.mjs`);
await build({ entryPoints: [path.join(here, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: bundle, logLevel: 'error' });
const m = await import(pathToFileURL(bundle).href);
const require = createRequire(import.meta.url);
const pdfjs = await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);

const files = [];
const walk = p => {
    const st = statSync(p);
    if (st.isDirectory()) readdirSync(p).forEach(f => walk(path.join(p, f)));
    else if (/\.(dfr|spdfr|plog|clog|json|pdf)$/i.test(p)) files.push(p);
};
inputs.forEach(p => existsSync(p) ? walk(p) : console.warn('not found:', p));

const csv = v => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' / ')}"`;
const rows = [], assoc = [];
const cats = l => [...new Set(l.map(x => x.category))].sort();

const addUnit = (file, unit, kind, text, subjectsOnlyText) => {
    if (!text || !text.trim()) { rows.push({ file, unit, kind, text: '', old: [], alerts: [], review: [], subjects: [], nearby: [], added: [], removed: [], why: 'blank' }); return; }
    const old = cats(m.legacyFindFlags(text, unit)).filter(c => c !== 'highlight');
    const fields = [{ field: unit, text }];
    if (subjectsOnlyText) fields.push({ field: 'location', text: subjectsOnlyText, subjectsOnly: true });
    const l = m.labelUnit(fields);
    const alerts = cats(l.alerts), review = cats(l.review);
    // old categories that were renamed keep their id; "water" used to mean wetlands nearby too
    const added = alerts.filter(c => !old.includes(c)), removed = old.filter(c => !alerts.includes(c));
    rows.push({
        file, unit, kind, text, old, alerts, review,
        subjects: [...new Set(l.subjects.map(s => `${s.subject}:${s.relation}`))], nearby: [...new Set(l.nearby.map(s => `${s.subject}:${s.relation}`))],
        added, removed,
        why: [...l.alerts, ...l.review, ...l.notFlagged.filter(x => x.kind === 'finding')].map(r => m.explain(r)).join(' || '),
    });
};

for (const f of files) {
    const name = path.basename(f);
    try {
        let rep;
        if (/\.pdf$/i.test(f)) {
            const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(f)), isEvalSupported: false, verbosity: 0 }).promise;
            const r = m.parseReportLayout(await m.extractPageLayouts(doc, pdfjs.OPS));
            assoc.push({ file: name, format: r.format, kind: r.kind, pages: doc.numPages, photos: r.photos.length,
                blank: r.photos.filter(p => !p.description.trim()).length, skipped: r.skippedPages.count,
                unassigned: r.sections.find(s => s.label === 'Unassigned photo-page text')?.text.split('\n').length ?? 0, date: r.header.date });
            r.sections.forEach(s => addUnit(name, s.label, 'section', s.text));
            r.photos.forEach((p, i) => addUnit(name, `Photo ${p.photoNumber || i + 1}`, 'photo', p.description, p.location));
            doc.destroy();
        } else {
            rep = m.buildSourceReport(JSON.parse(readFileSync(f, 'utf8')), name, 0);
            if (!rep) continue;
            rep.sections.forEach(s => addUnit(name, s.label, 'section', s.text));
            rep.photos.forEach((p, i) => addUnit(name, `Photo ${p.photoNumber || i + 1}`, 'photo', p.description, p.location));
        }
    } catch (e) { console.warn('could not read', name, e.message); }
}

mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'rows.csv'), ['file,unit,kind,text,old_flags,new_alerts,new_review,subjects,nearby,added,removed,why']
    .concat(rows.map(r => [r.file, r.unit, r.kind, r.text, r.old.join(' '), r.alerts.join(' '), r.review.join(' '), r.subjects.join(' '), r.nearby.join(' '), r.added.join(' '), r.removed.join(' '), r.why].map(csv).join(','))).join('\n'));
writeFileSync(path.join(outDir, 'association.csv'), ['file,format,kind,pages,photos,blank_captions,skipped_pages,unassigned_lines,date']
    .concat(assoc.map(a => [a.file, a.format, a.kind, a.pages, a.photos, a.blank, a.skipped, a.unassigned, a.date].map(csv).join(','))).join('\n'));

const changed = rows.filter(r => r.added.length || r.removed.length || r.review.length);
const unflagged = rows.filter(r => r.text && !r.alerts.length && !r.review.length);
const sample = unflagged.filter((_, i) => i % Math.max(1, Math.floor(unflagged.length / 40)) === 0).slice(0, 40);
const count = (list, key) => list.reduce((o, r) => (r[key].forEach(c => (o[c] = (o[c] || 0) + 1)), o), {});
const md = [
    `# Flag comparison (${new Date().toISOString().slice(0, 10)})`, '',
    `Files: ${files.length} · units: ${rows.length} (${rows.filter(r => r.kind === 'photo').length} photo descriptions, ${rows.filter(r => r.kind === 'section').length} report sections)`, '',
    '| | old engine | new engine |', '|---|---|---|',
    `| units with an alert | ${rows.filter(r => r.old.length).length} | ${rows.filter(r => r.alerts.length).length} |`,
    `| units needing review | — | ${rows.filter(r => r.review.length).length} |`, '',
    `Alerts added: ${JSON.stringify(count(rows, 'added'))} · removed: ${JSON.stringify(count(rows, 'removed'))}`, '',
    '## Photo association (PDFs) — separate from classification', '',
    '| file | format | photos | blank captions | skipped pages | unassigned lines |', '|---|---|---|---|---|---|',
    ...assoc.map(a => `| ${a.file} | ${a.format} | ${a.photos} | ${a.blank} | ${a.skipped} | ${a.unassigned} |`), '',
    '## Every change', '',
    ...changed.map(r => `- **${r.file} · ${r.unit}** old [${r.old.join(', ')}] → new [${r.alerts.join(', ')}]${r.review.length ? ` review [${r.review.join(', ')}]` : ''}\n  - ${r.text.replace(/\n/g, ' / ').slice(0, 300)}\n  - ${r.why.slice(0, 400)}`), '',
    '## Sample of unflagged text (check for misses)', '',
    ...sample.map(r => `- ${r.file} · ${r.unit}: ${r.text.replace(/\n/g, ' / ').slice(0, 200)}`),
].join('\n');
writeFileSync(path.join(outDir, 'summary.md'), md);
console.log(`Compared ${rows.length} units from ${files.length} files → ${outDir}`);
console.log(`Alerts: old ${rows.filter(r => r.old.length).length} units, new ${rows.filter(r => r.alerts.length).length} units, review ${rows.filter(r => r.review.length).length}`);
console.log('Added:', JSON.stringify(count(rows, 'added')), 'Removed:', JSON.stringify(count(rows, 'removed')));
